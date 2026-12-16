import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import type { V2Poll } from '../types';
import { formatPaymentSummaryHtml } from './telegramFormatter';
import {
  addPaymentSummaryRow,
  removePaymentSummaryRow,
  resendPaymentSummary,
  togglePaymentRowPaid,
  updatePaymentSummaryHeader,
  updatePaymentSummaryRow,
} from './paymentTracker';

async function seedFinalizedPollWithSentMessage(overrides: Partial<V2Poll> = {}) {
  const initialRows = [
    {
      id: 'tg_101',
      playerId: 'tg_101',
      telegramUserId: 101,
      name: 'Alice <Ace>',
      username: 'alice',
      amount: 25,
      paid: false,
    },
    {
      id: 'tg_202',
      playerId: 'tg_202',
      telegramUserId: 202,
      name: 'Bob & Co',
      amount: 30,
      paid: false,
    },
    {
      id: 'manual_1',
      playerId: 'manual_1',
      name: 'Charlie',
      amount: 25,
      paid: true,
    },
  ];

  const title = '💰 Summary Payments';
  const instructions = 'Zelle: 5550100000';
  const renderedText = formatPaymentSummaryHtml({
    title,
    instructions,
    rows: initialRows,
    hasMissingPriceWarning: false,
  });

  const adapters = createInMemoryAdapters({
    telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
  });

  const sendResult = await adapters.telegram.sendMessage({
    botToken: 'bot-token',
    chatId: '-1002222222222',
    text: renderedText,
    parseMode: 'HTML',
  });
  if (!sendResult.ok) {
    throw new Error('Failed to seed Telegram message');
  }

  const poll: V2Poll = {
    id: 'poll-finalized-1',
    messageId: 500,
    chatId: '-1002222222222',
    question: 'Friday Volleyball',
    options: [
      { text: 'Fri 12/18 | 8PM - 10PM | VB1', courtPrice: 80, isFallback: false },
    ],
    createdAt: 1_000,
    stage: 'finalized',
    stoppedAt: 2_000,
    finalizedAt: 3_000,
    archived: false,
    paymentSummary: {
      messageId: sendResult.data.messageId,
      chatId: sendResult.data.chatId,
      title,
      instructions,
      rows: initialRows,
      hasMissingPriceWarning: false,
      renderedText,
      sentAt: 3_000,
      updatedAt: 3_000,
    },
    ...overrides,
  };

  await adapters.store.saveV2Poll(poll);
  return { adapters, poll, summaryMessageId: sendResult.data.messageId };
}

