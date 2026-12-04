import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireSuperAdmin } from '@/lib/auth';

// Marketplace Conversations review (buyer <-> publisher messaging).
// Every message is checked BEFORE it is delivered. Flags come from three places:
//   * the contact-detail filter: the message was blocked and never delivered;
//   * Pluto: a blocked attempt, a message the sender chose to send anyway after
//     Pluto's warning (reason starts with SENT ANYWAY), or a delivered message
//     flagged for solicitation or abuse;
//   * user reports.

const PAGE_SIZE = 25;
const FLAG_STATUSES = ['open', 'dismissed', 'actioned'];

type Person = { _id: string; fullName: string | null; email: string | null; isSuspended: boolean | null };

async function peopleById(ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map<string, Person>();
  const { data } = await supabase.from('users').select('_id, fullName, email, isSuspended').in('_id', unique);
  return new Map((data || []).map((u: Person) => [u._id, u]));
}

const head = (table: string) => supabase.from(table).select('_id', { count: 'exact', head: true });

export async function GET(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const { searchParams } = new URL(request.url);

    // Full thread for the review drawer.
    const conversationId = searchParams.get('conversationId');
    if (conversationId) {
      const [{ data: conversation }, { data: messages }, { data: flags }] = await Promise.all([
        supabase.from('marketplace_conversations').select('*').eq('_id', conversationId).maybeSingle(),
        supabase
          .from('marketplace_conversation_messages')
          .select('_id, senderId, senderRole, body, domainName, createdAt, deliveredAt, readAt, screenStatus, screenReason, editedAt, originalBody')
          .eq('conversationId', conversationId)
          .order('createdAt', { ascending: true })
          .limit(1000),
        supabase
          .from('marketplace_conversation_flags')
          .select('*')
          .eq('conversationId', conversationId)
          .order('createdAt', { ascending: false })
          .limit(200),
      ]);
      if (!conversation) return NextResponse.json({ success: false, error: 'Conversation not found' }, { status: 404 });
      const people = await peopleById([conversation.buyerId, conversation.publisherId]);
      return NextResponse.json({
        success: true,
        conversation,
        buyer: people.get(conversation.buyerId) || null,
        publisher: people.get(conversation.publisherId) || null,
        messages: messages || [],
        flags: flags || [],
      });
    }

    const status = searchParams.get('status') || 'open';
    const source = searchParams.get('source') || 'all';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);

    let query = supabase
      .from('marketplace_conversation_flags')
      .select('*', { count: 'exact' })
      .order('createdAt', { ascending: false })
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
    if (FLAG_STATUSES.includes(status)) query = query.eq('status', status);
    if (['pluto', 'filter', 'report'].includes(source)) query = query.eq('source', source);

    const [flagsRes, openRes, reviewedRes, conversationsRes, messagesRes] = await Promise.all([
      query,
      head('marketplace_conversation_flags').eq('status', 'open'),
      head('marketplace_conversation_flags').neq('status', 'open'),
      head('marketplace_conversations'),
      head('marketplace_conversation_messages'),
    ]);
    if (flagsRes.error) throw flagsRes.error;

    const flags = flagsRes.data || [];
    const people = await peopleById(flags.flatMap((f: any) => [f.userId, f.counterpartId]));

    return NextResponse.json({
      success: true,
      flags: flags.map((f: any) => ({
        ...f,
        user: people.get(f.userId) || null,
        counterpart: people.get(f.counterpartId) || null,
      })),
      total: flagsRes.count || 0,
      page,
      pageSize: PAGE_SIZE,
      stats: {
        open: openRes.count || 0,
        reviewed: reviewedRes.count || 0,
        conversations: conversationsRes.count || 0,
        messages: messagesRes.count || 0,
      },
    });
  } catch (error: any) {
    console.error('Conversations admin GET error:', error?.message || error);
    return NextResponse.json({ success: false, error: 'Failed to load conversations' }, { status: 500 });
  }
}

async function recountOpenFlags(conversationId: string | null) {
  if (!conversationId) return;
  const { count } = await head('marketplace_conversation_flags').eq('conversationId', conversationId).eq('status', 'open');
  await supabase.from('marketplace_conversations').update({ openFlagCount: count || 0 }).eq('_id', conversationId);
}

