import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { DEFAULT_V2_SETTINGS } from '../constants';
import type { V2AppSettings, V2Poll } from '../types';
import { publishPoll } from './publishPoll';
import {
  formatLineupHtml,
  parsePublishedLineupLines,
  TELEGRAM_MESSAGE_MAX_LENGTH,
} from './telegramFormatter';

function makeSettings(overrides: Partial<V2AppSettings> = {}): V2AppSettings {
  return {
    ...DEFAULT_V2_SETTINGS,
    savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
    activeChatId: '-1001234567890',
    paymentInstructions: 'Zelle: 555-0100',
    organizerHandles: ['org_handle'],
    ...overrides,
  };
}

function makeStoppedPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll_1',
    messageId: 100,
    chatId: '-1001234567890',
    question: 'Tue/Thu Volleyball',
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
        name: 'Alice',
        username: 'alice_tg',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1001, 1: 1001 },
      },
      tg_102: {
        playerId: 'tg_102',
        telegramUserId: 102,
        name: 'Bob',
        username: 'bob_tg',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1002, 1: 1002 },
      },
      tg_103: {
        playerId: 'tg_103',
        telegramUserId: 103,
        name: 'Charlie',
        username: 'charlie_tg',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1003, 1: 1003 },
      },
    },
    sessionPlayerOrder: {
      0: ['tg_101', 'tg_102', 'tg_103'],
      1: ['tg_101', 'tg_102', 'tg_103'],
    },
    ...overrides,
  };
}

describe('telegramFormatter Lineup parsing & length limit (#21)', () => {
  it('exports TELEGRAM_MESSAGE_MAX_LENGTH as 4096 and parses numbered players from Lineup HTML safely', () => {
    expect(TELEGRAM_MESSAGE_MAX_LENGTH).toBe(4096);

    const html = formatLineupHtml('Tue 7pm - Court 1 <Main>', [
      { name: 'Alice & Bob', username: 'alice_tg' },
      { name: 'Carlos <Sub>', telegramUserId: 202 },
      { name: 'Dana' },
    ]);

    expect(parsePublishedLineupLines(html)).toEqual([
      '1. Alice & Bob (@alice_tg)',
      '2. Carlos <Sub>',
      '3. Dana',
    ]);
  });
});

