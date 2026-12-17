import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS } from '../constants';
import type { PaymentSummaryRow, Player, V2Poll } from '../types';
import {
  addPaymentSummaryRow,
  removePaymentSummaryRow,
  retryPaymentSummarySync,
  updatePaymentSummaryHeader,
  updatePaymentSummaryRow,
} from './paymentTracker';
import {
  formatPaymentSummaryHtml,
  TELEGRAM_MESSAGE_MAX_LENGTH,
} from './telegramFormatter';

function buildFinalizedPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  const rows: PaymentSummaryRow[] = [
    {
      id: 'tg_101',
      playerId: 'tg_101',
      telegramUserId: 101,
      name: 'Alice',
      username: 'alice_vb',
      amount: 20,
      paid: false,
    },
    {
      id: 'tg_202',
      playerId: 'tg_202',
      telegramUserId: 202,
      name: 'Charlie',
      username: 'charlie_vb',
      amount: 20,
      paid: true,
    },
  ];

  const baseSummary = {
    messageId: 500,
    chatId: '-1001234567890',
    title: '💰 Summary Payments',
    instructions: 'Zelle: 555-0101',
    rows,
    hasMissingPriceWarning: false,
    renderedText: '',
    sentAt: 1000,
    updatedAt: 1000,
  };
  baseSummary.renderedText = formatPaymentSummaryHtml(baseSummary);

  return {
    id: 'poll_final_20',
    messageId: 10,
    chatId: '-1001234567890',
    question: 'Thursday Volleyball?',
    options: [
      { text: 'Thu 8pm VB1 ($40)', courtPrice: 40, isFallback: false },
    ],
    createdAt: 500,
    stage: 'finalized',
    archived: false,
    stoppedAt: 800,
    finalizedAt: 1000,
    paymentSummary: baseSummary,
    ...overrides,
  };
}

function seedAdapters(poll: V2Poll, botToken = 'bot-token-test', players: Player[] = []) {
  const adapters = createInMemoryAdapters({
    user: {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    },
    telegramSettings: {
      tgBotToken: botToken,
      tgChatId: '-1001234567890',
    },
    v2Polls: [poll],
    v2Players: players,
  });

  // Seed the sent Telegram message so editMessageText succeeds unless overridden
  return { adapters, poll };
}

async function seedPublishedTelegramMessage(
  adapters: ReturnType<typeof createInMemoryAdapters>,
  poll: V2Poll,
) {
  if (!poll.paymentSummary) return;
  // Create a message in memory adapter with matching messageId? InMemoryAdapters starts at 1000.
  // So let's send one message via telegram.sendMessage and set poll.paymentSummary.messageId to it.
  const sent = await adapters.telegram.sendMessage({
    botToken: 'bot-token-test',
    chatId: poll.paymentSummary.chatId,
    text: poll.paymentSummary.renderedText,
    parseMode: 'HTML',
  });
  if (sent.ok) {
    await adapters.store.saveV2Poll({
      ...poll,
      paymentSummary: {
        ...poll.paymentSummary,
        messageId: sent.data.messageId,
      },
    });
  }
}

