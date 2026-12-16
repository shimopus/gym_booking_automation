import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import type { LegacyPoll, TelegramUpdate, V2Poll } from '../types';
import { telegramPlayerId } from './fcfsReplay';
import {
  createVoteSyncController,
  snapshotPollAsStopped,
  stopAndSnapshotPoll,
} from './voteSync';

function makeLivePoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll-1',
    messageId: 100,
    chatId: '-1001111111111',
    question: 'Tuesday Volleyball',
    options: [
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 165, isFallback: false },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'live',
    archived: false,
    ...overrides,
  };
}

describe('voteSync — paginated getUpdates, locking, offset safety & stopPoll', () => {
  it('paginates getUpdates (>100 updates), persists rawUpdates, and advances lastUpdateId monotonically', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    // Enqueue 105 updates to trigger 2 pages (100 + 5)
    for (let i = 1; i <= 105; i += 1) {
      adapters.controls.enqueueTelegramUpdate({
        update_id: i,
        poll_answer: {
          poll_id: poll.id,
          user: { id: i, first_name: `Player ${i}` },
          option_ids: [0],
        },
      });
    }

    const controller = createVoteSyncController(adapters);
    const result = await controller.syncUpdates([poll]);

    expect(result.status).toBe('synced');
    expect(result.fetchedCount).toBe(105);

    const storedUpdates = await adapters.store.getRawUpdatesForPoll(poll.id);
    expect(storedUpdates).toHaveLength(105);

    const tgSettings = await adapters.store.getTelegramSettings();
    expect(tgSettings.lastUpdateId).toBe(105);

    // Calling advanceLastUpdateId with a lower ID never moves offset backward
    const monotonic = await adapters.store.advanceLastUpdateId(50);
    expect(monotonic).toBe(105);
  });

  it('NEVER advances lastUpdateId when persisting rawUpdates fails and leaves updates unacknowledged on Telegram', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 10 },
      v2Polls: [poll],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 11,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice' },
        option_ids: [0],
      },
    });
    adapters.controls.failNextRawUpdatesWrite(new Error('Firestore write failed'));

    const controller = createVoteSyncController(adapters);
    const failedResult = await controller.syncUpdates([poll]);

    expect(failedResult.status).toBe('error');
    expect(failedResult.error).toMatch(/Firestore write failed/i);

    // lastUpdateId MUST remain 10
    expect((await adapters.store.getTelegramSettings()).lastUpdateId).toBe(10);
    expect(await adapters.store.getRawUpdatesForPoll(poll.id)).toHaveLength(0);

    // Retrying succeeds and recovers update 11 without vote loss
    const retryResult = await controller.syncUpdates([poll]);
    expect(retryResult.status).toBe('synced');
    expect((await adapters.store.getTelegramSettings()).lastUpdateId).toBe(11);
    expect(await adapters.store.getRawUpdatesForPoll(poll.id)).toHaveLength(1);
  });

  it('enforces in-flight lock so overlapping sync triggers do not issue concurrent getUpdates calls', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    let getUpdatesCalls = 0;
    let resolveFirstFetch: (() => void) | null = null;
    const originalGetUpdates = adapters.telegram.getUpdates;
    adapters.telegram.getUpdates = async (params) => {
      getUpdatesCalls += 1;
      if (getUpdatesCalls === 1) {
        await new Promise<void>((resolve) => {
          resolveFirstFetch = resolve;
        });
      }
      return originalGetUpdates(params);
    };

    const controller = createVoteSyncController(adapters);
    const first = controller.syncUpdates([poll]);
    const overlapping = await controller.syncUpdates([poll]);

    expect(overlapping.status).toBe('skipped_in_flight');
    expect(getUpdatesCalls).toBe(1);

    resolveFirstFetch!();
    const firstResult = await first;
    expect(firstResult.status).toBe('synced');
  });

  it('ignores updates for unknown external poll IDs and never creates broken polls in v2Polls', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 20,
      poll: {
        id: 'external-unknown-poll',
        question: 'External Group Poll',
        options: [{ text: 'Yes', voter_count: 1 }],
        total_voter_count: 1,
        is_closed: false,
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 21,
      poll_answer: {
        poll_id: 'external-unknown-poll',
        user: { id: 777, first_name: 'Outsider' },
        option_ids: [0],
      },
    });

    let latestPolls: V2Poll[] = [];
    const unsub = adapters.store.subscribeV2Polls((next) => {
      latestPolls = next;
    });

    const controller = createVoteSyncController(adapters);
    const result = await controller.syncUpdates([poll]);
    unsub();

    expect(result.status).toBe('synced');
    expect(latestPolls.map((p) => p.id)).toEqual(['poll-1']);
    expect((await adapters.store.getTelegramSettings()).lastUpdateId).toBe(21);
  });

  it('detects external poll.is_closed updates, freezes continuous FCFS voters onto v2Polls, and mirrors to legacy polls', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    adapters.controls.enqueueTelegramUpdate({
      update_id: 30,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice', username: 'alice' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 31,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 2, first_name: 'Bob' },
        option_ids: [0],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 32,
      poll_answer: {
        poll_id: poll.id,
        user: { id: 1, first_name: 'Alice', username: 'alice' },
        option_ids: [0, 1],
      },
    });
    adapters.controls.enqueueTelegramUpdate({
      update_id: 33,
      poll: {
        id: poll.id,
        question: poll.question,
        options: poll.options.map((o) => ({ text: o.text, voter_count: 1 })),
        total_voter_count: 2,
        is_closed: true,
      },
    });

    let latestPolls: V2Poll[] = [];
    let latestLegacyPolls: LegacyPoll[] = [];
    const unsubV2 = adapters.store.subscribeV2Polls((p) => {
      latestPolls = p;
    });
    const unsubLegacy = adapters.store.subscribeLegacyPolls((p) => {
      latestLegacyPolls = p;
    });

    const controller = createVoteSyncController(adapters, { now: () => 1_700_001_000_000 });
    const result = await controller.syncUpdates([poll]);

    unsubV2();
    unsubLegacy();

    expect(result.status).toBe('synced');
    expect(result.externallyClosedPollIds).toEqual([poll.id]);

    const stoppedV2 = latestPolls.find((p) => p.id === poll.id);
    expect(stoppedV2?.stage).toBe('stopped');
    expect(stoppedV2?.stoppedAt).toBe(1_700_001_000_000);
    expect(stoppedV2?.sessionPlayerOrder?.[0]).toEqual([
      telegramPlayerId(1),
      telegramPlayerId(2),
    ]);

    const legacyMirror = latestLegacyPolls.find((p) => p.id === poll.id);
    expect(legacyMirror).toBeDefined();
    expect(legacyMirror?.isStopped).toBe(true);
    expect(legacyMirror?.options).toEqual([
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', price2h: 165 },
    ]);
    expect(legacyMirror?.voterAnswers?.[1]).toEqual({
      userId: 1,
      name: 'Alice',
      username: 'alice',
      optionIds: [0, 1],
      votedAt: 30,
    });
    expect(legacyMirror?.voterAnswers?.[2]).toEqual({
      userId: 2,
      name: 'Bob',
      username: null,
      optionIds: [0],
      votedAt: 31,
    });
    expect(legacyMirror?.optionVoterOrder).toEqual({
      0: [1, 2],
      1: [1],
    });
  });

  it('stopAndSnapshotPoll targets poll.chatId, runs final getUpdates refresh, freezes voters, and mirrors to legacy polls', async () => {
    const boundChatId = '-1002222222222';
    const poll = makeLivePoll({ chatId: boundChatId, messageId: 555 });
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', tgChatId: '-1001111111111', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    const stopPollCalls: Array<{ chatId: string; messageId: number }> = [];
    const originalStopPoll = adapters.telegram.stopPoll;
    adapters.telegram.stopPoll = async (params) => {
      stopPollCalls.push({ chatId: params.chatId, messageId: params.messageId });
      // Simulate a last-second vote waiting in Telegram's queue right as poll stops
      adapters.controls.enqueueTelegramUpdate({
        update_id: 40,
        poll_answer: {
          poll_id: poll.id,
          user: { id: 9, first_name: 'LastSecond' },
          option_ids: [0],
        },
      });
      return originalStopPoll(params);
    };

    let latestLegacyPolls: LegacyPoll[] = [];
    const unsubLegacy = adapters.store.subscribeLegacyPolls((p) => {
      latestLegacyPolls = p;
    });

    const controller = createVoteSyncController(adapters, { now: () => 1_700_002_000_000 });
    const stopResult = await stopAndSnapshotPoll(adapters, poll, {
      syncController: controller,
      knownPolls: [poll],
      now: () => 1_700_002_000_000,
    });

    unsubLegacy();

    expect(stopPollCalls).toEqual([{ chatId: boundChatId, messageId: 555 }]);
    expect(stopResult.ok).toBe(true);
    if (stopResult.ok) {
      expect(stopResult.poll.stage).toBe('stopped');
      expect(stopResult.poll.sessionPlayerOrder?.[0]).toEqual([telegramPlayerId(9)]);
    }

    const legacyMirror = latestLegacyPolls.find((p) => p.id === poll.id);
    expect(legacyMirror?.isStopped).toBe(true);
    expect(legacyMirror?.voterAnswers?.[9]?.name).toBe('LastSecond');
  });

  it('leaves poll Live when Telegram stopPoll fails, and gracefully snapshots if Telegram says poll already closed', async () => {
    const poll = makeLivePoll();
    const adapters = createInMemoryAdapters({
      telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
      v2Polls: [poll],
    });

    adapters.controls.failNextTelegramCall('stopPoll', {
      code: 'network',
      message: 'Telegram unreachable',
    });

    const failed = await stopAndSnapshotPoll(adapters, poll);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toMatch(/Telegram unreachable/i);
    }

    let latestPolls: V2Poll[] = [];
    const unsub = adapters.store.subscribeV2Polls((p) => {
      latestPolls = p;
    });
    expect(latestPolls[0]?.stage).toBe('live');

    // Already closed on Telegram -> gracefully proceeds to sync & snapshot
    adapters.controls.failNextTelegramCall('stopPoll', {
      code: 'bad_request',
      message: 'Bad Request: poll has already been closed',
      httpStatus: 400,
    });
    const recovered = await stopAndSnapshotPoll(adapters, poll);
    unsub();

    expect(recovered.ok).toBe(true);
    expect(latestPolls[0]?.stage).toBe('stopped');
  });

  it('snapshotPollAsStopped is idempotent and does not overwrite an already finalized poll', async () => {
    const finalizedPoll = makeLivePoll({
      stage: 'finalized',
      stoppedAt: 1_700_000_100_000,
      finalizedAt: 1_700_000_200_000,
    });
    const adapters = createInMemoryAdapters({
      v2Polls: [finalizedPoll],
      rawUpdates: [
        {
          update_id: 1,
          poll_answer: {
            poll_id: finalizedPoll.id,
            user: { id: 1, first_name: 'Alice' },
            option_ids: [0],
          },
        } as TelegramUpdate,
      ],
    });

    const result = await snapshotPollAsStopped(adapters, finalizedPoll);
    expect(result).toBeNull();
  });
});
