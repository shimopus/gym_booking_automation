import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

describe('V2App — Archive, Unarchive, Permanent Delete & Import from Legacy', () => {
  it('archives Stopped and Finalized polls via in-app confirmation, inspects them in Archive view, and returns them preserving Poll Stage', async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, 'confirm');

    const stoppedPoll: V2Poll = {
      id: 'poll-stopped',
      messageId: 101,
      chatId: '-1001111111111',
      question: 'Wednesday Stopped Game',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 18, 0, 0),
      archived: false,
      rosterPlayers: {
        [telegramPlayerId(1)]: {
          playerId: telegramPlayerId(1),
          telegramUserId: 1,
          name: 'Alice',
          username: 'alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: [telegramPlayerId(1)] },
    };

    const finalizedPoll: V2Poll = {
      id: 'poll-finalized',
      messageId: 102,
      chatId: '-1001111111111',
      question: 'Friday Finalized Game',
      options: [{ text: 'Fri 12/18 | 8PM - 10PM | VB2', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 9, 12, 0, 0),
      stage: 'finalized',
      stoppedAt: Date.UTC(2026, 11, 9, 15, 0, 0),
      finalizedAt: Date.UTC(2026, 11, 9, 16, 0, 0),
      archived: false,
      rosterPlayers: {
        [telegramPlayerId(2)]: {
          playerId: telegramPlayerId(2),
          telegramUserId: 2,
          name: 'Bob',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: [telegramPlayerId(2)] },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll, finalizedPoll],
    });
    const stopPollSpy = vi.spyOn(adapters.telegram, 'stopPoll');

    render(<V2App adapters={adapters} />);

    // Archive the Stopped poll from its Active Polls card
    const stoppedCard = screen.getByTestId('poll-card-poll-stopped');
    await user.click(within(stoppedCard).getByRole('button', { name: /archive/i }));

    const confirmDialog = screen.getByRole('dialog', { name: /archive poll/i });
    expect(within(confirmDialog).getByText(/Wednesday Stopped Game/i)).toBeInTheDocument();
    await user.click(within(confirmDialog).getByRole('button', { name: /archive poll/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-stopped')).not.toBeInTheDocument();
    });

    // Archive the Finalized poll from inside PollDetailModal
    await user.click(screen.getByTestId('poll-card-poll-finalized'));
    const detailDialog = screen.getByRole('dialog', { name: /Friday Finalized Game/i });
    await user.click(within(detailDialog).getByRole('button', { name: /^archive$/i }));

    const finalizeConfirmDialog = screen.getByRole('dialog', { name: /archive poll/i });
    await user.click(within(finalizeConfirmDialog).getByRole('button', { name: /archive poll/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-finalized')).not.toBeInTheDocument();
    });

    // Never invoked browser confirm or Telegram stopPoll for already-Stopped/Finalized polls
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(stopPollSpy).not.toHaveBeenCalled();

    // Switch to Archived view
    await user.click(screen.getByRole('button', { name: /archived/i }));

    const archivedStoppedCard = screen.getByTestId('poll-card-poll-stopped');
    expect(within(archivedStoppedCard).getByText('Stopped')).toBeInTheDocument();
    const archivedFinalizedCard = screen.getByTestId('poll-card-poll-finalized');
    expect(within(archivedFinalizedCard).getByText('Finalized')).toBeInTheDocument();

    // Inspect an archived poll in PollDetailModal and return it to Active Polls from modal
    await user.click(archivedFinalizedCard);
    const archivedDetail = screen.getByRole('dialog', { name: /Friday Finalized Game/i });
    expect(within(archivedDetail).getByText('Bob')).toBeInTheDocument();
    await user.click(within(archivedDetail).getByRole('button', { name: /return to active/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-finalized')).not.toBeInTheDocument();
    });

    // Return the Stopped poll directly from its archived card
    await user.click(
      within(screen.getByTestId('poll-card-poll-stopped')).getByRole('button', {
        name: /return to active/i,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-stopped')).not.toBeInTheDocument();
    });

    // Switch back to Active view — both polls are back with preserved Poll Stages
    await user.click(screen.getByRole('button', { name: /^active$/i }));

    expect(within(screen.getByTestId('poll-card-poll-stopped')).getByText('Stopped')).toBeInTheDocument();
    expect(within(screen.getByTestId('poll-card-poll-finalized')).getByText('Finalized')).toBeInTheDocument();

    confirmSpy.mockRestore();
  });

  it('stops a Live poll in Telegram and freezes votes before archiving it as Stopped', async () => {
    const user = userEvent.setup();

    const livePoll: V2Poll = {
      id: 'poll-live-archive',
      messageId: 205,
      chatId: '-1002222222222',
      question: 'Tuesday Live Game',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [livePoll],
      rawUpdates: [
        {
          update_id: 1,
          poll_answer: {
            poll_id: livePoll.id,
            user: { id: 10, first_name: 'Alice', username: 'alice' },
            option_ids: [0],
          },
        },
      ],
    });
    const stopPollSpy = vi.spyOn(adapters.telegram, 'stopPoll');

    render(<V2App adapters={adapters} />);

    // Enqueue a late vote that arrives right before Stop & Archive runs
    adapters.controls.enqueueTelegramUpdate({
      update_id: 2,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 11, first_name: 'Bob' },
        option_ids: [0],
      },
    });

    const card = screen.getByTestId('poll-card-poll-live-archive');
    await user.click(within(card).getByRole('button', { name: /archive/i }));

    // Confirmation clearly explains voting will stop in Telegram first and freeze votes
    const confirmDialog = screen.getByRole('dialog', { name: /stop & archive/i });
    expect(within(confirmDialog).getByText(/stop voting in telegram/i)).toBeInTheDocument();

    await user.click(within(confirmDialog).getByRole('button', { name: /stop & archive/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-live-archive')).not.toBeInTheDocument();
    });

    // Telegram stopPoll was called for the poll's bound chatId & messageId
    expect(stopPollSpy).toHaveBeenCalledWith({
      botToken: 'bot-token',
      chatId: '-1002222222222',
      messageId: 205,
    });

    // Persisted v2Poll is archived in Stopped stage with both Alice and late-voter Bob frozen
    let savedPolls: V2Poll[] = [];
    const unsubV2 = adapters.store.subscribeV2Polls((polls) => {
      savedPolls = polls;
    });
    unsubV2();

    const archivedPoll = savedPolls.find((p) => p.id === livePoll.id);
    expect(archivedPoll?.archived).toBe(true);
    expect(archivedPoll?.stage).toBe('stopped');
    expect(archivedPoll?.sessionPlayerOrder?.[0]).toEqual([
      telegramPlayerId(10),
      telegramPlayerId(11),
    ]);

    // Stopped snapshot was also mirrored to legacy polls
    let legacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((polls) => {
      legacyPolls = polls;
    });
    unsubLegacy();
    expect(legacyPolls.find((p) => p.id === livePoll.id)?.isStopped).toBe(true);

    // Inspect in Archived view
    await user.click(screen.getByRole('button', { name: /archived/i }));
    const archivedCard = screen.getByTestId('poll-card-poll-live-archive');
    expect(within(archivedCard).getByText('Stopped')).toBeInTheDocument();
    expect(within(archivedCard).getByText(/2 voters\b/i)).toBeInTheDocument();
  });

  it('does not archive a Live poll when Telegram stopPoll fails and displays the error inline', async () => {
    const user = userEvent.setup();

    const livePoll: V2Poll = {
      id: 'poll-live-fail',
      messageId: 300,
      chatId: '-1001111111111',
      question: 'Live Poll Stop Failure',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [livePoll],
    });
    adapters.controls.failNextTelegramCall('stopPoll', {
      code: 'network',
      message: 'Telegram API unreachable',
    });

    render(<V2App adapters={adapters} />);

    const card = screen.getByTestId('poll-card-poll-live-fail');
    await user.click(within(card).getByRole('button', { name: /archive/i }));

    const confirmDialog = screen.getByRole('dialog', { name: /stop & archive/i });
    await user.click(within(confirmDialog).getByRole('button', { name: /stop & archive/i }));

    await waitFor(() => {
      expect(within(confirmDialog).getByRole('alert')).toHaveTextContent(
        /Telegram API unreachable/i,
      );
    });

    await user.click(within(confirmDialog).getByRole('button', { name: /cancel/i }));

    // Poll remains Live and unarchived in Active Polls
    const stillActiveCard = screen.getByTestId('poll-card-poll-live-fail');
    expect(within(stillActiveCard).getByText('Live')).toBeInTheDocument();
  });

  it('permanently deletes an archived poll and all >500 matching rawUpdates after confirmation without affecting other polls', async () => {
    const user = userEvent.setup();

    const archivedPoll: V2Poll = {
      id: 'poll-archived-bulk',
      messageId: 400,
      chatId: '-1001111111111',
      question: 'Old Poll With 560 Updates',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 1, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 1, 15, 0, 0),
      archived: true,
      archivedAt: Date.UTC(2026, 11, 2, 12, 0, 0),
      rosterPlayers: {},
      sessionPlayerOrder: { 0: [] },
    };

    const otherActivePoll: V2Poll = {
      id: 'poll-keep',
      messageId: 401,
      chatId: '-1001111111111',
      question: 'Keep This Poll',
      options: [{ text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      archived: false,
      rosterPlayers: {},
      sessionPlayerOrder: { 0: [] },
    };

    const bulkRawUpdates = Array.from({ length: 560 }, (_, idx) => ({
      update_id: idx + 1,
      poll_answer: {
        poll_id: archivedPoll.id,
        user: { id: 1000 + idx, first_name: `Voter ${idx}` },
        option_ids: [0],
      },
    }));
    bulkRawUpdates.push(
      {
        update_id: 9001,
        poll_answer: {
          poll_id: otherActivePoll.id,
          user: { id: 1, first_name: 'Keep 1' },
          option_ids: [0],
        },
      },
      {
        update_id: 9002,
        poll_answer: {
          poll_id: otherActivePoll.id,
          user: { id: 2, first_name: 'Keep 2' },
          option_ids: [0],
        },
      },
    );

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: '', lastUpdateId: 9002 },
      v2Polls: [archivedPoll, otherActivePoll],
      rawUpdates: bulkRawUpdates,
    });

    render(<V2App adapters={adapters} />);

    // Open Archived view
    await user.click(screen.getByRole('button', { name: /archived/i }));
    const archivedCard = screen.getByTestId('poll-card-poll-archived-bulk');

    // First click Delete Permanently, then Cancel -> nothing deleted
    await user.click(within(archivedCard).getByRole('button', { name: /delete permanently/i }));
    const firstDialog = screen.getByRole('dialog', { name: /permanently delete poll/i });
    await user.click(within(firstDialog).getByRole('button', { name: /cancel/i }));

    expect(screen.getByTestId('poll-card-poll-archived-bulk')).toBeInTheDocument();
    expect(await adapters.store.getRawUpdatesForPoll(archivedPoll.id)).toHaveLength(560);

    // Click Delete Permanently again and confirm
    await user.click(within(archivedCard).getByRole('button', { name: /delete permanently/i }));
    const deleteDialog = screen.getByRole('dialog', { name: /permanently delete poll/i });
    await user.click(within(deleteDialog).getByRole('button', { name: /delete permanently/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-archived-bulk')).not.toBeInTheDocument();
    });

    // Both v2Polls document and all 560 rawUpdates are deleted; unrelated poll & updates remain
    expect(await adapters.store.getRawUpdatesForPoll(archivedPoll.id)).toHaveLength(0);
    expect(await adapters.store.getRawUpdatesForPoll(otherActivePoll.id)).toHaveLength(2);

    let remainingPolls: V2Poll[] = [];
    const unsub = adapters.store.subscribeV2Polls((polls) => {
      remainingPolls = polls;
    });
    unsub();
    expect(remainingPolls.map((poll) => poll.id)).toEqual([otherActivePoll.id]);
  });

  it('hides Import from Legacy when legacy polls only contain finalized or already-imported polls', () => {
    const existingV2Poll: V2Poll = {
      id: 'poll-already-v2',
      messageId: 500,
      chatId: '-1001111111111',
      question: 'Already Imported Poll',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const legacyAlreadyImported: LegacyPoll = {
      id: 'poll-already-v2',
      messageId: 500,
      question: 'Already Imported Poll',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      isStopped: false,
    };

    const legacyFinalized: LegacyPoll = {
      id: 'poll-legacy-finalized',
      messageId: 501,
      question: 'Finalized Legacy Poll',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB2', price2h: 220 }],
      createdAt: Date.UTC(2026, 11, 9, 12, 0, 0),
      isStopped: true,
      sentSummaries: [
        {
          messageId: 999,
          chatId: '-1001111111111',
          text: '<b>Summary</b>',
          users: [{ userId: 1, name: 'Alice', total: 20, paid: true }],
          timestamp: Date.UTC(2026, 11, 9, 18, 0, 0),
        },
      ],
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: '', tgChatId: '-1002222222222', lastUpdateId: 0 },
      v2Polls: [existingV2Poll],
      legacyPolls: [legacyAlreadyImported, legacyFinalized],
    });

    render(<V2App adapters={adapters} />);

    expect(screen.queryByRole('button', { name: /import from legacy/i })).not.toBeInTheDocument();
  });

  it('imports Live and Stopped legacy polls with pre-filled tgChatId, replays shared rawUpdates for Live polls, and normalizes Fallback Option + manual IDs', async () => {
    const user = userEvent.setup();
    const syntheticManualId = 1_735_000_123_456;

    const legacyLive: LegacyPoll = {
      id: 'legacy-live-1',
      messageId: 601,
      question: 'Legacy Live Tuesday',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
        { text: FALLBACK_OPTION_TEXT, price2h: 220 },
      ],
      createdAt: Date.UTC(2026, 11, 11, 12, 0, 0),
      isStopped: false,
    };

    const legacyStopped: LegacyPoll = {
      id: 'legacy-stopped-1',
      messageId: 602,
      question: 'Legacy Stopped Thursday',
      options: [{ text: 'Thu 12/17 | 8PM - 10PM | MS4', price2h: 180 }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      isStopped: true,
      voterAnswers: {
        42: {
          userId: 42,
          name: 'Alice',
          username: 'alice',
          optionIds: [0],
          votedAt: 10,
        },
        [syntheticManualId]: {
          userId: syntheticManualId,
          name: 'Walk-in Sam',
          username: null,
          optionIds: [0],
          votedAt: 20,
        },
      },
      optionVoterOrder: {
        0: [syntheticManualId, 42],
      },
    };

    const legacyFinalized: LegacyPoll = {
      id: 'legacy-finalized-excluded',
      messageId: 603,
      question: 'Excluded Finalized Poll',
      options: [{ text: 'Mon 12/14 | 8PM - 10PM | VB1', price2h: 220 }],
      createdAt: Date.UTC(2026, 11, 8, 12, 0, 0),
      isStopped: true,
      sentSummaries: [
        {
          messageId: 700,
          chatId: '-1002222222222',
          text: '<b>Summary</b>',
          users: [],
          timestamp: Date.UTC(2026, 11, 8, 18, 0, 0),
        },
      ],
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: '', tgChatId: '-1002222222222', lastUpdateId: 20 },
      legacyPolls: [legacyLive, legacyStopped, legacyFinalized],
      rawUpdates: [
        {
          update_id: 10,
          poll_answer: {
            poll_id: legacyLive.id,
            user: { id: 1, first_name: 'Alice', username: 'alice' },
            option_ids: [0],
          },
        },
        {
          update_id: 11,
          poll_answer: {
            poll_id: legacyLive.id,
            user: { id: 2, first_name: 'Bob' },
            option_ids: [1],
          },
        },
      ],
    });

    render(<V2App adapters={adapters} />);

    // Open Import from Legacy modal
    await user.click(screen.getByRole('button', { name: /import from legacy/i }));

    const importDialog = screen.getByRole('dialog', { name: /import from legacy/i });
    expect(within(importDialog).getByText('Legacy Live Tuesday')).toBeInTheDocument();
    expect(within(importDialog).getByText('Legacy Stopped Thursday')).toBeInTheDocument();
    expect(within(importDialog).queryByText('Excluded Finalized Poll')).not.toBeInTheDocument();

    // Target Chat ID is pre-filled from settings/telegram.tgChatId
    const chatIdInput = within(importDialog).getByLabelText(/target chat id/i);
    expect(chatIdInput).toHaveValue('-1002222222222');

    // Import the Live legacy poll using pre-filled tgChatId
    const liveRow = within(importDialog).getByTestId('legacy-import-row-legacy-live-1');
    await user.click(within(liveRow).getByRole('button', { name: /^import$/i }));

    // Live poll disappears from modal list and immediately replays shared rawUpdates in Active Polls
    await waitFor(() => {
      expect(
        within(importDialog).queryByTestId('legacy-import-row-legacy-live-1'),
      ).not.toBeInTheDocument();
    });

    // Change Target Chat ID for the Stopped legacy poll, then import it
    await user.clear(chatIdInput);
    await user.type(chatIdInput, '-1001111111111');
    const stoppedRow = within(importDialog).getByTestId('legacy-import-row-legacy-stopped-1');
    await user.click(within(stoppedRow).getByRole('button', { name: /^import$/i }));

    // Last importable poll imported -> modal closes and Import button disappears
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /import from legacy/i })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /import from legacy/i })).not.toBeInTheDocument();

    // Verify Live imported poll in Active Polls immediately shows replayed votes from rawUpdates
    const importedLiveCard = screen.getByTestId('poll-card-legacy-live-1');
    expect(within(importedLiveCard).getByText('Live')).toBeInTheDocument();
    expect(within(importedLiveCard).getByText(/2 voters\b/i)).toBeInTheDocument();

    // Open Live imported poll detail to verify courtPrice, live FCFS replay, and Fallback Option
    await user.click(importedLiveCard);
    const liveDetail = screen.getByRole('dialog', { name: /Legacy Live Tuesday/i });
    const session0 = within(liveDetail).getByTestId('live-session-0');
    expect(within(session0).getByText('$220.00')).toBeInTheDocument();
    expect(within(session0).getByText('Alice')).toBeInTheDocument();

    const fallbackSection = within(liveDetail).getByTestId('fallback-option-context');
    expect(within(fallbackSection).getByText(FALLBACK_OPTION_TEXT)).toBeInTheDocument();
    expect(within(fallbackSection).getByText('Bob')).toBeInTheDocument();

    // Close detail modal
    await user.click(within(liveDetail).getByRole('button', { name: /close/i }));

    // Verify Stopped imported poll card & persisted normalized V2Poll state
    const importedStoppedCard = screen.getByTestId('poll-card-legacy-stopped-1');
    expect(within(importedStoppedCard).getByText('Stopped')).toBeInTheDocument();
    expect(within(importedStoppedCard).getByText(/2 voters\b/i)).toBeInTheDocument();

    let savedPolls: V2Poll[] = [];
    const unsub = adapters.store.subscribeV2Polls((polls) => {
      savedPolls = polls;
    });
    unsub();

    const persistedLive = savedPolls.find((p) => p.id === 'legacy-live-1');
    expect(persistedLive?.chatId).toBe('-1002222222222');
    expect(persistedLive?.options[0]?.courtPrice).toBe(220);
    expect(persistedLive?.options[1]).toEqual({ text: FALLBACK_OPTION_TEXT, isFallback: true });

    const persistedStopped = savedPolls.find((p) => p.id === 'legacy-stopped-1');
    expect(persistedStopped?.chatId).toBe('-1001111111111');
    expect(persistedStopped?.options[0]?.courtPrice).toBe(180);
    expect(persistedStopped?.rosterPlayers?.tg_42?.telegramUserId).toBe(42);

    const manualSam = Object.values(persistedStopped?.rosterPlayers ?? {}).find(
      (entry) => entry.name === 'Walk-in Sam',
    );
    expect(manualSam).toBeDefined();
    expect(manualSam?.playerId).toMatch(/^manual_/);
    expect(manualSam?.isManual).toBe(true);
    expect(manualSam?.telegramUserId).toBeUndefined();
    expect(persistedStopped?.sessionPlayerOrder?.[0]).toEqual([manualSam?.playerId, 'tg_42']);
  });

  it('renders archived Stopped and Finalized polls strictly read-only until returned to Active Polls', async () => {
    const user = userEvent.setup();

    const archivedStoppedPoll: V2Poll = {
      id: 'poll-archived-stopped-ro',
      messageId: 701,
      chatId: '-1001111111111',
      question: 'Archived Stopped Inspection',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
        { text: FALLBACK_OPTION_TEXT, isFallback: true },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: true,
      archivedAt: Date.UTC(2026, 11, 10, 16, 0, 0),
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Alice',
          username: 'alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 2,
          name: 'Bob',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
        tg_3: {
          playerId: 'tg_3',
          telegramUserId: 3,
          name: 'Charlie',
          optionIds: [0],
          optionVotedAt: { 0: 3 },
        },
      },
      sessionPlayerOrder: { 0: ['tg_1', 'tg_2', 'tg_3'] },
    };

    const archivedFinalizedPoll: V2Poll = {
      id: 'poll-archived-finalized-ro',
      messageId: 702,
      chatId: '-1001111111111',
      question: 'Archived Finalized Inspection',
      options: [{ text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 120, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 9, 12, 0, 0),
      stage: 'finalized',
      stoppedAt: Date.UTC(2026, 11, 9, 15, 0, 0),
      finalizedAt: Date.UTC(2026, 11, 9, 16, 0, 0),
      archived: true,
      archivedAt: Date.UTC(2026, 11, 9, 17, 0, 0),
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Alice',
          username: 'alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: ['tg_1'] },
      paymentSummary: {
        messageId: 1001,
        chatId: '-1001111111111',
        title: '💰 Summary Payments',
        instructions: 'Zelle: 555-1234',
        rows: [
          {
            id: 'tg_1',
            playerId: 'tg_1',
            telegramUserId: 1,
            name: 'Alice',
            username: 'alice',
            amount: 40,
            paid: true,
          },
          {
            id: 'tg_2',
            playerId: 'tg_2',
            telegramUserId: 2,
            name: 'Bob',
            amount: 40,
            paid: false,
          },
        ],
        hasMissingPriceWarning: false,
        renderedText: '<b>💰 Summary Payments</b>',
        sentAt: Date.UTC(2026, 11, 9, 16, 0, 0),
        updatedAt: Date.UTC(2026, 11, 9, 16, 0, 0),
      },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [archivedStoppedPoll, archivedFinalizedPoll],
    });

    render(<V2App adapters={adapters} />);

    // Open Archived Polls view
    await user.click(screen.getByRole('button', { name: /archived/i }));

    // 1. Archived Stopped poll is read-only: clear banner, no RosterPreparationView, no PublishPreviewSection
    await user.click(screen.getByTestId('poll-card-poll-archived-stopped-ro'));
    const stoppedDialog = screen.getByRole('dialog', { name: /Archived Stopped Inspection/i });
    expect(within(stoppedDialog).getByTestId('archived-readonly-banner')).toHaveTextContent(
      /return.*active polls/i,
    );
    expect(within(stoppedDialog).queryByTestId('roster-preparation-view')).not.toBeInTheDocument();
    expect(within(stoppedDialog).queryByTestId('publish-preview-section')).not.toBeInTheDocument();
    expect(
      within(stoppedDialog).queryByRole('button', { name: /publish & finalize/i }),
    ).not.toBeInTheDocument();
    expect(within(stoppedDialog).queryByLabelText(/court price/i)).not.toBeInTheDocument();
    // Still shows read-only voter breakdown
    const archivedSession0 = within(stoppedDialog).getByTestId('archived-session-0');
    expect(within(archivedSession0).getByText('Alice')).toBeInTheDocument();
    expect(within(archivedSession0).getByText('Bob')).toBeInTheDocument();

    // Return Stopped poll to Active Polls -> becomes editable & publishable again
    await user.click(within(stoppedDialog).getByRole('button', { name: /return to active/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // 2. Archived Finalized poll is read-only: clear banner, read-only payment summary, no mutable controls
    await user.click(screen.getByTestId('poll-card-poll-archived-finalized-ro'));
    const finalizedDialog = screen.getByRole('dialog', { name: /Archived Finalized Inspection/i });
    expect(within(finalizedDialog).getByTestId('archived-readonly-banner')).toHaveTextContent(
      /return.*active polls/i,
    );
    expect(within(finalizedDialog).queryByTestId('payment-tracker-view')).not.toBeInTheDocument();
    expect(within(finalizedDialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(
      within(finalizedDialog).queryByRole('button', { name: /mark .* paid/i }),
    ).not.toBeInTheDocument();
    expect(
      within(finalizedDialog).queryByRole('button', { name: /add player/i }),
    ).not.toBeInTheDocument();
    // Read-only summary still displays payment state & original breakdown
    expect(within(finalizedDialog).getByText('💰 Summary Payments')).toBeInTheDocument();
    expect(within(finalizedDialog).getByText(/Total to collect: \$80\.00/)).toBeInTheDocument();
    expect(within(finalizedDialog).getByText('Bob')).toBeInTheDocument();
    await user.click(within(finalizedDialog).getByRole('button', { name: /return to active/i }));

    // Switch back to Active Polls -> verify both unlocked cleanly
    await user.click(screen.getByRole('button', { name: /^active$/i }));

    await user.click(screen.getByTestId('poll-card-poll-archived-stopped-ro'));
    const activeStoppedDialog = screen.getByRole('dialog', { name: /Archived Stopped Inspection/i });
    expect(within(activeStoppedDialog).getByTestId('roster-preparation-view')).toBeInTheDocument();
    expect(within(activeStoppedDialog).getByTestId('publish-preview-section')).toBeInTheDocument();
    await user.click(within(activeStoppedDialog).getByRole('button', { name: /close/i }));

    await user.click(screen.getByTestId('poll-card-poll-archived-finalized-ro'));
    const activeFinalizedDialog = screen.getByRole('dialog', {
      name: /Archived Finalized Inspection/i,
    });
    expect(within(activeFinalizedDialog).getByTestId('payment-tracker-view')).toBeInTheDocument();
  });

  it('deletes the mirrored or imported legacy poll document on permanent delete so it cannot reappear in Import from Legacy', async () => {
    const user = userEvent.setup();

    const archivedMirroredPoll: V2Poll = {
      id: 'poll-mirrored-delete',
      messageId: 801,
      chatId: '-1001111111111',
      question: 'Mirrored Poll To Delete',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: true,
      archivedAt: Date.UTC(2026, 11, 10, 16, 0, 0),
      rosterPlayers: {},
      sessionPlayerOrder: { 0: [] },
    };

    const legacyMirror: LegacyPoll = {
      id: archivedMirroredPoll.id,
      messageId: 801,
      question: 'Mirrored Poll To Delete',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB1', price2h: 220 }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      isStopped: true,
      voterAnswers: {},
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: '', tgChatId: '-1001111111111', lastUpdateId: 0 },
      v2Polls: [archivedMirroredPoll],
      legacyPolls: [legacyMirror],
    });

    let latestLegacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((polls) => {
      latestLegacyPolls = polls;
    });

    render(<V2App adapters={adapters} />);

    // Before permanent delete, poll is already in v2Polls so Import from Legacy is hidden
    expect(screen.queryByRole('button', { name: /import from legacy/i })).not.toBeInTheDocument();

    // Switch to Archived view and permanently delete the poll
    await user.click(screen.getByRole('button', { name: /archived/i }));
    const archivedCard = screen.getByTestId('poll-card-poll-mirrored-delete');
    await user.click(within(archivedCard).getByRole('button', { name: /delete permanently/i }));
    const deleteDialog = screen.getByRole('dialog', { name: /permanently delete poll/i });
    await user.click(within(deleteDialog).getByRole('button', { name: /delete permanently/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('poll-card-poll-mirrored-delete')).not.toBeInTheDocument();
    });

    // Legacy mirror doc was deleted too -> Import from Legacy MUST NOT reappear!
    expect(latestLegacyPolls).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: /^active$/i }));
    expect(screen.queryByRole('button', { name: /import from legacy/i })).not.toBeInTheDocument();

    unsubLegacy();
  });
});
