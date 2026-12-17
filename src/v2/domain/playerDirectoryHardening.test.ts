import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { DEFAULT_V2_SETTINGS, ALLOWLISTED_EMAILS } from '../constants';
import type { Player, TelegramUpdate, V2AppSettings, V2Poll } from '../types';
import {
  buildStoppedPollSnapshot,
  projectPollVotes,
  replayPollRawUpdates,
} from './fcfsReplay';
import {
  planPlayerAdd,
  planPlayerEdit,
} from './playerDirectory';
import { archivePoll } from './pollArchive';
import { addPlayerToSessionRoster } from './rosterCalculator';
import { reconcileSettingsWithPlayerMutation } from './settings';
import {
  createVoteSyncController,
  snapshotPollAsStopped,
  stopAndSnapshotPoll,
} from './voteSync';

function makePlayer(overrides: Partial<Player> = {}): Player {
  return {
    id: overrides.id ?? 'manual_1',
    name: overrides.name ?? 'Alex',
    ...(overrides.telegramUserId !== undefined
      ? { telegramUserId: overrides.telegramUserId }
      : {}),
    ...(overrides.username !== undefined ? { username: overrides.username } : {}),
    ...(overrides.customName !== undefined ? { customName: overrides.customName } : {}),
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000,
  };
}

