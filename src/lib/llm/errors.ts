import { addUsage, unfinishedUsage, type SentRequest } from './cost';
import type { TokenUsage } from './types';

export class AuthError extends Error {
  readonly requestId?: string;
  constructor(provider: string, message = 'Invalid or missing API key.', requestId?: string) {
    super(`${provider}: ${message}`);
    this.name = 'AuthError';
    this.requestId = requestId;
  }
}

export const CUT_OFF_MESSAGE = 'The answer was cut off before it finished. Send it again.';

export class NetworkError extends Error {
  readonly requestId?: string;
  // The API answered that the request itself is wrong, so sending it again cannot help.
  readonly rejected: boolean;
  constructor(
    provider: string,
    message = 'Network or upstream error.',
    requestId?: string,
    rejected = false,
  ) {
    super(`${provider}: ${message}`);
    this.name = 'NetworkError';
    this.requestId = requestId;
    this.rejected = rejected;
  }
}

// Mixed-content / DNS / connection-refused / browser-PNA-block surfaced as "Failed to
// fetch" — we cannot tell the failure modes apart from the browser, so collapse them
// into a named subtype that the UI can map to the README's Run-with-Ollama section.
export class LocalEndpointUnreachableError extends NetworkError {
  readonly baseUrl: string;
  constructor(baseUrl: string, message = 'Browser blocked the connection (mixed content or PNA).') {
    super('local', `${message} URL: ${baseUrl}`);
    this.name = 'LocalEndpointUnreachableError';
    this.baseUrl = baseUrl;
  }
}

export class ProviderRateLimitError extends Error {
  readonly retryAfterMs: number;
  readonly requestId?: string;
  constructor(provider: string, retryAfterMs: number, requestId?: string) {
    super(`${provider}: rate-limited; retry after ${retryAfterMs}ms.`);
    this.name = 'ProviderRateLimitError';
    this.retryAfterMs = retryAfterMs;
    this.requestId = requestId;
  }
}

export class TruncationError extends Error {
  readonly requestId?: string;
  readonly maxTokens: number;
  constructor(provider: string, maxTokens: number, requestId?: string) {
    super(
      `${provider}: response hit model cap (${maxTokens} tokens). Split the request into fewer receipts per message.`,
    );
    this.name = 'TruncationError';
    this.maxTokens = maxTokens;
    this.requestId = requestId;
  }
}

export class RefusalError extends Error {
  readonly requestId?: string;
  constructor(provider: string, explanation?: string, requestId?: string) {
    super(
      `${provider}: the model declined this request.${explanation ? ` ${explanation}` : ''} Rephrase it, try another model or start a new conversation.`,
    );
    this.name = 'RefusalError';
    this.requestId = requestId;
  }
}

export class SpendCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendCapError';
  }
}

export class VaultLockedError extends Error {
  constructor(message = 'API-key vault is locked. Unlock it in Settings → Security to send.') {
    super(message);
    this.name = 'VaultLockedError';
  }
}

export function isInfraError(err: unknown): err is AuthError | NetworkError | ProviderRateLimitError {
  return err instanceof AuthError || err instanceof NetworkError || err instanceof ProviderRateLimitError;
}

// Tokens a turn had already used when it threw. Kept beside the error because an abort
// is a DOMException, not one of our classes.
const usageByError = new WeakMap<object, TokenUsage>();

export function usageOf(err: unknown): TokenUsage {
  const none = { inputTokens: 0, outputTokens: 0 };
  return typeof err === 'object' && err !== null ? (usageByError.get(err) ?? none) : none;
}

// Runs one fetch and counts it when it fails before an answer. A cancel counts in full: the
// provider may already be thinking. A failed connection (blocked, DNS, dropped) counts only the
// prompt, or a few blocked requests would use up the spend cap. Offline or already cancelled: nothing.
export async function fetchCounted(
  send: () => Promise<Response>,
  sent: SentRequest,
  signal?: AbortSignal,
): Promise<Response> {
  const canLeave = !signal?.aborted && navigator.onLine !== false;
  try {
    return await send();
  } catch (err) {
    if (canLeave) {
      const cancelled = signal?.aborted || (err instanceof Error && err.name === 'AbortError');
      attachUsage(err, unfinishedUsage(cancelled ? sent : { ...sent, thinkingRoom: 0 }));
    }
    throw err;
  }
}

export function attachUsage(err: unknown, usage: TokenUsage): void {
  if (typeof err !== 'object' || err === null) return;
  usageByError.set(err, addUsage(usageOf(err), usage));
}
