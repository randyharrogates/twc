import type { Model } from './models';
import type { TokenUsage } from './types';

export function usageToMicroUsd(usage: TokenUsage, model: Model): number {
  const input = Math.round((usage.inputTokens * model.priceInputMicrosPerMillion) / 1_000_000);
  const output = Math.round((usage.outputTokens * model.priceOutputMicrosPerMillion) / 1_000_000);
  return input + output;
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(a.estimated || b.estimated ? { estimated: true as const } : {}),
  };
}

export interface SentRequest {
  promptTokens: number;
  maxTokens: number;
  // The part of maxTokens kept for thinking or reasoning; 0 when it is off.
  thinkingRoom: number;
}

// For a request that ended without its final usage. It is still billed, and thinking may
// never have been shown, so all the room for it counts as used.
export function unfinishedUsage(
  sent: SentRequest,
  reported: TokenUsage = { inputTokens: 0, outputTokens: 0 },
  receivedChars = 0,
): TokenUsage {
  const written = Math.min(Math.ceil(receivedChars / 4) + sent.thinkingRoom, sent.maxTokens);
  return {
    inputTokens: reported.inputTokens || sent.promptTokens,
    outputTokens: Math.max(reported.outputTokens, written),
    estimated: true,
  };
}

export function microUsdToUsd(micros: number): number {
  return micros / 1_000_000;
}

export function dayKey(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function monthKey(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