// PATCH { flagId, status: 'dismissed' | 'actioned' | 'open', adminNote?, allInConversation? }
// PATCH { conversationId, action: 'close' | 'reopen' }
// PATCH { conversationId, action: 'message', message, lock? }
export async function PATCH(request: NextRequest) {
  const admin = await requireSuperAdmin();
  if (!admin.ok) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json().catch(() => ({}));

    // A moderator message, shown to both sides inside the chat. Optional lock.
    if (body?.action === 'message') {
      const text = typeof body.message === 'string' ? body.message.trim() : '';
      if (typeof body.conversationId !== 'string' || !text) {
        return NextResponse.json({ success: false, error: 'Write a message first.' }, { status: 400 });
      }
      if (text.length > 2000) {
        return NextResponse.json({ success: false, error: 'Messages can be up to 2000 characters.' }, { status: 400 });
      }
      const { data: result, error } = await supabase.rpc('conversation_admin_post', {
        p_conversation_id: body.conversationId,
        p_body: text,
        p_admin: admin.email,
        p_lock: body.lock === true,
      });
      if (error) throw error;
      if (!result?.ok) {
        return NextResponse.json({ success: false, error: 'The message could not be sent.' }, { status: 400 });
      }
      const title = body.lock === true ? 'Conversation locked by Linkwatcher' : 'Message from the Linkwatcher team';
      const note = 'The Linkwatcher moderation team wrote in one of your conversations. Open it to read the message.';
      const { error: notifyError } = await supabase.from('marketplace_notifications').insert([
        { userId: result.buyerId, type: 'conversation_message', title, message: note, read: false,
          data: { actionUrl: `/marketplace/conversations?c=${body.conversationId}`, conversationId: body.conversationId } },
        { userId: result.publisherId, type: 'conversation_message', title, message: note, read: false,
          data: { actionUrl: `/marketplace/publisher/conversations?c=${body.conversationId}`, conversationId: body.conversationId } },
      ]);
      if (notifyError) console.error('Conversation moderator notification failed:', notifyError.message);
      return NextResponse.json({ success: true });
    }

    if (body?.action === 'close' || body?.action === 'reopen') {
      if (typeof body.conversationId !== 'string') {
        return NextResponse.json({ success: false, error: 'conversationId is required' }, { status: 400 });
      }
      const closing = body.action === 'close';
      const { error } = await supabase
        .from('marketplace_conversations')
        .update({
          closedAt: closing ? new Date().toISOString() : null,
          closedBy: closing ? admin.email : null,
          updatedAt: new Date().toISOString(),
        })
        .eq('_id', body.conversationId);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (typeof body?.flagId !== 'string' || !FLAG_STATUSES.includes(body?.status)) {
      return NextResponse.json({ success: false, error: 'flagId and a valid status are required' }, { status: 400 });
    }

    const { data: flag } = await supabase
      .from('marketplace_conversation_flags')
      .select('_id, conversationId')
      .eq('_id', body.flagId)
      .maybeSingle();
    if (!flag) return NextResponse.json({ success: false, error: 'Flag not found' }, { status: 404 });

    const reviewed = body.status !== 'open';
    const update = {
      status: body.status,
      reviewedBy: reviewed ? admin.email : null,
      reviewedAt: reviewed ? new Date().toISOString() : null,
      adminNote: typeof body.adminNote === 'string' ? body.adminNote.trim().slice(0, 1000) || null : null,
    };

    let write = supabase.from('marketplace_conversation_flags').update(update);
    // "Resolve all" settles every open flag of the same conversation at once.
    write = body.allInConversation && flag.conversationId
      ? write.eq('conversationId', flag.conversationId).eq('status', 'open')
      : write.eq('_id', flag._id);
    const { error } = await write;
    if (error) throw error;

    await recountOpenFlags(flag.conversationId);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Conversations admin PATCH error:', error?.message || error);
    return NextResponse.json({ success: false, error: 'Failed to update' }, { status: 500 });
  }
}