describe('publishPoll concurrency & validation hardening (#21)', () => {
  it('reloads latest poll state at start and aborts without sending if already finalized or deleted', async () => {
    const stalePoll = makeStoppedPoll();
    const finalizedPoll = makeStoppedPoll({
      stage: 'finalized',
      finalizedAt: 3000,
    });
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [finalizedPoll],
    });

    const result = await publishPoll(adapters, stalePoll, {
      settings: makeSettings(),
    });

    expect(result.ok).toBe(false);
    expect(adapters.controls.getSentMessages()).toHaveLength(0);

    // Also aborts if poll was deleted from store
    await adapters.store.deleteV2Poll(stalePoll.id);
    const deletedResult = await publishPoll(adapters, stalePoll, {
      settings: makeSettings(),
    });
    expect(deletedResult.ok).toBe(false);
    expect(adapters.controls.getSentMessages()).toHaveLength(0);
  });

  it('re-reads poll before each send to skip concurrently sent Lineups and abort if finalized mid-publish', async () => {
    const poll = makeStoppedPoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [poll],
    });

    const origSendMessage = adapters.telegram.sendMessage.bind(adapters.telegram);
    let sendCallIndex = 0;
    adapters.telegram.sendMessage = async (params) => {
      sendCallIndex += 1;
      const response = await origSendMessage(params);
      if (sendCallIndex === 1) {
        // Concurrent organizer already sent Lineup for optionIndex 1 while our first send was in flight
        await adapters.store.updateV2PollTransaction(poll.id, (current) =>
          current
            ? {
                ...current,
                publishedLineups: [
                  ...(current.publishedLineups ?? []),
                  {
                    optionIndex: 1,
                    messageId: 8888,
                    chatId: current.chatId,
                    text: '<b>Thu 7pm - VB2</b>\n\n1. Alice (@alice_tg)\n',
                    sentAt: 2500,
                  },
                ],
              }
            : null,
        );
      }
      return response;
    };

    const result = await publishPoll(adapters, poll, {
      settings: makeSettings(),
      now: () => 5000,
    });

    expect(result.ok).toBe(true);
    expect(result.sentLineupCount).toBe(1);
    expect(result.skippedLineupCount).toBe(1);
    expect(result.sentSummary).toBe(true);
    // Only Lineup 0 + Payment Summary were sent (not duplicate Lineup 1)
    expect(adapters.controls.getSentMessages()).toHaveLength(2);

    // Now verify abort if another organizer finalizes mid-publish
    const poll2 = makeStoppedPoll({ id: 'poll_2' });
    await adapters.store.saveV2Poll(poll2);
    let sendCount2 = 0;
    adapters.telegram.sendMessage = async (params) => {
      sendCount2 += 1;
      const response = await origSendMessage(params);
      if (sendCount2 === 1) {
        await adapters.store.updateV2PollTransaction(poll2.id, (current) =>
          current
            ? {
                ...current,
                stage: 'finalized',
                finalizedAt: 4000,
              }
            : null,
        );
      }
      return response;
    };

    const abortedResult = await publishPoll(adapters, poll2, {
      settings: makeSettings(),
    });
    expect(abortedResult.ok).toBe(false);
    // Should not send Lineup 1 or Payment Summary after poll became finalized
    expect(sendCount2).toBe(1);
  });

  it('validates 4096-char limit for all unsent Lineups and Payment Summary before sending the first message', async () => {
    const longName = 'Player_' + 'X'.repeat(1400);
    const pollTooLongLineup = makeStoppedPoll({
      id: 'poll_long_lineup',
      options: [
        { text: 'Tue 7pm - VB1', courtPrice: 120, isFallback: false },
        { text: 'Thu 7pm - VB2', courtPrice: 120, isFallback: false },
      ],
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 101,
          name: 'Alice',
          optionIds: [0, 1],
          optionVotedAt: { 0: 1, 1: 1 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 102,
          name: 'Bob',
          optionIds: [0, 1],
          optionVotedAt: { 0: 2, 1: 2 },
        },
        tg_3: {
          playerId: 'tg_3',
          telegramUserId: 103,
          name: 'Charlie',
          optionIds: [0, 1],
          optionVotedAt: { 0: 3, 1: 3 },
        },
        tg_4: {
          playerId: 'tg_4',
          telegramUserId: 104,
          name: longName,
          optionIds: [1],
          optionVotedAt: { 1: 4 },
        },
        tg_5: {
          playerId: 'tg_5',
          telegramUserId: 105,
          name: longName + '_2',
          optionIds: [1],
          optionVotedAt: { 1: 5 },
        },
        tg_6: {
          playerId: 'tg_6',
          telegramUserId: 106,
          name: longName + '_3',
          optionIds: [1],
          optionVotedAt: { 1: 6 },
        },
      },
      sessionPlayerOrder: {
        0: ['tg_1', 'tg_2', 'tg_3'],
        1: ['tg_1', 'tg_2', 'tg_3', 'tg_4', 'tg_5', 'tg_6'],
      },
    });

    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [pollTooLongLineup],
    });

    const lineupFail = await publishPoll(adapters, pollTooLongLineup, {
      settings: makeSettings(),
    });
    expect(lineupFail.ok).toBe(false);
    if (!lineupFail.ok) {
      expect(lineupFail.error).toContain('4096');
    }
    // Lineup 0 must NOT have been sent because Lineup 1 failed pre-flight
    expect(adapters.controls.getSentMessages()).toHaveLength(0);

    // Now test Payment Summary exceeding 4096 chars via long instructions
    const pollLongSummary = makeStoppedPoll({
      id: 'poll_long_summary',
      options: [{ text: 'Tue 7pm - VB1', courtPrice: 120, isFallback: false }],
      sessionPlayerOrder: { 0: ['tg_101', 'tg_102', 'tg_103'] },
    });
    await adapters.store.saveV2Poll(pollLongSummary);

    const summaryFail = await publishPoll(adapters, pollLongSummary, {
      settings: makeSettings(),
      draftInstructions: 'Z'.repeat(4100),
    });
    expect(summaryFail.ok).toBe(false);
    if (!summaryFail.ok) {
      expect(summaryFail.error).toContain('4096');
    }
    expect(adapters.controls.getSentMessages()).toHaveLength(0);

    // If paymentSummary.messageId is already persisted, skip Payment Summary re-validation
    const pollAlreadyHasSummary = makeStoppedPoll({
      id: 'poll_existing_summary',
      options: [{ text: 'Tue 7pm - VB1', courtPrice: 120, isFallback: false }],
      publishedLineups: [
        {
          optionIndex: 0,
          messageId: 700,
          chatId: '-1001234567890',
          text: '<b>Tue 7pm - VB1</b>\n\n1. Alice\n',
          sentAt: 2100,
        },
      ],
      paymentSummary: {
        messageId: 701,
        chatId: '-1001234567890',
        title: 'Summary',
        instructions: 'Z'.repeat(4100),
        rows: [],
        hasMissingPriceWarning: false,
        renderedText: 'Z'.repeat(4100),
        sentAt: 2200,
        updatedAt: 2200,
      },
    });
    await adapters.store.saveV2Poll(pollAlreadyHasSummary);

    const skipSummaryCheckResult = await publishPoll(adapters, pollAlreadyHasSummary, {
      settings: makeSettings(),
    });
    expect(skipSummaryCheckResult.ok).toBe(true);
    expect(skipSummaryCheckResult.poll.stage).toBe('finalized');
  });

  it('aborts with an explicit error without mutating local poll when store transaction returns null', async () => {
    const poll = makeStoppedPoll({
      options: [{ text: 'Tue 7pm - VB1', courtPrice: 120, isFallback: false }],
      sessionPlayerOrder: { 0: ['tg_101', 'tg_102', 'tg_103'] },
    });
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [poll],
    });

    const origTx = adapters.store.updateV2PollTransaction.bind(adapters.store);
    let txCalls = 0;
    adapters.store.updateV2PollTransaction = async (pollId, updater) => {
      txCalls += 1;
      if (txCalls === 2) {
        // Simulate concurrent archive/finalize inside transaction returning null
        await adapters.store.saveV2Poll({ ...poll, archived: true, archivedAt: 9999 });
      }
      return origTx(pollId, updater);
    };

    const result = await publishPoll(adapters, poll, {
      settings: makeSettings(),
    });

    expect(result.ok).toBe(false);
    expect(result.poll.stage).toBe('stopped');
    expect(result.sentSummary).toBe(false);
  });

  it('recomputes calculatePollRoster from the reloaded poll before each Lineup send so Lineup and Payment Summary stay in sync', async () => {
    const poll = makeStoppedPoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token' },
      v2Polls: [poll],
    });

    const origSendMessage = adapters.telegram.sendMessage.bind(adapters.telegram);
    let sendCallIndex = 0;
    adapters.telegram.sendMessage = async (params) => {
      sendCallIndex += 1;
      const response = await origSendMessage(params);
      if (sendCallIndex === 1) {
        // Concurrent organizer adds Dana to Session 1 while Lineup 0 is in flight
        await adapters.store.updateV2PollTransaction(poll.id, (current) => {
          if (!current) return null;
          return {
            ...current,
            rosterPlayers: {
              ...current.rosterPlayers,
              tg_104: {
                playerId: 'tg_104',
                telegramUserId: 104,
                name: 'Dana',
                username: 'dana_tg',
                optionIds: [1],
                optionVotedAt: { 1: 1004 },
              },
            },
            sessionPlayerOrder: {
              ...current.sessionPlayerOrder,
              1: ['tg_101', 'tg_102', 'tg_103', 'tg_104'],
            },
          };
        });
      }
      return response;
    };

    const result = await publishPoll(adapters, poll, {
      settings: makeSettings(),
      now: () => 5000,
    });

    expect(result.ok).toBe(true);
    const sentMessages = adapters.controls.getSentMessages();
    expect(sentMessages).toHaveLength(3);
    // Lineup 1 (second message) must include Dana just like the Payment Summary (third message)
    expect(sentMessages[1].text).toContain('4. Dana (@dana_tg)');
    expect(sentMessages[2].text).toContain('Dana (@dana_tg)');
  });
});

