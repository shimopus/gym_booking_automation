import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, FALLBACK_OPTION_TEXT } from './constants';
import { telegramPlayerId } from './domain/fcfsReplay';
import type { AuthUser, LegacyPoll, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

describe('V2App — Live Vote Sync, Active Polls Overview, Live Detail & Stop Poll', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('displays Live, Stopped, and Finalized badges, per-Session counts/bars, voter totals, and creation dates in Active Polls', () => {
    const livePoll: V2Poll = {
      id: 'poll-live',
      messageId: 101,
      chatId: '-1001111111111',
      question: 'Live Weekly Game',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 220, isFallback: false },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const stoppedPoll: V2Poll = {
      id: 'poll-stopped',
      messageId: 102,
      chatId: '-1001111111111',
      question: 'Stopped Roster Prep',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | MS4', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 9, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 9, 18, 0, 0),
      archived: false,
      rosterPlayers: {
        [telegramPlayerId(1)]: {
          playerId: telegramPlayerId(1),
          telegramUserId: 1,
          name: 'Alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
        [telegramPlayerId(2)]: {
          playerId: telegramPlayerId(2),
          telegramUserId: 2,
          name: 'Bob',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
      },
      sessionPlayerOrder: {
        0: [telegramPlayerId(1), telegramPlayerId(2)],
      },
    };

    const finalizedPoll: V2Poll = {
      id: 'poll-finalized',
      messageId: 103,
      chatId: '-1001111111111',
      question: 'Finalized Friday Game',
      options: [{ text: 'Fri 12/18 | 8PM - 10PM | VB3', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 8, 12, 0, 0),
      stage: 'finalized',
      stoppedAt: Date.UTC(2026, 11, 8, 15, 0, 0),
      finalizedAt: Date.UTC(2026, 11, 8, 16, 0, 0),
      archived: false,
      rosterPlayers: {
        [telegramPlayerId(3)]: {
          playerId: telegramPlayerId(3),
          telegramUserId: 3,
          name: 'Cara',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: [telegramPlayerId(3)] },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: '', lastUpdateId: 0 },
      v2Polls: [livePoll, stoppedPoll, finalizedPoll],
      rawUpdates: [
        {
          update_id: 1,
          poll_answer: {
            poll_id: 'poll-live',
            user: { id: 10, first_name: 'Dan' },
            option_ids: [0],
          },
        },
      ],
    });

    render(<V2App adapters={adapters} />);

    const liveCard = screen.getByTestId('poll-card-poll-live');
    expect(within(liveCard).getByText('Live')).toBeInTheDocument();
    expect(within(liveCard).getByText('Live Weekly Game')).toBeInTheDocument();
    expect(within(liveCard).getByText('Tue 12/15 | 8PM - 10PM | VB1')).toBeInTheDocument();
    expect(within(liveCard).getByText(/1 voter\b/i)).toBeInTheDocument();
    expect(
      within(liveCard).getByText(new Date(livePoll.createdAt).toLocaleDateString()),
    ).toBeInTheDocument();

    const stoppedCard = screen.getByTestId('poll-card-poll-stopped');
    expect(within(stoppedCard).getByText('Stopped')).toBeInTheDocument();
    expect(within(stoppedCard).getByText(/2 voters\b/i)).toBeInTheDocument();

    const finalizedCard = screen.getByTestId('poll-card-poll-finalized');
    expect(within(finalizedCard).getByText('Finalized')).toBeInTheDocument();
    expect(within(finalizedCard).getByText(/1 voter\b/i)).toBeInTheDocument();
  });

  it('syncs votes, enforces continuous FCFS order with retractions, ignores unknown polls, and shows read-only Live Poll Detail with live cost estimates excluding Fallback Options', async () => {
    const user = userEvent.setup();
    const poll: V2Poll = {
      id: 'poll-single',
      messageId: 200,
      chatId: '-1001111111111',
      question: 'Single Session Poll',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 110, isFallback: false },
        { text: FALLBACK_OPTION_TEXT, isFallback: true },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    // Alice votes Session 0 first (update 1)
    adapters.controls.enqueueTelegramUpdate({
      update_id: 1,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice', username: 'alice' },
        option_ids: [0],
      },
    });
    // Bob votes Session 0 second (update 2)
    adapters.controls.enqueueTelegramUpdate({
      update_id: 2,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 2, first_name: 'Bob' },
        option_ids: [0],
      },
    });
    // Alice adds Fallback option too -> MUST keep #1 on Session 0! (update 3)
    adapters.controls.enqueueTelegramUpdate({
      update_id: 3,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice', username: 'alice' },
        option_ids: [0, 1],
      },
    });
    // Charlie votes Session 0 (update 4), retracts (update 5), re-votes (update 6) -> stays #3 after Bob
    // Let's have Dave vote at update 5 before Charlie re-votes at update 6 to verify Charlie moves behind Dave!
    adapters.controls.enqueueTelegramUpdate({
      update_id: 4,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 3, first_name: 'Charlie' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 5,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 3, first_name: 'Charlie' },
        option_ids: [],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 6,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 4, first_name: 'Dave' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 7,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 3, first_name: 'Charlie' },
        option_ids: [0],
      },
    });
    // Eve votes ONLY Fallback Option (update 8)
    adapters.controls.enqueueTelegramUpdate({
      update_id: 8,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 5, first_name: 'Eve' },
        option_ids: [1],
      },
    });
    // Unknown external poll update (update 9) -> must be ignored!
    adapters.controls.enqueueTelegramUpdate({
      update_id: 9,
      poll: {
        id: 'unknown-external-poll',
        question: 'Random Group Poll',
        options: [{ text: 'Yes', voter_count: 1 }],
        total_voter_count: 1,
        is_closed: false,
      },
    });

    render(<V2App adapters={adapters} />);

    // Initial auto-sync on entering Active Polls should pull all 9 updates
    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-single')).toHaveTextContent(/5 voters/i);
    });

    // Unknown external poll must never appear
    expect(screen.queryByText('Random Group Poll')).not.toBeInTheDocument();

    // Open Live Poll Detail modal
    await user.click(screen.getByTestId('poll-card-poll-single'));
    const dialog = screen.getByRole('dialog');

    // Clear read-only stop-before-edit prompt
    expect(
      within(dialog).getByText(/stop the poll before editing rosters/i),
    ).toBeInTheDocument();

    // Continuous FCFS order on Session 0: Alice (1), Bob (2), Dave (3), Charlie (4)
    const sessionSection = within(dialog).getByTestId('live-session-0');
    const voterChips = within(sessionSection).getAllByTestId('fcfs-voter-chip');
    expect(voterChips.map((el) => el.textContent)).toEqual([
      '1.Alice@alice',
      '2.Bob',
      '3.Dave',
      '4.Charlie',
    ]);

    // Live $0.50-rounded share: $110 / 4 = $27.50 per player
    expect(within(sessionSection).getByText(/\$27\.50/)).toBeInTheDocument();

    // Cost estimates section includes Alice, Bob, Charlie, Dave ($27.50 each) and EXCLUDES Eve (Fallback-only)
    const costSection = within(dialog).getByTestId('live-cost-estimates');
    expect(within(costSection).getByText('Alice')).toBeInTheDocument();
    expect(within(costSection).getByText('Bob')).toBeInTheDocument();
    expect(within(costSection).getByText('Charlie')).toBeInTheDocument();
    expect(within(costSection).getByText('Dave')).toBeInTheDocument();
    expect(within(costSection).queryByText('Eve')).not.toBeInTheDocument();
    expect(within(costSection).getByText(/\$110\.00/)).toBeInTheDocument();

    // Fallback Option shown only as informational non-priced voter context with Eve & Alice
    const fallbackSection = within(dialog).getByTestId('fallback-option-context');
    expect(within(fallbackSection).getByText(FALLBACK_OPTION_TEXT)).toBeInTheDocument();
    expect(within(fallbackSection).getByText('Eve')).toBeInTheDocument();
  });

  it('does not advance lastUpdateId on rawUpdates write failure, surfaces error, and recovers on retry', async () => {
    const user = userEvent.setup();
    const poll: V2Poll = {
      id: 'poll-retry',
      messageId: 201,
      chatId: '-1001111111111',
      question: 'Retry Test Poll',
      options: [{ text: 'Tue 8PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 5 },
      v2Polls: [poll],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 6,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice' },
        option_ids: [0],
      },
    });
    adapters.controls.failNextRawUpdatesWrite(new Error('Simulated Firestore outage'));

    render(<V2App adapters={adapters} />);

    // Initial sync fails with alert and preserves lastUpdateId = 5
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Simulated Firestore outage/i);
    });
    expect((await adapters.store.getTelegramSettings()).lastUpdateId).toBe(5);

    // Clicking Refresh Results retries and succeeds
    await user.click(screen.getByRole('button', { name: /refresh results/i }));

    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-retry')).toHaveTextContent(/1 voter/i);
    });
    expect((await adapters.store.getTelegramSettings()).lastUpdateId).toBe(6);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Stop Poll targets poll.chatId, freezes final votes, detaches rawUpdates subscription, and mirrors to legacy polls', async () => {
    const user = userEvent.setup();
    const pollBoundChatId = '-1002222222222';
    const poll: V2Poll = {
      id: 'poll-manual-stop',
      messageId: 300,
      chatId: pollBoundChatId,
      question: 'Manual Stop Game',
      options: [{ text: 'Thu 8PM | VB2', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', tgChatId: '-1001111111111', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    const stopTargets: Array<{ chatId: string; messageId: number }> = [];
    const originalStopPoll = adapters.telegram.stopPoll;
    adapters.telegram.stopPoll = async (params) => {
      stopTargets.push({ chatId: params.chatId, messageId: params.messageId });
      // Enqueue a last-second vote just before final getUpdates runs
      adapters.controls.enqueueTelegramUpdate({
        update_id: 50,
        poll_answer: {
          poll_id: poll.id,
          user: { id: 12, first_name: 'LateVoter', username: 'latev' },
          option_ids: [0],
        },
      });
      return originalStopPoll(params);
    };

    let legacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((next) => {
      legacyPolls = next;
    });

    render(<V2App adapters={adapters} />);

    // Wait for initial mount subscriptions (v2Polls + v2Settings + telegramSettings + 1 live rawUpdates)
    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-manual-stop')).toBeInTheDocument();
    });
    const subscriptionsWhileLive = adapters.controls.getProtectedSubscriptionCount();

    await user.click(screen.getByTestId('poll-card-poll-manual-stop'));
    const dialog = screen.getByRole('dialog', { name: poll.question });
    await user.click(within(dialog).getByRole('button', { name: /stop poll/i }));

    // Confirm stopping in ConfirmModal
    const confirmDialog = await screen.findByRole('dialog', { name: 'Stop Poll?' });
    await user.click(within(confirmDialog).getByRole('button', { name: 'Stop Poll' }));

    // Transitions to Stopped and includes the last-second vote
    await waitFor(() => {
      expect(within(dialog).getByText('Stopped')).toBeInTheDocument();
    });
    expect(
      within(within(dialog).getByTestId('stopped-session-0')).getByText('LateVoter'),
    ).toBeInTheDocument();
    expect(stopTargets).toEqual([{ chatId: pollBoundChatId, messageId: 300 }]);

    // Live rawUpdates subscription detached (protected subscription count dropped by 1)
    await waitFor(() => {
      expect(adapters.controls.getProtectedSubscriptionCount()).toBe(
        subscriptionsWhileLive - 1,
      );
    });

    // Legacy mirror written with isStopped: true and snapshotted voterAnswers
    const mirrored = legacyPolls.find((p) => p.id === poll.id);
    expect(mirrored?.isStopped).toBe(true);
    expect(mirrored?.voterAnswers?.[12]?.name).toBe('LateVoter');
    unsubLegacy();
  });

  it('external poll.is_closed update automatically freezes poll to Stopped, detaches rawUpdates subscription, and mirrors to legacy polls', async () => {
    const poll: V2Poll = {
      id: 'poll-external-close',
      messageId: 400,
      chatId: '-1001111111111',
      question: 'Externally Closed Game',
      options: [{ text: 'Fri 8PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let legacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((next) => {
      legacyPolls = next;
    });

    render(<V2App adapters={adapters} />);

    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-external-close')).toHaveTextContent('Live');
    });
    const subscriptionsWhileLive = adapters.controls.getProtectedSubscriptionCount();

    // Enqueue a vote + external poll closure, then simulate returning to the browser tab
    adapters.controls.enqueueTelegramUpdate({
      update_id: 70,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 8, first_name: 'Elena', username: 'elena' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 71,
      poll: {
        id: poll.id,
        question: poll.question,
        options: [{ text: 'Fri 8PM | VB1', voter_count: 1 }],
        total_voter_count: 1,
        is_closed: true,
      },
    });

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    fireEvent(document, new Event('visibilitychange'));

    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-external-close')).toHaveTextContent('Stopped');
    });
    expect(screen.getByTestId('poll-card-poll-external-close')).toHaveTextContent(/1 voter/i);

    // Live rawUpdates subscription detached
    await waitFor(() => {
      expect(adapters.controls.getProtectedSubscriptionCount()).toBe(
        subscriptionsWhileLive - 1,
      );
    });

    // Mirrored to legacy polls
    const mirrored = legacyPolls.find((p) => p.id === poll.id);
    expect(mirrored?.isStopped).toBe(true);
    expect(mirrored?.voterAnswers?.[8]?.name).toBe('Elena');
    unsubLegacy();
  });

  it('auto-polls Telegram every 30 seconds while a Live poll exists and stops polling once no poll is Live', async () => {
    vi.useFakeTimers();

    const poll: V2Poll = {
      id: 'poll-timer',
      messageId: 500,
      chatId: '-1001111111111',
      question: 'Interval Sync Poll',
      options: [{ text: 'Sat 8PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let getUpdatesCount = 0;
    const origGetUpdates = adapters.telegram.getUpdates;
    adapters.telegram.getUpdates = async (params) => {
      getUpdatesCount += 1;
      return origGetUpdates(params);
    };

    render(<V2App adapters={adapters} />);

    // Flush initial mount sync microtasks
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const countAfterMount = getUpdatesCount;
    expect(countAfterMount).toBeGreaterThanOrEqual(1);

    // Enqueue a vote and advance 30 seconds
    adapters.controls.enqueueTelegramUpdate({
      update_id: 90,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 33, first_name: 'TimerVoter' },
        option_ids: [0],
      },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    expect(getUpdatesCount).toBeGreaterThan(countAfterMount);
    expect(screen.getByTestId('poll-card-poll-timer')).toHaveTextContent(/1 voter/i);

    // Close poll externally so no Live polls remain; subsequent 30s ticks should NOT poll Telegram
    adapters.controls.enqueueTelegramUpdate({
      update_id: 91,
      poll: {
        id: poll.id,
        question: poll.question,
        options: [{ text: 'Sat 8PM | VB1', voter_count: 1 }],
        total_voter_count: 1,
        is_closed: true,
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByTestId('poll-card-poll-timer')).toHaveTextContent('Stopped');

    const countAfterStopped = getUpdatesCount;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getUpdatesCount).toBe(countAfterStopped);
  });
});
