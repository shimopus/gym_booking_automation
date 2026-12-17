import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { DEFAULT_V2_SETTINGS, FALLBACK_OPTION_TEXT } from '../constants';
import type { LegacyPoll, V2Poll } from '../types';
import { publishPoll } from './publishPoll';

function createStoppedPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll-pub-1',
    messageId: 500,
    chatId: '-1002222222222',
    question: 'Weekly Volleyball',
    options: [
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 120, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
    ],
    createdAt: 1_000,
    stage: 'stopped',
    stoppedAt: 2_000,
    archived: false,
    rosterPlayers: {
      tg_1: {
        playerId: 'tg_1',
        telegramUserId: 101,
        name: 'Alice',
        username: 'Org_Handle',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1, 1: 1 },
      },
      tg_2: {
        playerId: 'tg_2',
        telegramUserId: 202,
        name: 'Bob <Setter>',
        optionIds: [0, 1],
        optionVotedAt: { 0: 2, 1: 2 },
      },
      manual_1: {
        playerId: 'manual_1',
        isManual: true,
        name: 'Charlie & Co',
        optionIds: [0, 1],
        optionVotedAt: { 0: 3, 1: 3 },
      },
      tg_4: {
        playerId: 'tg_4',
        telegramUserId: 404,
        name: 'Diana',
        username: 'diana_v',
        optionIds: [2],
        optionVotedAt: { 2: 4 },
      },
    },
    ...overrides,
  };
}

const TEST_SETTINGS = {
  ...DEFAULT_V2_SETTINGS,
  organizerHandles: ['org_handle'],
};

