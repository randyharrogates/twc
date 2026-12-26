import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicClient, ANTHROPIC_ENDPOINT, ANTHROPIC_VERSION } from '../../lib/llm/anthropicClient';
import {
  AuthError,
  NetworkError,
  ProviderRateLimitError,
  RefusalError,
  TruncationError,
  usageOf,
} from '../../lib/llm/errors';
import { runTurn, type AgentTurnRequest } from '../../lib/llm/agent';
import { estimateTurnPromptTokens } from '../../lib/llm/preflight';

function sseResponse(events: string[], extraHeaders: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...extraHeaders },
  });
}

function sseLine(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function turnStream(opts: {
  textParts?: string[];
  toolUses?: Array<{ id: string; name: string; inputJson: string }>;
  stopReason: string;
  usage?: { input_tokens: number; output_tokens: number };
}): Response {
  const usage = opts.usage ?? { input_tokens: 60, output_tokens: 25 };
  const events: string[] = [];
  events.push(
    sseLine('message_start', {
      message: { id: 'msg_t', usage: { input_tokens: usage.input_tokens, output_tokens: 0 } },
    }),
  );
  let index = 0;
  if (opts.textParts) {
    events.push(sseLine('content_block_start', { index, content_block: { type: 'text', text: '' } }));
    for (const p of opts.textParts) {
      events.push(sseLine('content_block_delta', { index, delta: { type: 'text_delta', text: p } }));
    }
    events.push(sseLine('content_block_stop', { index }));
    index++;
  }
  for (const tu of opts.toolUses ?? []) {
    events.push(
      sseLine('content_block_start', {
        index,
        content_block: { type: 'tool_use', id: tu.id, name: tu.name, input: {} },
      }),
    );
    events.push(
      sseLine('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: tu.inputJson },
      }),
    );
    events.push(sseLine('content_block_stop', { index }));
    index++;
  }
  events.push(
    sseLine('message_delta', {
      delta: { stop_reason: opts.stopReason },
      usage: { output_tokens: usage.output_tokens },
    }),
  );
  events.push(sseLine('message_stop', {}));
  return sseResponse(events);
}

function turnReq(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    system: 'sys',
    messages: [{ role: 'user', blocks: [{ type: 'text', text: 'hi' }] }],
    tools: [],
    model: 'claude-haiku-4-5',
    ...overrides,
  };
}

interface SentBody {
  max_tokens: number;
  thinking?: { type: string; budget_tokens?: number };
  messages: Array<{ role: string; content: unknown[] }>;
}

