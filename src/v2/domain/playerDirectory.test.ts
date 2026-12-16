import { describe, expect, it } from 'vitest';
import type { Player, StoredRawUpdate, V2Poll } from '../types';
import {
  applyPlayerMutationPlan,
  createManualPlayerRecord,
  extractTelegramVoterCandidates,
  planPlayerEdit,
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

    it('preserves organizer-edited customName across subsequent Telegram votes while still updating @handle', () => {
      const existing: Player[] = [
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Sasha (Setter)',
          username: 'sasha_old',
          customName: true,
          createdAt: 1000,
          updatedAt: 1500,
        },
        {
          id: 'tg_102',
          telegramUserId: 102,
          name: 'Misha (Custom)',
          username: 'misha_same',
          customName: true,
          createdAt: 1000,
          updatedAt: 1500,
        },
      ];

      const plan = planTelegramVoterReconciliation(
        existing,
        [
          { telegramUserId: 101, name: 'Alexander Telegram', username: '@sasha_new' },
          { telegramUserId: 102, name: 'Mikhail Telegram', username: 'misha_same' },
        ],
        3000,
      );

      expect(plan.deleteIds).toEqual([]);
      // tg_102 has unchanged username and customName=true, so it must NOT trigger a redundant upsert
      expect(plan.upserts).toEqual([
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Sasha (Setter)',
          username: 'sasha_new',
          customName: true,
          createdAt: 1000,
          updatedAt: 3000,
        },
      ]);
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

    it('promotes an existing manual Player with matching @handle into tg_<id> (deleting manual_*) when created with a new telegramUserId', () => {
      const existing: Player[] = [
        {
          id: 'manual_alice',
          name: 'Alice Guest',
          username: 'Alice_VB',
          createdAt: 500,
          updatedAt: 500,
        },
      ];

      const result = createManualPlayerRecord(
        { name: 'Alice', username: '@alice_vb', telegramUserId: 555 },
        existing,
        { now: 9500 },
      );

      expect(result).toEqual({
        isNew: true,
        player: {
          id: 'tg_555',
          telegramUserId: 555,
          name: 'Alice',
          username: 'alice_vb',
          createdAt: 500,
          updatedAt: 9500,
        },
        deleteIds: ['manual_alice'],
      });
    });

    it('rejects creating a Player when @handle already belongs to a different Telegram-backed Player', () => {
      const existing: Player[] = [
        {
          id: 'tg_100',
          telegramUserId: 100,
          name: 'Alice Telegram',
          username: 'alice_vb',
          createdAt: 500,
          updatedAt: 500,
        },
      ];

      expect(() =>
        createManualPlayerRecord(
          { name: 'Other Alice', username: '@ALICE_VB', telegramUserId: 555 },
          existing,
          { now: 9500 },
        ),
      ).toThrow(/alice_vb/i);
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

  describe('planPlayerEdit & applyPlayerMutationPlan', () => {
    it('edits a Telegram-backed Player name and @handle, sets customName only when name changes, clears handle cleanly, and keeps telegramUserId immutable', () => {
      const target: Player = {
        id: 'tg_101',
        telegramUserId: 101,
        name: 'Alice Telegram',
        username: 'alice_old',
        createdAt: 1000,
        updatedAt: 1000,
      };

      // Unchanged edit -> status 'unchanged'
      expect(
        planPlayerEdit(
          target,
          { name: '  Alice Telegram ', username: '@alice_old' },
          [target],
          2000,
        ),
      ).toEqual({ status: 'unchanged', player: target });

      // Handle-only edit -> does NOT set customName
      const handleEdit = planPlayerEdit(
        target,
        { name: 'Alice Telegram', username: '@@alice_new' },
        [target],
        2100,
      );
      expect(handleEdit).toEqual({
        status: 'ready',
        plan: {
          upsert: {
            id: 'tg_101',
            telegramUserId: 101,
            name: 'Alice Telegram',
            username: 'alice_new',
            createdAt: 1000,
            updatedAt: 2100,
          },
          deleteIds: [],
        },
      });
      if (handleEdit.status === 'ready') {
        expect('customName' in handleEdit.plan.upsert).toBe(false);
      }

      // Name edit + clear handle -> sets customName: true and omits username
      const nameEdit = planPlayerEdit(
        target,
        { name: 'Alice (Libero)', username: '   ' },
        [target],
        2200,
      );
      expect(nameEdit).toEqual({
        status: 'ready',
        plan: {
          upsert: {
            id: 'tg_101',
            telegramUserId: 101,
            name: 'Alice (Libero)',
            customName: true,
            createdAt: 1000,
            updatedAt: 2200,
          },
          deleteIds: [],
        },
      });
      if (nameEdit.status === 'ready') {
        expect('username' in nameEdit.plan.upsert).toBe(false);
      }

      // Attempting to change telegramUserId on a Telegram-backed Player throws
      expect(() =>
        planPlayerEdit(
          target,
          { name: 'Alice Telegram', username: 'alice_old', telegramUserId: 999 },
          [target],
          2300,
        ),
      ).toThrow(/Telegram User ID/i);
    });

    it('promotes a manual Player to canonical tg_<id> and deletes manual_* when a valid telegramUserId is added', () => {
      const manual: Player = {
        id: 'manual_alex',
        name: 'Alex Walkin',
        createdAt: 500,
        updatedAt: 500,
      };

      const promoted = planPlayerEdit(
        manual,
        { name: 'Alex Walkin', username: '@alex_w', telegramUserId: 777 },
        [manual],
        3000,
      );

      expect(promoted).toEqual({
        status: 'ready',
        plan: {
          upsert: {
            id: 'tg_777',
            telegramUserId: 777,
            name: 'Alex Walkin',
            username: 'alex_w',
            createdAt: 500,
            updatedAt: 3000,
          },
          deleteIds: ['manual_alex'],
        },
      });

      // Invalid name or invalid telegramUserId throws
      expect(() => planPlayerEdit(manual, { name: '   ' }, [manual], 3000)).toThrow(
        /name is required/i,
      );
      expect(() =>
        planPlayerEdit(manual, { name: 'Alex', telegramUserId: 1_000_000_000_000 }, [manual], 3000),
      ).toThrow(/Telegram User ID/i);
    });

    it('detects @handle and telegramUserId collisions and plans canonical merges preserving tg_<id> and earliest createdAt', () => {
      const manual: Player = {
        id: 'manual_bob',
        name: 'Bob Local',
        createdAt: 400,
        updatedAt: 400,
      };
      const tgBob: Player = {
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Robert Telegram',
        username: 'bob_vb',
        createdAt: 900,
        updatedAt: 900,
      };
      const manualDup: Player = {
        id: 'manual_other',
        name: 'Other Bob',
        username: 'bob_manual',
        createdAt: 300,
        updatedAt: 300,
      };
      const all = [manual, tgBob, manualDup];

      // 1. Manual player adds @handle matching a Telegram-backed Player
      const handleCollision = planPlayerEdit(
        manual,
        { name: 'Bob Local', username: '@BOB_VB' },
        all,
        5000,
      );
      expect(handleCollision.status).toBe('collision');
      if (handleCollision.status === 'collision') {
        expect(handleCollision.collisions).toEqual([{ player: tgBob, reasons: ['username'] }]);
        expect(handleCollision.mergePlan).toEqual({
          upsert: {
            id: 'tg_202',
            telegramUserId: 202,
            name: 'Bob Local',
            username: 'bob_vb',
            customName: true,
            createdAt: 400,
            updatedAt: 5000,
          },
          deleteIds: ['manual_bob'],
        });
      }

      // 2. Manual player adds telegramUserId matching an existing tg_<id> (preserves tgBob's handle when input handle is empty)
      const idCollision = planPlayerEdit(
        manual,
        { name: 'Bob Local', telegramUserId: 202 },
        all,
        5100,
      );
      expect(idCollision.status).toBe('collision');
      if (idCollision.status === 'collision') {
        expect(idCollision.collisions).toEqual([{ player: tgBob, reasons: ['telegramUserId'] }]);
        expect(idCollision.mergePlan).toEqual({
          upsert: {
            id: 'tg_202',
            telegramUserId: 202,
            name: 'Bob Local',
            username: 'bob_vb',
            customName: true,
            createdAt: 400,
            updatedAt: 5100,
          },
          deleteIds: ['manual_bob'],
        });
      }

      // 3. Telegram-backed Player edits @handle to match a manual Player
      const tgToManualCollision = planPlayerEdit(
        tgBob,
        { name: 'Robert Telegram', username: 'bob_manual' },
        all,
        5200,
      );
      expect(tgToManualCollision.status).toBe('collision');
      if (tgToManualCollision.status === 'collision') {
        expect(tgToManualCollision.collisions).toEqual([
          { player: manualDup, reasons: ['username'] },
        ]);
        expect(tgToManualCollision.mergePlan).toEqual({
          upsert: {
            id: 'tg_202',
            telegramUserId: 202,
            name: 'Robert Telegram',
            username: 'bob_manual',
            createdAt: 300,
            updatedAt: 5200,
          },
          deleteIds: ['manual_other'],
        });
      }

      // 4. Manual player collides with another manual player on @handle
      const manualToManual = planPlayerEdit(
        manual,
        { name: 'Bob Merged', username: 'bob_manual' },
        all,
        5300,
      );
      expect(manualToManual.status).toBe('collision');
      if (manualToManual.status === 'collision') {
        expect(manualToManual.collisions).toEqual([{ player: manualDup, reasons: ['username'] }]);
        expect(manualToManual.mergePlan).toEqual({
          upsert: {
            id: 'manual_bob',
            name: 'Bob Merged',
            username: 'bob_manual',
            customName: true,
            createdAt: 300,
            updatedAt: 5300,
          },
          deleteIds: ['manual_other'],
        });
      }
    });

    it('preserves customName: true from canonical Telegram Player when merging a manual Player with an identical name', () => {
      const manualSameName: Player = {
        id: 'manual_sasha',
        name: 'Sasha (Setter)',
        createdAt: 400,
        updatedAt: 400,
      };
      const tgSashaCustom: Player = {
        id: 'tg_303',
        telegramUserId: 303,
        name: 'Sasha (Setter)',
        username: 'sasha_vb',
        customName: true,
        createdAt: 800,
        updatedAt: 900,
      };

      const collision = planPlayerEdit(
        manualSameName,
        { name: 'Sasha (Setter)', username: '@sasha_vb' },
        [manualSameName, tgSashaCustom],
        6000,
      );

      expect(collision.status).toBe('collision');
      if (collision.status === 'collision') {
        expect(collision.mergePlan).toEqual({
          upsert: {
            id: 'tg_303',
            telegramUserId: 303,
            name: 'Sasha (Setter)',
            username: 'sasha_vb',
            customName: true,
            createdAt: 400,
            updatedAt: 6000,
          },
          deleteIds: ['manual_sasha'],
        });
      }
    });

    it('applies mutation plan to StoreAuthAdapter saving canonical record and removing superseded docs', async () => {
      const manual: Player = {
        id: 'manual_1',
        name: 'Nina',
        createdAt: 100,
        updatedAt: 100,
      };
      const adapters = createInMemoryAdapters({ v2Players: [manual] });
      let currentPlayers: Player[] = [];
      const unsub = adapters.store.subscribeV2Players((list) => {
        currentPlayers = list;
      });

      const edit = planPlayerEdit(
        manual,
        { name: 'Nina K', telegramUserId: 505 },
        currentPlayers,
        2000,
      );
      expect(edit.status).toBe('ready');
      if (edit.status === 'ready') {
        await applyPlayerMutationPlan(adapters.store, edit.plan);
      }

      expect(currentPlayers).toEqual([
        {
          id: 'tg_505',
          telegramUserId: 505,
          name: 'Nina K',
          customName: true,
          createdAt: 100,
          updatedAt: 2000,
        },
      ]);

      unsub();
    });
  });
});
