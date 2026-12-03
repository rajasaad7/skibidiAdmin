// One switchable LLM call for the admin (domain categorization).
//
//   AI_PROVIDER        - "groq" (default) or "claude". The only switch: set it back to
//                        "groq" and every caller runs on Groq again.
//   ANTHROPIC_API_KEY  - Claude Console API key (required for "claude").
//   CLAUDE_MODEL       - Claude model id (default: claude-sonnet-5-5).
//   CLAUDE_EFFORT      - low | medium | high (default: medium).
//   GROQ_API_KEY       - Groq key. Keep it set while on Claude: a failed Claude call
//                        (credit used up, key revoked, refusal) is retried on Groq.

import Groq from 'groq-sdk';
import Anthropic from '@anthropic-ai/sdk';

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || '' });

const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 60_000 })
  : null;

const requestedProvider = String(process.env.AI_PROVIDER || 'groq').trim().toLowerCase().split(/[\s#]/)[0];
if (requestedProvider === 'claude' && !anthropic) {
  console.warn('[ai] AI_PROVIDER=claude but ANTHROPIC_API_KEY is not set: using Groq.');
}

export const AI_PROVIDER: 'claude' | 'groq' = requestedProvider === 'claude' && anthropic ? 'claude' : 'groq';
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const CLAUDE_EFFORT = ['low', 'medium', 'high'].includes(process.env.CLAUDE_EFFORT || '')
  ? (process.env.CLAUDE_EFFORT as 'low' | 'medium' | 'high')
  : 'medium';

interface GroqOptions {
  model: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
  temperature?: number;
  maxCompletionTokens: number;
}

async function completeWithGroq(prompt: string, options: GroqOptions): Promise<string> {
  const completion = await groq.chat.completions.create({
    messages: [{ role: 'user', content: prompt }],
    model: options.model,
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    max_completion_tokens: options.maxCompletionTokens,
  });
  return completion.choices[0]?.message?.content || '';
}

async function completeWithClaude(prompt: string, maxTokens: number): Promise<string> {
  // Sonnet 5.5 has no "thinking off": `between_tools` is its lowest setting. Other
  // Claude models think adaptively, so they get headroom on top of the answer budget.
  const thinkingOff = CLAUDE_MODEL.startsWith('claude-sonnet-5-5');
  const request = {
    model: CLAUDE_MODEL,
    max_tokens: thinkingOff ? maxTokens : maxTokens + 2000,
    output_config: { effort: CLAUDE_EFFORT },
    ...(thinkingOff ? { thinking: { type: 'between_tools' } } : {}),
    messages: [{ role: 'user', content: prompt }],
  };
  // `between_tools` is newer than this SDK's request types.
  const message = await anthropic!.messages.create(request as unknown as Anthropic.MessageCreateParamsNonStreaming);
  if (message.stop_reason === 'refusal') throw new Error('Claude declined the request');
  return message.content.map(block => (block.type === 'text' ? block.text : '')).join('');
}

/**
 * One prompt in, text out, on the configured provider. `groq` holds the settings the
 * call site uses on Groq (and for the Groq retry when a Claude call fails).
 */
export async function completeText(prompt: string, groqOptions: GroqOptions): Promise<string> {
  if (AI_PROVIDER !== 'claude') return completeWithGroq(prompt, groqOptions);
  try {
    return await completeWithClaude(prompt, groqOptions.maxCompletionTokens);
  } catch (error) {
    if (!process.env.GROQ_API_KEY) throw error;
    console.error(`[ai] Claude call failed (${error instanceof Error ? error.message : error}); retrying on Groq.`);
    return completeWithGroq(prompt, groqOptions);
  }
}