function sentBodies(fetchImpl: { mock: { calls: unknown[][] } }): SentBody[] {
  return fetchImpl.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string) as SentBody);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AnthropicClient — sendTurn (agentic)', () => {
  it('returns text and tool_use blocks with stopReason=tool_use', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({
        textParts: ['Looking up members…'],
        toolUses: [{ id: 'tu1', name: 'resolve_name', inputJson: '{"query":"Marcus"}' }],
        stopReason: 'tool_use',
      }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const res = await client.sendTurn(
      turnReq({
        messages: [{ role: 'user', blocks: [{ type: 'text', text: 'find marcus' }] }],
        tools: [
          { name: 'resolve_name', description: 'x', inputSchema: { type: 'object', additionalProperties: false }, mutating: false },
        ],
      }),
    );
    expect(res.stopReason).toBe('tool_use');
    expect(res.blocks).toHaveLength(2);
    expect(res.blocks[0]).toMatchObject({ type: 'text', text: 'Looking up members…' });
    expect(res.blocks[1]).toMatchObject({ type: 'tool_use', id: 'tu1', name: 'resolve_name' });
    expect((res.blocks[1] as { input: unknown }).input).toEqual({ query: 'Marcus' });
  });

  it('reports end_turn stopReason when the assistant stops with only text', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['all done'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const res = await client.sendTurn(turnReq());
    expect(res.stopReason).toBe('end_turn');
    expect(res.blocks[0]).toMatchObject({ type: 'text', text: 'all done' });
  });

  it('sends tool_choice as an object and forwards the tool list in the request body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['ok'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    await client.sendTurn(
      turnReq({
        tools: [
          { name: 'resolve_name', description: 'r', inputSchema: { type: 'object', additionalProperties: false }, mutating: false },
          { name: 'add_member', description: 'a', inputSchema: { type: 'object', additionalProperties: false }, mutating: true },
        ],
      }),
    );
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string) as {
      tool_choice: unknown;
      tools: Array<{ name: string }>;
    };
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.tools.map((t) => t.name)).toEqual(['resolve_name', 'add_member']);
  });

  it('encodes images as {type:image, source:{type:base64, media_type, data}}', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['ok'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    await client.sendTurn(
      turnReq({
        messages: [
          {
            role: 'user',
            blocks: [
              { type: 'text', text: 'parse this' },
              { type: 'image', mediaType: 'image/jpeg', base64: 'ZZZ' },
            ],
          },
        ],
      }),
    );
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string) as {
      messages: Array<{ content: Array<Record<string, unknown>> }>;
    };
    const userMessage = body.messages[body.messages.length - 1];
    const imgBlock = userMessage.content.find((b) => b.type === 'image');
    expect(imgBlock).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: 'ZZZ' },
    });
  });

  it('requests a stream and reports partial assistantText via onPartialText', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['Hello ', 'there'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const partials: string[] = [];
    await client.sendTurn(turnReq(), { onPartialText: (t) => partials.push(t) });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string) as { stream: boolean };
    expect(body.stream).toBe(true);
    expect(partials.length).toBeGreaterThan(0);
    expect(partials[partials.length - 1]).toBe('Hello there');
  });

  it('sendTurn quadruples max_tokens on stop_reason:max_tokens and succeeds when the retry fits', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        turnStream({ textParts: ['partial…'], stopReason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 1024 } }),
      )
      .mockResolvedValueOnce(
        turnStream({ textParts: ['recovered'], stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 20 } }),
      );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const res = await client.sendTurn(turnReq());
    expect(res.stopReason).toBe('end_turn');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const caps = fetchImpl.mock.calls.map(
      (c) => (JSON.parse(c[1].body as string) as { max_tokens: number }).max_tokens,
    );
    expect(caps).toEqual([1024, 4096]);
  });

  it('sendTurn throws TruncationError at the model cap after exhausting retries', async () => {
    const fetchImpl = vi.fn().mockImplementation(() =>
      Promise.resolve(
        turnStream({ textParts: ['partial'], stopReason: 'max_tokens', usage: { input_tokens: 5, output_tokens: 1024 } }),
      ),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    await expect(client.sendTurn(turnReq())).rejects.toBeInstanceOf(TruncationError);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const caps = fetchImpl.mock.calls.map(
      (c) => (JSON.parse(c[1].body as string) as { max_tokens: number }).max_tokens,
    );
    expect(caps).toEqual([1024, 4096, 16_384, 64_000]);
  });
});