describe('paymentTracker domain workflows', () => {
  it('toggles Paid/Unpaid transactionally and updates Telegram immediately with escaped HTML', async () => {
    const { adapters, poll, summaryMessageId } = await seedFinalizedPollWithSentMessage();

    const result = await togglePaymentRowPaid(adapters, poll.id, 'tg_101', {
      now: () => 4_000,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe('synced');
    expect(result.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.paid).toBe(true);
    expect(result.poll?.paymentSummary?.updatedAt).toBe(4_000);

    const messages = adapters.controls.getSentMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0].messageId).toBe(summaryMessageId);
    expect(messages[0].editCount).toBe(1);
    expect(messages[0].text).toBe(
      [
        '<b>💰 Summary Payments</b>',
        'Zelle: 5550100000',
        '',
        'Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅',
        '<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ❌',
        'Charlie: <b>$25.00</b> ✅',
        '',
      ].join('\n'),
    );
    expect(messages[0].text).not.toContain('Total to collect');
  });

  it('merges concurrent Paid/Unpaid toggles from two organizers safely via store transactions without overwriting each other', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();

    const [firstResult, secondResult] = await Promise.all([
      togglePaymentRowPaid(adapters, poll.id, 'tg_101', { now: () => 4_100 }),
      togglePaymentRowPaid(adapters, poll.id, 'tg_202', { now: () => 4_200 }),
    ]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);

    // Final stored state has BOTH Alice and Bob marked Paid
    let storedPolls: V2Poll[] = [];
    const unsub = adapters.store.subscribeV2Polls((list) => {
      storedPolls = list;
    });
    unsub();

    const finalRows = storedPolls[0].paymentSummary?.rows ?? [];
    expect(finalRows.find((r) => r.id === 'tg_101')?.paid).toBe(true);
    expect(finalRows.find((r) => r.id === 'tg_202')?.paid).toBe(true);
    expect(finalRows.find((r) => r.id === 'manual_1')?.paid).toBe(true);

    // Final Telegram message reflects BOTH paid markers
    const [message] = adapters.controls.getSentMessages();
    expect(message.text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');
    expect(message.text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ✅');
    expect(message.text).toContain('Charlie: <b>$25.00</b> ✅');
  });

  it('updates Payment Summary header/instructions when changed and skips Telegram API calls when unchanged', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();

    // Unchanged header -> skips Telegram call
    const noopResult = await updatePaymentSummaryHeader(adapters, poll.id, {
      title: '  💰 Summary Payments  ',
      instructions: 'Zelle: 5550100000',
    });
    expect(noopResult.ok).toBe(true);
    expect(noopResult.status).toBe('unchanged');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(0);

    // Changed header -> commits and syncs escaped HTML
    const changedResult = await updatePaymentSummaryHeader(
      adapters,
      poll.id,
      {
        title: '💰 Friday <Volleyball> & Drinks',
        instructions: 'Zelle: 555-0199 <memo: VB>',
      },
      { now: () => 5_000 },
    );
    expect(changedResult.ok).toBe(true);
    expect(changedResult.status).toBe('synced');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<b>💰 Friday &lt;Volleyball&gt; &amp; Drinks</b>\nZelle: 555-0199 &lt;memo: VB&gt;\n\n',
    );
  });

  it('edits row name, handle, and amount in isolation (preserving handle/telegramUserId on rename, leaving other rows and v2Players untouched, skipping unchanged)', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();
    await adapters.store.saveV2Player({
      id: 'tg_101',
      telegramUserId: 101,
      name: 'Alice <Ace>',
      username: 'alice',
      createdAt: 100,
      updatedAt: 100,
    });

    // Unchanged row edit -> skips Telegram
    const noop = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
      name: 'Alice <Ace>',
    });
    expect(noop.ok).toBe(true);
    expect(noop.status).toBe('unchanged');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(0);

    // Rename Alice -> preserves @alice AND telegramUserId: 101
    const renamed = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
      name: 'Alicia Star',
    });
    expect(renamed.ok).toBe(true);
    const aliceRowAfterRename = renamed.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101');
    expect(aliceRowAfterRename).toMatchObject({
      name: 'Alicia Star',
      username: 'alice',
      telegramUserId: 101,
      amount: 25,
    });
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Alicia Star (@alice): <b>$25.00</b> ❌',
    );

    // Clear Alice's handle -> preserves telegramUserId so Telegram falls back to tg://user link
    const clearedHandle = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
      username: '   ',
    });
    expect(clearedHandle.ok).toBe(true);
    expect(clearedHandle.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.username).toBeUndefined();
    expect(clearedHandle.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.telegramUserId).toBe(101);
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<a href="tg://user?id=101">Alicia Star</a>: <b>$25.00</b> ❌',
    );

    // Update Alice's amount -> Bob ($30) and Charlie ($25) remain untouched!
    const updatedAmount = await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', {
      amount: 12.5,
    });
    expect(updatedAmount.ok).toBe(true);
    const rows = updatedAmount.poll?.paymentSummary?.rows ?? [];
    expect(rows.find((r) => r.id === 'tg_101')?.amount).toBe(12.5);
    expect(rows.find((r) => r.id === 'tg_202')?.amount).toBe(30);
    expect(rows.find((r) => r.id === 'manual_1')?.amount).toBe(25);

    // v2Players directory record was NEVER mutated
    let players: { id: string; name: string; username?: string }[] = [];
    const unsub = adapters.store.subscribeV2Players((list) => {
      players = list;
    });
    unsub();
    expect(players).toHaveLength(1);
    expect(players[0].name).toBe('Alice <Ace>');
    expect(players[0].username).toBe('alice');
  });

  it('sets, updates, validates, and clears row telegramUserId in isolation while skipping Telegram when unchanged', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();
    await adapters.store.saveV2Player({
      id: 'manual_1',
      name: 'Charlie',
      createdAt: 100,
      updatedAt: 100,
    });

    // 1. Setting an invalid telegramUserId (<= 0, decimal, >= 1e12) is rejected without calling Telegram
    for (const badId of [0, -7, 12.5, Number.NaN, 1_000_000_000_000, 1_735_000_000_000]) {
      const invalid = await updatePaymentSummaryRow(adapters, poll.id, 'manual_1', {
        telegramUserId: badId,
      });
      expect(invalid.ok).toBe(false);
      expect(invalid.status).toBe('store_error');
      expect(invalid.error).toMatch(/Telegram User ID/i);
    }
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(0);

    // 2. Setting a valid telegramUserId on handle-less manual row emits tg://user?id= link in Telegram HTML
    const setId = await updatePaymentSummaryRow(adapters, poll.id, 'manual_1', {
      telegramUserId: 777888,
    });
    expect(setId.ok).toBe(true);
    expect(setId.status).toBe('synced');
    expect(setId.poll?.paymentSummary?.rows.find((r) => r.id === 'manual_1')?.telegramUserId).toBe(
      777888,
    );
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      '<a href="tg://user?id=777888">Charlie</a>: <b>$25.00</b> ✅',
    );

    // 3. Passing the same telegramUserId skips Telegram
    const unchanged = await updatePaymentSummaryRow(adapters, poll.id, 'manual_1', {
      telegramUserId: 777888,
    });
    expect(unchanged.ok).toBe(true);
    expect(unchanged.status).toBe('unchanged');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);

    // 4. Clearing telegramUserId removes the property cleanly and reverts to plain text Name
    const cleared = await updatePaymentSummaryRow(adapters, poll.id, 'manual_1', {
      telegramUserId: null,
    });
    expect(cleared.ok).toBe(true);
    expect(cleared.status).toBe('synced');
    const charlieRow = cleared.poll?.paymentSummary?.rows.find((r) => r.id === 'manual_1');
    expect(charlieRow?.telegramUserId).toBeUndefined();
    expect('telegramUserId' in (charlieRow ?? {})).toBe(false);
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(2);
    expect(adapters.controls.getSentMessages()[0].text).toContain('Charlie: <b>$25.00</b> ✅');
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('tg://user?id=777888');

    // 5. Other rows' amounts and v2Players remain untouched
    expect(cleared.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.amount).toBe(25);
    expect(cleared.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_202')?.amount).toBe(30);
    let players: { id: string; telegramUserId?: number }[] = [];
    const unsub = adapters.store.subscribeV2Players((list) => {
      players = list;
    });
    unsub();
    expect(players.find((p) => p.id === 'manual_1')?.telegramUserId).toBeUndefined();
  });

  it('adds and removes Payment Summary rows immediately without recalculating other rows', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();

    const addResult = await addPaymentSummaryRow(adapters, poll.id, {
      playerId: 'manual_99',
      name: 'Bella <Guest>',
      username: '@bella_v',
      amount: 15,
    });
    expect(addResult.ok).toBe(true);
    expect(addResult.status).toBe('synced');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(1);
    expect(adapters.controls.getSentMessages()[0].text).toContain(
      'Bella &lt;Guest&gt; (@bella_v): <b>$15.00</b> ❌',
    );
    // Alphabetical insertion: Alice -> Bella -> Bob -> Charlie
    expect(addResult.poll?.paymentSummary?.rows.map((r) => r.name)).toEqual([
      'Alice <Ace>',
      'Bella <Guest>',
      'Bob & Co',
      'Charlie',
    ]);
    // Other rows' amounts unchanged
    expect(addResult.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.amount).toBe(25);
    expect(addResult.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_202')?.amount).toBe(30);

    // Remove Charlie -> syncs immediately and leaves remaining amounts untouched
    const removeResult = await removePaymentSummaryRow(adapters, poll.id, 'manual_1');
    expect(removeResult.ok).toBe(true);
    expect(removeResult.status).toBe('synced');
    expect(adapters.controls.getSentMessages()[0].editCount).toBe(2);
    expect(adapters.controls.getSentMessages()[0].text).not.toContain('Charlie');
    expect(removeResult.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.amount).toBe(25);
    expect(removeResult.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_202')?.amount).toBe(30);
  });

  it('treats message_not_modified as benign no-op and surfaces general Telegram errors clearly', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();

    // message_not_modified is treated as non-fatal / synced
    adapters.controls.failNextTelegramCall('editMessageText', {
      code: 'message_not_modified',
      message: 'Bad Request: message is not modified',
      httpStatus: 400,
    });
    const benign = await togglePaymentRowPaid(adapters, poll.id, 'tg_101');
    expect(benign.ok).toBe(true);
    expect(benign.status).toBe('synced');
    expect(benign.error).toBeUndefined();

    // rate_limited / other Telegram errors surface clear inline feedback without canResend
    adapters.controls.failNextTelegramCall('editMessageText', {
      code: 'rate_limited',
      message: 'Too Many Requests: retry after 5',
      httpStatus: 429,
      retryAfterSeconds: 5,
    });
    const failed = await togglePaymentRowPaid(adapters, poll.id, 'tg_202');
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe('telegram_error');
    expect(failed.telegramErrorCode).toBe('rate_limited');
    expect(failed.canResend).toBeFalsy();
    expect(failed.error).toContain('Too Many Requests');
  });

  it('handles deleted Payment Summary message via message_not_found and recovers with resendPaymentSummary', async () => {
    const { adapters, poll, summaryMessageId } = await seedFinalizedPollWithSentMessage();

    // Simulate someone deleting the Payment Summary message in Telegram chat
    adapters.controls.deleteTelegramMessage(poll.chatId, summaryMessageId);

    const toggleResult = await togglePaymentRowPaid(adapters, poll.id, 'tg_101', {
      now: () => 6_000,
    });
    expect(toggleResult.ok).toBe(false);
    expect(toggleResult.status).toBe('message_not_found');
    expect(toggleResult.telegramErrorCode).toBe('message_not_found');
    expect(toggleResult.canResend).toBe(true);
    // Mutation was still committed locally in Firestore before Telegram failed
    expect(toggleResult.poll?.paymentSummary?.rows.find((r) => r.id === 'tg_101')?.paid).toBe(true);

    // Re-send Payment Summary posts a fresh message with the committed state and updates messageId
    const resendResult = await resendPaymentSummary(adapters, poll.id, {
      now: () => 6_500,
    });
    expect(resendResult.ok).toBe(true);
    expect(resendResult.status).toBe('synced');
    const newMessageId = resendResult.poll?.paymentSummary?.messageId;
    expect(newMessageId).toBeDefined();
    expect(newMessageId).not.toBe(summaryMessageId);

    const messages = adapters.controls.getSentMessages();
    expect(messages).toHaveLength(2);
    expect(messages[1].messageId).toBe(newMessageId);
    expect(messages[1].text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');

    // Subsequent edits target the NEW messageId cleanly!
    const nextToggle = await togglePaymentRowPaid(adapters, poll.id, 'tg_202', {
      now: () => 7_000,
    });
    expect(nextToggle.ok).toBe(true);
    expect(nextToggle.status).toBe('synced');
    const updatedMessages = adapters.controls.getSentMessages();
    expect(updatedMessages[1].editCount).toBe(1);
    expect(updatedMessages[1].text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ✅');
  });

  it('rejects all Payment Tracker mutations and re-send when the poll is archived', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage({
      archived: true,
      archivedAt: 4_000,
    });

    const results = [
      await togglePaymentRowPaid(adapters, poll.id, 'tg_101'),
      await updatePaymentSummaryHeader(adapters, poll.id, { title: 'Edited Title' }),
      await updatePaymentSummaryRow(adapters, poll.id, 'tg_101', { amount: 99 }),
      await addPaymentSummaryRow(adapters, poll.id, { name: 'New Guest', amount: 10 }),
      await removePaymentSummaryRow(adapters, poll.id, 'tg_101'),
      await resendPaymentSummary(adapters, poll.id),
    ];

    for (const result of results) {
      expect(result.ok).toBe(false);
      expect(result.status).toBe('store_error');
      expect(result.error).toMatch(/archived/i);
    }

    const messages = adapters.controls.getSentMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0].editCount).toBe(0);
  });

  it('reconciles Telegram when an earlier slower editMessageText resolves after a newer concurrent edit', async () => {
    const { adapters, poll } = await seedFinalizedPollWithSentMessage();

    let callIndex = 0;
    let releaseFirstEdit: (() => void) | null = null;
    let markSecondEditFinished: (() => void) | null = null;
    const secondEditFinished = new Promise<void>((resolve) => {
      markSecondEditFinished = resolve;
    });

    const originalEdit = adapters.telegram.editMessageText.bind(adapters.telegram);
    adapters.telegram.editMessageText = async (params) => {
      callIndex += 1;
      if (callIndex === 1) {
        // Delay the 1st (stale) Telegram edit until AFTER the 2nd (newer) edit has completed
        await new Promise<void>((resolve) => {
          releaseFirstEdit = resolve;
        });
        return originalEdit(params);
      }
      const res = await originalEdit(params);
      if (callIndex === 2) {
        markSecondEditFinished?.();
      }
      return res;
    };

    const firstToggle = togglePaymentRowPaid(adapters, poll.id, 'tg_101', { now: () => 4_100 });
    const secondToggle = togglePaymentRowPaid(adapters, poll.id, 'tg_202', { now: () => 4_200 });

    // Wait until the 2nd edit (containing both Alice & Bob paid) has been applied to Telegram
    await secondEditFinished;
    // Now let the slower 1st edit land on Telegram out of order (overwriting with Alice-only)
    releaseFirstEdit!();

    const [firstResult, secondResult] = await Promise.all([firstToggle, secondToggle]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);

    // Final Telegram message MUST converge to the latest committed state (BOTH Alice and Bob paid)
    const [message] = adapters.controls.getSentMessages();
    expect(message.text).toContain('Alice &lt;Ace&gt; (@alice): <b>$25.00</b> ✅');
    expect(message.text).toContain('<a href="tg://user?id=202">Bob &amp; Co</a>: <b>$30.00</b> ✅');
    expect(message.text).toContain('Charlie: <b>$25.00</b> ✅');
  });
});
