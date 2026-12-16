import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './inMemoryAdapters';
import { classifyTelegramError } from './telegramHttpAdapter';
import type { LegacyPoll, Player, V2AppSettings, V2Poll } from '../types';

const samplePoll: V2Poll = {
  id: 'poll-1',
  messageId: 101,
  chatId: '-1001111111111',
  question: 'Volleyball Tuesday?',
  options: [
    { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
    { text: "Can't make it ❌", isFallback: true },
  ],
  createdAt: 1_700_000_000_000,
  stage: 'live',
  archived: false,
};

describe('createInMemoryAdapters — StoreAuthAdapter semantics', () => {
  it('notifies reactive subscribers on v2Settings, v2Polls, v2Players, telegram settings, and legacy polls', async () => {
    const { store } = createInMemoryAdapters();

    const seenSettings: Array<V2AppSettings | null> = [];
    const seenPolls: V2Poll[][] = [];
    const seenPlayers: Player[][] = [];
    const seenLegacyPolls: LegacyPoll[][] = [];
    const seenTokens: string[] = [];

    const unsubSettings = store.subscribeV2Settings((s) => seenSettings.push(s));
    const unsubPolls = store.subscribeV2Polls((p) => seenPolls.push(p));
    const unsubPlayers = store.subscribeV2Players((p) => seenPlayers.push(p));
    const unsubLegacy = store.subscribeLegacyPolls((p) => seenLegacyPolls.push(p));
    const unsubTg = store.subscribeTelegramSettings((t) => seenTokens.push(t.tgBotToken));

    expect(seenSettings.at(-1)).toBeNull();
    expect(seenPolls.at(-1)).toEqual([]);
    expect(seenPlayers.at(-1)).toEqual([]);
    expect(seenLegacyPolls.at(-1)).toEqual([]);
    expect(seenTokens.at(-1)).toBe('');

    const nextSettings: V2AppSettings = {
      savedChats: [{ id: '-1001111111111', label: 'Test chat' }],
      activeChatId: '-1001111111111',
      defaultHourlyRate: 120,
      courts: ['VB1', 'VB2'],
      paymentSummaryTitle: '💰 Summary Payments',
      paymentInstructions: 'Zelle: 123',
      organizerHandles: ['org_handle'],
      defaultPollQuestion: 'Play?',
    };

    await store.saveV2Settings(nextSettings);
    await store.saveV2Poll(samplePoll);
    await store.saveV2Player({
      id: 'tg_42',
      telegramUserId: 42,
      name: 'Alice',
      username: 'alice',
      createdAt: 1000,
      updatedAt: 1000,
    });
    await store.saveLegacyPoll({
      id: 'legacy-1',
      messageId: 55,
      question: 'Legacy poll',
      options: [{ text: 'VB1', price2h: 220 }],
      createdAt: 1000,
      isStopped: false,
    });
    await store.saveTelegramSettings({ tgBotToken: 'bot-token-123' });

    expect(seenSettings.at(-1)).toEqual(nextSettings);
    expect(seenPolls.at(-1)).toHaveLength(1);
    expect(seenPolls.at(-1)?.[0]?.id).toBe('poll-1');
    expect(seenPlayers.at(-1)?.[0]?.name).toBe('Alice');
    expect(seenLegacyPolls.at(-1)?.[0]?.id).toBe('legacy-1');
    expect(seenTokens.at(-1)).toBe('bot-token-123');

    unsubSettings();
    unsubPolls();
    unsubPlayers();
    unsubLegacy();
    unsubTg();
  });

  it('advances lastUpdateId monotonically using Math.max', async () => {
    const { store } = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'tok', lastUpdateId: 50 },
    });

    const first = await store.advanceLastUpdateId(75);
    expect(first).toBe(75);

    const stale = await store.advanceLastUpdateId(60);
    expect(stale).toBe(75);

    const current = await store.getTelegramSettings();
    expect(current.lastUpdateId).toBe(75);
  });

  it('persists rawUpdates keyed by update_id, propagates write failures, and deletes >500 updates cleanly', async () => {
    const { store, controls } = createInMemoryAdapters();

    // Inject write error and verify it propagates without persisting
    controls.failNextRawUpdatesWrite(new Error('Firestore unavailable'));
    await expect(
      store.saveRawUpdates([
        {
          update_id: 1,
          poll_answer: {
            poll_id: 'poll-1',
            user: { id: 10, first_name: 'Bob' },
            option_ids: [0],
          },
        },
      ]),
    ).rejects.toThrow('Firestore unavailable');

    expect(await store.getRawUpdatesForPoll('poll-1')).toHaveLength(0);

    // Save 550 updates for poll-1 and 2 updates for poll-2
    const bulkUpdates = Array.from({ length: 550 }, (_, idx) => ({
      update_id: idx + 1,
      poll_answer: {
        poll_id: 'poll-1',
        user: { id: 100 + idx, first_name: `Player ${idx}` },
        option_ids: [0],
      },
    }));
    bulkUpdates.push(
      {
        update_id: 1001,
        poll_answer: {
          poll_id: 'poll-2',
          user: { id: 999, first_name: 'Other' },
          option_ids: [0],
        },
      },
      {
        update_id: 1002,
        poll_answer: {
          poll_id: 'poll-2',
          user: { id: 998, first_name: 'Other2' },
          option_ids: [0],
        },
      },
    );

    await store.saveRawUpdates(bulkUpdates);
    expect(await store.getRawUpdatesForPoll('poll-1')).toHaveLength(550);
    expect(await store.getRawUpdatesForPoll('poll-2')).toHaveLength(2);

    const deletedCount = await store.deleteRawUpdatesForPoll('poll-1');
    expect(deletedCount).toBe(550);
    expect(await store.getRawUpdatesForPoll('poll-1')).toHaveLength(0);
    expect(await store.getRawUpdatesForPoll('poll-2')).toHaveLength(2);
  });

  it('serializes concurrent updateV2PollTransaction mutations without overwriting each other', async () => {
    const { store } = createInMemoryAdapters();
    await store.saveV2Poll({
      ...samplePoll,
      stage: 'finalized',
      paymentSummary: {
        messageId: 202,
        chatId: '-1001111111111',
        title: 'Summary',
        instructions: 'Zelle',
        rows: [
          { id: 'r1', name: 'Alice', amount: 20, paid: false },
          { id: 'r2', name: 'Bob', amount: 20, paid: false },
        ],
        hasMissingPriceWarning: false,
        renderedText: '',
        sentAt: 1000,
        updatedAt: 1000,
      },
    });

    await Promise.all([
      store.updateV2PollTransaction('poll-1', (current) => {
        if (!current?.paymentSummary) return null;
        return {
          ...current,
          paymentSummary: {
            ...current.paymentSummary,
            rows: current.paymentSummary.rows.map((row) =>
              row.id === 'r1' ? { ...row, paid: true } : row,
            ),
          },
        };
      }),
      store.updateV2PollTransaction('poll-1', (current) => {
        if (!current?.paymentSummary) return null;
        return {
          ...current,
          paymentSummary: {
            ...current.paymentSummary,
            rows: current.paymentSummary.rows.map((row) =>
              row.id === 'r2' ? { ...row, paid: true } : row,
            ),
          },
        };
      }),
    ]);

    const seen: V2Poll[][] = [];
    const unsub = store.subscribeV2Polls((polls) => seen.push(polls));
    const committed = seen.at(-1)?.[0];
    unsub();

    expect(committed?.paymentSummary?.rows).toEqual([
      { id: 'r1', name: 'Alice', amount: 20, paid: true },
      { id: 'r2', name: 'Bob', amount: 20, paid: true },
    ]);
  });

  it('supports getV2Poll and deleteLegacyPoll (tolerating non-existent docs)', async () => {
    const { store } = createInMemoryAdapters();
    expect(await store.getV2Poll('missing-poll')).toBeNull();

    await store.saveV2Poll(samplePoll);
    expect(await store.getV2Poll(samplePoll.id)).toEqual(samplePoll);

    await store.saveLegacyPoll({
      id: 'legacy-del',
      messageId: 77,
      question: 'Legacy to delete',
      options: [{ text: 'VB1', price2h: 220 }],
      createdAt: 1000,
      isStopped: true,
    });

    let latestLegacy: LegacyPoll[] = [];
    const unsub = store.subscribeLegacyPolls((list) => {
      latestLegacy = list;
    });
    expect(latestLegacy).toHaveLength(1);

    await store.deleteLegacyPoll('legacy-del');
    expect(latestLegacy).toHaveLength(0);

    // Deleting a non-existent legacy poll resolves cleanly without error
    await expect(store.deleteLegacyPoll('non-existent-id')).resolves.toBeUndefined();
    unsub();
  });
});

