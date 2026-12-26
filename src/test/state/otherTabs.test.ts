import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../state/store';
import { keyVault } from '../../lib/keyVault';

const KEY = 'twc-v1';
const store = () => useAppStore.getState();
const saved = () => JSON.parse(localStorage.getItem(KEY)!);

// What the browser does in this tab when another tab of the app saves.
function otherTabSaves(change: (state: ReturnType<typeof saved>['state']) => void) {
  const next = saved();
  change(next.state);
  const newValue = JSON.stringify(next);
  localStorage.setItem(KEY, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue }));
}

describe('changes saved by another tab', () => {
  beforeEach(() => {
    store().resetAll();
  });

  it('does not write cleared keys back on the next change here', async () => {
    await store().setApiKey('openai', 'invented-key');

    otherTabSaves((s) => (s.settings.apiKeys = {}));
    store().createGroup('Test trip', 'JPY');

    expect(store().settings.apiKeys).toEqual({});
    expect(saved().state.settings.apiKeys).toEqual({});
  });

  it('keeps the group that is open in this tab', () => {
    const first = store().createGroup('First', 'USD');
    const second = store().createGroup('Second', 'USD');
    store().setActiveGroup(first);

    otherTabSaves((s) => (s.activeGroupId = second));

    expect(store().activeGroupId).toBe(first);
  });

  it('keeps unsaved chat history when history is not persisted', () => {
    const groupId = store().createGroup('Test trip', 'USD');
    store().setPersistHistory(false);
    store().appendMessage(groupId, { id: 'm1', role: 'user', blocks: [], createdAt: 1 });

    otherTabSaves(() => {});

    expect(store().conversations[groupId].messages).toHaveLength(1);
  });

  it('locks the vault when another tab has wiped it', async () => {
    await store().setupVault('invented passphrase');

    otherTabSaves((s) => {
      s.settings.vault = null;
      s.settings.apiKeys = {};
    });

    expect(keyVault.isUnlocked()).toBe(false);
    expect(store().vaultUnlocked).toBe(false);
  });

  it('saves nothing on receiving, so two tabs cannot keep answering each other', () => {
    store().createGroup('Test trip', 'USD');
    const next = localStorage.getItem(KEY)!;
    const write = vi.spyOn(Storage.prototype, 'setItem');

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: next }));

    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });
});