describe('AnthropicClient — extended thinking', () => {
  async function bodyFor(overrides: Partial<AgentTurnRequest>): Promise<Record<string, unknown>> {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['ok'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    await client.sendTurn(turnReq(overrides));
    return JSON.parse(fetchImpl.mock.calls[0][1].body as string) as Record<string, unknown>;
  }

  it.each([
    ['minimal', 1024],
    ['low', 4096],
    ['medium', 16_000],
    ['high', 32_000],
  ] as const)(
    'Haiku 4.5 at %s sends a thinking budget below max_tokens and no effort',
    async (reasoningEffort, budget) => {
      const body = await bodyFor({ model: 'claude-haiku-4-5', reasoningEffort });
      expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: budget });
      expect(body.max_tokens).toBe(budget + 1024);
      expect(body).not.toHaveProperty('output_config');
    },
  );

  it.each(
    (['claude-sonnet-4-6', 'claude-opus-4-7'] as const).flatMap((model) => [
      [model, 'minimal', 'low'] as const,
      [model, 'low', 'low'] as const,
      [model, 'medium', 'medium'] as const,
      [model, 'high', 'high'] as const,
    ]),
  )(
    '%s at %s sends adaptive thinking with effort %s and no budget',
    async (model, reasoningEffort, effort) => {
      const body = await bodyFor({ model, reasoningEffort });
      expect(body.thinking).toEqual({ type: 'adaptive' });
      expect(body.output_config).toEqual({ effort });
    },
  );

  it.each(['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-7'] as const)(
    '%s sends only the documented fields when thinking is off',
    async (model) => {
      const body = await bodyFor({ model, reasoningEffort: 'off' });
      expect(Object.keys(body).sort()).toEqual([
        'max_tokens',
        'messages',
        'model',
        'stream',
        'system',
        'tool_choice',
        'tools',
      ]);
      expect(body.tool_choice).toEqual({ type: 'auto' });
    },
  );

  it('grows only the answer room on a retry and stops at the model cap', async () => {
    const fetchImpl = vi.fn(async () => turnStream({ textParts: ['x'], stopReason: 'max_tokens' }));
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch });
    await expect(
      client.sendTurn(turnReq({ model: 'claude-haiku-4-5', reasoningEffort: 'high' })),
    ).rejects.toBeInstanceOf(TruncationError);
    const sent = sentBodies(fetchImpl);
    expect(sent.map((b) => b.max_tokens)).toEqual([33_024, 36_096, 48_384, 64_000]);
    expect(sent.every((b) => b.thinking?.budget_tokens === 32_000)).toBe(true);
  });

  it('sends thinking and redacted_thinking blocks back unchanged in the tool loop', async () => {
    const first = sseResponse([
      sseLine('content_block_start', {
        index: 0,
        content_block: { type: 'thinking', thinking: '', signature: '' },
      }),
      sseLine('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Look ' } }),
      sseLine('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'it up.' } }),
      sseLine('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig==' } }),
      sseLine('content_block_start', {
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'enc==' },
      }),
      sseLine('content_block_start', {
        index: 2,
        content_block: { type: 'tool_use', id: 'tu1', name: 'lookup', input: {} },
      }),
      sseLine('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } }),
    ]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(turnStream({ textParts: ['done'], stopReason: 'end_turn' }));
    const res = await runTurn({
      client: new AnthropicClient({ apiKey: 'k', fetchImpl }),
      system: 'sys',
      history: [],
      userBlocks: [{ type: 'text', text: 'hi' }],
      tools: [{ name: 'lookup', description: 'x', inputSchema: { type: 'object' }, mutating: false }],
      executor: { execute: async () => ({ ok: true, content: '{}' }) },
      prompter: { decide: async () => 'allow' },
      model: 'claude-opus-4-7',
      reasoningEffort: 'low',
    });
    expect(res.finalText).toBe('done');
    expect(sentBodies(fetchImpl)[1].messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Look it up.', signature: 'sig==' },
        { type: 'redacted_thinking', data: 'enc==' },
        { type: 'tool_use', id: 'tu1', name: 'lookup', input: {} },
      ],
    });
  });

  it('leaves out blank text and empty messages, which the API rejects', async () => {
    const body = await bodyFor({
      messages: [
        { role: 'user', blocks: [{ type: 'text', text: 'one' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: '' }] },
        { role: 'assistant', blocks: [] },
        { role: 'user', blocks: [{ type: 'text', text: 'two' }] },
      ],
    });
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'one' }] },
      { role: 'user', content: [{ type: 'text', text: 'two' }] },
    ]);
  });

  it('reports a refusal instead of returning the partial answer or its tool call', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      sseResponse([
        sseLine('content_block_start', {
          index: 0,
          content_block: { type: 'tool_use', id: 'tu1', name: 'lookup', input: {} },
        }),
        sseLine('message_delta', {
          delta: {
            stop_reason: 'refusal',
            stop_details: { type: 'refusal', category: null, explanation: 'Not allowed here.' },
          },
          usage: { output_tokens: 3 },
        }),
      ]),
    );
    const sent = new AnthropicClient({ apiKey: 'k', fetchImpl }).sendTurn(turnReq());
    await expect(sent).rejects.toBeInstanceOf(RefusalError);
    await expect(sent).rejects.toThrow(/declined this request\. Not allowed here\./);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports a full context window without retrying', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['half'], stopReason: 'model_context_window_exceeded' }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl });
    await expect(client.sendTurn(turnReq())).rejects.toThrow(/context window/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports an error event that arrives in the middle of the stream', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      sseResponse([
        sseLine('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        sseLine('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'half' } }),
        sseLine('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
      ]),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl });
    await expect(client.sendTurn(turnReq())).rejects.toThrow(/Overloaded/);
  });

  it('fires onPhase:calling_tool when a content_block_start tool_use event arrives', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({
        toolUses: [{ id: 'tu1', name: 'resolve_name', inputJson: '{"query":"Marcus"}' }],
        stopReason: 'tool_use',
      }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const phases: Array<{ kind: string; name?: string }> = [];
    await client.sendTurn(turnReq(), {
      onPhase: (p) => phases.push(p as { kind: string; name?: string }),
    });
    const toolPhases = phases.filter((p) => p.kind === 'calling_tool');
    expect(toolPhases).toHaveLength(1);
    expect(toolPhases[0].name).toBe('resolve_name');
  });
});