describe('playerDirectory hardening (#27)', () => {
  describe('planPlayerEdit two-Telegram-user merge protection', () => {
    it('rejects editing a Telegram-backed Player to a handle owned by a second distinct Telegram-backed Player', () => {
      const target = makePlayer({
        id: 'tg_101',
        telegramUserId: 101,
        name: 'Alice',
        username: 'alice_tg',
      });
      const otherTelegram = makePlayer({
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Bob',
        username: 'bob_tg',
      });

      expect(() =>
        planPlayerEdit(
          target,
          { name: 'Alice', username: '@bob_tg', telegramUserId: 101 },
          [target, otherTelegram],
          2000,
        ),
      ).toThrow(/telegram/i);
    });

    it('rejects promoting a manual Player with a new telegramUserId when its handle collides with a different Telegram-backed Player', () => {
      const manualTarget = makePlayer({
        id: 'manual_1',
        name: 'Charlie',
        username: 'charlie_handle',
      });
      const otherTelegram = makePlayer({
        id: 'tg_303',
        telegramUserId: 303,
        name: 'Existing Charlie',
        username: 'charlie_handle',
      });

      expect(() =>
        planPlayerEdit(
          manualTarget,
          { name: 'Charlie', username: '@charlie_handle', telegramUserId: 404 },
          [manualTarget, otherTelegram],
          2000,
        ),
      ).toThrow(/telegram/i);
    });
  });

  describe('planPlayerAdd', () => {
    it('returns collision with mergePlan when adding a Player with an existing manual handle and a new telegramUserId', () => {
      const manual = makePlayer({
        id: 'manual_alex',
        name: 'Alex',
        username: 'alex_vball',
        customName: true,
        createdAt: 500,
      });

      const result = planPlayerAdd(
        { name: 'Alex K', username: '@ALEX_VBALL', telegramUserId: 555 },
        [manual],
        { now: 3000 },
      );

      expect(result.status).toBe('collision');
      if (result.status !== 'collision') return;
      expect(result.collisions).toHaveLength(1);
      expect(result.collisions[0].player.id).toBe('manual_alex');
      expect(result.collisions[0].reasons).toEqual(['username']);
      expect(result.mergePlan.upsert).toMatchObject({
        id: 'tg_555',
        telegramUserId: 555,
        name: 'Alex K',
        username: 'ALEX_VBALL',
        customName: true,
        createdAt: 500,
        updatedAt: 3000,
      });
      expect(result.mergePlan.deleteIds).toEqual(['manual_alex']);
    });

    it('returns existing when matching telegramUserId or manual handle without new telegramUserId', () => {
      const tg = makePlayer({ id: 'tg_100', telegramUserId: 100, name: 'Mia', username: 'mia' });
      const resById = planPlayerAdd({ name: 'Mia', telegramUserId: 100 }, [tg]);
      expect(resById).toEqual({ status: 'existing', player: tg });

      const resByHandle = planPlayerAdd({ name: 'Mia 2', username: '@MIA' }, [tg]);
      expect(resByHandle).toEqual({ status: 'existing', player: tg });
    });

    it('returns ready when no collision exists', () => {
      const res = planPlayerAdd(
        { name: 'Sam', username: '@sam_vb', telegramUserId: 777 },
        [],
        { now: 4000 },
      );
      expect(res.status).toBe('ready');
      if (res.status !== 'ready') return;
      expect(res.plan).toEqual({
        upsert: {
          id: 'tg_777',
          telegramUserId: 777,
          name: 'Sam',
          username: 'sam_vb',
          createdAt: 4000,
          updatedAt: 4000,
        },
        deleteIds: [],
      });
    });
  });

  describe('customName and cleared handles propagation', () => {
    const livePoll: V2Poll = {
      id: 'poll_custom_1',
      messageId: 100,
      chatId: '-1001234567890',
      question: 'Who plays?',
      options: [
        { text: 'Thu 7pm VB1', courtPrice: 200, isFallback: false },
        { text: "Can't make it ❌", isFallback: true },
      ],
      createdAt: 1000,
      stage: 'live',
      archived: false,
    };

    const rawUpdates: TelegramUpdate[] = [
      {
        update_id: 1,
        poll_answer: {
          poll_id: 'poll_custom_1',
          user: {
            id: 101,
            first_name: 'TelegramName',
            username: 'old_tg_handle',
          },
          option_ids: [0],
        },
      },
      {
        update_id: 2,
        poll_answer: {
          poll_id: 'poll_custom_1',
          user: {
            id: 202,
            first_name: 'PlainUser',
            username: 'plain_handle',
          },
          option_ids: [0],
        },
      },
    ];

    const directoryPlayers: Player[] = [
      makePlayer({
        id: 'tg_101',
        telegramUserId: 101,
        name: 'Custom Coach Name',
        customName: true,
        username: undefined,
      }),
      makePlayer({
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Stale Auto Name',
        customName: false,
        username: 'edited_handle',
      }),
    ];

    it('applies customName and overrides/clears handle in replayPollRawUpdates, projectPollVotes, and buildStoppedPollSnapshot', () => {
      // Without directoryPlayers, rawUpdates-only behavior is preserved
      const baseline = replayPollRawUpdates(livePoll, rawUpdates);
      expect(baseline.rosterPlayers.tg_101.name).toBe('TelegramName');
      expect(baseline.rosterPlayers.tg_101.username).toBe('old_tg_handle');

      const projected = projectPollVotes(livePoll, rawUpdates, { directoryPlayers });
      expect(projected.rosterPlayers.tg_101.name).toBe('Custom Coach Name');
      expect(projected.rosterPlayers.tg_101.username).toBeUndefined();
      // Non-customName keeps Telegram name while still honoring directory handle override
      expect(projected.rosterPlayers.tg_202.name).toBe('PlainUser');
      expect(projected.rosterPlayers.tg_202.username).toBe('edited_handle');

      const stopped = buildStoppedPollSnapshot(livePoll, rawUpdates, 5000, {
        directoryPlayers,
      });
      expect(stopped.rosterPlayers?.tg_101.name).toBe('Custom Coach Name');
      expect(stopped.rosterPlayers?.tg_101.username).toBeUndefined();
      expect(stopped.rosterPlayers?.tg_202.username).toBe('edited_handle');
    });

    it('threads directoryPlayers through snapshotPollAsStopped, stopAndSnapshotPoll, syncController external close, and archivePoll', async () => {
      const adapters = createInMemoryAdapters({
        user: {
          uid: 'u1',
          email: ALLOWLISTED_EMAILS[0],
          emailVerified: true,
          displayName: 'Org',
        },
        telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
        v2Polls: [
          livePoll,
          { ...livePoll, id: 'poll_ext', messageId: 101 },
          { ...livePoll, id: 'poll_arch', messageId: 102 },
        ],
        v2Players: directoryPlayers,
        rawUpdates,
      });

      const directStop = await snapshotPollAsStopped(adapters, livePoll, {
        directoryPlayers,
        now: () => 5000,
      });
      expect(directStop?.rosterPlayers?.tg_101.name).toBe('Custom Coach Name');
      expect(directStop?.rosterPlayers?.tg_101.username).toBeUndefined();

      adapters.controls.enqueueTelegramUpdate({
        update_id: 10,
        poll_answer: {
          poll_id: 'poll_ext',
          user: { id: 101, first_name: 'TelegramName', username: 'old_tg_handle' },
          option_ids: [0],
        },
      });
      adapters.controls.enqueueTelegramUpdate({
        update_id: 11,
        poll: {
          id: 'poll_ext',
          question: 'Ext',
          options: [
            { text: 'Thu 7pm VB1', voter_count: 1 },
            { text: "Can't make it ❌", voter_count: 0 },
          ],
          total_voter_count: 1,
          is_closed: true,
        },
      });

      const controller = createVoteSyncController(adapters, {
        getDirectoryPlayers: () => directoryPlayers,
        now: () => 6000,
      });
      const extPoll = (await adapters.store.getV2Poll('poll_ext'))!;
      const syncResult = await controller.syncUpdates([extPoll]);
      expect(syncResult.externallyClosedPollIds).toEqual(['poll_ext']);
      const stoppedExt = await adapters.store.getV2Poll('poll_ext');
      expect(stoppedExt?.rosterPlayers?.tg_101.name).toBe('Custom Coach Name');
      expect(stoppedExt?.rosterPlayers?.tg_101.username).toBeUndefined();

      await adapters.store.saveRawUpdates([
        {
          update_id: 12,
          poll_answer: {
            poll_id: 'poll_arch',
            user: { id: 101, first_name: 'TelegramName', username: 'old_tg_handle' },
            option_ids: [0],
          },
        },
      ]);
      const archPoll = (await adapters.store.getV2Poll('poll_arch'))!;
      const archResult = await archivePoll(adapters, archPoll, {
        syncController: controller,
        knownPolls: [archPoll],
        getDirectoryPlayers: () => directoryPlayers,
        now: () => 7000,
      });
      expect(archResult.ok).toBe(true);
      if (archResult.ok) {
        expect(archResult.poll.rosterPlayers?.tg_101.name).toBe('Custom Coach Name');
        expect(archResult.poll.rosterPlayers?.tg_101.username).toBeUndefined();
      }
    });

    it('clears stale username in addPlayerToSessionRoster when player.username is undefined', () => {
      const stoppedPoll: V2Poll = {
        ...livePoll,
        stage: 'stopped',
        rosterPlayers: {
          tg_101: {
            playerId: 'tg_101',
            telegramUserId: 101,
            name: 'Old Name',
            username: 'stale_handle',
            optionIds: [0],
            optionVotedAt: { 0: 1 },
          },
        },
      };

      const updated = addPlayerToSessionRoster(
        stoppedPoll,
        0,
        {
          id: 'tg_101',
          telegramUserId: 101,
          name: 'Custom Coach Name',
          username: undefined,
        },
        2000,
      );

      expect(updated.rosterPlayers?.tg_101.name).toBe('Custom Coach Name');
      expect(updated.rosterPlayers?.tg_101.username).toBeUndefined();
    });
  });

  describe('reconcileSettingsWithPlayerMutation', () => {
    it('promotes manual Organizer and defaultCollectorPlayerId to Telegram-backed Player while preserving Zelle', () => {
      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        organizers: [
          {
            playerId: 'manual_alice',
            name: 'Alice',
            username: 'alice_vb',
            zelle: '555-0100',
          },
          {
            playerId: 'tg_202',
            telegramUserId: 202,
            name: 'Bob',
            username: 'bob_vb',
          },
        ],
        defaultCollectorPlayerId: 'manual_alice',
      };

      const promotedAlice = makePlayer({
        id: 'tg_101',
        telegramUserId: 101,
        name: 'Alice K',
        username: 'alice_vb',
      });

      const next = reconcileSettingsWithPlayerMutation(
        settings,
        [promotedAlice],
        ['manual_alice'],
      );

      expect(next).not.toBeNull();
      expect(next?.defaultCollectorPlayerId).toBe('tg_101');
      expect(next?.organizers).toEqual([
        {
          playerId: 'tg_101',
          telegramUserId: 101,
          name: 'Alice K',
          username: 'alice_vb',
          zelle: '555-0100',
        },
        {
          playerId: 'tg_202',
          telegramUserId: 202,
          name: 'Bob',
          username: 'bob_vb',
        },
      ]);
    });

    it('updates edited Organizer name/cleared handle and deduplicates if canonical entry already exists', () => {
      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        organizers: [
          {
            playerId: 'manual_alice',
            name: 'Alice Manual',
            username: 'alice_vb',
            zelle: 'alice@example.com',
          },
          {
            playerId: 'tg_101',
            telegramUserId: 101,
            name: 'Alice TG',
            username: 'alice_vb',
          },
        ],
        defaultCollectorPlayerId: 'manual_alice',
      };

      const updatedAlice = makePlayer({
        id: 'tg_101',
        telegramUserId: 101,
        name: 'Alice Renamed',
        customName: true,
        username: undefined,
      });

      const next = reconcileSettingsWithPlayerMutation(
        settings,
        [updatedAlice],
        ['manual_alice'],
      );

      expect(next).not.toBeNull();
      expect(next?.defaultCollectorPlayerId).toBe('tg_101');
      expect(next?.organizers).toEqual([
        {
          playerId: 'tg_101',
          telegramUserId: 101,
          name: 'Alice Renamed',
          zelle: 'alice@example.com',
        },
      ]);
    });

    it('returns null when Player mutation does not affect any Organizer or default Collector', () => {
      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        organizers: [
          {
            playerId: 'tg_202',
            telegramUserId: 202,
            name: 'Bob',
            username: 'bob_vb',
            zelle: '555-0102',
          },
        ],
        defaultCollectorPlayerId: 'tg_202',
      };

      const unrelated = makePlayer({
        id: 'tg_999',
        telegramUserId: 999,
        name: 'Unrelated',
        username: 'unrelated',
      });

      expect(reconcileSettingsWithPlayerMutation(settings, [unrelated], [])).toBeNull();
      expect(reconcileSettingsWithPlayerMutation(settings, [], ['tg_202'])).toBeNull();
    });
  });
});
