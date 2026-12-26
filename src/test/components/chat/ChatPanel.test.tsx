import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatPanel } from '../../../components/chat/ChatPanel';
import { useAppStore } from '../../../state/store';
import { keyVault } from '../../../lib/keyVault';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function reply() {
  const chunk = { choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function setUpGroup() {
  const store = useAppStore.getState();
  const groupId = store.createGroup('Test trip', 'USD');
  store.addMember(groupId, 'Ari');
  store.setLocalModel({
    baseUrl: 'http://127.0.0.1:9/v1/chat/completions',
    modelName: 'invented-model',
    contextWindowTokens: 32_768,
    maxOutputTokens: 4_096,
    supportsVision: true,
  });
  store.setLLMProvider('local');
  store.setAllowedProviders(['local']);
  return useAppStore.getState().groups[groupId];
}

function renderPanel(onConsentNeeded = vi.fn()) {
  const group = setUpGroup();
  render(
    <ChatPanel
      group={group}
      open
      onClose={() => {}}
      onConsentNeeded={onConsentNeeded}
      onToolConsentNeeded={async () => 'deny'}
      onRateInputNeeded={async () => ({ rate: null })}
      onPayerPromptNeeded={async () => ({ payerId: null })}
      onOpenSettings={() => {}}
    />,
  );
  return group;
}

const messageBox = () => screen.getByLabelText<HTMLTextAreaElement>('Chat message');
const type = (text: string) => fireEvent.change(messageBox(), { target: { value: text } });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send', hidden: true }));
const userMessages = (groupId: string) =>
  (useAppStore.getState().conversations[groupId]?.messages ?? []).filter((m) => m.role === 'user');

describe('a send that pauses for the user', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  });

  beforeEach(() => {
    useAppStore.getState().resetAll();
    vi.stubGlobal('fetch', vi.fn(async () => reply()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clears the draft once an image has been sent after consent', async () => {
    const onConsentNeeded = vi.fn();
    const group = renderPanel(onConsentNeeded);
    type('lunch');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    fireEvent.change(input, {
      target: { files: [new File([PNG], 'receipt.png', { type: 'image/png' })] },
    });
    await screen.findByAltText('Pending upload');
    send();
    await waitFor(() => expect(onConsentNeeded).toHaveBeenCalledTimes(1));
    expect(messageBox().value).toBe('lunch');

    const [provider, resume] = onConsentNeeded.mock.calls[0];
    await act(async () => {
      useAppStore.getState().grantImageConsent(provider);
      await resume();
    });

    expect(userMessages(group.id)).toHaveLength(1);
    expect(messageBox().value).toBe('');
    expect(screen.queryByAltText('Pending upload')).toBeNull();
  });

  it('records the message once and clears the draft after a passphrase unlock', async () => {
    await useAppStore.getState().setupVault('invented passphrase');
    await useAppStore.getState().setApiKey('local', 'invented-key-not-real');
    keyVault.lock();
    const group = renderPanel();
    type('lunch');
    send();

    const field = await screen.findByLabelText('Passphrase');
    expect(userMessages(group.id)).toHaveLength(0);
    expect(messageBox().value).toBe('lunch');

    fireEvent.change(field, { target: { value: 'invented passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock', hidden: true }));

    await waitFor(() => expect(messageBox().value).toBe(''), { timeout: 5000 });
    await screen.findByText('Done.');
    expect(userMessages(group.id)).toHaveLength(1);
  });
});

describe('the spend cap', () => {
  const claudeReply = (stopReason: string, outputTokens: number) => () => {
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half' } },
      { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: outputTokens } },
    ];
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  };
  const spent = () =>
    Object.values(useAppStore.getState().costTracker.dailyUsdMicros).reduce((a, b) => a + b, 0);

  async function sendWithOpus(capMicros: number, respond: (maxTokens: number) => Response) {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      respond((JSON.parse(init.body as string) as { max_tokens: number }).max_tokens),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPanel();
    const store = useAppStore.getState();
    await store.setApiKey('anthropic', 'invented-key-not-real');
    await act(async () => {
      store.setAllowedProviders(['anthropic']);
      store.setLLMProvider('anthropic');
      store.setModelOverride('claude-opus-4-7');
      store.setReasoningEffort('high');
      store.setDailyCap(capMicros);
    });
    type('lunch');
    send();
    return fetchMock;
  }

  beforeEach(() => useAppStore.getState().resetAll());
  afterEach(() => vi.unstubAllGlobals());

  it('counts the room for thinking before sending', async () => {
    const fetchMock = await sendWithOpus(500_000, claudeReply('end_turn', 10));
    await screen.findByText(/exceed the daily spend cap/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a larger retry that could pass the cap, and records what was spent', async () => {
    const fetchMock = await sendWithOpus(1_500_000, claudeReply('max_tokens', 33_024));
    await screen.findAllByText(/exceed the daily spend cap/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spent()).toBe(1000 * 5 + 33_024 * 25);
  });

  it('records the cost of a refused turn', async () => {
    await sendWithOpus(5_000_000, claudeReply('refusal', 40));
    await screen.findAllByText(/declined this request/);
    expect(spent()).toBe(1000 * 5 + 40 * 25);
  });

  it('never passes the default cap when every answer is truncated at full length', async () => {
    const requested: number[] = [];
    await sendWithOpus(5_000_000, (maxTokens) => {
      requested.push(maxTokens);
      return claudeReply('max_tokens', maxTokens)();
    });
    await screen.findAllByText(/exceed the daily spend cap/);
    expect(requested).toEqual([33_024, 36_096, 48_384]);
    expect(spent()).toBe(3 * 1000 * 5 + 117_504 * 25);
  });

  it('repeated cancels reach the cap, and the log marks them as estimates', async () => {
    const fetchMock = await sendWithOpus(1_800_000, () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    await screen.findByText('(cancelled)');
    const [entry] = useAppStore.getState().costTracker.perMessage;
    expect(entry.tokens).toMatchObject({ outputTokens: 32_000, estimated: true });
    expect(spent()).toBeGreaterThan(32_000 * 25);

    type('again');
    send();
    await waitFor(() => expect(screen.getAllByText('(cancelled)')).toHaveLength(2));
    type('and again');
    send();
    await screen.findByText(/exceed the daily spend cap/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('checks a long chat at the size it is sent, without the hidden part', async () => {
    const fetchMock = vi.fn(async () => claudeReply('end_turn', 10)());
    vi.stubGlobal('fetch', fetchMock);
    const group = renderPanel();
    const store = useAppStore.getState();
    await store.setApiKey('anthropic', 'invented-key-not-real');
    await act(async () => {
      store.setAllowedProviders(['anthropic']);
      store.setLLMProvider('anthropic');
      store.setModelOverride('claude-haiku-4-5');
      for (let i = 0; i < 12; i++) {
        store.appendMessage(group.id, {
          id: `m${i}`,
          role: i % 2 === 0 ? 'user' : 'assistant',
          blocks: [{ type: 'text', text: 'word '.repeat(16_000) }],
          createdAt: i,
        });
      }
    });
    type('lunch');
    send();
    await screen.findByText('Half');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