describe('paymentTracker hardening (Issue #20)', () => {
  describe('Telegram message empty & 4096-character validation', () => {
    it('exports TELEGRAM_MESSAGE_MAX_LENGTH as 4096', () => {
      expect(TELEGRAM_MESSAGE_MAX_LENGTH).toBe(4096);
    });

    it('rejects edits that produce >4096-char Payment Summary HTML before committing to store or calling Telegram', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const beforeMessages = adapters.controls.getSentMessages();
      const originalRendered = (await adapters.store.getV2Poll(poll.id))!.paymentSummary!.renderedText;

      const hugeInstructions = 'A'.repeat(TELEGRAM_MESSAGE_MAX_LENGTH + 100);
      const result = await updatePaymentSummaryHeader(adapters, poll.id, {
        instructions: hugeInstructions,
      });

      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.error).toMatch(/4096/);

      // Store must NOT have committed the oversized summary
      const storedAfter = await adapters.store.getV2Poll(poll.id);
      expect(storedAfter?.paymentSummary?.renderedText).toBe(originalRendered);
      expect(storedAfter?.paymentSummary?.instructions).toBe('Zelle: 555-0101');

      // Telegram must NOT have been edited
      const afterMessages = adapters.controls.getSentMessages();
      expect(afterMessages[0].editCount).toBe(beforeMessages[0].editCount);
    });

    it('rejects edits that produce empty Payment Summary text before committing to store', async () => {
      const poll = buildFinalizedPoll({
        paymentSummary: {
          messageId: 1000,
          chatId: '-1001234567890',
          title: '💰 Summary Payments',
          instructions: '',
          rows: [
            {
              id: 'tg_101',
              playerId: 'tg_101',
              telegramUserId: 101,
              name: 'Alice',
              amount: 20,
              paid: false,
            },
          ],
          hasMissingPriceWarning: false,
          renderedText: '<b>💰 Summary Payments</b>\n\nAlice: <b>$20.00</b> ❌\n',
          sentAt: 1000,
          updatedAt: 1000,
        },
      });
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      // Clear title & instructions first (rows remain, so non-empty)
      const clearHeader = await updatePaymentSummaryHeader(adapters, poll.id, {
        title: '',
        instructions: '',
      });
      expect(clearHeader.ok).toBe(true);

      // Now removing the last row would produce an empty Payment Summary
      const removeLast = await removePaymentSummaryRow(adapters, poll.id, 'tg_101');
      expect(removeLast.ok).toBe(false);
      expect(removeLast.status).toBe('store_error');
      expect(removeLast.error).toMatch(/empty/i);

      const storedAfter = await adapters.store.getV2Poll(poll.id);
      expect(storedAfter?.paymentSummary?.rows).toHaveLength(1);
    });
  });

  describe('duplicate-row prevention in addPaymentSummaryRow', () => {
    it('rejects adding a row when playerId already exists in the Payment Summary', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const result = await addPaymentSummaryRow(adapters, poll.id, {
        playerId: 'tg_101',
        name: 'Alice Duplicate',
        amount: 25,
      });

      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.error).toMatch(/already/i);

      const stored = await adapters.store.getV2Poll(poll.id);
      expect(stored?.paymentSummary?.rows).toHaveLength(2);
    });

    it('rejects adding a manual Player whose telegramUserId already belongs to a row', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const result = await addPaymentSummaryRow(adapters, poll.id, {
        playerId: 'manual_999',
        telegramUserId: 101,
        name: 'Manual Alice',
        amount: 15,
      });

      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.error).toMatch(/101/);

      const stored = await adapters.store.getV2Poll(poll.id);
      expect(stored?.paymentSummary?.rows).toHaveLength(2);
    });

    it('rejects adding a manual Player whose @handle matches an existing row case-insensitively', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const result = await addPaymentSummaryRow(adapters, poll.id, {
        playerId: 'manual_888',
        name: 'Charlie Clone',
        username: '@CHARLIE_VB',
        amount: 30,
      });

      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.error).toMatch(/charlie_vb/i);

      const stored = await adapters.store.getV2Poll(poll.id);
      expect(stored?.paymentSummary?.rows).toHaveLength(2);
    });
  });

  describe('alphabetical rename sorting in updatePaymentSummaryRow', () => {
    it('re-sorts rows alphabetically by name when renaming a Player', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const result = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
        name: 'Zoe',
      });

      expect(result.ok).toBe(true);
      expect(result.status).toBe('synced');
      expect(result.poll?.paymentSummary?.rows.map((r) => r.name)).toEqual(['Charlie', 'Zoe']);

      const sent = adapters.controls.getSentMessages();
      const charliePos = sent[0].text.indexOf('Charlie');
      const zoePos = sent[0].text.indexOf('Zoe');
      expect(charliePos).toBeGreaterThan(-1);
      expect(zoePos).toBeGreaterThan(charliePos);
    });
  });

  describe('retryPaymentSummarySync & canRetrySync', () => {
    it('sets canRetrySync on missing_bot_token and pushes latest committed summary once token is added', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll, '');
      await seedPublishedTelegramMessage(adapters, poll);

      const editResult = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
        amount: 25,
      });

      expect(editResult.ok).toBe(false);
      expect(editResult.status).toBe('missing_bot_token');
      expect(editResult.canRetrySync).toBe(true);

      // Still missing token when retrying
      const stillMissing = await retryPaymentSummarySync(adapters, poll.id);
      expect(stillMissing.ok).toBe(false);
      expect(stillMissing.status).toBe('missing_bot_token');
      expect(stillMissing.canRetrySync).toBe(true);

      // Configure token and retry sync
      await adapters.store.saveTelegramSettings({ tgBotToken: 'bot-token-configured' });
      const retryResult = await retryPaymentSummarySync(adapters, poll.id);

      expect(retryResult.ok).toBe(true);
      expect(retryResult.status).toBe('synced');
      const sent = adapters.controls.getSentMessages();
      expect(sent[0].text).toContain('$25.00');
    });

    it('sets canRetrySync on transient Telegram errors and canResend on message_not_found', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      adapters.controls.failNextTelegramCall('editMessageText', {
        code: 'network',
        message: 'Temporary network timeout',
      });

      const failedEdit = await updatePaymentSummaryHeader(adapters, poll.id, {
        title: 'Updated Title',
      });
      expect(failedEdit.ok).toBe(false);
      expect(failedEdit.status).toBe('telegram_error');
      expect(failedEdit.canRetrySync).toBe(true);

      // Second transient failure during retryPaymentSummarySync keeps canRetrySync: true
      adapters.controls.failNextTelegramCall('editMessageText', {
        code: 'rate_limited',
        message: 'Too Many Requests',
        httpStatus: 429,
      });
      const failedRetry = await retryPaymentSummarySync(adapters, poll.id);
      expect(failedRetry.ok).toBe(false);
      expect(failedRetry.status).toBe('telegram_error');
      expect(failedRetry.canRetrySync).toBe(true);

      // Now delete message in Telegram -> retryPaymentSummarySync surfaces canResend: true
      const loaded = await adapters.store.getV2Poll(poll.id);
      adapters.controls.deleteTelegramMessage(
        loaded!.paymentSummary!.chatId,
        loaded!.paymentSummary!.messageId,
      );
      const notFoundRetry = await retryPaymentSummarySync(adapters, poll.id);
      expect(notFoundRetry.ok).toBe(false);
      expect(notFoundRetry.status).toBe('message_not_found');
      expect(notFoundRetry.canResend).toBe(true);
    });

    it('returns structured store_error with canRetrySync: true when getTelegramSettings rejects', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const failingAdapters = {
        ...adapters,
        store: {
          ...adapters.store,
          async getTelegramSettings() {
            throw new Error('Firestore settings unavailable');
          },
        },
      };

      const result = await retryPaymentSummarySync(failingAdapters, poll.id);
      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.canRetrySync).toBe(true);
      expect(result.poll?.id).toBe(poll.id);
      expect(result.error).toBe('Firestore settings unavailable');

      const nonErrorAdapters = {
        ...adapters,
        store: {
          ...adapters.store,
          async getTelegramSettings() {
            throw 'unexpected';
          },
        },
      };

      const fallbackResult = await retryPaymentSummarySync(nonErrorAdapters, poll.id);
      expect(fallbackResult.ok).toBe(false);
      expect(fallbackResult.status).toBe('store_error');
      expect(fallbackResult.canRetrySync).toBe(true);
      expect(fallbackResult.error).toBe('Failed to load Telegram settings.');
    });
  });

  describe('reconcile exhaustion in syncPaymentSummaryToTelegram', () => {
    it('returns telegram_error with canRetrySync: true when reconcile passes are exhausted while an unsent diff remains', async () => {
      const poll = buildFinalizedPoll();
      const { adapters } = seedAdapters(poll);
      await seedPublishedTelegramMessage(adapters, poll);

      const seededPoll = (await adapters.store.getV2Poll(poll.id))!;
      let pollRevision = 1;
      const originalEdit = adapters.telegram.editMessageText.bind(adapters.telegram);
      const wrappedAdapters = {
        ...adapters,
        telegram: {
          ...adapters.telegram,
          async editMessageText(params: Parameters<typeof originalEdit>[0]) {
            const res = await originalEdit(params);
            // Simulate another organizer committing a new change while editMessageText was in flight
            pollRevision += 1;
            const bumped = await adapters.store.getV2Poll(poll.id);
            if (bumped?.paymentSummary) {
              const nextSummary = {
                ...bumped.paymentSummary,
                title: `Concurrent Update #${pollRevision}`,
              };
              nextSummary.renderedText = formatPaymentSummaryHtml(nextSummary);
              await adapters.store.saveV2Poll({
                ...bumped,
                paymentSummary: nextSummary,
              });
            }
            return res;
          },
        },
      };

      const result = await updatePaymentSummaryHeader(wrappedAdapters, seededPoll.id, {
        title: 'Initial Edit',
      });

      expect(result.ok).toBe(false);
      expect(result.status).toBe('telegram_error');
      expect(result.canRetrySync).toBe(true);
      expect(result.poll?.paymentSummary?.title).toBe('Concurrent Update #6');
    });
  });
});
