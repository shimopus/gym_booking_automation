import { describe, expect, it } from 'vitest';
import type { Player, StoredRawUpdate, V2Poll } from '../types';
import {
  createManualPlayerRecord,
  extractTelegramVoterCandidates,
  planTelegramVoterReconciliation,
  reconcileTelegramVotersToStore,
  searchPlayers,
} from './playerDirectory';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';

describe('playerDirectory domain', () => {
  describe('planTelegramVoterReconciliation', () => {
    it('upserts new Telegram voters keyed by tg_<telegramUserId> and updates changed name/handle', () => {
      const existing: Player[] = [
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Alice Old',
          username: 'alice_old',
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'tg_102',
          telegramUserId: 102,
          name: 'Bob',
          username: 'bob',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ];

      const plan = planTelegramVoterReconciliation(
        existing,
        [
          { telegramUserId: 101, name: 'Alice New', username: '@alice_new' },
          { telegramUserId: 102, name: 'Bob', username: 'bob' }, // unchanged -> should not upsert
          { telegramUserId: 103, name: 'Cara Smith' }, // brand new without handle
        ],
        2000,
      );

      expect(plan.deleteIds).toEqual([]);
      expect(plan.upserts).toEqual([
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Alice New',
          username: 'alice_new',
          createdAt: 1000,
          updatedAt: 2000,
        },
        {
          id: 'tg_103',
          telegramUserId: 103,
          name: 'Cara Smith',
          createdAt: 2000,
          updatedAt: 2000,
        },
      ]);
    });

    it('merges an earlier manual Player into the Telegram entry when normalized @handle matches (case-insensitive)', () => {
      const existing: Player[] = [
        {
          id: 'manual_1',
          name: 'Alex Walkin',
          username: 'Alex_V',
          createdAt: 500,
          updatedAt: 500,
        },
        {
          id: 'manual_2',
          name: 'Different Person',
          username: 'other_handle',
          createdAt: 600,
          updatedAt: 600,
        },
      ];

      const plan = planTelegramVoterReconciliation(
        existing,
        [{ telegramUserId: 777, name: 'Alexander Volkov', username: '@alex_v' }],
        3000,
      );

      expect(plan.deleteIds).toEqual(['manual_1']);
      expect(plan.upserts).toEqual([
        {
          id: 'tg_777',
          telegramUserId: 777,
          name: 'Alexander Volkov',
          username: 'alex_v',
          createdAt: 500,
          updatedAt: 3000,
        },
      ]);
    });

    it('deletes matching manual duplicate even when Telegram entry already exists and has unchanged fields', () => {
      const existing: Player[] = [
        {
          id: 'tg_42',
          telegramUserId: 42,
          name: 'Dana',
          username: 'dana_tg',
          createdAt: 1000,
          updatedAt: 1500,
        },
        {
          id: 'manual_dup',
          name: 'Dana Manual',
          username: '@DANA_TG',
          createdAt: 800,
          updatedAt: 800,
        },
      ];

      const plan = planTelegramVoterReconciliation(
        existing,
        [{ telegramUserId: 42, name: 'Dana', username: 'dana_tg' }],
        4000,
      );

      expect(plan.deleteIds).toEqual(['manual_dup']);
      expect(plan.upserts).toEqual([
        {
          id: 'tg_42',
          telegramUserId: 42,
          name: 'Dana',
          username: 'dana_tg',
          createdAt: 800,
          updatedAt: 4000,
        },
      ]);
    });

    it('reconciles to StoreAuthAdapter without leaving duplicate manual docs', async () => {
      const adapters = createInMemoryAdapters({
        v2Players: [
          {
            id: 'manual_old',
            name: 'Elena Manual',
            username: 'ElenaK',
            createdAt: 100,
            updatedAt: 100,
          },
        ],
      });

      let currentPlayers: Player[] = [];
      const unsub = adapters.store.subscribeV2Players((list) => {
        currentPlayers = list;
      });

      await reconcileTelegramVotersToStore(
        adapters.store,
        currentPlayers,
        [{ telegramUserId: 55, name: 'Elena K', username: '@elenak' }],
        2500,
      );

      expect(currentPlayers).toEqual([
        {
          id: 'tg_55',
          telegramUserId: 55,
          name: 'Elena K',
          username: 'elenak',
          createdAt: 100,
          updatedAt: 2500,
        },
      ]);

      unsub();
    });
  });

  describe('createManualPlayerRecord', () => {
    it('creates a manual_<id> Player record stripping leading @ from handle', () => {
      const result = createManualPlayerRecord(
        { name: '  Sam Guest  ', username: '  @@Sam_Guest ' },
        [],
        { idSuffix: 'abc123', now: 5000 },
      );

      expect(result.isNew).toBe(true);
      expect(result.player).toEqual({
        id: 'manual_abc123',
        name: 'Sam Guest',
        username: 'Sam_Guest',
        createdAt: 5000,
        updatedAt: 5000,
      });
    });

    it('reuses an existing Player if normalized @handle already matches', () => {
      const existing: Player[] = [
        {
          id: 'tg_9',
          telegramUserId: 9,
          name: 'Maya',
          username: 'maya_vb',
          createdAt: 100,
          updatedAt: 100,
        },
      ];

      const result = createManualPlayerRecord(
        { name: 'Maya Manual', username: '@MAYA_VB' },
        existing,
        { now: 6000 },
      );

      expect(result.isNew).toBe(false);
      expect(result.player.id).toBe('tg_9');
    });

    it('allows creating multiple distinct manual Players without handles', () => {
      const existing: Player[] = [
        {
          id: 'manual_1',
          name: 'Alex',
          createdAt: 100,
          updatedAt: 100,
        },
      ];

      const result = createManualPlayerRecord({ name: 'Alex' }, existing, {
        idSuffix: '2',
        now: 7000,
      });

      expect(result.isNew).toBe(true);
      expect(result.player.id).toBe('manual_2');
      expect(result.player.username).toBeUndefined();
      expect('username' in result.player).toBe(false);
      expect('telegramUserId' in result.player).toBe(false);
    });

    it('stores a manual Player with a valid telegramUserId under canonical tg_<id> and reconciles cleanly with later Telegram votes', () => {
      const created = createManualPlayerRecord(
        { name: '  Nina Handleless ', telegramUserId: 543210 },
        [],
        { now: 8000 },
      );

      expect(created.isNew).toBe(true);
      expect(created.player).toEqual({
        id: 'tg_543210',
        telegramUserId: 543210,
        name: 'Nina Handleless',
        createdAt: 8000,
        updatedAt: 8000,
      });
      expect('username' in created.player).toBe(false);

      // A later Telegram poll vote from user 543210 reconciles into the same tg_543210 record with zero duplicates
      const plan = planTelegramVoterReconciliation(
        [created.player],
        [{ telegramUserId: 543210, name: 'Nina Telegram', username: '@nina_tg' }],
        9000,
      );
      expect(plan.deleteIds).toEqual([]);
      expect(plan.upserts).toEqual([
        {
          id: 'tg_543210',
          telegramUserId: 543210,
          name: 'Nina Telegram',
          username: 'nina_tg',
          createdAt: 8000,
          updatedAt: 9000,
        },
      ]);
    });

    it('reuses an existing Player in v2Players when telegramUserId already exists without creating a duplicate', () => {
      const existing: Player[] = [
        {
          id: 'tg_888',
          telegramUserId: 888,
          name: 'Existing Olga',
          createdAt: 500,
          updatedAt: 500,
        },
      ];

      const result = createManualPlayerRecord(
        { name: 'Olga Duplicate', telegramUserId: 888 },
        existing,
        { now: 9000 },
      );

      expect(result.isNew).toBe(false);
      expect(result.player).toBe(existing[0]);
    });

    it('rejects invalid telegramUserId values (<= 0, non-integer, NaN, >= 1e12)', () => {
      for (const badId of [0, -10, 12.5, Number.NaN, 1_000_000_000_000, 1_735_000_000_000]) {
        expect(() =>
          createManualPlayerRecord({ name: 'Bad ID', telegramUserId: badId }, []),
        ).toThrow(/Telegram User ID/i);
      }
    });
  });

  describe('searchPlayers', () => {
    const directory: Player[] = [
      { id: 'tg_1', telegramUserId: 1, name: 'Alice Chen', username: 'achen', createdAt: 1, updatedAt: 1 },
      { id: 'tg_2', telegramUserId: 2, name: 'Bob Builder', username: 'volley_bob', createdAt: 1, updatedAt: 1 },
      { id: 'tg_456789', telegramUserId: 456789, name: 'Dana Handleless', createdAt: 1, updatedAt: 1 },
      { id: 'tg_456111', telegramUserId: 456111, name: 'Aaron Prefix', createdAt: 1, updatedAt: 1 },
      { id: 'tg_99456', telegramUserId: 99456, name: 'Non-Prefix ID', createdAt: 1, updatedAt: 1 },
      { id: 'manual_1', name: 'Charlie Walkin', createdAt: 1, updatedAt: 1 },
    ];

    it('searches by name or @handle case-insensitively and respects excludePlayerIds', () => {
      expect(searchPlayers(directory, 'alice').map((p) => p.id)).toEqual(['tg_1']);
      expect(searchPlayers(directory, '@VOLLEY').map((p) => p.id)).toEqual(['tg_2']);
      expect(searchPlayers(directory, 'achen').map((p) => p.id)).toEqual(['tg_1']);
      expect(
        searchPlayers(directory, '', {
          excludePlayerIds: new Set(['tg_2', 'tg_456789', 'tg_456111', 'tg_99456']),
        }).map((p) => p.id),
      ).toEqual(['tg_1', 'manual_1']);
    });

    it('matches exact and prefix telegramUserId queries without matching @handle-only queries', () => {
      expect(searchPlayers(directory, '456789').map((p) => p.id)).toEqual(['tg_456789']);
      expect(searchPlayers(directory, '456').map((p) => p.id)).toEqual([
        'tg_456111',
        'tg_456789',
      ]);
      // @-prefixed query only searches handles, not numeric IDs
      expect(searchPlayers(directory, '@456')).toEqual([]);
    });
  });

  describe('extractTelegramVoterCandidates', () => {
    it('extracts latest Telegram identity from live rawUpdates and stopped poll snapshots', () => {
      const polls: V2Poll[] = [
        {
          id: 'poll-live',
          messageId: 1,
          chatId: '-1',
          question: 'Live',
          options: [{ text: 'Tue', courtPrice: 220, isFallback: false }],
          createdAt: 100,
          stage: 'live',
          archived: false,
        },
        {
          id: 'poll-stopped',
          messageId: 2,
          chatId: '-1',
          question: 'Stopped',
          options: [{ text: 'Wed', courtPrice: 220, isFallback: false }],
          createdAt: 200,
          stage: 'stopped',
          archived: false,
          rosterPlayers: {
            tg_20: {
              playerId: 'tg_20',
              telegramUserId: 20,
              name: 'Stopped Voter',
              username: 'svoter',
              optionIds: [0],
              optionVotedAt: { 0: 5 },
            },
            manual_1: {
              playerId: 'manual_1',
              name: 'Manual Only',
              optionIds: [0],
              optionVotedAt: { 0: 6 },
            },
          },
        },
      ];

      const rawUpdatesByPoll: Record<string, StoredRawUpdate[]> = {
        'poll-live': [
          {
            update_id: 10,
            pollId: 'poll-live',
            processed: false,
            poll_answer: {
              poll_id: 'poll-live',
              user: { id: 10, first_name: 'OldName', username: 'old_u' },
              option_ids: [0],
            },
          },
          {
            update_id: 11,
            pollId: 'poll-live',
            processed: false,
            poll_answer: {
              poll_id: 'poll-live',
              user: { id: 10, first_name: 'NewName', last_name: 'Lee', username: 'new_u' },
              option_ids: [0],
            },
          },
        ],
      };

      const candidates = extractTelegramVoterCandidates(polls, rawUpdatesByPoll);
      expect(candidates).toEqual([
        { telegramUserId: 20, name: 'Stopped Voter', username: 'svoter' },
        { telegramUserId: 10, name: 'NewName Lee', username: 'new_u' },
      ]);
    });
  });
});
