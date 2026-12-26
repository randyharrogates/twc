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
