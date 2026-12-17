import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import {
  classifyTelegramError,
  createTelegramHttpAdapter,
} from '../adapters/telegramHttpAdapter';
import type { TelegramUpdate, V2Poll } from '../types';
import { replayPollRawUpdates } from './fcfsReplay';
import { extractTelegramVoterCandidatesFromUpdates } from './playerDirectory';
import { archivePoll } from './pollArchive';
import {
  createVoteSyncController,
  snapshotPollAsStopped,
  stopAndSnapshotPoll,
} from './voteSync';

function makeLivePoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll_1',
    messageId: 101,
    chatId: '-1001234567890',
    question: 'Tuesday Volleyball?',
    options: [
      { text: 'Tue 7pm - Court 1', courtPrice: 40, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'live',
    archived: false,
    ...overrides,
  };
}

describe('Ticket #19: Anonymous voter safety, sync resilience, and deleted-poll recovery', () => {
  describe('replayPollRawUpdates with voter_chat and malformed poll_answer payloads', () => {
    it('projects anonymous-admin / channel voter_chat answers safely without telegramUserId and supports retraction', () => {
      const poll = makeLivePoll();
      const updates: TelegramUpdate[] = [
        {
          update_id: 1,
          poll_answer: {
            poll_id: 'poll_1',
            voter_chat: {
              id: -1001234567890,
              type: 'supergroup',
              title: 'Main Group',
              username: '@main_group_handle',
            },
            option_ids: [0],
          },
        },
        {
          update_id: 2,
          poll_answer: {
            poll_id: 'poll_1',
            voter_chat: {
              id: -1002222222222,
              type: 'channel',
              username: 'chan_handle',
            },
            option_ids: [0],
          },
        },
        {
          update_id: 3,
          poll_answer: {
            poll_id: 'poll_1',
            voter_chat: {
              id: -1001111111111,
              type: 'channel',
            },
            option_ids: [0],
          },
        },
        // Malformed poll_answer missing both user and voter_chat
        {
          update_id: 4,
          poll_answer: {
            poll_id: 'poll_1',
            option_ids: [0],
          },
        },
        // Retract vote for channel -1002222222222
        {
          update_id: 5,
          poll_answer: {
            poll_id: 'poll_1',
            voter_chat: {
              id: -1002222222222,
              type: 'channel',
            },
            option_ids: [],
          },
        },
      ];

      const projection = replayPollRawUpdates(poll, updates);
      expect(projection.totalUniqueVoters).toBe(2);
      expect(projection.options[0].voters).toEqual([
        {
          playerId: 'chat_-1001234567890',
          telegramUserId: undefined,
          name: 'Main Group',
          username: 'main_group_handle',
          votedAt: 1,
        },
        {
          playerId: 'chat_-1001111111111',
          telegramUserId: undefined,
          name: 'Channel -1001111111111',
          username: undefined,
          votedAt: 3,
        },
      ]);
      expect(projection.rosterPlayers['chat_-1001234567890'].telegramUserId).toBeUndefined();
      expect(projection.rosterPlayers['chat_-1002222222222']).toBeUndefined();
    });
  });

  describe('extractTelegramVoterCandidatesFromUpdates with voter_chat and malformed answers', () => {
    it('skips voter_chat-only and malformed poll_answer updates without crashing or adding directory candidates', () => {
      const updates: TelegramUpdate[] = [
        {
          update_id: 10,
          poll_answer: {
            poll_id: 'poll_1',
            voter_chat: { id: -1001234567890, title: 'Main Group' },
            option_ids: [0],
          },
        },
        {
          update_id: 11,
          poll_answer: {
            poll_id: 'poll_1',
            option_ids: [0],
          },
        },
        {
          update_id: 12,
          poll_answer: {
            poll_id: 'poll_1',
            user: { id: 4242, first_name: 'Alex', username: '@alex_v' },
            option_ids: [0],
          },
        },
      ];

      const candidates = extractTelegramVoterCandidatesFromUpdates(updates);
      expect(candidates).toEqual([
        { telegramUserId: 4242, name: 'Alex', username: 'alex_v' },
      ]);
    });
  });

  describe('createTelegramHttpAdapter timeout and error classification', () => {
    it('aborts a stalled fetch request after timeoutMs and returns a network error', async () => {
      let receivedSignal: AbortSignal | undefined;
      const stalledFetch: typeof fetch = (_input, init) => {
        receivedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          if (receivedSignal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          receivedSignal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            },
            { once: true },
          );
        });
      };

      const adapter = createTelegramHttpAdapter(stalledFetch, { timeoutMs: 25 });
      const result = await adapter.getUpdates({
        botToken: '123:test-token',
        offset: 0,
      });

      expect(receivedSignal).toBeDefined();
      expect(receivedSignal?.aborted).toBe(true);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('network');
      }
    });

    it('classifies "message to stop not found" as message_not_found', () => {
      const classified = classifyTelegramError(400, 'Bad Request: message to stop not found');
      expect(classified.code).toBe('message_not_found');
    });
  });

  describe('createVoteSyncController lock serialization and waitForIdle', () => {
    it('serializes multiple waitForInFlight callers strictly one at a time and exposes waitForIdle', async () => {
      const poll = makeLivePoll();
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });

      let activeCalls = 0;
      let maxConcurrentCalls = 0;
      let totalCalls = 0;
      const deferredResolvers: Array<() => void> = [];

      const originalGetUpdates = adapters.telegram.getUpdates;
      adapters.telegram.getUpdates = async (params) => {
        totalCalls += 1;
        activeCalls += 1;
        maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
        await new Promise<void>((resolve) => {
          deferredResolvers.push(resolve);
        });
        try {
          return await originalGetUpdates(params);
        } finally {
          activeCalls -= 1;
        }
      };

      const controller = createVoteSyncController(adapters);
      expect(typeof controller.waitForIdle).toBe('function');

      const sync1 = controller.syncUpdates([poll]);
      await Promise.resolve();
      expect(controller.isInFlight()).toBe(true);

      // Two overlapping callers both waiting on the in-flight sync
      const sync2 = controller.syncUpdates([poll], { waitForInFlight: true });
      const sync3 = controller.syncUpdates([poll], { waitForInFlight: true });
      const idlePromise = controller.waitForIdle!();
      let idleResolved = false;
      void idlePromise.then(() => {
        idleResolved = true;
      });

      // Release each getUpdates call one by one
      while (totalCalls < 3 || deferredResolvers.length > 0) {
        await new Promise((r) => setTimeout(r, 5));
        const next = deferredResolvers.shift();
        if (next) next();
      }

      const [r1, r2, r3] = await Promise.all([sync1, sync2, sync3]);
      await idlePromise;

      expect(r1.status).toBe('synced');
      expect(r2.status).toBe('synced');
      expect(r3.status).toBe('synced');
      expect(totalCalls).toBe(3);
      expect(maxConcurrentCalls).toBe(1);
      expect(idleResolved).toBe(true);
      expect(controller.isInFlight()).toBe(false);
    });
  });

  describe('deleted-poll recovery in stopAndSnapshotPoll and archivePoll', () => {
    it.each([
      {
        label: 'message_not_found error code',
        error: {
          code: 'message_not_found' as const,
          message: 'Bad Request: message to stop not found',
          httpStatus: 400,
        },
      },
      {
        label: 'MESSAGE_ID_INVALID message',
        error: {
          code: 'bad_request' as const,
          message: 'Bad Request: MESSAGE_ID_INVALID',
          httpStatus: 400,
        },
      },
      {
        label: 'message not found message',
        error: {
          code: 'unknown' as const,
          message: 'Bad Request: message not found',
          httpStatus: 400,
        },
      },
    ])(
      'treats $label as closed in Telegram, runs final sync, and snapshots votes to Stopped',
      async ({ error }) => {
        const poll = makeLivePoll();
        const adapters = createInMemoryAdapters({
          telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
          v2Polls: [poll],
        });
        adapters.controls.enqueueTelegramUpdate({
          update_id: 101,
          poll_answer: {
            poll_id: poll.id,
            user: { id: 5001, first_name: 'Jordan', username: 'jordan_v' },
            option_ids: [0],
          },
        });
        adapters.controls.failNextTelegramCall('stopPoll', error);

        const result = await stopAndSnapshotPoll(adapters, poll, { now: () => 2000 });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.poll.stage).toBe('stopped');
          expect(result.poll.stoppedAt).toBe(2000);
          expect(Object.keys(result.poll.rosterPlayers ?? {})).toEqual(['tg_5001']);
        }
      },
    );

    it('archives a Live poll even when the Telegram poll message was deleted', async () => {
      const poll = makeLivePoll();
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });
      adapters.controls.enqueueTelegramUpdate({
        update_id: 201,
        poll_answer: {
          poll_id: poll.id,
          user: { id: 5002, first_name: 'Sam' },
          option_ids: [0],
        },
      });
      adapters.controls.failNextTelegramCall('stopPoll', {
        code: 'message_not_found',
        message: 'Bad Request: message to stop not found',
        httpStatus: 400,
      });

      const archived = await archivePoll(adapters, poll, { now: () => 3000 });
      expect(archived.ok).toBe(true);
      if (archived.ok) {
        expect(archived.poll.stage).toBe('stopped');
        expect(archived.poll.archived).toBe(true);
        expect(Object.keys(archived.poll.rosterPlayers ?? {})).toEqual(['tg_5002']);
      }
    });

    it('still fails stopAndSnapshotPoll on non-closed/non-deleted Telegram errors such as network', async () => {
      const poll = makeLivePoll();
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });
      adapters.controls.failNextTelegramCall('stopPoll', {
        code: 'network',
        message: 'Connection reset',
      });

      const result = await stopAndSnapshotPoll(adapters, poll);
      expect(result).toEqual({ ok: false, error: 'Connection reset' });
      const stored = await adapters.store.getV2Poll(poll.id);
      expect(stored?.stage).toBe('live');
    });
  });

  describe('legacy mirror failure isolation and structured store/settings error handling', () => {
    it('isolates saveLegacyPoll failures during snapshotPollAsStopped, stopAndSnapshotPoll, archivePoll, and auto-close sync', async () => {
      const poll1 = makeLivePoll({ id: 'poll_stop' });
      const poll2 = makeLivePoll({ id: 'poll_archive' });
      const poll3 = makeLivePoll({ id: 'poll_autoclose' });
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll1, poll2, poll3],
      });

      adapters.store.saveLegacyPoll = async () => {
        throw new Error('Legacy mirror permission denied');
      };

      const stopResult = await stopAndSnapshotPoll(adapters, poll1);
      expect(stopResult.ok).toBe(true);
      if (stopResult.ok) {
        expect(stopResult.poll.stage).toBe('stopped');
        expect(stopResult.legacyMirrorError).toContain('Legacy mirror permission denied');
      }

      const archiveResult = await archivePoll(adapters, poll2);
      expect(archiveResult.ok).toBe(true);
      if (archiveResult.ok) {
        expect(archiveResult.poll.stage).toBe('stopped');
        expect(archiveResult.poll.archived).toBe(true);
      }

      const mirrorErrors: string[] = [];
      const snap3 = await snapshotPollAsStopped(adapters, poll3, {
        onLegacyMirrorError: (msg) => mirrorErrors.push(msg),
      });
      expect(snap3?.stage).toBe('stopped');
      expect(mirrorErrors).toEqual(['Legacy mirror permission denied']);
    });

    it('isolates saveLegacyPoll failure during external poll.is_closed auto-snapshot in syncUpdates', async () => {
      const poll = makeLivePoll();
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });
      adapters.controls.enqueueTelegramUpdate({
        update_id: 301,
        poll: {
          id: poll.id,
          question: poll.question,
          options: poll.options.map((o) => ({ text: o.text, voter_count: 0 })),
          total_voter_count: 0,
          is_closed: true,
        },
      });
      adapters.store.saveLegacyPoll = async () => {
        throw new Error('Legacy write failed');
      };

      const controller = createVoteSyncController(adapters);
      const syncResult = await controller.syncUpdates([poll]);
      expect(syncResult.status).toBe('synced');
      expect(syncResult.externallyClosedPollIds).toEqual([poll.id]);
    });

    it('returns structured error results when store or settings calls reject during syncUpdates or stopAndSnapshotPoll', async () => {
      const poll = makeLivePoll();
      const adapters = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });

      adapters.store.getTelegramSettings = async () => {
        throw new Error('Settings read failed');
      };

      const controller = createVoteSyncController(adapters);
      const syncErrResult = await controller.syncUpdates([poll]);
      expect(syncErrResult.status).toBe('error');
      expect(syncErrResult.error).toContain('Settings read failed');

      const stopSettingsErr = await stopAndSnapshotPoll(adapters, poll);
      expect(stopSettingsErr).toEqual({ ok: false, error: 'Settings read failed' });

      // Now allow getTelegramSettings, fail advanceLastUpdateId during syncUpdates
      const adapters2 = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });
      adapters2.controls.enqueueTelegramUpdate({
        update_id: 401,
        poll_answer: {
          poll_id: poll.id,
          user: { id: 6001, first_name: 'Pat' },
          option_ids: [0],
        },
      });
      adapters2.store.advanceLastUpdateId = async () => {
        throw new Error('Offset tx aborted');
      };
      const controller2 = createVoteSyncController(adapters2);
      const offsetErrResult = await controller2.syncUpdates([poll]);
      expect(offsetErrResult.status).toBe('error');
      expect(offsetErrResult.error).toContain('Offset tx aborted');

      // Fail updateV2PollTransaction during stopAndSnapshotPoll
      const adapters3 = createInMemoryAdapters({
        telegramSettings: { tgBotToken: '123:test-token', lastUpdateId: 0 },
        v2Polls: [poll],
      });
      adapters3.store.updateV2PollTransaction = async () => {
        throw new Error('Transaction conflict');
      };
      const stopTxErr = await stopAndSnapshotPoll(adapters3, poll);
      expect(stopTxErr).toEqual({ ok: false, error: 'Transaction conflict' });
    });
  });
});
