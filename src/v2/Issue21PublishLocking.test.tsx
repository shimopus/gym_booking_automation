import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS } from './constants';
import { formatLineupHtml } from './domain/telegramFormatter';
import type { V2AppSettings, V2Poll } from './types';
import { V2App } from './V2App';

function makeSettings(): V2AppSettings {
  return {
    ...DEFAULT_V2_SETTINGS,
    savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
    activeChatId: '-1001234567890',
    paymentInstructions: 'Zelle: 555-0100',
    organizerHandles: ['org_handle'],
  };
}

function makeStoppedPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll_ui_1',
    messageId: 100,
    chatId: '-1001234567890',
    question: 'Weekly Court Sign-Up',
    options: [
      { text: 'Tue 7pm - VB1', courtPrice: 120, isFallback: false },
      { text: 'Thu 7pm - VB2', courtPrice: 120, isFallback: false },
    ],
    createdAt: 1000,
    stage: 'stopped',
    stoppedAt: 2000,
    archived: false,
    rosterPlayers: {
      tg_101: {
        playerId: 'tg_101',
        telegramUserId: 101,
        name: 'Alice & Bob',
        username: 'alice_tg',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1001, 1: 1001 },
      },
      tg_102: {
        playerId: 'tg_102',
        telegramUserId: 102,
        name: 'Carlos',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1002, 1: 1002 },
      },
      tg_103: {
        playerId: 'tg_103',
        telegramUserId: 103,
        name: 'Eve',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1003, 1: 1003 },
      },
      tg_104: {
        playerId: 'tg_104',
        telegramUserId: 104,
        name: 'Dana',
        optionIds: [0],
        optionVotedAt: { 0: 1004 },
      },
    },
    sessionPlayerOrder: {
      0: ['tg_101', 'tg_102', 'tg_103', 'tg_104'],
      1: ['tg_101', 'tg_102', 'tg_103'],
    },
    unselectedSessionPlayers: {
      0: ['tg_104'],
    },
    ...overrides,
  };
}

