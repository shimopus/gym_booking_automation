import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, FALLBACK_OPTION_TEXT } from './constants';
import type { AuthUser, Player, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

describe('V2App — Central Player Directory & Unified Post-Stop Roster Preparation', () => {
  it('automatically records Telegram voters in v2Players and merges matching manual Player @handles without duplicates', async () => {
    const livePoll: V2Poll = {
      id: 'poll-dir-sync',
      messageId: 100,
      chatId: '-1001111111111',
      question: 'Directory Sync Game',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [livePoll],
      v2Players: [
        {
          id: 'manual_alex',
          name: 'Alex Guest',
          username: 'Alex_V',
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      ],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 1,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 77, first_name: 'Alexander', last_name: 'Volkov', username: 'alex_v' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 2,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 88, first_name: 'Maya', username: 'maya_tg' },
        option_ids: [0],
      },
    });

    let latestPlayers: Player[] = [];
    const unsubPlayers = adapters.store.subscribeV2Players((list) => {
      latestPlayers = list;
    });

    render(<V2App adapters={adapters} />);

    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-dir-sync')).toHaveTextContent(/2 voters/i);
    });

    await waitFor(() => {
      expect(latestPlayers).toHaveLength(2);
      expect(latestPlayers.find((p) => p.id === 'manual_alex')).toBeUndefined();
      expect(latestPlayers.find((p) => p.id === 'tg_77')).toMatchObject({
        id: 'tg_77',
        telegramUserId: 77,
        name: 'Alexander Volkov',
        username: 'alex_v',
        createdAt: 1_000,
      });
      expect(latestPlayers.find((p) => p.id === 'tg_88')).toMatchObject({
        id: 'tg_88',
        telegramUserId: 88,
        name: 'Maya',
        username: 'maya_tg',
      });
    });

    unsubPlayers();
  });

  it('on a Stopped poll, toggles Session include/exclude, auto-saves Court Price edits, excludes Fallback Options, and recalculates $0.50-ceiling splits live', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-stopped-calc',
      messageId: 200,
      chatId: '-1001111111111',
      question: 'Stopped Roster Math',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 100, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 110, isFallback: false },
        { text: FALLBACK_OPTION_TEXT, isFallback: true },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: false,
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Alice',
          username: 'alice',
          optionIds: [0, 1],
          optionVotedAt: { 0: 1, 1: 4 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 2,
          name: 'Bob',
          username: 'bob',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
        tg_3: {
          playerId: 'tg_3',
          telegramUserId: 3,
          name: 'Charlie',
          optionIds: [0, 1],
          optionVotedAt: { 0: 3, 1: 5 },
        },
        tg_4: {
          playerId: 'tg_4',
          telegramUserId: 4,
          name: 'Dana',
          username: 'dana',
          optionIds: [1],
          optionVotedAt: { 1: 6 },
        },
        tg_5: {
          playerId: 'tg_5',
          telegramUserId: 5,
          name: 'Eve Fallback',
          optionIds: [2],
          optionVotedAt: { 2: 7 },
        },
      },
      sessionPlayerOrder: {
        0: ['tg_1', 'tg_2', 'tg_3'],
        1: ['tg_1', 'tg_3', 'tg_4'],
        2: ['tg_5'],
      },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByTestId('poll-card-poll-stopped-calc'));
    const dialog = screen.getByRole('dialog');

    // Initial split: Session 0 = $100/3 -> $33.50, Session 1 = $110/3 -> $37.00
    // Alice & Charlie: $70.50, Bob: $33.50, Dana: $37.00, Total to collect: $211.50
    // Eve Fallback MUST NOT appear in Cost Split Summary
    const costSummary = within(dialog).getByTestId('roster-cost-summary');
    expect(within(costSummary).getByText(/\$211\.50/)).toBeInTheDocument();
    expect(within(costSummary).getByTestId('player-cost-tg_1')).toHaveTextContent('$70.50');
    expect(within(costSummary).getByTestId('player-cost-tg_2')).toHaveTextContent('$33.50');
    expect(within(costSummary).getByTestId('player-cost-tg_4')).toHaveTextContent('$37.00');
    expect(within(costSummary).queryByText('Eve Fallback')).not.toBeInTheDocument();

    // Fallback Option appears only in informational context and has no include checkbox
    const fallbackContext = within(dialog).getByTestId('fallback-option-context');
    expect(within(fallbackContext).getByText(FALLBACK_OPTION_TEXT)).toBeInTheDocument();
    expect(within(fallbackContext).getByText('Eve Fallback')).toBeInTheDocument();
    expect(within(fallbackContext).queryByRole('checkbox')).not.toBeInTheDocument();

    // Edit Session 0 Court Price from 100 -> 120 ($120/3 = $40.00 -> Alice $77.00, Bob $40.00, Total $231.00)
    const session0 = within(dialog).getByTestId('stopped-session-0');
    const priceInput0 = within(session0).getByLabelText(/court price/i);
    await user.clear(priceInput0);
    await user.type(priceInput0, '120');

    await waitFor(() => {
      expect(within(costSummary).getByTestId('player-cost-tg_1')).toHaveTextContent('$77.00');
      expect(within(costSummary).getByTestId('player-cost-tg_2')).toHaveTextContent('$40.00');
      expect(within(costSummary).getByText(/\$231\.00/)).toBeInTheDocument();
    });

    // Close and reopen modal -> verify Court Price edit auto-saved to v2Polls!
    await user.click(within(dialog).getByRole('button', { name: /close/i }));
    await user.click(screen.getByTestId('poll-card-poll-stopped-calc'));
    const reopenedDialog = screen.getByRole('dialog');
    const reopenedSession0 = within(reopenedDialog).getByTestId('stopped-session-0');
    expect(within(reopenedSession0).getByLabelText(/court price/i)).toHaveValue(120);

    // Exclude Session 1 -> Dana drops out of Cost Split Summary, Alice & Charlie drop to $40.00, Total $120.00
    const session1 = within(reopenedDialog).getByTestId('stopped-session-1');
    const includeToggle1 = within(session1).getByRole('checkbox', { name: /include session/i });
    expect(includeToggle1).toBeChecked();
    await user.click(includeToggle1);

    const reopenedSummary = within(reopenedDialog).getByTestId('roster-cost-summary');
    await waitFor(() => {
      expect(includeToggle1).not.toBeChecked();
      expect(within(reopenedSummary).queryByTestId('player-cost-tg_4')).not.toBeInTheDocument();
      expect(within(reopenedSummary).getByTestId('player-cost-tg_1')).toHaveTextContent('$40.00');
      expect(within(reopenedSummary).getByText(/\$120\.00/)).toBeInTheDocument();
    });
  });

  it('reorders Players, unselects/re-selects voters, adds other-Session voters and Central Player Directory Players, and creates reusable manual Players inline', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-roster-edit',
      messageId: 300,
      chatId: '-1001111111111',
      question: 'Roster Editing Game',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 110, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 120, isFallback: false },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: false,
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
          username: 'bob',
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
        tg_4: {
          playerId: 'tg_4',
          telegramUserId: 4,
          name: 'Dana',
          username: 'dana_other',
          optionIds: [1],
          optionVotedAt: { 1: 4 },
        },
      },
      sessionPlayerOrder: {
        0: ['tg_1', 'tg_2', 'tg_3'],
        1: ['tg_4'],
      },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
      v2Players: [
        {
          id: 'tg_99',
          telegramUserId: 99,
          name: 'Zoe Veteran',
          username: 'zoe_vb',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });

    let latestPlayers: Player[] = [];
    const unsubPlayers = adapters.store.subscribeV2Players((list) => {
      latestPlayers = list;
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByTestId('poll-card-poll-roster-edit'));
    const dialog = screen.getByRole('dialog');
    const session0 = within(dialog).getByTestId('stopped-session-0');
    const costSummary = within(dialog).getByTestId('roster-cost-summary');

    // 1. Reorder Charlie earlier in Session 0: [Alice, Bob, Charlie] -> [Alice, Charlie, Bob]
    await user.click(
      within(session0).getByRole('button', {
        name: /move charlie earlier in tue 12\/15/i,
      }),
    );

    await waitFor(() => {
      const chips = within(session0).getAllByTestId('roster-player-chip');
      expect(chips.map((el) => el.getAttribute('data-player-id'))).toEqual([
        'tg_1',
        'tg_3',
        'tg_2',
      ]);
    });

    // 2. Unselect Bob from Session 0 -> share jumps from $37.00 ($110/3) to $55.00 ($110/2), Bob removed from Cost Split Summary
    await user.click(
      within(session0).getByRole('button', {
        name: /unselect bob from tue 12\/15/i,
      }),
    );

    await waitFor(() => {
      const bobChip = within(session0)
        .getAllByTestId('roster-player-chip')
        .find((el) => el.getAttribute('data-player-id') === 'tg_2');
      expect(bobChip).toHaveAttribute('data-selected', 'false');
      expect(within(session0).getByText('$55.00 / player')).toBeInTheDocument();
      expect(within(costSummary).queryByTestId('player-cost-tg_2')).not.toBeInTheDocument();
    });

    // Re-select Bob -> returns to $37.00 / player and back in Cost Split Summary
    await user.click(
      within(session0).getByRole('button', {
        name: /select bob for tue 12\/15/i,
      }),
    );

    await waitFor(() => {
      expect(within(session0).getByText('$37.00 / player')).toBeInTheDocument();
      expect(within(costSummary).getByTestId('player-cost-tg_2')).toHaveTextContent('$37.00');
    });

    // 3. Open Add Player on Session 0: pick Dana (other-session voter), search & pick Zoe (@zoe_vb), and add new manual Player Sam
    await user.click(
      within(session0).getByRole('button', { name: /add player to tue 12\/15/i }),
    );
    const picker0 = within(session0).getByTestId('player-picker');

    // Add Dana from "Voted for Another Session"
    const otherSection = within(picker0).getByTestId('picker-other-sessions');
    await user.click(within(otherSection).getByRole('button', { name: /dana/i }));

    await waitFor(() => {
      // Session 0 now has 4 players: $110 / 4 = $27.50
      expect(within(session0).getByText('$27.50 / player')).toBeInTheDocument();
    });

    // Search Central Player Directory by handle "@zoe" and add Zoe Veteran
    const searchInput0 = within(picker0).getByLabelText(/search players/i);
    await user.type(searchInput0, '@zoe');
    const dirSection0 = within(picker0).getByTestId('picker-directory');
    await user.click(within(dirSection0).getByRole('button', { name: /zoe veteran/i }));

    await waitFor(() => {
      // Session 0 now has 5 players: $110 / 5 = $22.00
      expect(within(session0).getByText('$22.00 / player')).toBeInTheDocument();
    });

    // Add new manual Player Sam Walkin (@sam_w) inline
    await user.type(within(picker0).getByLabelText(/manual player name/i), 'Sam Walkin');
    await user.type(within(picker0).getByLabelText(/manual player handle/i), '@sam_w');
    await user.click(within(picker0).getByRole('button', { name: /add manual player/i }));

    // Immediately saved to Central Player Directory (`v2Players`) and added to Session 0 (6 players: $110/6 = $18.50)
    await waitFor(() => {
      expect(
        latestPlayers.find((p) => p.name === 'Sam Walkin' && p.username === 'sam_w'),
      ).toBeDefined();
      expect(within(session0).getByText('$18.50 / player')).toBeInTheDocument();
    });

    // 4. Open Add Player on Session 1 -> Sam Walkin is immediately reusable without re-entering!
    const session1 = within(dialog).getByTestId('stopped-session-1');
    await user.click(
      within(session1).getByRole('button', { name: /add player to thu 12\/17/i }),
    );
    const picker1 = within(session1).getByTestId('player-picker');
    await user.type(within(picker1).getByLabelText(/search players/i), 'sam_w');
    await user.click(within(picker1).getByRole('button', { name: /sam walkin/i }));

    // Session 1 now has Dana + Sam Walkin (2 players: $120 / 2 = $60.00)
    // Sam Walkin plays Session 0 ($18.50) + Session 1 ($60.00) = $78.50
    await waitFor(() => {
      expect(within(session1).getByText('$60.00 / player')).toBeInTheDocument();
      const samPlayer = latestPlayers.find((p) => p.name === 'Sam Walkin');
      expect(samPlayer).toBeDefined();
      expect(within(costSummary).getByTestId(`player-cost-${samPlayer!.id}`)).toHaveTextContent(
        '$78.50',
      );
    });

    unsubPlayers();
  });

  it('shows a missing-price note when an included Session has cleared/$0 Court Price and still lists its Players at $0', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-missing-price',
      messageId: 400,
      chatId: '-1001111111111',
      question: 'TBD Price Game',
      options: [{ text: 'Fri 12/18 | 8PM - 10PM | VB3', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: false,
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Alice',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: ['tg_1'] },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByTestId('poll-card-poll-missing-price'));
    const dialog = screen.getByRole('dialog');
    const session0 = within(dialog).getByTestId('stopped-session-0');

    await user.clear(within(session0).getByLabelText(/court price/i));

    const costSummary = within(dialog).getByTestId('roster-cost-summary');
    await waitFor(() => {
      expect(within(session0).getByText(/missing price/i)).toBeInTheDocument();
      expect(within(costSummary).getByTestId('player-cost-tg_1')).toHaveTextContent('$0.00');
      expect(within(costSummary).getByText(/Total to collect: \$0\.00/)).toBeInTheDocument();
    });
  });

  it('does not clobber multi-digit Court Price typing while async store saves are still pending', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-async-price',
      messageId: 401,
      chatId: '-1001111111111',
      question: 'Async Latency Price Game',
      options: [{ text: 'Sat 12/19 | 8PM - 10PM | VB1', courtPrice: 100, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: false,
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Alice',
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

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
    });

    // Delay every poll transaction behind a manual gate to simulate slow Firestore round-trips
    const pendingFlushes: Array<() => void> = [];
    const originalTx = adapters.store.updateV2PollTransaction.bind(adapters.store);
    adapters.store.updateV2PollTransaction = (pollId, updater) =>
      new Promise((resolve, reject) => {
        pendingFlushes.push(() => {
          originalTx(pollId, updater).then(resolve, reject);
        });
      });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByTestId('poll-card-poll-async-price'));
    const dialog = screen.getByRole('dialog');
    const session0 = within(dialog).getByTestId('stopped-session-0');
    const priceInput = within(session0).getByLabelText(/court price/i);

    // Clear and type 1, 2, 5 rapidly -> debounced, so no per-keystroke store commits fire yet
    await user.clear(priceInput);
    expect(priceInput).toHaveValue(null);

    await user.type(priceInput, '1');
    expect(priceInput).toHaveValue(1);

    await user.type(priceInput, '2');
    expect(priceInput).toHaveValue(12);

    await user.type(priceInput, '5');
    expect(priceInput).toHaveValue(125);
    expect(pendingFlushes).toHaveLength(0);

    // Blur flushes the pending price commit immediately -> still displays 125 while commit is in flight
    await user.tab();
    expect(priceInput).toHaveValue(125);
    expect(pendingFlushes).toHaveLength(1);

    // Flush delayed Firestore commit -> final persisted value is 125 ($125/3 -> $42.00, total $126.00)
    while (pendingFlushes.length > 0) {
      const flush = pendingFlushes.shift()!;
      flush();
    }

    const costSummary = within(dialog).getByTestId('roster-cost-summary');
    await waitFor(() => {
      expect(priceInput).toHaveValue(125);
      expect(within(session0).getByText('$42.00 / player')).toBeInTheDocument();
      expect(within(costSummary).getByText(/Total to collect: \$126\.00/)).toBeInTheDocument();
    });

    // Debounced commit without blur: typing 150 waits ~300ms then enqueues 1 commit without clobbering
    await user.clear(priceInput);
    await user.type(priceInput, '150');
    expect(priceInput).toHaveValue(150);
    await waitFor(() => {
      expect(pendingFlushes).toHaveLength(1);
    });
    expect(priceInput).toHaveValue(150);

    while (pendingFlushes.length > 0) {
      const flush = pendingFlushes.shift()!;
      flush();
    }

    await waitFor(() => {
      expect(priceInput).toHaveValue(150);
      expect(within(session0).getByText('$50.00 / player')).toBeInTheDocument();
      expect(within(costSummary).getByText(/Total to collect: \$150\.00/)).toBeInTheDocument();
    });
  });

  it('supports optional Telegram User ID for manual Players in PlayerPicker (validation, search, tg_<id> storage, reuse, Telegram HTML links, and future vote reconciliation)', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-manual-tgid',
      messageId: 500,
      chatId: '-1001111111111',
      question: 'Manual Telegram ID Game',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 60, isFallback: false },
      ],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 15, 0, 0),
      archived: false,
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
    };

    const livePoll: V2Poll = {
      id: 'poll-future-vote',
      messageId: 501,
      chatId: '-1001111111111',
      question: 'Future Vote Poll',
      options: [{ text: 'Sat 12/19 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 11, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll, livePoll],
      v2Players: [
        {
          id: 'tg_555444',
          telegramUserId: 555444,
          name: 'Existing Handleless',
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });

    let latestPlayers: Player[] = [];
    const unsubPlayers = adapters.store.subscribeV2Players((list) => {
      latestPlayers = list;
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByTestId('poll-card-poll-manual-tgid'));
    const dialog = screen.getByRole('dialog');
    const session0 = within(dialog).getByTestId('stopped-session-0');

    // Open PlayerPicker on Session 0 (note: Picker must not use a nested <form>)
    await user.click(within(session0).getByRole('button', { name: /add player to tue 12\/15/i }));
    const picker = within(session0).getByTestId('player-picker');
    expect(picker.querySelector('form')).toBeNull();

    // 1. Search by Telegram User ID prefix finds handle-less directory Player and displays ID clearly
    const searchInput = within(picker).getByLabelText(/search players/i);
    await user.type(searchInput, '5554');
    const dirSection = within(picker).getByTestId('picker-directory');
    const existingBtn = within(dirSection).getByRole('button', { name: /Existing Handleless/i });
    expect(existingBtn).toHaveTextContent('555444');
    await user.clear(searchInput);

    // 2. Reject invalid Telegram User IDs with clear inline validation error (never saves)
    const nameInput = within(picker).getByLabelText(/manual player name/i);
    const handleInput = within(picker).getByLabelText(/manual player handle/i);
    const tgIdInput = within(picker).getByLabelText(/manual player telegram user id/i);
    const addButton = within(picker).getByRole('button', { name: /add manual player/i });

    for (const invalidId of ['abc', '0', '-42', '12.5', '1000000000000']) {
      await user.clear(nameInput);
      await user.clear(tgIdInput);
      await user.type(nameInput, 'Invalid Guest');
      await user.type(tgIdInput, invalidId);
      await user.click(addButton);

      const alert = within(picker).getByRole('alert');
      expect(alert).toHaveTextContent(/Telegram User ID/i);
      expect(latestPlayers.some((p) => p.name === 'Invalid Guest')).toBe(false);
    }

    // 3. Create manual Player with valid Telegram User ID (and no @handle) -> saved under tg_<id>
    await user.clear(nameInput);
    await user.clear(tgIdInput);
    await user.type(nameInput, 'Igor <NoHandle>');
    await user.type(tgIdInput, '789012');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      const saved = latestPlayers.find((p) => p.id === 'tg_789012');
      expect(saved).toMatchObject({
        id: 'tg_789012',
        telegramUserId: 789012,
        name: 'Igor <NoHandle>',
      });
      expect('username' in (saved ?? {})).toBe(false);
    });

    // 4. Create manual Player with BOTH @handle and Telegram User ID -> saved under tg_<id>, Telegram prefers Name (@handle)
    await user.type(nameInput, 'Kate Both');
    await user.type(handleInput, '@kate_vb');
    await user.type(tgIdInput, '345678');
    await user.click(addButton);

    await waitFor(() => {
      expect(latestPlayers.find((p) => p.id === 'tg_345678')).toMatchObject({
        id: 'tg_345678',
        telegramUserId: 345678,
        name: 'Kate Both',
        username: 'kate_vb',
      });
    });

    // 5. Attempting to create a manual Player with an already-existing Telegram User ID (555444) reuses Existing Handleless without duplicate
    const countBeforeReuse = latestPlayers.length;
    await user.type(nameInput, 'Duplicate Name');
    await user.type(tgIdInput, '555444');
    await user.click(addButton);

    await waitFor(() => {
      const chips = within(session0).getAllByTestId('roster-player-chip');
      expect(chips.some((chip) => chip.getAttribute('data-player-id') === 'tg_555444')).toBe(true);
    });
    expect(latestPlayers).toHaveLength(countBeforeReuse);
    expect(latestPlayers.filter((p) => p.telegramUserId === 555444)).toHaveLength(1);

    // Exclude Session 1 (empty) so Session 0 (4 players) can publish cleanly
    const session1 = within(dialog).getByTestId('stopped-session-1');
    await user.click(within(session1).getByRole('checkbox', { name: /include session/i }));

    // Verify Live Lineup & Payment Summary previews show link styling for handle-less Igor & Existing Handleless
    const lineupPreview = within(dialog).getByTestId('lineup-preview-0');
    const igorLineupSpan = within(lineupPreview).getByText('Igor <NoHandle>');
    expect(igorLineupSpan.className).toContain('underline');

    const summaryPreview = within(dialog).getByTestId('payment-summary-preview');
    const igorSummarySpan = within(summaryPreview).getByText('Igor <NoHandle>');
    expect(igorSummarySpan.className).toContain('underline');

    // Publish & Finalize -> verify sent Telegram HTML has <a href="tg://user?id=..."> for handle-less manual Players and Name (@handle) for Kate Both
    await user.click(within(dialog).getByRole('button', { name: /Publish & Finalize/i }));

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const [lineupMsg, summaryMsg] = adapters.controls.getSentMessages();
    expect(lineupMsg.text).toContain('<a href="tg://user?id=789012">Igor &lt;NoHandle&gt;</a>');
    expect(lineupMsg.text).toContain('<a href="tg://user?id=555444">Existing Handleless</a>');
    expect(lineupMsg.text).toContain('Kate Both (@kate_vb)');
    expect(lineupMsg.text).not.toContain('tg://user?id=345678');

    expect(summaryMsg.text).toContain(
      '<a href="tg://user?id=789012">Igor &lt;NoHandle&gt;</a>: <b>$22.50</b> ❌',
    );
    expect(summaryMsg.text).toContain(
      '<a href="tg://user?id=555444">Existing Handleless</a>: <b>$22.50</b> ❌',
    );
    expect(summaryMsg.text).toContain('Kate Both (@kate_vb): <b>$22.50</b> ❌');

    // 6. Later Telegram poll vote from user 789012 reconciles cleanly into the same tg_789012 record without duplicates
    await user.click(within(dialog).getByRole('button', { name: /close/i }));
    adapters.controls.enqueueTelegramUpdate({
      update_id: 99,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 789012, first_name: 'Igor', last_name: 'Real', username: 'igor_real' },
        option_ids: [0],
      },
    });
    await user.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => {
      const matching = latestPlayers.filter((p) => p.telegramUserId === 789012);
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({
        id: 'tg_789012',
        telegramUserId: 789012,
        name: 'Igor Real',
        username: 'igor_real',
      });
    });

    unsubPlayers();
  });
});
