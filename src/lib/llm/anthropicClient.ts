import { blocksToAnthropicContent, type AnthropicMessage } from './conversation';
import { addUsage, unfinishedUsage, type SentRequest } from './cost';
import {
  AuthError,
  NetworkError,
  ProviderRateLimitError,
  RefusalError,
  TruncationError,
  CUT_OFF_MESSAGE,
  attachUsage,
  fetchCounted,
} from './errors';
import { claudeEffortFor, getModel, thinkingBudgetFor, thinkingHeadroomFor } from './models';
import { estimateTurnPromptTokens } from './preflight';
import { iterateSse } from './streaming';
import type {
  AgentClient,
  AgentTurnRequest,
  AssistantResponseBlock,
  AssistantTurnResult,
  StopReason,
  ThinkingBlock,
} from './agent';
import type { ToolSpec } from './tools/registry';
import type { ModelId, ReasoningEffort, SendOptions, TokenUsage } from './types';

export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
const PROVIDER = 'anthropic';

export interface AnthropicClientOptions {
  apiKey: string;
  maxTokens?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

export class AnthropicClient implements AgentClient {
  private readonly apiKey: string;
  private readonly maxTokens: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: AnthropicClientOptions) {
    if (!opts.apiKey) throw new AuthError(PROVIDER, 'apiKey is required.');
    this.apiKey = opts.apiKey;
    this.maxTokens = opts.maxTokens ?? 1024;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.fetchImpl = opts.fetchImpl ?? fetch.bind(globalThis);
  }

  async sendTurn(req: AgentTurnRequest, opts?: SendOptions): Promise<AssistantTurnResult> {
    // The API rejects blank text blocks and empty messages; stored chats can hold both.
    const messages: AnthropicMessage[] = req.messages
      .map((m) => ({
        role: m.role,
        content: blocksToAnthropicContent(
          m.blocks.filter((b) => b.type !== 'text' || b.text.trim().length > 0),
        ),
      }))
      .filter((m) => m.content.length > 0);
    const cap = getModel(req.model).maxOutputTokens;
    const initial = req.maxTokens ?? this.maxTokens;
    const effort = req.reasoningEffort ?? 'off';
    const thinking = thinkingParams(req.model, effort);
    const headroom = thinkingHeadroomFor(req.model, effort);
    // max_tokens covers thinking and answer together, and must exceed budget_tokens.
    // Only the answer room grows on a retry.
    let answerRoom = initial;
    let promptTokens = estimateTurnPromptTokens(req);
    let spent: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    try {
      for (;;) {
        const maxTokens = Math.min(answerRoom + headroom, cap);
        const body: Record<string, unknown> = {
          model: req.model,
          max_tokens: maxTokens,
          system: req.system,
          messages,
          stream: true,
          tools: req.tools.map(toAnthropicToolDef),
          tool_choice: { type: 'auto' },
          ...thinking,
        };
        opts?.beforeRequest?.({ promptTokens, maxTokens, spent });
        const sent = { promptTokens, maxTokens, thinkingRoom: headroom };
        const response = await this.fetchWithRetry(body, sent, opts?.signal);
        const result = await this.parseTurnStream(response, sent, opts);
        spent = addUsage(spent, result.usage);
        if (result.stopReason !== 'max_tokens') {
          const contextTokens = result.usage.inputTokens + result.usage.outputTokens;
          return { ...result, usage: spent, contextTokens };
        }
        promptTokens = Math.max(promptTokens, result.usage.inputTokens);
        if (maxTokens >= cap) {
          throw new TruncationError(PROVIDER, cap, result.requestId);
        }
        answerRoom *= 4;
        opts?.onPartialText?.('');
      }
    } catch (err) {
      attachUsage(err, spent);
      throw err;
    }
  }

