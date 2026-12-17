import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ActivePollsTab } from './components/ActivePollsTab';
import { ALLOWLISTED_EMAILS } from './constants';
import type { AuthUser, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER_USER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

function createLivePoll(id: string): V2Poll {
  return {
    id,
    chatId: '-1001234567890',
    messageId: 101,
    question: 'Wednesday Volleyball?',
    options: [
      { text: 'Wed 7:00 PM - 9:00 PM (VB1)', courtPrice: 220, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    stage: 'live',
    archived: false,
    createdAt: 1700000000000,
  };
}

describe('Issue #23: Subscription onError adapter contract', () => {
  it('delivers subscription errors to registered onError callbacks across all subscribe* streams', () => {
    const adapters = createInMemoryAdapters();
    const onAuthError = vi.fn();
    const onV2SettingsError = vi.fn();
    const onTelegramSettingsError = vi.fn();
    const onPollsError = vi.fn();
    const onPlayersError = vi.fn();
    const onRawUpdatesError = vi.fn();
    const onLegacyPollsError = vi.fn();

    const unsubs = [
      adapters.store.subscribeAuth(() => {}, onAuthError),
      adapters.store.subscribeV2Settings(() => {}, onV2SettingsError),
      adapters.store.subscribeTelegramSettings(() => {}, onTelegramSettingsError),
      adapters.store.subscribeV2Polls(() => {}, onPollsError),
      adapters.store.subscribeV2Players(() => {}, onPlayersError),
      adapters.store.subscribeRawUpdatesForPoll('poll-1', () => {}, onRawUpdatesError),
      adapters.store.subscribeLegacyPolls(() => {}, onLegacyPollsError),
    ];

    adapters.controls.emitSubscriptionError('auth', new Error('auth-err'));
    adapters.controls.emitSubscriptionError('v2Settings', new Error('v2-settings-err'));
    adapters.controls.emitSubscriptionError('telegramSettings', new Error('tg-settings-err'));
    adapters.controls.emitSubscriptionError('v2Polls', new Error('polls-err'));
    adapters.controls.emitSubscriptionError('v2Players', new Error('players-err'));
    adapters.controls.emitSubscriptionError('rawUpdates', new Error('raw-err'), 'poll-1');
    adapters.controls.emitSubscriptionError('legacyPolls', new Error('legacy-err'));

    expect(onAuthError).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth-err' }));
    expect(onV2SettingsError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'v2-settings-err' }),
    );
    expect(onTelegramSettingsError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'tg-settings-err' }),
    );
    expect(onPollsError).toHaveBeenCalledWith(expect.objectContaining({ message: 'polls-err' }));
    expect(onPlayersError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'players-err' }),
    );
    expect(onRawUpdatesError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'raw-err' }),
    );
    expect(onLegacyPollsError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'legacy-err' }),
    );

    unsubs.forEach((u) => u());
  });
});

describe('Issue #23: ActivePollsTab & V2App initial loading and subscription error handling', () => {
  it('renders loading state in ActivePollsTab while initial snapshot is pending', () => {
    render(
      <ActivePollsTab
        polls={[]}
        projectionsByPollId={{}}
        isLoading={true}
        isRefreshing={false}
        hasBotToken={false}
        syncError={null}
        onRefresh={() => {}}
        onSelectPoll={() => {}}
      />,
    );

    expect(screen.getByText('Loading polls...')).toBeInTheDocument();
    expect(screen.queryByText('No active polls yet.')).not.toBeInTheDocument();
  });

  it('shows initial Loading polls state in V2App until first snapshot arrives or errors', () => {
    const adapters = createInMemoryAdapters({ user: ORGANIZER_USER });
    let deliverPolls: ((polls: V2Poll[]) => void) | null = null;
    let triggerPollsError: ((error: Error) => void) | null = null;

    adapters.store.subscribeV2Polls = (callback, onError) => {
      deliverPolls = callback;
      triggerPollsError = onError ?? null;
      return () => {};
    };

    render(<V2App adapters={adapters} />);

    expect(screen.getByText('Loading polls...')).toBeInTheDocument();
    expect(screen.queryByText('No active polls yet.')).not.toBeInTheDocument();

    act(() => {
      triggerPollsError?.(new Error('Missing or insufficient permissions'));
    });

    expect(screen.queryByText('Loading polls...')).not.toBeInTheDocument();
    expect(screen.getByText('No active polls yet.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Missing or insufficient permissions');
    expect(deliverPolls).toBeTypeOf('function');
  });

  it('surfaces auth subscription error on the auth screen instead of spinning forever', () => {
    const adapters = createInMemoryAdapters({ user: null });
    let triggerAuthError: ((error: Error) => void) | null = null;

    adapters.store.subscribeAuth = (_callback, onError) => {
      triggerAuthError = onError ?? null;
      return () => {};
    };

    render(<V2App adapters={adapters} />);
    expect(screen.getByText('Checking session...')).toBeInTheDocument();

    act(() => {
      triggerAuthError?.(new Error('Auth service unavailable'));
    });

    expect(screen.queryByText('Checking session...')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Auth service unavailable');
  });

  it('surfaces workspace subscription errors for players, legacy polls, and rawUpdates', () => {
    const adapters = createInMemoryAdapters({
      user: ORGANIZER_USER,
      v2Polls: [createLivePoll('tg_poll_1')],
    });

    render(<V2App adapters={adapters} />);

    act(() => {
      adapters.controls.emitSubscriptionError('v2Players', new Error('Players stream failed'));
      adapters.controls.emitSubscriptionError('legacyPolls', new Error('Legacy stream failed'));
      adapters.controls.emitSubscriptionError(
        'rawUpdates',
        new Error('Raw updates stream failed'),
        'tg_poll_1',
      );
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Players stream failed');
    expect(alert).toHaveTextContent('Legacy stream failed');
    expect(alert).toHaveTextContent('Raw updates stream failed');
  });

  it('makes Loading settings dialog dismissible via Close button, Escape, and backdrop, and shows settings error', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({ user: ORGANIZER_USER });
    let triggerV2SettingsError: ((error: Error) => void) | null = null;

    adapters.store.subscribeV2Settings = (_callback, onError) => {
      triggerV2SettingsError = onError ?? null;
      return () => {};
    };

    render(<V2App adapters={adapters} />);

    // Open and close via Close button
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('dialog', { name: 'Loading settings' })).toBeInTheDocument();
    expect(screen.getByText('Loading settings...')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();

    // Open and close via Escape
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('dialog', { name: 'Loading settings' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();

    // Open and close via backdrop mousedown
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Loading settings' });
    fireEvent.mouseDown(dialog);
    expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();

    // Settings subscription error displays inside the settings modal
    act(() => {
      triggerV2SettingsError?.(new Error('Settings permission denied'));
    });

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const errorDialog = screen.getByRole('dialog', { name: 'Loading settings' });
    expect(errorDialog).toHaveTextContent('Settings permission denied');
    expect(screen.queryByText('Loading settings...')).not.toBeInTheDocument();
  });
});

