import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { KeyReminderBanner } from '../../components/KeyReminderBanner';
import { useAppStore } from '../../state/store';

describe('KeyReminderBanner', () => {
  beforeEach(() => {
    sessionStorage.clear();
    useAppStore.getState().resetAll();
  });

  it('removes the stored key of every provider on "Clear key"', async () => {
    for (const provider of ['anthropic', 'openai', 'local'] as const) {
      await useAppStore.getState().setApiKey(provider, `invented-${provider}-key`);
    }
    render(<KeyReminderBanner onOpenSettings={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Clear key' }));

    expect(useAppStore.getState().settings.apiKeys).toEqual({});
  });
});
