import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './v2/adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS } from './v2/constants';
import {
  resendPaymentSummary,
  togglePaymentRowPaid,
  updatePaymentSummaryRow,
} from './v2/domain/paymentTracker';
import { buildLegacyCreateStub, mirrorCreatePollToLegacy } from './v2/legacyBridge';
import type { V2Poll } from './v2/types';
import { V2App } from './v2/V2App';

function makeFinalizedPoll(): V2Poll {
  return {
    id: 'poll_final_1',
    messageId: 77,
    chatId: '-1001234567890',
    question: 'Thursday Volleyball?',
    options: [
      { text: 'Thu 10/10 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'finalized',
    archived: false,
    stoppedAt: 1_700_000_100_000,
    finalizedAt: 1_700_000_200_000,
    publishedLineups: [
      {
        optionIndex: 0,
        messageId: 501,
        chatId: '-1001234567890',
        text: '<b>Thu 10/10 | 8PM - 10PM | VB1</b>\n\n1. Alice (@alice)',
        sentAt: 1_700_000_200_000,
      },
    ],
    paymentSummary: {
      messageId: 502,
      chatId: '-1001234567890',
      title: '💰 Summary Payments',
      instructions: 'Zelle: organizer@example.com',
      rows: [
        {
          id: 'tg_101',
          playerId: 'tg_101',
          telegramUserId: 101,
          name: 'Alice',
          username: 'alice',
          amount: 20,
          paid: false,
        },
      ],
      hasMissingPriceWarning: false,
      renderedText: '<b>💰 Summary Payments</b>\nZelle: organizer@example.com\n\nAlice (@alice): <b>$20.00</b> ❌',
      sentAt: 1_700_000_200_000,
      updatedAt: 1_700_000_200_000,
    },
  };
}

describe('Issue #28 Legacy Sync & New<->Legacy Coexistence', () => {
  it('mirrors post-publish Payment Summary edits and re-sends to Legacy (isolated from saveLegacyPoll failures)', async () => {
    const initialPoll = makeFinalizedPoll();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      telegramSettings: { tgBotToken: 'bot-token', tgChatId: '-1001234567890' },
      v2Polls: [initialPoll],
    });

    // Seed an initial Telegram message so editMessageText can find message 502
    const sent = await adapters.telegram.sendMessage({
      botToken: 'bot-token',
      chatId: '-1001234567890',
      text: initialPoll.paymentSummary!.renderedText,
      parseMode: 'HTML',
    });
    expect(sent.ok).toBe(true);
    if (!sent.ok) return;

    await adapters.store.updateV2PollTransaction(initialPoll.id, (current) =>
      current && current.paymentSummary
        ? {
            ...current,
            paymentSummary: { ...current.paymentSummary, messageId: sent.data.messageId },
          }
        : null,
    );

    const legacySnapshots: any[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((polls) => {
      legacySnapshots.push(polls);
    });

    const toggleResult = await togglePaymentRowPaid(adapters, initialPoll.id, 'tg_101');
    expect(toggleResult.ok).toBe(true);

    let latestLegacy = legacySnapshots[legacySnapshots.length - 1]?.find(
      (p: any) => p.id === initialPoll.id,
    );
    expect(latestLegacy).toBeDefined();
    expect(latestLegacy.chatId).toBe('-1001234567890');
    expect(latestLegacy.sentSummaries?.[0]?.users?.[0]?.paid).toBe(true);
    expect(latestLegacy.sentSummaries?.[0]?.text).toContain('✅');

    // Also test resendPaymentSummary mirroring
    adapters.controls.deleteTelegramMessage('-1001234567890', sent.data.messageId);
    const resendResult = await resendPaymentSummary(adapters, initialPoll.id);
    expect(resendResult.ok).toBe(true);

    latestLegacy = legacySnapshots[legacySnapshots.length - 1]?.find(
      (p: any) => p.id === initialPoll.id,
    );
    expect(latestLegacy.sentSummaries?.[0]?.messageId).toBe(
      resendResult.poll?.paymentSummary?.messageId,
    );

    // Isolate Legacy mirror errors so v2 payment update still succeeds
    const saveLegacySpy = vi
      .spyOn(adapters.store, 'saveLegacyPoll')
      .mockRejectedValueOnce(new Error('Legacy mirror write failed'));

    const renameResult = await updatePaymentSummaryRow(adapters, initialPoll.id, 'tg_101', {
      amount: 25,
    });
    expect(renameResult.ok).toBe(true);
    expect(saveLegacySpy).toHaveBeenCalledTimes(1);

    unsubLegacy();
  });

  it('syncs v2 activeChatId to settings/telegram.tgChatId when tgChatId is empty without overwriting existing tgChatId', async () => {
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      telegramSettings: {
        tgBotToken: 'bot-token',
        tgChatId: '-1001111111111',
      },
      v2Settings: {
        ...DEFAULT_V2_SETTINGS,
        savedChats: [],
        activeChatId: '',
      },
    });

    render(<V2App adapters={adapters} />);

    // Open Settings and save with empty activeChatId: existing tgChatId must be preserved
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save Settings' }));

    await waitFor(async () => {
      const tgSettings = await adapters.store.getTelegramSettings();
      expect(tgSettings.tgChatId).toBe('-1001111111111');
    });

    // Clear legacy tgChatId, then add a target chat in v2 Settings and save: tgChatId should sync
    await adapters.store.saveTelegramSettings({ tgChatId: '' });
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByLabelText('New chat label'), { target: { value: 'Main Group' } });
    fireEvent.change(screen.getByLabelText('New chat ID'), {
      target: { value: '-1002222222222' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add Chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }));

    await waitFor(async () => {
      const tgSettings = await adapters.store.getTelegramSettings();
      expect(tgSettings.tgChatId).toBe('-1002222222222');
    });
  });

  it('preserves poll.chatId on live LegacyPoll stubs via buildLegacyCreateStub and mirrorCreatePollToLegacy', async () => {
    const livePoll: V2Poll = {
      id: 'poll_live_chat',
      messageId: 123,
      chatId: '-1002222222222',
      question: 'Non-default chat poll?',
      options: [{ text: 'Fri 8PM | VB2', courtPrice: 220, isFallback: false }],
      createdAt: 1_700_000_000_000,
      stage: 'live',
      archived: false,
    };

    const stub = buildLegacyCreateStub(livePoll);
    expect(stub.chatId).toBe('-1002222222222');

    const adapters = createInMemoryAdapters();
    let storedLegacy: any[] = [];
    const unsub = adapters.store.subscribeLegacyPolls((polls) => {
      storedLegacy = polls;
    });

    await mirrorCreatePollToLegacy(adapters.store, livePoll);
    unsub();

    expect(storedLegacy).toHaveLength(1);
    expect(storedLegacy[0].chatId).toBe('-1002222222222');
  });
});