describe('createInMemoryAdapters — TelegramAdapter & error classification', () => {
  it('supports sendPoll, getUpdates offset acknowledgement, stopPoll, sendMessage, and editMessageText', async () => {
    const { telegram, controls } = createInMemoryAdapters();

    const pollRes = await telegram.sendPoll({
      botToken: 'tok',
      chatId: '-1001111111111',
      question: 'Game?',
      options: ['Tue VB1', "Can't make it ❌"],
      isAnonymous: false,
      allowsMultipleAnswers: true,
    });
    expect(pollRes.ok).toBe(true);
    if (!pollRes.ok) return;

    controls.enqueueTelegramUpdate({
      update_id: 10,
      poll_answer: {
        poll_id: pollRes.data.pollId,
        user: { id: 1, first_name: 'Alice', username: 'alice' },
        option_ids: [0],
      },
    });

    const updates1 = await telegram.getUpdates({ botToken: 'tok', offset: 0 });
    expect(updates1.ok).toBe(true);
    if (updates1.ok) {
      expect(updates1.data).toHaveLength(1);
      expect(updates1.data[0]?.update_id).toBe(10);
    }

    // Offset 11 acknowledges update 10
    const updates2 = await telegram.getUpdates({ botToken: 'tok', offset: 11 });
    expect(updates2.ok).toBe(true);
    if (updates2.ok) {
      expect(updates2.data).toHaveLength(0);
    }

    const stopRes = await telegram.stopPoll({
      botToken: 'tok',
      chatId: '-1001111111111',
      messageId: pollRes.data.messageId,
    });
    expect(stopRes.ok).toBe(true);
    if (stopRes.ok) {
      expect(stopRes.data.is_closed).toBe(true);
    }

    const msgRes = await telegram.sendMessage({
      botToken: 'tok',
      chatId: '-1001111111111',
      text: '<b>Summary</b>',
      parseMode: 'HTML',
    });
    expect(msgRes.ok).toBe(true);
    if (!msgRes.ok) return;

    // Editing with identical text returns message_not_modified
    const sameEdit = await telegram.editMessageText({
      botToken: 'tok',
      chatId: '-1001111111111',
      messageId: msgRes.data.messageId,
      text: '<b>Summary</b>',
      parseMode: 'HTML',
    });
    expect(sameEdit.ok).toBe(false);
    if (!sameEdit.ok) {
      expect(sameEdit.error.code).toBe('message_not_modified');
    }

    // Deleting the message causes message_not_found on edit
    controls.deleteTelegramMessage('-1001111111111', msgRes.data.messageId);
    const deletedEdit = await telegram.editMessageText({
      botToken: 'tok',
      chatId: '-1001111111111',
      messageId: msgRes.data.messageId,
      text: '<b>Updated</b>',
      parseMode: 'HTML',
    });
    expect(deletedEdit.ok).toBe(false);
    if (!deletedEdit.ok) {
      expect(deletedEdit.error.code).toBe('message_not_found');
    }
  });

  it('classifies Telegram Bot API error responses accurately', () => {
    expect(
      classifyTelegramError(400, 'Bad Request: message to edit not found').code,
    ).toBe('message_not_found');
    expect(
      classifyTelegramError(400, 'Bad Request: message is not modified: specified new message content is the same').code,
    ).toBe('message_not_modified');
    expect(classifyTelegramError(409, 'Conflict: terminated by other getUpdates request').code).toBe('conflict');
    expect(classifyTelegramError(401, 'Unauthorized').code).toBe('unauthorized');
    expect(classifyTelegramError(429, 'Too Many Requests: retry after 5', 5)).toEqual({
      code: 'rate_limited',
      message: 'Too Many Requests: retry after 5',
      httpStatus: 429,
      retryAfterSeconds: 5,
    });
  });
});