describe('publishPoll (idempotent sequential publishing & Legacy mirror)', () => {
  it('blocks publishing when an included Session has <= 2 selected Players or no Sessions are included', async () => {
    const pollBelowMin = createStoppedPoll({
      unselectedSessionPlayers: { 1: ['manual_1'] }, // Session 1 now has only 2 selected
    });
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [pollBelowMin],
    });

    const result = await publishPoll(adapters, pollBelowMin, {
      settings: TEST_SETTINGS,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/at least 3 selected/i);
    }
    expect(adapters.controls.getSentMessages()).toHaveLength(0);

    const pollNoSessions = createStoppedPoll({
      excludedSessionIndices: [0, 1],
    });
    await adapters.store.saveV2Poll(pollNoSessions);
    const noSessionResult = await publishPoll(adapters, pollNoSessions, {
      settings: TEST_SETTINGS,
    });
    expect(noSessionResult.ok).toBe(false);
    if (!noSessionResult.ok) {
      expect(noSessionResult.error).toMatch(/at least one session/i);
    }
    expect(adapters.controls.getSentMessages()).toHaveLength(0);
  });

  it('allows publishing with a missing/$0 Court Price, sends escaped HTML with warning footer, transitions to Finalized, and mirrors to Legacy', async () => {
    const poll = createStoppedPoll({
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 90, isFallback: false },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 0, isFallback: false },
        { text: FALLBACK_OPTION_TEXT, isFallback: true },
      ],
      draftPaymentTitle: '💰 Week <5>',
      draftPaymentInstructions: 'Zelle: 555 & thanks',
    });

    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let latestLegacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((list) => {
      latestLegacyPolls = list;
    });

    let tick = 5_000;
    const result = await publishPoll(adapters, poll, {
      settings: TEST_SETTINGS,
      now: () => (tick += 100),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sentLineupCount).toBe(2);
      expect(result.skippedLineupCount).toBe(0);
      expect(result.sentSummary).toBe(true);
      expect(result.poll.stage).toBe('finalized');
      expect(result.poll.finalizedAt).toBe(5_300);
      expect(result.poll.publishedLineups).toHaveLength(2);
      expect(result.poll.paymentSummary?.hasMissingPriceWarning).toBe(true);
    }

    const sent = adapters.controls.getSentMessages();
    expect(sent).toHaveLength(3);
    expect(sent.every((m) => m.chatId === '-1002222222222')).toBe(true);
    expect(sent[0].text).toContain('<b>Tue 12/15 | 8PM - 10PM | VB1</b>');
    expect(sent[0].text).toContain('1. Alice (@Org_Handle)');
    expect(sent[0].text).toContain('2. <a href="tg://user?id=202">Bob &lt;Setter&gt;</a>');
    expect(sent[0].text).toContain('3. Charlie &amp; Co');
    expect(sent[0].text).not.toContain('tg://user?id=manual');

    expect(sent[2].text).toContain('<b>💰 Week &lt;5&gt;</b>');
    expect(sent[2].text).toContain('Zelle: 555 &amp; thanks');
    expect(sent[2].text).toContain('Alice (@Org_Handle): <b>$30.00</b> ✅');
    expect(sent[2].text).toContain('<a href="tg://user?id=202">Bob &lt;Setter&gt;</a>: <b>$30.00</b> ❌');
    expect(sent[2].text).toContain('Charlie &amp; Co: <b>$30.00</b> ❌');
    expect(sent[2].text).toContain(
      '<i>⚠️ Note: Some sessions had missing price data. Totals might be incomplete.</i>',
    );
    expect(sent[2].text).not.toContain('Total to collect');

    // Legacy mirror populated with sentLineups and sentSummaries
    expect(latestLegacyPolls).toHaveLength(1);
    const legacy = latestLegacyPolls[0];
    expect(legacy.id).toBe(poll.id);
    expect(legacy.isStopped).toBe(true);
    expect(legacy.sentLineups).toHaveLength(2);
    expect(legacy.sentLineups?.[0]).toMatchObject({
      optionIndex: 0,
      messageId: sent[0].messageId,
      chatId: '-1002222222222',
      text: sent[0].text,
    });
    expect(legacy.sentSummaries).toHaveLength(1);
    expect(legacy.sentSummaries?.[0]).toMatchObject({
      messageId: sent[2].messageId,
      chatId: '-1002222222222',
      text: sent[2].text,
      header: '<b>💰 Week &lt;5&gt;</b>\nZelle: 555 &amp; thanks',
    });
    expect(legacy.sentSummaries?.[0].users).toEqual([
      { userId: 101, name: 'Alice', username: 'Org_Handle', total: 30, paid: true },
      { userId: 202, name: 'Bob <Setter>', total: 30, paid: false },
      { name: 'Charlie & Co', total: 30, paid: false },
    ]);

    unsubLegacy();
  });

  it('persists already-sent Lineups incrementally on mid-publish Telegram failure and skips them on retry without duplicating', async () => {
    const poll = createStoppedPoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    // Fail the 2nd sendMessage call (2nd Session Lineup):
    // Wait: failNextTelegramCall fails the *next* call, so let's wrap telegram.sendMessage
    // or test both: failing 1st vs failing 2nd. Let's use a 1-call-delayed failure wrapper on adapters!
    let sendCount = 0;
    const originalSendMessage = adapters.telegram.sendMessage;
    adapters.telegram.sendMessage = async (params) => {
      sendCount += 1;
      if (sendCount === 2) {
        return {
          ok: false,
          error: {
            code: 'rate_limited',
            message: 'Too Many Requests: retry after 5',
            httpStatus: 429,
            retryAfterSeconds: 5,
          },
        };
      }
      return originalSendMessage(params);
    };

    const firstAttempt = await publishPoll(adapters, poll, {
      settings: TEST_SETTINGS,
    });

    expect(firstAttempt.ok).toBe(false);
    expect(firstAttempt.sentLineupCount).toBe(1);
    expect(firstAttempt.poll.stage).toBe('stopped');
    expect(firstAttempt.poll.publishedLineups).toHaveLength(1);
    expect(firstAttempt.poll.publishedLineups?.[0].optionIndex).toBe(0);
    expect(firstAttempt.poll.paymentSummary).toBeUndefined();
    expect(adapters.controls.getSentMessages()).toHaveLength(1);

    // Retry with the updated poll from firstAttempt
    const retryAttempt = await publishPoll(adapters, firstAttempt.poll, {
      settings: TEST_SETTINGS,
    });

    expect(retryAttempt.ok).toBe(true);
    expect(retryAttempt.skippedLineupCount).toBe(1);
    expect(retryAttempt.sentLineupCount).toBe(1);
    expect(retryAttempt.sentSummary).toBe(true);
    expect(retryAttempt.poll.stage).toBe('finalized');
    expect(retryAttempt.poll.publishedLineups).toHaveLength(2);

    // Total messages sent to Telegram must be exactly 3 (Lineup 0, Lineup 1, Summary) — zero duplicates!
    const allSent = adapters.controls.getSentMessages();
    expect(allSent).toHaveLength(3);
    expect(allSent.filter((m) => m.text.includes('VB1'))).toHaveLength(1);
    expect(allSent.filter((m) => m.text.includes('VB2'))).toHaveLength(1);
    expect(allSent.filter((m) => m.text.includes('Summary Payments'))).toHaveLength(1);
  });

  it('skips all already-sent Lineups if Payment Summary fails and is retried', async () => {
    const poll = createStoppedPoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let sendCount = 0;
    const originalSendMessage = adapters.telegram.sendMessage;
    adapters.telegram.sendMessage = async (params) => {
      sendCount += 1;
      if (sendCount === 3) {
        return {
          ok: false,
          error: { code: 'network', message: 'Network timeout' },
        };
      }
      return originalSendMessage(params);
    };

    const firstAttempt = await publishPoll(adapters, poll, {
      settings: TEST_SETTINGS,
    });
    expect(firstAttempt.ok).toBe(false);
    expect(firstAttempt.poll.stage).toBe('stopped');
    expect(firstAttempt.poll.publishedLineups).toHaveLength(2);
    expect(firstAttempt.poll.paymentSummary).toBeUndefined();
    expect(adapters.controls.getSentMessages()).toHaveLength(2);

    const retryAttempt = await publishPoll(adapters, firstAttempt.poll, {
      settings: TEST_SETTINGS,
    });
    expect(retryAttempt.ok).toBe(true);
    expect(retryAttempt.skippedLineupCount).toBe(2);
    expect(retryAttempt.sentLineupCount).toBe(0);
    expect(retryAttempt.sentSummary).toBe(true);
    expect(retryAttempt.poll.stage).toBe('finalized');
    expect(adapters.controls.getSentMessages()).toHaveLength(3);
  });

  it('rejects publishing when the poll is archived without sending any Telegram messages', async () => {
    const archivedPoll = createStoppedPoll({
      archived: true,
      archivedAt: 2_500,
    });
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [archivedPoll],
    });

    const result = await publishPoll(adapters, archivedPoll, {
      settings: TEST_SETTINGS,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/archived/i);
    }
    expect(adapters.controls.getSentMessages()).toHaveLength(0);
  });

  it('uses the default Collector Zelle and template when no draftPaymentInstructions override exists, and preserves explicit draftPaymentInstructions', async () => {
    const settingsWithCollectors = {
      ...TEST_SETTINGS,
      paymentInstructions: 'Fallback Zelle: 000',
      paymentInstructionsTemplate: 'Send via Zelle: {zelle}',
      defaultCollectorPlayerId: 'tg_2',
      organizers: [
        { playerId: 'tg_1', name: 'Alice', username: 'Org_Handle', zelle: '111-222-3333' },
        { playerId: 'tg_2', name: 'Bob', zelle: 'bob@example.com' },
      ],
    };

    const pollWithoutDraft = createStoppedPoll({ id: 'poll-pub-default-collector' });
    const adapters1 = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [pollWithoutDraft],
    });

    const result1 = await publishPoll(adapters1, pollWithoutDraft, {
      settings: settingsWithCollectors,
    });
    expect(result1.ok).toBe(true);
    const sentSummary1 = adapters1.controls.getSentMessages()[2];
    expect(sentSummary1.text).toContain('Send via Zelle: bob@example.com');

    const pollWithManualDraft = createStoppedPoll({
      id: 'poll-pub-manual-draft',
      draftPaymentInstructions: 'Cash in person tonight',
    });
    const adapters2 = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [pollWithManualDraft],
    });

    const result2 = await publishPoll(adapters2, pollWithManualDraft, {
      settings: settingsWithCollectors,
    });
    expect(result2.ok).toBe(true);
    const sentSummary2 = adapters2.controls.getSentMessages()[2];
    expect(sentSummary2.text).toContain('Cash in person tonight');
    expect(sentSummary2.text).not.toContain('bob@example.com');
  });
});
