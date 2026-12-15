import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { checkAuth } from '@/lib/auth';
import { sendTrueEmailer, formatKycInitiatedEmail } from '@/lib/email';

// POST /api/kyc-check/update-status
// Body: { taskId, status: 'completed' | 'active', reviewNote? }
// 'completed' approves the KYC; 'active' sends it back to the publisher for
// re-submission. Sending back an APPROVED task withdraws the approval: a note
// is required (the publisher sees it) and the publisher is emailed.
export async function POST(request: NextRequest) {
  try {
    if (!(await checkAuth())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { taskId, status, reviewNote } = await request.json();

    if (!taskId || !['completed', 'active'].includes(status)) {
      return NextResponse.json({ success: false, error: 'Invalid request' }, { status: 400 });
    }

    const { data: current, error: currentErr } = await supabase
      .from('publisher_kyc_tasks')
      .select('_id, status, title, "userId"')
      .eq('_id', taskId)
      .single();
    if (currentErr || !current) {
      return NextResponse.json({ success: false, error: 'KYC task not found' }, { status: 404 });
    }

    const note = String(reviewNote || '').trim().slice(0, 2000);
    const reopening = current.status === 'completed' && status === 'active';
    if (reopening && !note) {
      return NextResponse.json({ success: false, error: 'Write the reason. The publisher sees it and needs it to know what to send.' }, { status: 400 });
    }

    const updateData: any = {
      status,
      reviewNote: note || null,
      completedAt: status === 'completed' ? new Date().toISOString() : null,
    };
    // Sending back for changes keeps the prior documents intact; the publisher
    // adds MORE files per the note (submissions are append-only). We only flip the
    // status back to 'active' and attach the note.

    const { data, error } = await supabase
      .from('publisher_kyc_tasks')
      .update(updateData)
      .eq('_id', taskId)
      .eq('status', current.status) // no change if someone else acted in between
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      return NextResponse.json({ success: false, error: 'This task was just changed by someone else. Refresh and try again.' }, { status: 409 });
    }

    // A withdrawn approval is not something the publisher expects, so tell them by email.
    let emailSent: boolean | null = null;
    if (reopening) {
      emailSent = false;
      try {
        const { data: user } = await supabase
          .from('users')
          .select('email, "fullName"')
          .eq('_id', current.userId)
          .single();
        if (user?.email) {
          const sent: any = await sendTrueEmailer({
            kind: 'account.status',
            to: [{ email: user.email, name: user.fullName || undefined }],
            subject: 'Action required: your Linkwatcher verification needs to be submitted again',
            senderName: 'Linkwatcher Compliance',
            senderEmail: 'compliance@linkwatcher.io',
            replyTo: 'compliance@linkwatcher.io',
            htmlContent: formatKycInitiatedEmail({
              fullName: user.fullName,
              taskTitle: data.title,
              taskDescription: '',
              reviewNote: note,
              reopened: true,
              actionUrl: 'https://app.linkwatcher.io/marketplace/publisher/settings?tab=account-status',
            }),
          });
          emailSent = sent?.success !== false;
        }
      } catch (mailErr) {
        console.error('KYC reopen email failed (non-blocking):', mailErr);
      }
    }

    return NextResponse.json({ success: true, task: data, reopened: reopening, emailSent });
  } catch (error: any) {
    console.error('Error updating KYC task:', error);
    return NextResponse.json({ success: false, error: 'Failed to update KYC task' }, { status: 500 });
  }
}