  private async parseTurnStream(
    response: Response,
    sent: SentRequest,
    opts?: SendOptions,
  ): Promise<AssistantTurnResult> {
    const requestId = requestIdFromHeaders(response) ?? undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason: StopReason | null = null;
    let hasFinalUsage = false;
    interface TextAcc { kind: 'text'; text: string }
    interface ToolAcc { kind: 'tool_use'; id: string; name: string; json: string }
    interface ThinkingAcc {
      kind: 'thinking';
      block: ThinkingBlock;
    }
    const accByIndex = new Map<number, TextAcc | ToolAcc | ThinkingAcc>();
    const orderedIndexes: number[] = [];
    let lastReportedText: string | null = null;

    const usageSoFar = (): TokenUsage => {
      const reported = { inputTokens, outputTokens };
      if (hasFinalUsage) return reported;
      // Thinking is left out here: the room for it is counted in full.
      const received = [...accByIndex.values()].reduce(
        (n, e) => n + (e.kind === 'text' ? e.text.length : e.kind === 'tool_use' ? e.json.length : 0),
        0,
      );
      return unfinishedUsage(sent, reported, received);
    };

    try {
      for await (const ev of iterateSse(response)) {
        if (!ev.data) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        const type = ev.event ?? (parsed.type as string | undefined);
        if (type === 'message_start') {
          const msg = parsed.message as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined;
          if (msg?.usage?.input_tokens != null) inputTokens = msg.usage.input_tokens;
          if (msg?.usage?.output_tokens != null) outputTokens = msg.usage.output_tokens;
        } else if (type === 'content_block_start') {
          const idx = parsed.index as number | undefined;
          const cb = parsed.content_block as
            | { type?: string; id?: string; name?: string; thinking?: string; signature?: string; data?: string }
            | undefined;
          if (idx === undefined || !cb) continue;
          if (cb.type === 'text') {
            accByIndex.set(idx, { kind: 'text', text: '' });
            orderedIndexes.push(idx);
          } else if (cb.type === 'tool_use' && cb.id && cb.name) {
            accByIndex.set(idx, { kind: 'tool_use', id: cb.id, name: cb.name, json: '' });
            orderedIndexes.push(idx);
            opts?.onPhase?.({ kind: 'calling_tool', name: cb.name });
          } else if (cb.type === 'thinking') {
            const block = {
              type: 'thinking' as const,
              thinking: cb.thinking ?? '',
              signature: cb.signature ?? '',
            };
            accByIndex.set(idx, { kind: 'thinking', block });
            orderedIndexes.push(idx);
          } else if (cb.type === 'redacted_thinking' && cb.data) {
            accByIndex.set(idx, {
              kind: 'thinking',
              block: { type: 'redacted_thinking', data: cb.data },
            });
            orderedIndexes.push(idx);
          }
        } else if (type === 'content_block_delta') {
          const idx = parsed.index as number | undefined;
          const delta = parsed.delta as
            | { type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string }
            | undefined;
          if (idx === undefined || !delta) continue;
          const entry = accByIndex.get(idx);
          if (!entry) continue;
          if (delta.type === 'text_delta' && typeof delta.text === 'string' && entry.kind === 'text') {
            entry.text += delta.text;
            if (opts?.onPartialText && entry.text !== lastReportedText) {
              lastReportedText = entry.text;
              opts.onPartialText(entry.text);
            }
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && entry.kind === 'tool_use') {
            entry.json += delta.partial_json;
          } else if (entry.kind === 'thinking' && entry.block.type === 'thinking') {
            if (delta.type === 'thinking_delta') entry.block.thinking += delta.thinking ?? '';
            else if (delta.type === 'signature_delta') entry.block.signature += delta.signature ?? '';
          }
        } else if (type === 'message_delta') {
          const usage = parsed.usage as { output_tokens?: number } | undefined;
          if (usage?.output_tokens != null) {
            outputTokens = usage.output_tokens;
            hasFinalUsage = true;
          }
          const delta = parsed.delta as
            | { stop_reason?: string; stop_details?: { explanation?: string | null } | null }
            | undefined;
          if (delta?.stop_reason === 'refusal') {
            throw new RefusalError(PROVIDER, delta.stop_details?.explanation ?? undefined, requestId);
          }
          // The context window is full, so a retry with more max_tokens cannot help.
          if (delta?.stop_reason === 'model_context_window_exceeded') {
            throw new NetworkError(
              PROVIDER,
              'the conversation filled the model context window. Start a new conversation.',
              requestId,
            );
          }
          if (delta?.stop_reason) stopReason = toStopReason(delta.stop_reason);
        } else if (type === 'error') {
          // Sent after a 200 when the API fails mid-answer; what arrived so far is incomplete.
          const error = parsed.error as { message?: string } | undefined;
          throw new NetworkError(PROVIDER, error?.message ?? 'The response was cut off.', requestId);
        }
      }
      if (!stopReason) throw new NetworkError(PROVIDER, CUT_OFF_MESSAGE, requestId);
    } catch (err) {
      attachUsage(err, usageSoFar());
      throw err;
    }

    const blocks: AssistantResponseBlock[] = [];
    for (const idx of orderedIndexes) {
      const e = accByIndex.get(idx);
      if (!e) continue;
      if (e.kind === 'text') {
        if (e.text.length > 0) blocks.push({ type: 'text', text: e.text });
      } else if (e.kind === 'thinking') {
        blocks.push(e.block);
      } else {
        let input: unknown = {};
        if (e.json.trim().length > 0) {
          try {
            input = JSON.parse(e.json);
          } catch {
            input = {};
          }
        }
        blocks.push({ type: 'tool_use', id: e.id, name: e.name, input });
      }
    }
    return {
      blocks,
      usage: usageSoFar(),
      stopReason,
      requestId,
    };
  }

