import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS } from './constants';
import type { Player, V2AppSettings, V2Poll } from './types';
import { V2App } from './V2App';

const ALLOWLISTED_USER = {
  uid: 'uid-admin',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

function readCurrentV2Settings(
  adapters: ReturnType<typeof createInMemoryAdapters>,
): V2AppSettings | null {
  let latest: V2AppSettings | null = null;
  const unsub = adapters.store.subscribeV2Settings((value) => {
    latest = value;
  });
  unsub();
  return latest;
}

function readCurrentV2Players(
  adapters: ReturnType<typeof createInMemoryAdapters>,
): Player[] {
  let latest: Player[] = [];
  const unsub = adapters.store.subscribeV2Players((value) => {
    latest = value;
  });
  unsub();
  return latest;
}

describe('V2App — Configurable Settings & Shared Bot Connection', () => {
  it('displays clean defaults (no personal/group data) and existing shared Bot Token when v2Settings/app is absent', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: {
        tgBotToken: '123456:existing-shared-token',
        tgChatId: '-1001111111111',
        lastUpdateId: 42,
      },
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByRole('button', { name: /settings/i }));

    const dialog = screen.getByRole('dialog', { name: /settings/i });

    expect(within(dialog).getByLabelText(/telegram bot token/i)).toHaveValue(
      '123456:existing-shared-token',
    );

    // No personal/group saved chats seeded by default
    expect(within(dialog).getByText(/no saved chats yet/i)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/chat label for/i)).not.toBeInTheDocument();

    // Default hourly rate
    expect(within(dialog).getByLabelText(/default hourly rate/i)).toHaveValue(110);

    // 9 seeded courts in order
    const courtsList = within(dialog).getByRole('list', { name: /court list/i });
    const courtItems = within(courtsList)
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('data-court'));
    expect(courtItems).toEqual([
      'VB1',
      'VB2',
      'VB3',
      'MS4',
      'MS5',
      'MS6',
      'MS7',
      'BBallA',
      'BBallB',
    ]);

    // Payment Summary defaults (generic title & template, empty fallback instructions)
    expect(within(dialog).getByLabelText(/payment summary title/i)).toHaveValue(
      '💰 Summary Payments',
    );
    expect(within(dialog).getByLabelText(/payment instructions template/i)).toHaveValue(
      'Деньги переводим по Zelle: {zelle}',
    );
    expect(within(dialog).getByLabelText(/fallback payment instructions/i)).toHaveValue('');

    // No personal organizer handles seeded
    expect(within(dialog).getByText(/no organizers configured yet/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('list', { name: /^organizers$/i })).not.toBeInTheDocument();

    // Default poll question
    expect(within(dialog).getByLabelText(/default poll question/i)).toHaveValue(
      'Кто готов закоммититься на зал - голосуем! 🏐',
    );

    // Closing without saving keeps v2Settings/app absent
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();
    expect(readCurrentV2Settings(adapters)).toBeNull();
  });

  it('adds, renames, removes, and selects active Saved Target Group Chats and persists to v2Settings/app', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: {
        savedChats: [
          { id: '-1001111111111', label: 'Test chat' },
          { id: '-1002222222222', label: 'Main Group' },
        ],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 110,
        courts: ['VB1'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: '',
        organizerHandles: [],
        defaultPollQuestion: 'Play?',
      },
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 5 },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Reject duplicate chat ID with inline error
    await user.type(within(dialog).getByLabelText(/new chat label/i), 'Dup');
    await user.type(within(dialog).getByLabelText(/new chat id/i), '-1001111111111');
    await user.click(within(dialog).getByRole('button', { name: /add chat/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already/i);

    // Add a new saved chat
    await user.clear(within(dialog).getByLabelText(/new chat label/i));
    await user.clear(within(dialog).getByLabelText(/new chat id/i));
    await user.type(within(dialog).getByLabelText(/new chat label/i), 'Friday League');
    await user.type(within(dialog).getByLabelText(/new chat id/i), '-100999888777');
    await user.click(within(dialog).getByRole('button', { name: /add chat/i }));

    // Rename the second seeded chat
    const mainChatLabelInput = within(dialog).getByLabelText(/chat label for -1002222222222/i);
    await user.clear(mainChatLabelInput);
    await user.type(mainChatLabelInput, 'Main Volleyball');

    // Remove the currently active chat (-1001111111111) — active should auto-fallback to first remaining
    await user.click(within(dialog).getByRole('button', { name: /remove chat test chat/i }));
    expect(
      within(dialog).getByRole('radio', { name: /select main volleyball as active chat/i }),
    ).toBeChecked();

    // Select Friday League as active default chat
    await user.click(
      within(dialog).getByRole('radio', { name: /select friday league as active chat/i }),
    );
    expect(
      within(dialog).getByRole('radio', { name: /select friday league as active chat/i }),
    ).toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.savedChats).toEqual([
      { id: '-1002222222222', label: 'Main Volleyball' },
      { id: '-100999888777', label: 'Friday League' },
    ]);
    expect(saved?.activeChatId).toBe('-100999888777');
  });

  it('edits Court List (add, remove, reorder) and Default Hourly Rate and persists them', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Update Default Hourly Rate
    const rateInput = within(dialog).getByLabelText(/default hourly rate/i);
    await user.clear(rateInput);
    await user.type(rateInput, '135.5');

    // Reject duplicate court (case-insensitive)
    await user.type(within(dialog).getByLabelText(/new court name/i), 'vb1');
    await user.click(within(dialog).getByRole('button', { name: /add court/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/already/i);

    // Add new court
    await user.clear(within(dialog).getByLabelText(/new court name/i));
    await user.type(within(dialog).getByLabelText(/new court name/i), 'VB4');
    await user.click(within(dialog).getByRole('button', { name: /add court/i }));

    // Remove BBallB
    await user.click(within(dialog).getByRole('button', { name: /remove court bballb/i }));

    // Reorder: move VB2 up (now first), then move VB1 down (now third, after VB3)
    await user.click(within(dialog).getByRole('button', { name: /move vb2 up/i }));
    await user.click(within(dialog).getByRole('button', { name: /move vb1 down/i }));

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.defaultHourlyRate).toBe(135.5);
    expect(saved?.courts).toEqual([
      'VB2',
      'VB3',
      'VB1',
      'MS4',
      'MS5',
      'MS6',
      'MS7',
      'BBallA',
      'VB4',
    ]);
  });

  it('edits Payment Summary defaults, Organizers from Central Player Directory, Poll Question, and syncs Bot Token to shared settings/telegram', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: {
        savedChats: [
          { id: '-1001111111111', label: 'Test chat' },
          { id: '-1002222222222', label: 'Main Group' },
        ],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 110,
        courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Send via Zelle 555-0199',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Кто готов закоммититься на зал - голосуем! 🏐',
      },
      v2Players: [
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Alex CoAdmin',
          username: 'CoAdmin_VB',
          createdAt: 100,
          updatedAt: 100,
        },
        {
          id: 'tg_202',
          telegramUserId: 202,
          name: 'Anna O',
          createdAt: 200,
          updatedAt: 200,
        },
      ],
      telegramSettings: {
        tgBotToken: '111:old-token',
        tgChatId: '-1002222222222',
        lastUpdateId: 777,
      },
    });

    const { unmount } = render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Toggle bot token visibility and update token
    const tokenInput = within(dialog).getByLabelText(/telegram bot token/i);
    expect(tokenInput).toHaveAttribute('type', 'password');
    await user.click(within(dialog).getByRole('button', { name: /show bot token/i }));
    expect(tokenInput).toHaveAttribute('type', 'text');
    await user.clear(tokenInput);
    await user.type(tokenInput, '  987654:new-shared-token  ');

    // Edit Payment Summary title and instructions
    const titleInput = within(dialog).getByLabelText(/payment summary title/i);
    await user.clear(titleInput);
    await user.type(titleInput, '🏐 Weekly Court Split');

    const instructionsInput = within(dialog).getByLabelText(/fallback payment instructions/i);
    await user.clear(instructionsInput);
    await user.type(instructionsInput, 'Send via Zelle 555-0100');

    // Select existing Players from Central Player Directory as Organizers
    const picker = within(dialog).getByTestId('player-picker');
    const searchInput = within(picker).getByLabelText(/search players/i);
    await user.type(searchInput, 'coadmin');
    await user.click(within(picker).getByRole('button', { name: /alex coadmin/i }));

    await user.clear(searchInput);
    await user.type(searchInput, '202');
    await user.click(within(picker).getByRole('button', { name: /anna o/i }));

    // Remove legacy seeded @org_handle
    await user.click(within(dialog).getByRole('button', { name: /remove organizer @?org_handle/i }));

    // Edit Default Poll Question
    const questionInput = within(dialog).getByLabelText(/default poll question/i);
    await user.clear(questionInput);
    await user.type(questionInput, 'Who is in for Thursday volleyball?');

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    // Verify v2Settings/app persistence
    const saved = readCurrentV2Settings(adapters);
    expect(saved).toEqual({
      savedChats: [
        { id: '-1001111111111', label: 'Test chat' },
        { id: '-1002222222222', label: 'Main Group' },
      ],
      activeChatId: '-1001111111111',
      defaultHourlyRate: 110,
      courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
      paymentSummaryTitle: '🏐 Weekly Court Split',
      paymentInstructions: 'Send via Zelle 555-0100',
      paymentInstructionsTemplate: 'Деньги переводим по Zelle: {zelle}',
      organizerHandles: [],
      organizers: [
        {
          playerId: 'tg_101',
          name: 'Alex CoAdmin',
          username: 'CoAdmin_VB',
          telegramUserId: 101,
        },
        {
          playerId: 'tg_202',
          name: 'Anna O',
          telegramUserId: 202,
        },
      ],
      defaultPollQuestion: 'Who is in for Thursday volleyball?',
    });

    // Verify shared settings/telegram updated Bot Token while preserving lastUpdateId & tgChatId
    const sharedTelegram = await adapters.store.getTelegramSettings();
    expect(sharedTelegram).toEqual({
      tgBotToken: '987654:new-shared-token',
      tgChatId: '-1002222222222',
      defaultHourlyPrice: undefined,
      lastUpdateId: 777,
    });

    // Remount V2App to verify everything reloads cleanly from the store
    unmount();
    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const reopened = screen.getByRole('dialog', { name: /settings/i });

    expect(within(reopened).getByLabelText(/telegram bot token/i)).toHaveValue(
      '987654:new-shared-token',
    );
    expect(within(reopened).getByLabelText(/payment summary title/i)).toHaveValue(
      '🏐 Weekly Court Split',
    );
    expect(within(reopened).getByLabelText(/fallback payment instructions/i)).toHaveValue(
      'Send via Zelle 555-0100',
    );
    const organizersList = within(reopened).getByRole('list', { name: /^organizers$/i });
    expect(within(organizersList).getByText('Alex CoAdmin')).toBeInTheDocument();
    expect(within(organizersList).getByText('@CoAdmin_VB')).toBeInTheDocument();
    expect(within(organizersList).getByText('Anna O')).toBeInTheDocument();
    expect(within(organizersList).getByText('ID: 202')).toBeInTheDocument();
    expect(within(organizersList).queryByText('@org_handle')).not.toBeInTheDocument();
    expect(within(reopened).getByLabelText(/default poll question/i)).toHaveValue(
      'Who is in for Thursday volleyball?',
    );
  });

  it('creates a new handle-less Organizer inline (persisting to v2Players), preserves legacy organizerHandles, and auto-marks matched Organizers Paid in Payment Summaries', async () => {
    const user = userEvent.setup();
    const stoppedPoll: V2Poll = {
      id: 'poll-org-13',
      messageId: 90,
      chatId: '-1001111111111',
      question: 'Weekly Volleyball',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 120, isFallback: false }],
      createdAt: 1_000,
      stage: 'stopped',
      archived: false,
      stoppedAt: 2_000,
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Org Legacy',
          username: 'ORG_HANDLE',
          optionIds: [0],
          optionVotedAt: { 0: 1 },
        },
        tg_555666: {
          playerId: 'tg_555666',
          telegramUserId: 555666,
          name: 'Boris Handleless',
          optionIds: [0],
          optionVotedAt: { 0: 2 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 2,
          name: 'Charlie Regular',
          username: 'charlie',
          optionIds: [0],
          optionVotedAt: { 0: 3 },
        },
        tg_3: {
          playerId: 'tg_3',
          telegramUserId: 3,
          name: 'Dana Regular',
          username: 'dana',
          optionIds: [0],
          optionVotedAt: { 0: 4 },
        },
        tg_4: {
          playerId: 'tg_4',
          telegramUserId: 4,
          name: 'Eli Regular',
          username: 'eli',
          optionIds: [0],
          optionVotedAt: { 0: 5 },
        },
        tg_5: {
          playerId: 'tg_5',
          telegramUserId: 5,
          name: 'Fran Regular',
          username: 'fran',
          optionIds: [0],
          optionVotedAt: { 0: 6 },
        },
      },
    };

    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      // Legacy settings doc with only organizerHandles and no organizers field
      v2Settings: {
        savedChats: [{ id: '-1001111111111', label: 'Test chat' }],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 110,
        courts: ['VB1'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Pay via Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Play?',
      },
      v2Polls: [stoppedPoll],
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    render(<V2App adapters={adapters} />);

    // Open Settings -> legacy @org_handle is visible; create a new handle-less Player with Telegram ID 555666
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    const organizersList = within(dialog).getByRole('list', { name: /^organizers$/i });
    expect(within(organizersList).getByText('@org_handle')).toBeInTheDocument();

    const picker = within(dialog).getByTestId('player-picker');
    await user.type(within(picker).getByLabelText(/manual player name/i), 'Boris Handleless');
    await user.type(within(picker).getByLabelText(/manual player telegram user id/i), '555666');
    await user.click(within(picker).getByRole('button', { name: /add organizer/i }));

    // Immediately persisted in v2Players under canonical tg_555666
    await waitFor(() => {
      const players = readCurrentV2Players(adapters);
      expect(players.some((p) => p.id === 'tg_555666' && p.telegramUserId === 555666)).toBe(true);
    });

    // Displayed in Organizers list alongside legacy @org_handle
    expect(within(organizersList).getByText('Boris Handleless')).toBeInTheDocument();
    expect(within(organizersList).getByText('ID: 555666')).toBeInTheDocument();
    expect(within(organizersList).getByText('@org_handle')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();

    // Open the Stopped poll and publish -> verify both Boris Handleless (by Telegram ID) and Org Legacy (by legacy organizerHandles) are auto-marked Paid (✅)
    await user.click(screen.getByRole('button', { name: /weekly volleyball/i }));
    const pollDialog = screen.getByRole('dialog', { name: /weekly volleyball/i });

    await user.click(within(pollDialog).getByRole('button', { name: /publish & finalize/i }));

    await waitFor(() => {
      expect(adapters.controls.getSentMessages()).toHaveLength(2);
    });

    const summaryMsg = adapters.controls.getSentMessages()[1];
    expect(summaryMsg.text).toContain(
      '<a href="tg://user?id=555666">Boris Handleless</a>: <b>$20.00</b> ✅',
    );
    expect(summaryMsg.text).toContain('Org Legacy (@ORG_HANDLE): <b>$20.00</b> ✅');
    expect(summaryMsg.text).toContain('Charlie Regular (@charlie): <b>$20.00</b> ❌');
  });

  it('deduplicates a legacy handle when picking its directory Player, supports removing Organizers, and keeps Settings open on Enter in search', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: {
        savedChats: [{ id: '-1001111111111', label: 'Test chat' }],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 110,
        courts: ['VB1'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Pay via Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Play?',
      },
      v2Players: [
        {
          id: 'tg_77',
          telegramUserId: 77,
          name: 'Org Dir',
          username: 'Org_Handle',
          createdAt: 100,
          updatedAt: 100,
        },
        {
          id: 'manual_9',
          name: 'Manual Captain',
          createdAt: 200,
          updatedAt: 200,
        },
      ],
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });
    const picker = within(dialog).getByTestId('player-picker');

    // Pressing Enter while searching Players must not submit/close SettingsModal
    const searchInput = within(picker).getByLabelText(/search players/i);
    await user.type(searchInput, 'org dir{enter}');
    expect(screen.getByRole('dialog', { name: /settings/i })).toBeInTheDocument();

    // Selecting Org Dir (@Org_Handle) supersedes legacy @org_handle without duplication
    await user.click(within(picker).getByRole('button', { name: /org dir/i }));
    const organizersList = within(dialog).getByRole('list', { name: /^organizers$/i });
    expect(within(organizersList).getAllByRole('listitem')).toHaveLength(1);
    expect(within(organizersList).getByText('Org Dir')).toBeInTheDocument();
    expect(within(organizersList).queryByText(/legacy handle/i)).not.toBeInTheDocument();

    // Pick Manual Captain (no handle, no Telegram ID), then remove Org Dir
    await user.clear(searchInput);
    await user.click(within(picker).getByRole('button', { name: /manual captain/i }));
    await user.click(within(organizersList).getByRole('button', { name: /remove organizer org dir/i }));

    // Org Dir should be selectable again in the picker after removal
    expect(within(picker).getByRole('button', { name: /org dir/i })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.organizerHandles).toEqual([]);
    expect(saved?.organizers).toEqual([
      {
        playerId: 'manual_9',
        name: 'Manual Captain',
      },
    ]);
    // Optional fields omitted (not explicit undefined) for Firestore parity
    expect('username' in saved!.organizers![0]).toBe(false);
    expect('telegramUserId' in saved!.organizers![0]).toBe(false);
    expect('zelle' in saved!.organizers![0]).toBe(false);
  });

  it('validates negative hourly rate inline and surfaces save failures without closing the modal', async () => {
    const user = userEvent.setup();
    const baseAdapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    let failOnce = true;
    const adapters = {
      ...baseAdapters,
      store: {
        ...baseAdapters.store,
        async saveV2Settings(settings: V2AppSettings) {
          if (failOnce) {
            failOnce = false;
            throw new Error('Firestore permission denied');
          }
          await baseAdapters.store.saveV2Settings(settings);
        },
      },
    };

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    const rateInput = within(dialog).getByLabelText(/default hourly rate/i);
    await user.clear(rateInput);
    await user.type(rateInput, '-25');
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(/non-negative/i);
    expect(screen.getByRole('dialog', { name: /settings/i })).toBeInTheDocument();
    expect(readCurrentV2Settings(baseAdapters)).toBeNull();

    // Fix hourly rate, trigger simulated store failure -> inline alert, modal remains open
    await user.clear(rateInput);
    await user.type(rateInput, '120');
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent(/firestore permission denied/i);
    expect(screen.getByRole('dialog', { name: /settings/i })).toBeInTheDocument();

    // Retry save -> succeeds and closes modal
    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();
    expect(readCurrentV2Settings(baseAdapters)?.defaultHourlyRate).toBe(120);
  });

  it('edits and persists per-Organizer Zelle (phone or email), default Collector selection, and Payment Instructions Template (#14)', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: null,
      v2Players: [
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Alex Organizer',
          username: 'alex_vb',
          createdAt: 100,
          updatedAt: 100,
        },
        {
          id: 'tg_202',
          telegramUserId: 202,
          name: 'Anna Collector',
          username: 'anna_vb',
          createdAt: 200,
          updatedAt: 200,
        },
        {
          id: 'manual_3',
          name: 'Sam Backup',
          createdAt: 300,
          updatedAt: 300,
        },
      ],
      telegramSettings: { tgBotToken: '111:tok', lastUpdateId: 0 },
    });

    const { unmount } = render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const dialog = screen.getByRole('dialog', { name: /settings/i });

    // Edit Payment Instructions Template
    const templateInput = within(dialog).getByLabelText(/payment instructions template/i);
    expect(templateInput).toHaveValue('Деньги переводим по Zelle: {zelle}');
    await user.clear(templateInput);
    await user.type(templateInput, 'Zelle to {{zelle} please');

    // Add three Organizers from the directory
    const picker = within(dialog).getByTestId('player-picker');
    await user.click(within(picker).getByRole('button', { name: /alex organizer/i }));
    await user.click(within(picker).getByRole('button', { name: /anna collector/i }));
    await user.click(within(picker).getByRole('button', { name: /sam backup/i }));

    // Enter trimmed phone on Alex, email on Anna, leave whitespace-only on Sam
    await user.type(
      within(dialog).getByLabelText(/zelle for alex organizer/i),
      '  555-010-0000  ',
    );
    await user.type(
      within(dialog).getByLabelText(/zelle for anna collector/i),
      '  anna@volleyball.org  ',
    );
    await user.type(within(dialog).getByLabelText(/zelle for sam backup/i), '   ');

    // Select Anna Collector as Default Collector
    await user.click(
      within(dialog).getByRole('radio', {
        name: /select anna collector as default collector/i,
      }),
    );

    await user.click(within(dialog).getByRole('button', { name: /save settings/i }));
    expect(screen.queryByRole('dialog', { name: /settings/i })).not.toBeInTheDocument();

    const saved = readCurrentV2Settings(adapters);
    expect(saved?.paymentInstructionsTemplate).toBe('Zelle to {zelle} please');
    expect(saved?.defaultCollectorPlayerId).toBe('tg_202');
    expect(saved?.organizers).toEqual([
      {
        playerId: 'tg_101',
        name: 'Alex Organizer',
        username: 'alex_vb',
        telegramUserId: 101,
        zelle: '555-010-0000',
      },
      {
        playerId: 'tg_202',
        name: 'Anna Collector',
        username: 'anna_vb',
        telegramUserId: 202,
        zelle: 'anna@volleyball.org',
      },
      {
        playerId: 'manual_3',
        name: 'Sam Backup',
      },
    ]);
    // Whitespace-only zelle must be omitted rather than saved as empty string or undefined
    expect('zelle' in saved!.organizers![2]).toBe(false);

    // Remount and verify reload + removing the default Collector clears defaultCollectorPlayerId
    unmount();
    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const reopened = screen.getByRole('dialog', { name: /settings/i });

    expect(within(reopened).getByLabelText(/payment instructions template/i)).toHaveValue(
      'Zelle to {zelle} please',
    );
    expect(within(reopened).getByLabelText(/zelle for alex organizer/i)).toHaveValue(
      '555-010-0000',
    );
    expect(within(reopened).getByLabelText(/zelle for anna collector/i)).toHaveValue(
      'anna@volleyball.org',
    );
    expect(
      within(reopened).getByRole('radio', {
        name: /select anna collector as default collector/i,
      }),
    ).toBeChecked();

    // Remove Anna Collector -> defaultCollectorPlayerId must be omitted on save
    await user.click(
      within(reopened).getByRole('button', { name: /remove organizer anna collector/i }),
    );
    await user.click(within(reopened).getByRole('button', { name: /save settings/i }));

    const afterRemove = readCurrentV2Settings(adapters);
    expect('defaultCollectorPlayerId' in afterRemove!).toBe(false);
    expect(afterRemove?.organizers?.map((o) => o.playerId)).toEqual(['tg_101', 'manual_3']);
  });
});