describe('Issue #21 UI locking mid-publish & partial-publish Session locks', () => {
  it('locks modal dismissal, Archive button, and Roster controls mid-publish, then locks sent Sessions after partial failure', async () => {
    const poll = makeStoppedPoll();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: makeSettings(),
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [poll],
    });

    const origSendMessage = adapters.telegram.sendMessage.bind(adapters.telegram);
    let resolveSecondSend!: (value: Awaited<ReturnType<typeof origSendMessage>>) => void;
    let sendCallCount = 0;

    adapters.telegram.sendMessage = async (params) => {
      sendCallCount += 1;
      if (sendCallCount === 1) {
        return origSendMessage(params);
      }
      return new Promise((resolve) => {
        resolveSecondSend = resolve;
      });
    };

    render(<V2App adapters={adapters} />);

    const pollTrigger = await screen.findByText('Weekly Court Sign-Up');
    fireEvent.click(pollTrigger);

    const dialog = await screen.findByRole('dialog');
    const publishButton = within(dialog).getByRole('button', {
      name: /Publish & Finalize/i,
    });
    fireEvent.click(publishButton);

    // Wait until publishing is in flight
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /Publishing\.\.\./i })).toBeDisabled();
    });

    // Modal Close button, Archive button, Escape, and backdrop click must all be locked
    const closeButton = within(dialog).getByRole('button', { name: 'Close' });
    const archiveButton = within(dialog).getByRole('button', { name: 'Archive' });
    expect(closeButton).toBeDisabled();
    expect(archiveButton).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // All Roster controls on both Sessions must be disabled while publishing
    const session0 = within(dialog).getByTestId('stopped-session-0');
    const session1 = within(dialog).getByTestId('stopped-session-1');

    expect(within(session0).getByLabelText('Include session Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Court Price for Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Add Player to Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Unselect Alice & Bob from Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Move Alice & Bob later in Tue 7pm - VB1')).toBeDisabled();

    expect(within(session1).getByLabelText('Include session Thu 7pm - VB2')).toBeDisabled();
    expect(within(session1).getByLabelText('Court Price for Thu 7pm - VB2')).toBeDisabled();
    expect(within(session1).getByLabelText('Add Player to Thu 7pm - VB2')).toBeDisabled();

    // Fail the second Lineup send (partial publish failure!)
    resolveSecondSend({
      ok: false,
      error: { code: 'network', message: 'Simulated network timeout' },
    });

    await waitFor(() => {
      expect(within(dialog).getByText(/Simulated network timeout/i)).toBeInTheDocument();
    });

    // Modal dismissal and Archive unlock after failure
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled();

    // Session 0 (Lineup already sent) MUST stay locked with "Lineup Sent · Locked" badge
    expect(within(session0).getByText('Lineup Sent · Locked')).toBeInTheDocument();
    expect(within(session0).getByLabelText('Include session Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Court Price for Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Add Player to Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Unselect Alice & Bob from Tue 7pm - VB1')).toBeDisabled();
    expect(within(session0).getByLabelText('Move Alice & Bob later in Tue 7pm - VB1')).toBeDisabled();

    // Session 1 (unsent) MUST be unlocked for edits before retry
    expect(within(session1).queryByText('Lineup Sent · Locked')).not.toBeInTheDocument();
    expect(within(session1).getByLabelText('Include session Thu 7pm - VB2')).toBeEnabled();
    expect(within(session1).getByLabelText('Court Price for Thu 7pm - VB2')).toBeEnabled();
    expect(within(session1).getByLabelText('Add Player to Thu 7pm - VB2')).toBeEnabled();
    expect(within(session1).getByLabelText('Unselect Alice & Bob from Thu 7pm - VB2')).toBeEnabled();
  });

  it('shows actual published Lineup player lists and Post-Stop Roster breakdown in active and archived Finalized polls', async () => {
    const lineupHtml = formatLineupHtml('Tue 7pm - VB1', [
      { name: 'Alice & Bob', username: 'alice_tg' },
      { name: 'Carlos', telegramUserId: 102 },
      { name: 'Eve' },
    ]);

    const activeFinalized = makeStoppedPoll({
      id: 'poll_final_active',
      question: 'Active Finalized Poll',
      stage: 'finalized',
      finalizedAt: 3000,
      excludedSessionIndices: [1],
      publishedLineups: [
        {
          optionIndex: 0,
          messageId: 501,
          chatId: '-1001234567890',
          text: lineupHtml,
          sentAt: 2900,
        },
      ],
      paymentSummary: {
        messageId: 502,
        chatId: '-1001234567890',
        title: 'Summary',
        instructions: 'Zelle: 555-0100',
        rows: [
          { id: 'tg_101', playerId: 'tg_101', telegramUserId: 101, name: 'Alice & Bob', username: 'alice_tg', amount: 40, paid: false },
          { id: 'tg_102', playerId: 'tg_102', telegramUserId: 102, name: 'Carlos', amount: 40, paid: true },
          { id: 'tg_103', playerId: 'tg_103', telegramUserId: 103, name: 'Eve', amount: 40, paid: false },
        ],
        hasMissingPriceWarning: false,
        renderedText: 'Summary',
        sentAt: 2950,
        updatedAt: 2950,
      },
    });

    const archivedFinalized: V2Poll = {
      ...activeFinalized,
      id: 'poll_final_archived',
      question: 'Archived Finalized Poll',
      archived: true,
      archivedAt: 4000,
    };

    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: makeSettings(),
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [activeFinalized, archivedFinalized],
    });

    render(<V2App adapters={adapters} />);

    // 1. Inspect Active Finalized Poll
    fireEvent.click(await screen.findByText('Active Finalized Poll'));
    const activeDialog = await screen.findByRole('dialog');

    // Actual numbered player list from PublishedLineup.text is visible (not only title pill)
    const publishedSection = within(activeDialog).getByTestId('published-lineups-section');
    expect(within(publishedSection).getByText('Tue 7pm - VB1')).toBeInTheDocument();
    expect(within(publishedSection).getByText('1. Alice & Bob (@alice_tg)')).toBeInTheDocument();
    expect(within(publishedSection).getByText('2. Carlos')).toBeInTheDocument();
    expect(within(publishedSection).getByText('3. Eve')).toBeInTheDocument();

    // Expand Post-Stop Roster Breakdown
    const toggleBreakdown = within(activeDialog).getByRole('button', {
      name: /Post-Stop Roster Breakdown/i,
    });
    fireEvent.click(toggleBreakdown);

    const breakdown = within(activeDialog).getByTestId('post-stop-roster-breakdown');
    const finalSession0 = within(breakdown).getByTestId('finalized-session-0');
    const finalSession1 = within(breakdown).getByTestId('finalized-session-1');

    expect(within(finalSession0).getByText('Included')).toBeInTheDocument();
    expect(within(finalSession1).getByText('Excluded')).toBeInTheDocument();

    // Distinguishes selected vs unselected Player (Dana was unselected on Session 0)
    const danaChip = within(finalSession0).getByText('Dana').closest('[data-selected]');
    expect(danaChip).toHaveAttribute('data-selected', 'false');
    expect(within(finalSession0).getByText('Unselected')).toBeInTheDocument();

    const eveChip = within(finalSession0).getByText('Eve').closest('[data-selected]');
    expect(eveChip).toHaveAttribute('data-selected', 'true');

    // Close and inspect Archived Finalized Poll
    fireEvent.click(within(activeDialog).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: /Archived/i }));
    fireEvent.click(await screen.findByText('Archived Finalized Poll'));

    const archivedDialog = await screen.findByRole('dialog');
    const archivedPublished = within(archivedDialog).getByTestId('published-lineups-section');
    expect(within(archivedPublished).getByText('1. Alice & Bob (@alice_tg)')).toBeInTheDocument();
    expect(within(archivedPublished).getByText('2. Carlos')).toBeInTheDocument();
    expect(within(archivedPublished).getByText('3. Eve')).toBeInTheDocument();

    const archivedBreakdown = within(archivedDialog).getByTestId('post-stop-roster-breakdown');
    expect(within(within(archivedBreakdown).getByTestId('finalized-session-0')).getByText('Included')).toBeInTheDocument();
    expect(within(within(archivedBreakdown).getByTestId('finalized-session-1')).getByText('Excluded')).toBeInTheDocument();
    expect(within(within(archivedBreakdown).getByTestId('finalized-session-0')).getByText('Unselected')).toBeInTheDocument();
  });
});
