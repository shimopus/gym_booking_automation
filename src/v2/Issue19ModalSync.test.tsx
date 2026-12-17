import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { V2App } from './V2App';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { PollDetailModal } from './components/PollDetailModal';
import { ALLOWLISTED_EMAILS } from './constants';
import { replayPollRawUpdates } from './domain/fcfsReplay';
import type { V2Poll } from './types';

function makeLivePoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll_live_1',
    messageId: 201,
    chatId: '-1001234567890',
    question: 'Thursday Night Volleyball?',
    options: [
      { text: 'Thu 8pm - Court 1', courtPrice: 40, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'live',
    archived: false,
    ...overrides,
  };
}

describe('Ticket #19: PollDetailModal syncError and V2App refresh spinner resilience', () => {
  it('renders syncError alert inside PollDetailModal when Live, and hides it when Stopped or Archived', () => {
    const livePoll = makeLivePoll();
    const projection = replayPollRawUpdates(livePoll, []);

    const { rerender } = render(
      <PollDetailModal
        poll={livePoll}
        projection={projection}
        hasBotToken={true}
        isRefreshing={false}
        syncError="Telegram API request timed out"
        onRefresh={vi.fn()}
        onStopPoll={vi.fn().mockResolvedValue({ ok: true, poll: livePoll })}
        onClose={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Telegram API request timed out',
    );

    rerender(
      <PollDetailModal
        poll={{ ...livePoll, stage: 'stopped' }}
        projection={projection}
        hasBotToken={true}
        isRefreshing={false}
        syncError="Telegram API request timed out"
        onRefresh={vi.fn()}
        onStopPoll={vi.fn().mockResolvedValue({ ok: true, poll: livePoll })}
        onClose={vi.fn()}
      />,
    );
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();

    rerender(
      <PollDetailModal
        poll={{ ...livePoll, archived: true }}
        projection={projection}
        hasBotToken={true}
        isRefreshing={false}
        syncError="Telegram API request timed out"
        onRefresh={vi.fn()}
        onStopPoll={vi.fn().mockResolvedValue({ ok: true, poll: livePoll })}
        onClose={vi.fn()}
      />,
    );
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('keeps Refresh spinner active on skipped_in_flight until the active sync finishes, and surfaces syncError inside open Live modal', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let releaseFirstSync: (() => void) | null = null;
    let getUpdatesCount = 0;
    const originalGetUpdates = adapters.telegram.getUpdates;

    adapters.telegram.getUpdates = async (params) => {
      getUpdatesCount += 1;
      if (getUpdatesCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstSync = resolve;
        });
        return {
          ok: false,
          error: { code: 'network', message: 'Telegram API request timed out' },
        };
      }
      return originalGetUpdates(params);
    };

    render(<V2App adapters={adapters} />);

    // First sync starts on mount; Refresh Results button should be disabled (spinning)
    const refreshButton = await screen.findByRole('button', { name: /Refresh Results/i });
    await waitFor(() => {
      expect(getUpdatesCount).toBe(1);
      expect(refreshButton).toBeDisabled();
    });

    // Trigger an overlapping sync via visibilitychange -> should hit skipped_in_flight
    // WITHOUT clearing isRefreshing prematurely while the first sync is still in flight.
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    fireEvent(document, new Event('visibilitychange'));

    // Yield macrotask so the skipped_in_flight handler completes its finally block if unguarded
    await new Promise((r) => setTimeout(r, 10));
    expect(refreshButton).toBeDisabled();

    // Now release the first sync and expect Refresh button to re-enable and error to appear
    releaseFirstSync!();

    await waitFor(() => {
      expect(refreshButton).not.toBeDisabled();
    });

    // Open the Live poll modal and verify syncError is visible inside the modal dialog
    fireEvent.click(screen.getByTestId(`poll-card-${poll.id}`));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Telegram API request timed out',
    );
  });

  it('handles voter_chat updates in V2App without crashing or adding directory players', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 700,
      poll_answer: {
        poll_id: poll.id,
        voter_chat: {
          id: -1001234567890,
          type: 'supergroup',
          title: 'Main Group',
        },
        option_ids: [0],
      },
    });

    const playersSnapshots: number[] = [];
    adapters.store.subscribeV2Players((players) => {
      playersSnapshots.push(players.length);
    });

    render(<V2App adapters={adapters} />);

    await waitFor(() => {
      expect(screen.getByTestId(`poll-card-${poll.id}`)).toHaveTextContent('1 voter');
    });
    expect(Math.max(...playersSnapshots)).toBe(0);
  });
});