describe('AnthropicClient — error taxonomy', () => {
  it('throws AuthError on HTTP 401', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }));
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    await expect(client.sendTurn(turnReq())).rejects.toBeInstanceOf(AuthError);
  });

  it('throws ProviderRateLimitError on HTTP 429 with retryAfter from header', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('', { status: 429, headers: { 'retry-after': '7' } }));
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    try {
      await client.sendTurn(turnReq());
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderRateLimitError);
      if (err instanceof ProviderRateLimitError) expect(err.retryAfterMs).toBe(7000);
    }
  });

  it('retries on 500 and eventually throws NetworkError after maxRetries', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('upstream down', { status: 500 }));
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 2, baseDelayMs: 0 });
    await expect(client.sendTurn(turnReq())).rejects.toBeInstanceOf(NetworkError);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('throws NetworkError on HTTP 400 with the body error message', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'bad request shape' } }), { status: 400 }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    try {
      await client.sendTurn(turnReq());
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(NetworkError);
      if (err instanceof NetworkError) expect(err.message).toMatch(/bad request shape/);
    }
  });
});

describe('AnthropicClient — headers and key handling', () => {
  it('sends x-api-key, anthropic-version, and anthropic-dangerous-direct-browser-access headers', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['ok'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'sk-ant-test', fetchImpl, maxRetries: 0 });
    await client.sendTurn(turnReq());
    const call = fetchImpl.mock.calls[0];
    expect(call[0]).toBe(ANTHROPIC_ENDPOINT);
    const headers = call[1].headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(headers['anthropic-version']).toBe(ANTHROPIC_VERSION);
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  });

  it('throws at construction time when apiKey is empty', () => {
    expect(() => new AnthropicClient({ apiKey: '' })).toThrow(AuthError);
  });

  it('never includes the API key in the request body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      turnStream({ textParts: ['ok'], stopReason: 'end_turn' }),
    );
    const client = new AnthropicClient({ apiKey: 'sk-ant-secret', fetchImpl, maxRetries: 0 });
    await client.sendTurn(turnReq());
    const bodyStr = fetchImpl.mock.calls[0][1].body as string;
    expect(bodyStr).not.toContain('sk-ant-secret');
  });
});

describe('AnthropicClient — request ID propagation', () => {
  it('attaches request-id from the 401 response to AuthError', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'bad key' } }), {
        status: 401,
        headers: { 'request-id': 'req-xyz' },
      }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    try {
      await client.sendTurn(turnReq());
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      if (err instanceof AuthError) expect(err.requestId).toBe('req-xyz');
    }
  });
});

