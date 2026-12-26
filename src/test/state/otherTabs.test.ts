import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../state/store';

const KEY = 'twc-v1';
const store = () => useAppStore.getState();

// What the browser does in this tab when another tab of the app saves.
function otherTabSaves(change: (state: Record<string, unknown>) => void) {
  const next = JSON.parse(localStorage.getItem(KEY)!);
  change(next.state);
  const newValue = JSON.stringify(next);
  localStorage.setItem(KEY, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue }));
}

describe('a save by another tab', () => {
  beforeEach(() => {
    store().resetAll();
  });

  it('does not take away chat history this tab has not saved', () => {
    const groupId = store().createGroup('Test trip', 'JPY');
    store().setPersistHistory(false);
    store().appendMessage(groupId, { id: 'm1', role: 'user', blocks: [], createdAt: 1 });

    otherTabSaves((s) => {
      s.policy = { ...store().policy, persistHistory: true };
      s.conversations = {};
    });

    expect(store().conversations[groupId].messages).toHaveLength(1);
  });

  it('does not take away a group that is in use in this tab', () => {
    const groupId = store().createGroup('Test trip', 'USD');

    otherTabSaves((s) => {
      s.groups = {};
      s.groupOrder = [];
      s.activeGroupId = null;
    });

    expect(store().groups[groupId]?.name).toBe('Test trip');
  });
});
