import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { KeyReminderBanner } from '../../components/KeyReminderBanner';
import { SettingsDialog } from '../../components/SettingsDialog';
import { useAppStore } from '../../state/store';

const FIELDS = [
  ['anthropic', 'anthropic-key'],
  ['openai', 'openai-key'],
  ['local', 'local-key'],
] as const;

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const storedKeys = () => useAppStore.getState().settings.apiKeys;
const card = (id: string) => within(field(id).closest<HTMLElement>('.rounded-xl')!);
const press = (id: string, name: string) =>
  fireEvent.click(card(id).getByRole('button', { name, hidden: true }));

async function storeAllKeys() {
  for (const [provider] of FIELDS) {
    await useAppStore.getState().setApiKey(provider, `invented-${provider}-key`);
  }
}

describe('SettingsDialog key fields', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  });

  beforeEach(() => {
    sessionStorage.clear();
    useAppStore.getState().resetAll();
  });

  it('empties every field when the banner clears the keys', async () => {
    await storeAllKeys();
    render(
      <>
        <KeyReminderBanner onOpenSettings={() => {}} />
        <SettingsDialog open onClose={() => {}} />
      </>,
    );
    press('openai-key', 'Reveal');

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Clear key', hidden: true }).find((b) => !b.closest('dialog'))!,
    );

    for (const [, id] of FIELDS) expect(field(id).value).toBe('');
    expect(field('openai-key').type).toBe('password');
    press('anthropic-key', 'Save');
    press('openai-key', 'Save');
    await act(async () => {});
    expect(storedKeys()).toEqual({});
  });

  it.each(FIELDS)('hides the revealed %s field again when focus leaves it', async (_provider, id) => {
    await storeAllKeys();
    render(<SettingsDialog open onClose={() => {}} />);
    press(id, 'Reveal');
    expect(field(id).type).toBe('text');

    fireEvent.blur(field(id));

    expect(field(id).type).toBe('password');
  });

  it.each(FIELDS)('empties the %s field when its key is cleared elsewhere', async (provider, id) => {
    await storeAllKeys();
    render(<SettingsDialog open onClose={() => {}} />);

    act(() => useAppStore.getState().clearApiKey(provider));

    expect(field(id).value).toBe('');
  });

  it('drops a typed key from the field once the vault is wiped', async () => {
    await useAppStore.getState().setupVault('invented passphrase');
    render(<SettingsDialog open onClose={() => {}} />);
    fireEvent.change(field('anthropic-key'), { target: { value: 'invented-key' } });
    press('anthropic-key', 'Save');
    await waitFor(() => expect(storedKeys().anthropic).toMatch(/^enc\.v1\./));

    act(() => useAppStore.getState().wipeVault());

    expect(field('anthropic-key').value).toBe('');
  });

  it('keeps an encrypted local key when local settings are saved with the field blank', async () => {
    await useAppStore.getState().setupVault('invented passphrase');
    await useAppStore.getState().setApiKey('local', 'invented-key');
    const saved = storedKeys().local;
    render(<SettingsDialog open onClose={() => {}} />);

    press('local-key', 'Save Local settings');
    await act(async () => {});

    expect(storedKeys().local).toBe(saved);
  });
});