describe('AnthropicClient — abort behavior', () => {
  it('aborts the request when the AbortSignal fires', async () => {
    const fetchImpl = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const signal = init.signal;
        if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    const controller = new AbortController();
    const p = client.sendTurn(turnReq(), { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('propagates AbortError when cancelled mid-stream (after first partial token)', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(
            sseLine('message_start', { message: { id: 'm', usage: { input_tokens: 5, output_tokens: 0 } } }),
          ),
        );
        streamController.enqueue(
          encoder.encode(
            sseLine('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
          ),
        );
        streamController.enqueue(
          encoder.encode(
            sseLine('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'he' } }),
          ),
        );
        const onAbort = () => {
          streamController.error(new DOMException('aborted', 'AbortError'));
        };
        controller.signal.addEventListener('abort', onAbort);
      },
    });
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl, maxRetries: 0 });
    let sawPartial = false;
    const p = client.sendTurn(turnReq(), {
      signal: controller.signal,
      onPartialText: () => {
        sawPartial = true;
        controller.abort();
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(sawPartial).toBe(true);
  });
});

describe('AnthropicClient — what a turn spends', () => {
  const start = sseLine('message_start', { message: { usage: { input_tokens: 700, output_tokens: 1 } } });
  const truncated = () =>
    turnStream({ textParts: ['x'], stopReason: 'max_tokens', usage: { input_tokens: 700, output_tokens: 1024 } });
  const failure = (sent: Promise<unknown>) => sent.then(() => null, (err: unknown) => err);

  it('adds the usage of truncated attempts to the answer', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(truncated())
      .mockResolvedValueOnce(
        turnStream({ textParts: ['ok'], stopReason: 'end_turn', usage: { input_tokens: 700, output_tokens: 20 } }),
      );
    const res = await new AnthropicClient({ apiKey: 'k', fetchImpl }).sendTurn(turnReq());
    expect(res.usage).toEqual({ inputTokens: 1400, outputTokens: 1044 });
    expect(res.contextTokens).toBe(720);
  });

  it('announces every request with its size and what was spent, and stops when told to', async () => {
    const fetchImpl = vi.fn(async () => truncated());
    const beforeRequest = vi.fn(({ maxTokens }: { maxTokens: number }) => {
      if (maxTokens > 5000) throw new Error('stop here');
    });
    const err = await failure(
      new AnthropicClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch }).sendTurn(turnReq(), { beforeRequest }),
    );
    expect(err).toMatchObject({ message: 'stop here' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(beforeRequest.mock.calls.map(([r]) => r)).toMatchObject([
      { maxTokens: 1024, spent: { inputTokens: 0, outputTokens: 0 } },
      { maxTokens: 4096, promptTokens: 700, spent: { inputTokens: 700, outputTokens: 1024 } },
      { maxTokens: 16_384, promptTokens: 700, spent: { inputTokens: 1400, outputTokens: 2048 } },
    ]);
    expect(usageOf(err)).toEqual({ inputTokens: 1400, outputTokens: 2048 });
  });

  it('a truncation error carries the usage of all attempts', async () => {
    const fetchImpl = vi.fn(async () => truncated());
    const err = await failure(new AnthropicClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch }).sendTurn(turnReq()));
    expect(err).toBeInstanceOf(TruncationError);
    expect(usageOf(err)).toEqual({ inputTokens: 2800, outputTokens: 4096 });
  });

  it('a refusal carries its final usage, a broken stream an estimate', async () => {
    const refusal = sseLine('message_delta', { delta: { stop_reason: 'refusal' }, usage: { output_tokens: 33 } });
    const broken =
      sseLine('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      sseLine('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'a'.repeat(400) } }) +
      sseLine('error', { error: { message: 'Overloaded' } });
    for (const [end, usage] of [
      [refusal, { inputTokens: 700, outputTokens: 33 }],
      [broken, { inputTokens: 700, outputTokens: 100, estimated: true }],
    ] as const) {
      const fetchImpl = vi.fn().mockResolvedValue(sseResponse([start, end]));
      const err = await failure(new AnthropicClient({ apiKey: 'k', fetchImpl }).sendTurn(turnReq()));
      expect(usageOf(err)).toEqual(usage);
    }
  });

  it('an error in a later tool round carries the finished rounds too', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const beforeRequest = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        turnStream({
          toolUses: [{ id: 'tu1', name: 'lookup', inputJson: '{}' }],
          stopReason: 'tool_use',
          usage: { input_tokens: 700, output_tokens: 50 },
        }),
      )
      .mockRejectedValueOnce(abort);
    const err = await failure(
      runTurn({
        client: new AnthropicClient({ apiKey: 'k', fetchImpl }),
        system: 'sys',
        history: [],
        userBlocks: [{ type: 'text', text: 'hi' }],
        tools: [{ name: 'lookup', description: 'x', inputSchema: { type: 'object' }, mutating: false }],
        executor: { execute: async () => ({ ok: true, content: '{}' }) },
        prompter: { decide: async () => 'allow' },
        model: 'claude-haiku-4-5',
        beforeRequest,
      }),
    );
    expect(err).toBe(abort);
    const second = beforeRequest.mock.calls[1][0] as { promptTokens: number };
    expect(usageOf(err)).toMatchObject({ outputTokens: 50, estimated: true });
    expect(usageOf(err).inputTokens).toBeGreaterThan(700);
    expect(usageOf(err).inputTokens).toBeLessThanOrEqual(700 + second.promptTokens);
    expect(beforeRequest.mock.calls[1][0]).toMatchObject({
      promptTokens: 750,
      spent: { inputTokens: 700, outputTokens: 50 },
    });
  });

  describe('when a request ends without its final usage', () => {
    // jsdom's DOMException is not an Error, a browser's is.
    const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
    const text =
      sseLine('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
      sseLine('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'a'.repeat(400) } });
    const brokenBy = (events: string[], err: Error) => {
      const queue = events.map((e) => new TextEncoder().encode(e));
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            const next = queue.shift();
            if (next) c.enqueue(next);
            else c.error(err);
          },
        }),
      );
    };
    const opus = turnReq({ model: 'claude-opus-4-7', reasoningEffort: 'high' });
    const spentBy = async (fetchImpl: unknown, req = opus, signal?: AbortSignal) => {
      const client = new AnthropicClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch, baseDelayMs: 0 });
      const err = await failure(client.sendTurn(req, { signal }));
      expect(err).toBeInstanceOf(Error);
      return usageOf(err);
    };

    it.each([
      ['a cancel', brokenBy([start, text], abort())],
      ['a network break', brokenBy([start, text], new TypeError('network error'))],
      ['a stream that just closes', sseResponse([start, text])],
    ])('%s counts the received text and all the room for thinking', async (_name, response) => {
      expect(await spentBy(async () => response)).toEqual({
        inputTokens: 700,
        outputTokens: 100 + 32_000,
        estimated: true,
      });
    });

    it('counts no thinking when it is off', async () => {
      const req = turnReq({ model: 'claude-opus-4-7', reasoningEffort: 'off' });
      expect(await spentBy(async () => brokenBy([start, text], abort()), req)).toEqual({
        inputTokens: 700,
        outputTokens: 100,
        estimated: true,
      });
    });

    it.each([
      ['a cancel', 'with the room for thinking', abort(), 32_000],
      ['a failed connection', 'only', new TypeError('Failed to fetch'), 0],
    ])('%s before the answer starts counts the estimated prompt, %s', async (_name, _how, err, outputTokens) => {
      expect(await spentBy(vi.fn().mockRejectedValue(err))).toEqual({
        inputTokens: estimateTurnPromptTokens(opus),
        outputTokens,
        estimated: true,
      });
    });

    it('counts nothing for a request that never left the browser', async () => {
      const none = { inputTokens: 0, outputTokens: 0 };
      const controller = new AbortController();
      controller.abort();
      expect(await spentBy(vi.fn().mockRejectedValue(abort()), opus, controller.signal)).toEqual(none);

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      expect(await spentBy(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).toEqual(none);
    });

    it('counts nothing for an HTTP error answer', async () => {
      const none = { inputTokens: 0, outputTokens: 0 };
      expect(await spentBy(async () => new Response('{}', { status: 500 }))).toEqual(none);
    });

    it('adds the estimate to a truncated first attempt', async () => {
      const fetchImpl = vi.fn().mockResolvedValueOnce(truncated()).mockRejectedValueOnce(abort());
      expect(await spentBy(fetchImpl)).toEqual({ inputTokens: 1400, outputTokens: 1024 + 32_000, estimated: true });
    });

    it('an answer without a stop reason is an error, even when its usage arrived', async () => {
      const end = sseLine('message_delta', { delta: {}, usage: { output_tokens: 90 } });
      const client = new AnthropicClient({ apiKey: 'k', fetchImpl: async () => sseResponse([start, text, end]) });
      const err = await failure(client.sendTurn(opus));
      expect(err).toBeInstanceOf(NetworkError);
      expect(usageOf(err)).toEqual({ inputTokens: 700, outputTokens: 90 });
    });
  });

  it.each([[400, 1], [413, 1], [500, 3]])('HTTP %i is sent %i time(s)', async (status, times) => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status }));
    const client = new AnthropicClient({ apiKey: 'k', fetchImpl: fetchImpl as typeof fetch, maxRetries: 2, baseDelayMs: 0 });
    await expect(client.sendTurn(turnReq())).rejects.toBeInstanceOf(NetworkError);
    expect(fetchImpl).toHaveBeenCalledTimes(times);
  });
});