  private async fetchWithRetry(
    body: unknown,
    sent: SentRequest,
    signal?: AbortSignal,
  ): Promise<Response> {
    let attempt = 0;
    let lastErr: unknown;
    while (attempt <= this.maxRetries) {
      try {
        const send = () =>
          this.fetchImpl(ANTHROPIC_ENDPOINT, {
            method: 'POST',
            headers: {
              'x-api-key': this.apiKey,
              'anthropic-version': ANTHROPIC_VERSION,
              'anthropic-dangerous-direct-browser-access': 'true',
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
            signal,
          });
        const res = await fetchCounted(send, sent, signal);
        if (res.ok) return res;
        await handleErrorResponse(res);
      } catch (err) {
        lastErr = err;
        if (isAbortError(err)) throw err;
        if (err instanceof AuthError || err instanceof ProviderRateLimitError) throw err;
        if (!(err instanceof NetworkError) || err.rejected) throw err;
        if (attempt >= this.maxRetries) break;
        const delay = this.baseDelayMs * 2 ** attempt;
        await sleep(delay);
      }
      attempt++;
    }
    throw lastErr instanceof Error ? lastErr : new NetworkError(PROVIDER);
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function thinkingParams(model: ModelId, reasoningEffort: ReasoningEffort): Record<string, unknown> {
  const kind = getModel(model).claudeThinking;
  const budget = thinkingBudgetFor(reasoningEffort);
  const effort = claudeEffortFor(reasoningEffort);
  if (!kind || budget === null || effort === null) return {};
  return kind === 'budget'
    ? { thinking: { type: 'enabled', budget_tokens: budget } }
    : { thinking: { type: 'adaptive' }, output_config: { effort } };
}

function toAnthropicToolDef(spec: ToolSpec): { name: string; description: string; input_schema: unknown } {
  return { name: spec.name, description: spec.description, input_schema: spec.inputSchema };
}

function toStopReason(raw: string): StopReason {
  if (raw === 'tool_use') return 'tool_use';
  if (raw === 'max_tokens') return 'max_tokens';
  return 'end_turn';
}

function requestIdFromHeaders(res: Response): string | undefined {
  return res.headers.get('request-id') ?? res.headers.get('x-request-id') ?? undefined;
}

async function handleErrorResponse(res: Response): Promise<never> {
  const requestId = requestIdFromHeaders(res);
  let bodyText = '';
  try {
    bodyText = await res.text();
  } catch {
    // ignore
  }
  if (res.status === 401 || res.status === 403) {
    throw new AuthError(PROVIDER, extractMessage(bodyText) ?? 'Unauthorized.', requestId);
  }
  if (res.status === 429) {
    const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
    throw new ProviderRateLimitError(PROVIDER, retryAfter, requestId);
  }
  if (res.status >= 500 && res.status < 600) {
    throw new NetworkError(PROVIDER, `HTTP ${res.status}: ${bodyText.slice(0, 200)}`, requestId);
  }
  if (res.status === 400) {
    const msg = extractMessage(bodyText) ?? `HTTP 400: ${bodyText.slice(0, 200)}`;
    throw new NetworkError(PROVIDER, msg, requestId, true);
  }
  const rejected = res.status !== 408 && res.status !== 409;
  throw new NetworkError(
    PROVIDER,
    `HTTP ${res.status}: ${bodyText.slice(0, 200)}`,
    requestId,
    rejected,
  );
}

function extractMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return parsed.error?.message ?? null;
  } catch {
    return null;
  }
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 1000;
  const s = Number(header);
  if (Number.isFinite(s) && s >= 0) return Math.floor(s * 1000);
  return 1000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0) resolve();
    else setTimeout(resolve, ms);
  });
}
