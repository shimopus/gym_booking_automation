import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS } from './constants';
import type { LegacyPoll, V2Poll } from './types';
import { V2App } from './V2App';

const ALLOWLISTED_USER = {
  uid: 'uid-admin',
  email: ALLOWLISTED_EMAILS[0],
  emailVerified: true,
  displayName: 'Organizer',
};

const TEST_V2_SETTINGS = {
  ...DEFAULT_V2_SETTINGS,
  savedChats: [
    { id: '-1001111111111', label: 'Test chat' },
    { id: '-1002222222222', label: 'Main Group' },
  ],
  activeChatId: '-1001111111111',
  paymentInstructions: 'Деньги переводим по Zelle: 555-0100',
  organizerHandles: ['org_handle'],
};

function readV2Polls(adapters: ReturnType<typeof createInMemoryAdapters>): V2Poll[] {
  let latest: V2Poll[] = [];
  const unsub = adapters.store.subscribeV2Polls((polls) => {
    latest = polls;
  });
  unsub();
  return latest;
}

function readLegacyPolls(adapters: ReturnType<typeof createInMemoryAdapters>): LegacyPoll[] {
  let latest: LegacyPoll[] = [];
  const unsub = adapters.store.subscribeLegacyPolls((polls) => {
    latest = polls;
  });
  unsub();
  return latest;
}

