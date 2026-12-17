import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS } from './constants';
import type { AuthUser, Player, V2Poll } from './types';
import { V2App } from './V2App';

const ORGANIZER: AuthUser = {
  uid: 'uid-organizer',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

function readCurrentPlayers(
  adapters: ReturnType<typeof createInMemoryAdapters>,
): Player[] {
  let latest: Player[] = [];
  const unsub = adapters.store.subscribeV2Players((list) => {
    latest = list;
  });
  unsub();
  return latest;
}

describe('V2App — Central Player Directory Management Modal (#16)', () => {
  it('keeps main workspace tabs strictly Active Polls and Create Poll, opens Players modal from top-right header, supports search, badges, add, and Escape layering', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Players: [
        {
          id: 'tg_456789',
          telegramUserId: 456789,
          name: 'Dana Telegram',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'manual_sam',
          name: 'Sam Manual',
          username: 'sam_vb',
          createdAt: 1200,
          updatedAt: 1200,
        },
      ],
    });

    render(<V2App adapters={adapters} />);

    // Main workspace tabs remain strictly Active Polls and Create Poll
    const main = screen.getByRole('main');
    const tabBar = main.firstElementChild as HTMLElement;
    const tabButtons = within(tabBar).getAllByRole('button');
    expect(tabButtons.map((btn) => btn.textContent?.trim())).toEqual([
      'Active Polls',
      'Create Poll',
    ]);

    // Compact Players button sits in the top-right header beside Settings
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('button', { name: /settings/i })).toBeInTheDocument();
    const playersButton = within(header).getByRole('button', { name: /players/i });
    await user.click(playersButton);

    const dialog = screen.getByRole('dialog', { name: /players/i });

    // Visual distinction between Telegram-backed and Manual Players
    const danaRow = within(dialog).getByTestId('directory-player-tg_456789');
    expect(within(danaRow).getByText('Telegram')).toBeInTheDocument();
    expect(within(danaRow).getByText(/456789/)).toBeInTheDocument();

    const samRow = within(dialog).getByTestId('directory-player-manual_sam');
    expect(within(samRow).getByText('Manual')).toBeInTheDocument();
    expect(within(samRow).getByText('@sam_vb')).toBeInTheDocument();

    // Live search by name, @handle, and Telegram User ID
    const searchInput = within(dialog).getByLabelText(/search players/i);
    await user.type(searchInput, '456789');
    expect(within(dialog).getByTestId('directory-player-tg_456789')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('directory-player-manual_sam')).not.toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, '@sam');
    expect(within(dialog).getByTestId('directory-player-manual_sam')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('directory-player-tg_456789')).not.toBeInTheDocument();

    await user.clear(searchInput);

    // Add Player rejects invalid Telegram User ID inline
    await user.type(within(dialog).getByLabelText(/new player name/i), 'Bad ID Player');
    await user.type(
      within(dialog).getByLabelText(/new player telegram user id/i),
      '1000000000000',
    );
    await user.click(within(dialog).getByRole('button', { name: /add player/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/telegram user id/i);

    // Add valid Player with numeric Telegram User ID -> stored under tg_<id>
    await user.clear(within(dialog).getByLabelText(/new player name/i));
    await user.type(within(dialog).getByLabelText(/new player name/i), 'Nina New');
    await user.clear(within(dialog).getByLabelText(/new player telegram user id/i));
    await user.type(within(dialog).getByLabelText(/new player telegram user id/i), '987654');
    await user.click(within(dialog).getByRole('button', { name: /add player/i }));

    await waitFor(() => {
      expect(within(dialog).getByTestId('directory-player-tg_987654')).toBeInTheDocument();
    });
    expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_987654')).toMatchObject({
      id: 'tg_987654',
      telegramUserId: 987654,
      name: 'Nina New',
    });

    // Escape closes the Players modal
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: /players/i })).not.toBeInTheDocument();
  });

  it('edits manual Player (promoting manual_* to tg_<id>) and keeps Telegram-backed telegramUserId read-only', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Players: [
        {
          id: 'manual_alex',
          name: 'Alex Walkin',
          createdAt: 500,
          updatedAt: 500,
        },
        {
          id: 'tg_202',
          telegramUserId: 202,
          name: 'Bob Telegram',
          username: 'bob_old',
          createdAt: 600,
          updatedAt: 600,
        },
      ],
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    // Edit manual Player -> add @handle and numeric Telegram User ID -> promoted to tg_303
    const manualRow = within(dialog).getByTestId('directory-player-manual_alex');
    await user.click(within(manualRow).getByRole('button', { name: /edit alex walkin/i }));

    const nameInput = within(manualRow).getByLabelText(/edit player name/i);
    const handleInput = within(manualRow).getByLabelText(/edit player handle/i);
    const idInput = within(manualRow).getByLabelText(/edit player telegram user id/i);

    await user.clear(nameInput);
    await user.type(nameInput, 'Alex Promoted');
    await user.type(handleInput, '@alex_p');
    await user.type(idInput, '303');
    await user.click(within(manualRow).getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(within(dialog).getByTestId('directory-player-tg_303')).toBeInTheDocument();
      expect(within(dialog).queryByTestId('directory-player-manual_alex')).not.toBeInTheDocument();
    });

    const playersAfterPromote = readCurrentPlayers(adapters);
    expect(playersAfterPromote.find((p) => p.id === 'manual_alex')).toBeUndefined();
    expect(playersAfterPromote.find((p) => p.id === 'tg_303')).toMatchObject({
      id: 'tg_303',
      telegramUserId: 303,
      name: 'Alex Promoted',
      username: 'alex_p',
      customName: true,
      createdAt: 500,
    });

    // Edit Telegram-backed Player -> telegramUserId is read-only; name & handle save cleanly
    const bobRow = within(dialog).getByTestId('directory-player-tg_202');
    await user.click(within(bobRow).getByRole('button', { name: /edit bob telegram/i }));

    const bobIdInput = within(bobRow).getByLabelText(/edit player telegram user id/i);
    expect(bobIdInput).toHaveAttribute('readonly');
    expect(bobIdInput).toHaveValue('202');

    const bobNameInput = within(bobRow).getByLabelText(/edit player name/i);
    const bobHandleInput = within(bobRow).getByLabelText(/edit player handle/i);
    await user.clear(bobNameInput);
    await user.type(bobNameInput, 'Bob Custom');
    await user.clear(bobHandleInput);
    await user.type(bobHandleInput, 'bob_new');
    await user.click(within(bobRow).getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_202')).toMatchObject({
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Bob Custom',
        username: 'bob_new',
        customName: true,
      });
    });
  });

  it('prompts an explicit in-app merge confirmation on @handle/ID collision, respects nested Escape, and consolidates duplicates cleanly', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Players: [
        {
          id: 'manual_bob',
          name: 'Bob Local',
          createdAt: 300,
          updatedAt: 300,
        },
        {
          id: 'tg_202',
          telegramUserId: 202,
          name: 'Robert Telegram',
          username: 'bob_vb',
          createdAt: 900,
          updatedAt: 900,
        },
      ],
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    // Edit manual_bob so its @handle collides with tg_202
    const manualRow = within(dialog).getByTestId('directory-player-manual_bob');
    await user.click(within(manualRow).getByRole('button', { name: /edit bob local/i }));
    await user.type(within(manualRow).getByLabelText(/edit player handle/i), '@BOB_VB');
    await user.click(within(manualRow).getByRole('button', { name: /^save$/i }));

    // Nested ConfirmModal opens asking to merge
    const confirmDialog = screen.getByRole('dialog', { name: /merge duplicate players/i });
    expect(within(confirmDialog).getByText(/robert telegram/i)).toBeInTheDocument();

    // Pressing Escape closes ONLY the confirmation modal, keeping Players modal open!
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: /merge duplicate players/i })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /players/i })).toBeInTheDocument();
    expect(readCurrentPlayers(adapters)).toHaveLength(2);

    // Save again and confirm merge
    await user.click(within(manualRow).getByRole('button', { name: /^save$/i }));
    const confirmDialog2 = screen.getByRole('dialog', { name: /merge duplicate players/i });
    await user.click(within(confirmDialog2).getByRole('button', { name: /merge players/i }));

    await waitFor(() => {
      expect(readCurrentPlayers(adapters)).toHaveLength(1);
    });

    expect(readCurrentPlayers(adapters)).toEqual([
      expect.objectContaining({
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Bob Local',
        username: 'bob_vb',
        customName: true,
        createdAt: 300,
      }),
    ]);
  });

  it('preserves an organizer-edited display name on a Telegram-backed Player across subsequent Telegram poll vote syncs while updating @handle', async () => {
    const user = userEvent.setup();
    const livePoll: V2Poll = {
      id: 'poll-custom-name',
      messageId: 400,
      chatId: '-1001111111111',
      question: 'Custom Name Sync Poll',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [livePoll],
      v2Players: [],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 1,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 77, first_name: 'Alexander', last_name: 'Volkov', username: 'alex_old' },
        option_ids: [0],
      },
    });

    render(<V2App adapters={adapters} />);

    // Initial vote sync creates tg_77
    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_77')).toMatchObject({
        id: 'tg_77',
        telegramUserId: 77,
        name: 'Alexander Volkov',
        username: 'alex_old',
      });
    });

    // Organizer edits tg_77's display name in Manage Players modal
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });
    const alexRow = within(dialog).getByTestId('directory-player-tg_77');
    await user.click(within(alexRow).getByRole('button', { name: /edit alexander volkov/i }));
    const nameInput = within(alexRow).getByLabelText(/edit player name/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'Alex (Setter)');
    await user.click(within(alexRow).getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_77')).toMatchObject({
        name: 'Alex (Setter)',
        customName: true,
        username: 'alex_old',
      });
    });

    await user.keyboard('{Escape}');

    // Subsequent Telegram poll vote arrives with different Telegram name AND new @handle
    adapters.controls.enqueueTelegramUpdate({
      update_id: 2,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 77, first_name: 'Alexander', last_name: 'Updated', username: 'alex_new' },
        option_ids: [0],
      },
    });

    await user.click(screen.getByRole('button', { name: /refresh/i }));

    // Custom organizer name is preserved while @handle updates to alex_new
    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_77')).toMatchObject({
        id: 'tg_77',
        telegramUserId: 77,
        name: 'Alex (Setter)',
        username: 'alex_new',
        customName: true,
      });
    });
  });

  it('deletes a Player via in-app confirmation without mutating historical v2Polls snapshots and keeps them deleted', async () => {
    const user = userEvent.setup();
    const historicalPoll: V2Poll = {
      id: 'poll-finalized-hist',
      messageId: 500,
      chatId: '-1001111111111',
      question: 'Historical Finalized Poll',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB1', courtPrice: 200, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 8, 12, 0, 0),
      stage: 'finalized',
      stoppedAt: Date.UTC(2026, 11, 8, 14, 0, 0),
      finalizedAt: Date.UTC(2026, 11, 8, 15, 0, 0),
      archived: false,
      rosterPlayers: {
        tg_77: {
          playerId: 'tg_77',
          telegramUserId: 77,
          name: 'Alice Snapshot',
          username: 'alice_snap',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
      },
      sessionPlayerOrder: { 0: ['tg_77'] },
      paymentSummary: {
        messageId: 501,
        chatId: '-1001111111111',
        title: 'Summary',
        instructions: 'Zelle',
        rows: [
          {
            id: 'tg_77',
            playerId: 'tg_77',
            telegramUserId: 77,
            name: 'Alice Snapshot',
            username: 'alice_snap',
            amount: 200,
            paid: false,
          },
        ],
        hasMissingPriceWarning: false,
        renderedText: 'Summary',
        sentAt: Date.UTC(2026, 11, 8, 15, 0, 0),
        updatedAt: Date.UTC(2026, 11, 8, 15, 0, 0),
      },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [historicalPoll],
      v2Players: [
        {
          id: 'tg_77',
          telegramUserId: 77,
          name: 'Alice Snapshot',
          username: 'alice_snap',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'manual_keep',
          name: 'Keep Me',
          createdAt: 1100,
          updatedAt: 1100,
        },
      ],
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    const aliceRow = within(dialog).getByTestId('directory-player-tg_77');
    await user.click(within(aliceRow).getByRole('button', { name: /delete alice snapshot/i }));

    const confirmDialog = screen.getByRole('dialog', { name: /delete player/i });
    await user.click(within(confirmDialog).getByRole('button', { name: /delete player/i }));

    await waitFor(() => {
      expect(within(dialog).queryByTestId('directory-player-tg_77')).not.toBeInTheDocument();
    });

    // tg_77 stays deleted (NOT re-created by V2App auto-reconciliation from historicalPoll)
    expect(readCurrentPlayers(adapters).map((p) => p.id)).toEqual(['manual_keep']);

    // Historical poll snapshot is completely untouched
    const pollAfter = await adapters.store.getV2Poll('poll-finalized-hist');
    expect(pollAfter?.rosterPlayers?.tg_77?.name).toBe('Alice Snapshot');
    expect(pollAfter?.paymentSummary?.rows[0]?.name).toBe('Alice Snapshot');
  });

  it('rejects duplicate Add Player entries inline and merges collisions on Telegram User ID cleanly', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Players: [
        {
          id: 'tg_888',
          telegramUserId: 888,
          name: 'Olga Telegram',
          username: 'olga_tg',
          createdAt: 900,
          updatedAt: 900,
        },
        {
          id: 'manual_olga',
          name: 'Olga Manual',
          createdAt: 400,
          updatedAt: 400,
        },
      ],
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    // Attempting to add a Player with an existing Telegram User ID shows inline alert without duplicating
    await user.type(within(dialog).getByLabelText(/new player name/i), 'Olga Dup');
    await user.type(within(dialog).getByLabelText(/new player telegram user id/i), '888');
    await user.click(within(dialog).getByRole('button', { name: /add player/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already exists/i);
    expect(readCurrentPlayers(adapters)).toHaveLength(2);

    // Editing manual_olga to add Telegram User ID 888 triggers merge confirmation and preserves olga_tg handle & earliest createdAt
    const manualRow = within(dialog).getByTestId('directory-player-manual_olga');
    await user.click(within(manualRow).getByRole('button', { name: /edit olga manual/i }));
    await user.type(within(manualRow).getByLabelText(/edit player telegram user id/i), '888');
    await user.click(within(manualRow).getByRole('button', { name: /^save$/i }));

    const confirmDialog = screen.getByRole('dialog', { name: /merge duplicate players/i });
    expect(within(confirmDialog).getByText(/telegram user id/i)).toBeInTheDocument();
    await user.click(within(confirmDialog).getByRole('button', { name: /merge players/i }));

    await waitFor(() => {
      expect(readCurrentPlayers(adapters)).toHaveLength(1);
    });
    expect(readCurrentPlayers(adapters)).toEqual([
      expect.objectContaining({
        id: 'tg_888',
        telegramUserId: 888,
        name: 'Olga Manual',
        username: 'olga_tg',
        customName: true,
        createdAt: 400,
      }),
    ]);
  });

  it('keeps deleted Players deleted and organizer-edited @handles intact across full page reload while still reconciling genuinely new Telegram votes', async () => {
    const user = userEvent.setup();
    const historicalPoll: V2Poll = {
      id: 'poll-hist-reload',
      messageId: 600,
      chatId: '-1001111111111',
      question: 'Historical Poll Before Reload',
      options: [{ text: 'Mon 12/14 | 8PM - 10PM | VB1', courtPrice: 200, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 7, 12, 0, 0),
      stage: 'finalized',
      stoppedAt: Date.UTC(2026, 11, 7, 14, 0, 0),
      finalizedAt: Date.UTC(2026, 11, 7, 15, 0, 0),
      archived: false,
      rosterPlayers: {
        tg_77: {
          playerId: 'tg_77',
          telegramUserId: 77,
          name: 'Deleted Voter',
          username: 'deleted_old',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
        tg_88: {
          playerId: 'tg_88',
          telegramUserId: 88,
          name: 'Bob Historical',
          username: 'bob_hist',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
      },
      sessionPlayerOrder: { 0: ['tg_77', 'tg_88'] },
    };

    const livePoll: V2Poll = {
      id: 'poll-live-reload',
      messageId: 601,
      chatId: '-1001111111111',
      question: 'Live Poll Across Reload',
      options: [{ text: 'Wed 12/16 | 8PM - 10PM | VB1', courtPrice: 200, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'live',
      archived: false,
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 10 },
      v2Polls: [historicalPoll, livePoll],
      rawUpdates: [
        {
          update_id: 9,
          poll_answer: {
            poll_id: livePoll.id,
            user: { id: 77, first_name: 'Deleted', last_name: 'Voter', username: 'deleted_live' },
            option_ids: [0],
          },
        },
        {
          update_id: 10,
          poll_answer: {
            poll_id: livePoll.id,
            user: { id: 88, first_name: 'Bob', last_name: 'Live', username: 'bob_stale' },
            option_ids: [0],
          },
        },
      ],
      v2Players: [
        {
          id: 'tg_77',
          telegramUserId: 77,
          name: 'Deleted Voter',
          username: 'deleted_live',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'tg_88',
          telegramUserId: 88,
          name: 'Bob Live',
          username: 'bob_stale',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    });

    // Session 1: Delete tg_77 and edit tg_88's name & @handle
    const firstRender = render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    // Delete tg_77
    const deletedRow = within(dialog).getByTestId('directory-player-tg_77');
    await user.click(within(deletedRow).getByRole('button', { name: /delete deleted voter/i }));
    const confirmDelete = screen.getByRole('dialog', { name: /delete player/i });
    await user.click(within(confirmDelete).getByRole('button', { name: /delete player/i }));
    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_77')).toBeUndefined();
    });

    // Edit tg_88's display name and @handle
    const bobRow = within(dialog).getByTestId('directory-player-tg_88');
    await user.click(within(bobRow).getByRole('button', { name: /edit bob live/i }));
    const bobNameInput = within(bobRow).getByLabelText(/edit player name/i);
    const bobHandleInput = within(bobRow).getByLabelText(/edit player handle/i);
    await user.clear(bobNameInput);
    await user.type(bobNameInput, 'Bob (Libero)');
    await user.clear(bobHandleInput);
    await user.type(bobHandleInput, '@bob_manual_edit');
    await user.click(within(bobRow).getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_88')).toMatchObject({
        name: 'Bob (Libero)',
        username: 'bob_manual_edit',
        customName: true,
      });
    });

    // Simulate a full page reload (unmount + fresh mount against the same persisted adapters)
    firstRender.unmount();
    render(<V2App adapters={adapters} />);

    await waitFor(() => {
      expect(screen.getByTestId('poll-card-poll-live-reload')).toBeInTheDocument();
    });

    // Flush microtasks/effects and confirm deleted tg_77 did NOT resurrect and tg_88's @handle did NOT revert
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_77')).toBeUndefined();
    expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_88')).toMatchObject({
      id: 'tg_88',
      telegramUserId: 88,
      name: 'Bob (Libero)',
      username: 'bob_manual_edit',
      customName: true,
    });

    // Now a genuinely NEW Telegram poll vote arrives after reload:
    // - tg_88 updates @handle to bob_fresh while preserving customName: true ('Bob (Libero)')
    // - brand-new voter tg_99 is discovered in v2Players
    adapters.controls.enqueueTelegramUpdate({
      update_id: 11,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 88, first_name: 'Robert', last_name: 'Telegram', username: 'bob_fresh' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 12,
      poll_answer: {
        poll_id: livePoll.id,
        user: { id: 99, first_name: 'Cara', last_name: 'New', username: 'cara_new' },
        option_ids: [0],
      },
    });

    await user.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => {
      const playersAfterSync = readCurrentPlayers(adapters);
      expect(playersAfterSync.find((p) => p.id === 'tg_77')).toBeUndefined();
      expect(playersAfterSync.find((p) => p.id === 'tg_88')).toMatchObject({
        id: 'tg_88',
        telegramUserId: 88,
        name: 'Bob (Libero)',
        username: 'bob_fresh',
        customName: true,
      });
      expect(playersAfterSync.find((p) => p.id === 'tg_99')).toMatchObject({
        id: 'tg_99',
        telegramUserId: 99,
        name: 'Cara New',
        username: 'cara_new',
      });
    });
  });

  it('consolidates matching manual @handle into tg_<id> without duplicates when adding a Player with a new Telegram ID in Manage Players and PlayerPicker, and rejects conflicting Telegram handles', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-dedup-picker',
      messageId: 700,
      chatId: '-1001111111111',
      question: 'Dedup Picker Poll',
      options: [{ text: 'Thu 12/17 | 8PM - 10PM | VB1', courtPrice: 120, isFallback: false }],
      createdAt: Date.UTC(2026, 11, 10, 12, 0, 0),
      stage: 'stopped',
      stoppedAt: Date.UTC(2026, 11, 10, 14, 0, 0),
      archived: false,
      rosterPlayers: {},
      sessionPlayerOrder: { 0: [] },
    };

    const adapters = createInMemoryAdapters({
      user: ORGANIZER,
      telegramSettings: { tgBotToken: 'test-token', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
      v2Players: [
        {
          id: 'manual_alice',
          name: 'Alice Guest',
          username: 'alice_vb',
          createdAt: 400,
          updatedAt: 400,
        },
        {
          id: 'manual_bob',
          name: 'Bob Guest',
          username: 'bob_vb',
          createdAt: 450,
          updatedAt: 450,
        },
      ],
    });

    render(<V2App adapters={adapters} />);

    // 1. In Manage Players modal: add Alice with @alice_vb + Telegram ID 555 -> prompts ConfirmModal, then promotes manual_alice to tg_555 with zero duplicates
    await user.click(screen.getByRole('button', { name: /players/i }));
    const dialog = screen.getByRole('dialog', { name: /players/i });

    await user.type(within(dialog).getByLabelText(/new player name/i), 'Alice Promoted');
    await user.type(within(dialog).getByLabelText(/new player handle/i), '@ALICE_VB');
    await user.type(within(dialog).getByLabelText(/new player telegram user id/i), '555');
    await user.click(within(dialog).getByRole('button', { name: /add player/i }));

    const mergeConfirm = screen.getByRole('dialog', { name: /merge duplicate players/i });
    expect(within(mergeConfirm).getByText(/alice guest/i)).toBeInTheDocument();
    expect(readCurrentPlayers(adapters).find((p) => p.id === 'manual_alice')).toBeDefined();
    await user.click(within(mergeConfirm).getByRole('button', { name: /merge players/i }));

    await waitFor(() => {
      const players = readCurrentPlayers(adapters);
      expect(players.find((p) => p.id === 'manual_alice')).toBeUndefined();
      expect(players.filter((p) => p.username?.toLowerCase() === 'alice_vb')).toHaveLength(1);
      expect(players.find((p) => p.id === 'tg_555')).toMatchObject({
        id: 'tg_555',
        telegramUserId: 555,
        name: 'Alice Promoted',
        username: 'ALICE_VB',
        createdAt: 400,
      });
    });

    // 2. Trying to add a different Telegram ID (999) with @alice_vb (already owned by tg_555) is rejected inline
    await user.type(within(dialog).getByLabelText(/new player name/i), 'Impostor');
    await user.type(within(dialog).getByLabelText(/new player handle/i), '@alice_vb');
    await user.type(within(dialog).getByLabelText(/new player telegram user id/i), '999');
    await user.click(within(dialog).getByRole('button', { name: /add player/i }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(/alice_vb/i);
    expect(readCurrentPlayers(adapters).find((p) => p.id === 'tg_999')).toBeUndefined();

    await user.keyboard('{Escape}');

    // 3. In PlayerPicker (Roster Preparation): add Bob with @bob_vb + Telegram ID 666 -> promotes manual_bob to tg_666 with zero duplicates
    await user.click(screen.getByTestId('poll-card-poll-dedup-picker'));
    const pollDialog = screen.getByRole('dialog');
    const session0 = within(pollDialog).getByTestId('stopped-session-0');
    await user.click(within(session0).getByRole('button', { name: /add player to thu 12\/17/i }));
    const picker = within(session0).getByTestId('player-picker');

    await user.type(within(picker).getByLabelText(/manual player name/i), 'Bob Promoted');
    await user.type(within(picker).getByLabelText(/manual player handle/i), '@bob_vb');
    await user.type(within(picker).getByLabelText(/manual player telegram user id/i), '666');
    await user.click(within(picker).getByRole('button', { name: /add manual player/i }));

    await waitFor(() => {
      const players = readCurrentPlayers(adapters);
      expect(players.find((p) => p.id === 'manual_bob')).toBeUndefined();
      expect(players.filter((p) => p.username?.toLowerCase() === 'bob_vb')).toHaveLength(1);
      expect(players.find((p) => p.id === 'tg_666')).toMatchObject({
        id: 'tg_666',
        telegramUserId: 666,
        name: 'Bob Promoted',
        username: 'bob_vb',
        createdAt: 450,
      });
    });
  });
});
