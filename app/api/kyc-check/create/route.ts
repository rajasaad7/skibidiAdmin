import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { checkAuth } from '@/lib/auth';
import { sendTrueEmailer, formatKycInitiatedEmail } from '@/lib/email';

// Built-in task templates. taskType drives the publisher's submission form.
// `single` = at most one task of this type per user (the database enforces it
// for basic_kyc); the other types can be opened any number of times.
const TEMPLATES: Record<string, { title: string; description: string; single?: boolean; needsInstructions?: boolean }> = {
  basic_kyc: {
    title: 'Verify your identity document',
    description: 'Upload a clear copy of your government-issued ID (passport, national ID, etc.) that matches your payout account holder name. Our team will review it within 1-2 business days.',
    single: true,
  },
  proof_of_address: {
    title: 'Provide proof of address',
    description: 'Upload a recent document (utility bill, bank statement, or government letter, dated within the last 3 months) showing your name and residential address.',
  },
  account_holder_id: {
    title: 'Verify the payout account holder',
    description: 'Your payout details are in the name of another person. Upload a clear copy of that account holder\'s government-issued ID (passport, national ID, etc.) and tell us how they are related to you. The name on the ID must match the name on the payout account.',
  },
  additional_documents: {
    title: 'Provide additional documents',
    description: '',
    needsInstructions: true,
  },
};

const STATUS_WORDS: Record<string, string> = {
  active: 'awaiting submission',
  in_review: 'in review',
  completed: 'approved',
};

// POST /api/kyc-check/create  Body: { email, taskType, title?, description? }
// Creates a KYC task for the user with the given email. The user must already exist.
export async function POST(request: NextRequest) {
  try {
    if (!(await checkAuth())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { email, taskType, title, description } = await request.json();

    if (!email || !taskType || !TEMPLATES[taskType]) {
      return NextResponse.json({ success: false, error: 'Email and a valid template are required.' }, { status: 400 });
    }

    const tpl = TEMPLATES[taskType];
    const finalTitle = String(title || '').trim().slice(0, 150) || tpl.title;
    const finalDescription = String(description || '').trim().slice(0, 2000) || tpl.description;
    if (tpl.needsInstructions && !finalDescription) {
      return NextResponse.json({ success: false, error: 'Write what the publisher has to provide.' }, { status: 400 });
    }

    // The user must exist.
    const { data: user, error: userErr } = await supabase
      .from('users')
      .select('_id, email, "fullName"')
      .ilike('email', String(email).trim())
      .single();

    if (userErr || !user) {
      return NextResponse.json({ success: false, error: `No user found with email "${email}".` }, { status: 404 });
    }

    // One Basic KYC per user: a second one cannot be created, so say what to do instead.
    if (tpl.single) {
      const { data: existing } = await supabase
        .from('publisher_kyc_tasks')
        .select('_id, status')
        .eq('userId', user._id)
        .eq('taskType', taskType)
        .limit(1);
      if (existing && existing.length > 0) {
        const state = STATUS_WORDS[existing[0].status] || existing[0].status;
        return NextResponse.json({
          success: false,
          code: 'already_exists',
          error: `${user.email} already has a Basic KYC task (${state}). Open it in the list and use "Reopen" to ask for it again, or pick "Payout account holder ID" or "Additional documents" to request something else.`,
        }, { status: 409 });
      }
    }

    const { data, error } = await supabase
      .from('publisher_kyc_tasks')
      .insert({
        userId: user._id,
        taskType,
        title: finalTitle,
        description: finalDescription,
        status: 'active',
      })
      .select()
      .single();

    if (error) throw error;

    // Notify the publisher that a verification task was opened for them.
    // Best-effort: a mail failure must not fail the KYC creation.
    try {
      await sendTrueEmailer({
        kind: 'account.status',
        to: [{ email: user.email, name: user.fullName || undefined }],
        subject: 'Action required: verify your Linkwatcher account',
        senderName: 'Linkwatcher Compliance',
        senderEmail: 'compliance@linkwatcher.io',
        replyTo: 'compliance@linkwatcher.io',
        htmlContent: formatKycInitiatedEmail({
          fullName: user.fullName,
          taskTitle: data.title,
          taskDescription: data.description,
          actionUrl: 'https://app.linkwatcher.io/marketplace/publisher/settings?tab=account-status',
        }),
      });
    } catch (mailErr) {
      console.error('KYC email notification failed (non-blocking):', mailErr);
    }

    return NextResponse.json({ success: true, task: { ...data, user } });
  } catch (error: any) {
    console.error('Error creating KYC task:', error);
    return NextResponse.json({ success: false, error: 'Failed to create KYC task' }, { status: 500 });
  }
}