describe('V2App — Create Poll, Fallback Option & Legacy Create Mirror', () => {
  it('builds a multi-Session poll with copy-previous-row, Court Price editing, preview, v2Polls save, and Legacy create mirror', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: TEST_V2_SETTINGS,
      telegramSettings: {
        tgBotToken: '123456:valid-bot-token',
        lastUpdateId: 10,
      },
    });

    render(<V2App adapters={adapters} />);

    // Switch to Create Poll tab
    await user.click(screen.getByRole('button', { name: /create poll/i }));

    // Poll question pre-filled from Settings
    const questionInput = screen.getByLabelText(/poll question/i);
    expect(questionInput).toHaveValue('Кто готов закоммититься на зал - голосуем! 🏐');

    // Fill Session 1: Tue 2026-12-15, default 20:00, default 2h, VB1 -> auto Court Price $220
    const date1 = screen.getByLabelText(/date for session 1/i);
    const start1 = screen.getByLabelText(/start time for session 1/i);
    const duration1 = screen.getByLabelText(/duration for session 1/i);
    const court1 = screen.getByLabelText(/court for session 1/i);
    const price1 = screen.getByLabelText(/court price for session 1/i);

    expect(start1).toHaveValue('20:00');
    expect(duration1).toHaveValue('2');
    expect(price1).toHaveValue(220);

    await user.type(date1, '2026-12-15');
    await user.selectOptions(court1, 'VB1');

    // Add Session 2 -> copies Session 1 date, start time, duration
    await user.click(screen.getByRole('button', { name: /add session/i }));

    const date2 = screen.getByLabelText(/date for session 2/i);
    const start2 = screen.getByLabelText(/start time for session 2/i);
    const duration2 = screen.getByLabelText(/duration for session 2/i);
    const court2 = screen.getByLabelText(/court for session 2/i);
    const price2 = screen.getByLabelText(/court price for session 2/i);

    expect(date2).toHaveValue('2026-12-15');
    expect(start2).toHaveValue('20:00');
    expect(duration2).toHaveValue('2');
    expect(price2).toHaveValue(220);

    // Change Session 2 duration to 1.5h -> auto-recalculates to 165, then override to 175
    await user.selectOptions(duration2, '1.5');
    expect(price2).toHaveValue(165);
    await user.clear(price2);
    await user.type(price2, '175');
    await user.selectOptions(court2, 'VB2');

    // Add a 3rd row, then remove it cleanly
    await user.click(screen.getByRole('button', { name: /add session/i }));
    expect(screen.getByLabelText(/date for session 3/i)).toHaveValue('2026-12-15');
    await user.click(screen.getByRole('button', { name: /remove session 3/i }));
    expect(screen.queryByLabelText(/date for session 3/i)).not.toBeInTheDocument();

    // Open Telegram confirmation preview
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));

    const dialog = screen.getByRole('dialog', { name: /confirm poll/i });
    expect(within(dialog).getByText('Кто готов закоммититься на зал - голосуем! 🏐')).toBeInTheDocument();
    expect(within(dialog).getByText('Tue 12/15 | 8PM - 10PM | VB1')).toBeInTheDocument();
    expect(within(dialog).getByText('Tue 12/15 | 8PM - 9:30PM | VB2')).toBeInTheDocument();
    expect(within(dialog).queryByText("Can't make it ❌")).not.toBeInTheDocument();

    // Confirm send
    await user.click(within(dialog).getByRole('button', { name: /send poll/i }));

    // Modal closes and app switches to Active Polls showing the newly created poll
    expect(screen.queryByRole('dialog', { name: /confirm poll/i })).not.toBeInTheDocument();
    expect(screen.getByText('Кто готов закоммититься на зал - голосуем! 🏐')).toBeInTheDocument();

    // Verify Telegram sendPoll request
    const sentPolls = adapters.controls.getSentPolls();
    expect(sentPolls).toHaveLength(1);
    expect(sentPolls[0]).toMatchObject({
      chatId: '-1001111111111',
      question: 'Кто готов закоммититься на зал - голосуем! 🏐',
      options: [
        'Tue 12/15 | 8PM - 10PM | VB1',
        'Tue 12/15 | 8PM - 9:30PM | VB2',
      ],
      isAnonymous: false,
      allowsMultipleAnswers: true,
    });

    // Verify persisted v2Poll bound to chatId
    const v2Polls = readV2Polls(adapters);
    expect(v2Polls).toHaveLength(1);
    expect(v2Polls[0]).toMatchObject({
      id: sentPolls[0].pollId,
      messageId: sentPolls[0].messageId,
      chatId: '-1001111111111',
      question: 'Кто готов закоммититься на зал - голосуем! 🏐',
      stage: 'live',
      archived: false,
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
        { text: 'Tue 12/15 | 8PM - 9:30PM | VB2', courtPrice: 175, isFallback: false },
      ],
    });

    // Verify automatic Legacy create mirror stub in legacy polls collection
    const legacyPolls = readLegacyPolls(adapters);
    expect(legacyPolls).toHaveLength(1);
    expect(legacyPolls[0]).toEqual({
      id: sentPolls[0].pollId,
      messageId: sentPolls[0].messageId,
      chatId: '-1001111111111',
      question: 'Кто готов закоммититься на зал - голосуем! 🏐',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
        { text: 'Tue 12/15 | 8PM - 9:30PM | VB2', price2h: 175 },
      ],
      createdAt: v2Polls[0].createdAt,
      isStopped: false,
      voterAnswers: {},
    });
  });

  it('shows Fallback Option upfront in preview for a single-Session poll and sends both options on the first sendPoll call', async () => {
    const user = userEvent.setup();
    const baseAdapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: TEST_V2_SETTINGS,
      telegramSettings: {
        tgBotToken: '123456:valid-bot-token',
        lastUpdateId: 0,
      },
    });

    let sendPollCallCount = 0;
    const adapters = {
      ...baseAdapters,
      telegram: {
        ...baseAdapters.telegram,
        async sendPoll(params: Parameters<typeof baseAdapters.telegram.sendPoll>[0]) {
          sendPollCallCount += 1;
          return baseAdapters.telegram.sendPoll(params);
        },
      },
    };

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /create poll/i }));

    // Fill a single Session with 30-minute start time
    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-16');
    const start1 = screen.getByLabelText(/start time for session 1/i);
    await user.clear(start1);
    await user.type(start1, '19:30');
    await user.selectOptions(screen.getByLabelText(/duration for session 1/i), '1.5');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'MS4');

    // Clear row then re-fill to verify Clear Session control resets fields cleanly
    await user.click(screen.getByRole('button', { name: /clear session 1/i }));
    expect(screen.getByLabelText(/date for session 1/i)).toHaveValue('');
    expect(screen.getByLabelText(/start time for session 1/i)).toHaveValue('20:00');
    expect(screen.getByLabelText(/duration for session 1/i)).toHaveValue('2');
    expect(screen.getByLabelText(/court for session 1/i)).toHaveValue('');
    expect(screen.getByLabelText(/court price for session 1/i)).toHaveValue(220);

    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-16');
    await user.clear(start1);
    await user.type(start1, '19:30');
    await user.selectOptions(screen.getByLabelText(/duration for session 1/i), '1.5');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'MS4');

    // Preview must show both the Session and the Fallback Option upfront
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    const dialog = screen.getByRole('dialog', { name: /confirm poll/i });
    const optionsList = within(dialog).getByRole('list', { name: /telegram poll options preview/i });
    const previewItems = within(optionsList).getAllByRole('listitem');
    expect(previewItems).toHaveLength(2);
    expect(previewItems[0]).toHaveTextContent('Wed 12/16 | 7:30PM - 9PM | MS4');
    expect(previewItems[0]).toHaveTextContent('$165');
    expect(previewItems[1]).toHaveTextContent("Can't make it ❌");
    expect(previewItems[1]).toHaveTextContent(/fallback option/i);

    // Send Poll -> single sendPoll request containing both options
    await user.click(within(dialog).getByRole('button', { name: /send poll/i }));

    expect(sendPollCallCount).toBe(1);

    const sentPolls = baseAdapters.controls.getSentPolls();
    expect(sentPolls).toHaveLength(1);
    expect(sentPolls[0].options).toEqual([
      'Wed 12/16 | 7:30PM - 9PM | MS4',
      "Can't make it ❌",
    ]);

    // Stored v2Poll explicitly marks option 2 as Fallback Option with no courtPrice
    const v2Polls = readV2Polls(baseAdapters);
    expect(v2Polls).toHaveLength(1);
    expect(v2Polls[0].options).toEqual([
      { text: 'Wed 12/16 | 7:30PM - 9PM | MS4', courtPrice: 165, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ]);
    expect(v2Polls[0].options[1].courtPrice).toBeUndefined();
    expect('courtPrice' in v2Polls[0].options[1]).toBe(false);

    // Mirrored Legacy poll maps courtPrice -> price2h for Session and omits price2h for Fallback Option
    const legacyPolls = readLegacyPolls(baseAdapters);
    expect(legacyPolls).toHaveLength(1);
    expect(legacyPolls[0].options).toEqual([
      { text: 'Wed 12/16 | 7:30PM - 9PM | MS4', price2h: 165 },
      { text: "Can't make it ❌" },
    ]);
    expect('price2h' in legacyPolls[0].options[1]).toBe(false);
  });

  it('blocks submission with clear inline validation when Bot Token or active Target Chat is missing', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: {
        savedChats: [],
        activeChatId: '',
        defaultHourlyRate: 110,
        courts: ['VB1'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Volleyball?',
      },
      telegramSettings: {
        tgBotToken: '',
        lastUpdateId: 0,
      },
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /create poll/i }));

    // Fill Session 1
    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-15');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'VB1');

    // Attempt to submit with missing Bot Token -> blocked with inline alert, no modal, no Telegram call
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/bot token/i);
    expect(screen.queryByRole('dialog', { name: /confirm poll/i })).not.toBeInTheDocument();
    expect(adapters.controls.getSentPolls()).toHaveLength(0);

    // Open Settings via the inline banner button, add Bot Token only (leave saved chats empty)
    await user.click(screen.getByRole('button', { name: /open settings/i }));
    const settingsDialog = screen.getByRole('dialog', { name: /settings/i });
    await user.type(
      within(settingsDialog).getByLabelText(/telegram bot token/i),
      '999:token-added',
    );
    await user.click(within(settingsDialog).getByRole('button', { name: /save settings/i }));

    // Attempt to submit with missing active Target Chat -> blocked with inline alert
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/target chat/i);
    expect(screen.queryByRole('dialog', { name: /confirm poll/i })).not.toBeInTheDocument();
    expect(adapters.controls.getSentPolls()).toHaveLength(0);
  });

  it('permanently binds created polls to their creation chatId even after switching default chat in Settings', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: TEST_V2_SETTINGS,
      telegramSettings: {
        tgBotToken: '123456:valid-bot-token',
        lastUpdateId: 0,
      },
    });

    render(<V2App adapters={adapters} />);

    // Create Poll 1 targeting default chat (-1001111111111)
    await user.click(screen.getByRole('button', { name: /create poll/i }));
    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-15');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'VB1');
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    await user.click(
      within(screen.getByRole('dialog', { name: /confirm poll/i })).getByRole('button', {
        name: /send poll/i,
      }),
    );

    const [firstPoll] = readV2Polls(adapters);
    expect(firstPoll.chatId).toBe('-1001111111111');

    // Switch active Target Chat in Settings to Main Group (-1002222222222)
    await user.click(screen.getByRole('button', { name: /settings/i }));
    const settingsDialog = screen.getByRole('dialog', { name: /settings/i });
    await user.click(
      within(settingsDialog).getByRole('radio', {
        name: /select main group as active chat/i,
      }),
    );
    await user.click(within(settingsDialog).getByRole('button', { name: /save settings/i }));

    // Create Poll 2 -> should target -1002222222222 while Poll 1 stays bound to -1001111111111
    await user.click(screen.getByRole('button', { name: /create poll/i }));
    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-17');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'VB2');
    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    const confirmDialog = screen.getByRole('dialog', { name: /confirm poll/i });
    expect(within(confirmDialog).getByText(/-1002222222222/)).toBeInTheDocument();
    await user.click(within(confirmDialog).getByRole('button', { name: /send poll/i }));

    const polls = readV2Polls(adapters);
    expect(polls).toHaveLength(2);
    const savedPoll1 = polls.find((p) => p.id === firstPoll.id);
    const savedPoll2 = polls.find((p) => p.id !== firstPoll.id);

    expect(savedPoll1?.chatId).toBe('-1001111111111');
    expect(savedPoll2?.chatId).toBe('-1002222222222');
  });

  it('caps Sessions at 10 and surfaces Telegram sendPoll failures cleanly with retry support', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: ALLOWLISTED_USER,
      v2Settings: {
        savedChats: [{ id: '-1001111111111', label: 'Test chat' }],
        activeChatId: '-1001111111111',
        defaultHourlyRate: 125,
        courts: ['CourtX', 'CourtY'],
        paymentSummaryTitle: '💰 Summary Payments',
        paymentInstructions: 'Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Custom question?',
      },
      telegramSettings: {
        tgBotToken: '123456:valid-bot-token',
        lastUpdateId: 0,
      },
    });

    adapters.controls.failNextTelegramCall('sendPoll', {
      code: 'rate_limited',
      message: 'Too Many Requests: retry after 5',
      httpStatus: 429,
      retryAfterSeconds: 5,
    });

    render(<V2App adapters={adapters} />);
    await user.click(screen.getByRole('button', { name: /create poll/i }));

    // Custom question, custom rate (2h * 125 = 250), and custom Court List populated from Settings
    expect(screen.getByLabelText(/poll question/i)).toHaveValue('Custom question?');
    expect(screen.getByLabelText(/court price for session 1/i)).toHaveValue(250);

    // Add up to 10 rows -> Add Session button disappears at 10
    for (let i = 0; i < 9; i += 1) {
      await user.click(screen.getByRole('button', { name: /add session/i }));
    }
    expect(screen.queryByRole('button', { name: /add session/i })).not.toBeInTheDocument();

    // Remove back down to 1 row
    for (let row = 10; row >= 2; row -= 1) {
      await user.click(screen.getByRole('button', { name: new RegExp(`remove session ${row}`, 'i') }));
    }

    await user.type(screen.getByLabelText(/date for session 1/i), '2026-12-15');
    await user.selectOptions(screen.getByLabelText(/court for session 1/i), 'CourtX');

    await user.click(screen.getByRole('button', { name: /preview & send poll/i }));
    const dialog = screen.getByRole('dialog', { name: /confirm poll/i });

    // First send fails -> shows inline error, does not persist anything
    await user.click(within(dialog).getByRole('button', { name: /send poll/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/too many requests/i);
    expect(readV2Polls(adapters)).toHaveLength(0);
    expect(readLegacyPolls(adapters)).toHaveLength(0);

    // Retry succeeds -> closes modal and persists poll
    await user.click(within(dialog).getByRole('button', { name: /send poll/i }));
    expect(screen.queryByRole('dialog', { name: /confirm poll/i })).not.toBeInTheDocument();
    expect(readV2Polls(adapters)).toHaveLength(1);
    expect(readLegacyPolls(adapters)).toHaveLength(1);
  });
});
