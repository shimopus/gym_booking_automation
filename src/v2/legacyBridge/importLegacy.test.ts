import { describe, expect, it } from 'vitest';
import { FALLBACK_OPTION_TEXT } from '../constants';
import type { LegacyPoll, V2Poll } from '../types';
import {
  filterImportableLegacyPolls,
  getLegacyPollPreview,
  isLegacySyntheticManualId,
  normalizeLegacyPollForV2,
} from './importLegacy';

const makeV2Poll = (id: string, archived = false): V2Poll => ({
  id,
  messageId: 100,
  chatId: '-1001111111111',
  question: `V2 ${id}`,
  options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false }],
  createdAt: 1_700_000_000_000,
  stage: 'live',
  archived,
});

describe('filterImportableLegacyPolls', () => {
  it('returns only Live and Stopped unpublished legacy polls absent from v2Polls', () => {
    const legacyLive: LegacyPoll = {
      id: 'legacy-live',
      messageId: 10,
      question: 'Live in Legacy',
      options: [{ text: 'Tue VB1', price2h: 220 }],
      createdAt: 1000,
      isStopped: false,
    };

    const legacyStoppedUnpublished: LegacyPoll = {
      id: 'legacy-stopped',
      messageId: 11,
      question: 'Stopped in Legacy',
      options: [{ text: 'Wed VB2', price2h: 220 }],
      createdAt: 2000,
      isStopped: true,
      voterAnswers: {},
    };

    const legacyFinalizedBySummary: LegacyPoll = {
      id: 'legacy-finalized-summary',
      messageId: 12,
      question: 'Finalized Summary',
      options: [{ text: 'Thu VB3', price2h: 220 }],
      createdAt: 3000,
      isStopped: true,
      sentSummaries: [
        {
          messageId: 500,
          chatId: '-1001111111111',
          text: '<b>Summary</b>',
          users: [{ userId: 1, name: 'Alice', total: 20, paid: false }],
          timestamp: 3100,
        },
      ],
    };

    const legacyPublishedLineupsOnly: LegacyPoll = {
      id: 'legacy-published-lineups',
      messageId: 13,
      question: 'Published Lineups',
      options: [{ text: 'Fri MS4', price2h: 220 }],
      createdAt: 3500,
      isStopped: true,
      sentLineups: [
        {
          optionIndex: 0,
          messageId: 501,
          chatId: '-1001111111111',
          text: '<b>Lineup</b>',
          timestamp: 3600,
        },
      ],
    };

    const legacyAlreadyInV2: LegacyPoll = {
      id: 'already-v2',
      messageId: 14,
      question: 'Already in V2',
      options: [{ text: 'Sat VB1', price2h: 220 }],
      createdAt: 4000,
      isStopped: false,
    };

    const legacyAlreadyArchivedInV2: LegacyPoll = {
      id: 'already-archived-v2',
      messageId: 15,
      question: 'Already Archived in V2',
      options: [{ text: 'Sun VB1', price2h: 220 }],
      createdAt: 4500,
      isStopped: true,
    };

    const legacyMarkedArchived = {
      id: 'legacy-archived-flag',
      messageId: 16,
      question: 'Archived Legacy',
      options: [{ text: 'Mon VB1', price2h: 220 }],
      createdAt: 5000,
      isStopped: true,
      archived: true,
    } as LegacyPoll;

    const legacyMarkedDeleted = {
      id: 'legacy-deleted-flag',
      messageId: 17,
      question: 'Deleted Legacy',
      options: [{ text: 'Mon VB2', price2h: 220 }],
      createdAt: 5100,
      isStopped: true,
      deletedAt: 5200,
    } as LegacyPoll;

    const result = filterImportableLegacyPolls(
      [
        legacyLive,
        legacyStoppedUnpublished,
        legacyFinalizedBySummary,
        legacyPublishedLineupsOnly,
        legacyAlreadyInV2,
        legacyAlreadyArchivedInV2,
        legacyMarkedArchived,
        legacyMarkedDeleted,
      ],
      [makeV2Poll('already-v2', false), makeV2Poll('already-archived-v2', true)],
    );

    expect(result.map((poll) => poll.id)).toEqual(['legacy-live', 'legacy-stopped']);
  });
});

describe('isLegacySyntheticManualId', () => {
  it('identifies synthetic timestamp IDs >= 1e12 and distinguishes real Telegram user IDs', () => {
    expect(isLegacySyntheticManualId(123456789)).toBe(false);
    expect(isLegacySyntheticManualId(6_500_000_000)).toBe(false);
    expect(isLegacySyntheticManualId(1_000_000_000_000)).toBe(true);
    expect(isLegacySyntheticManualId(1_735_000_123_456)).toBe(true);
  });
});

describe('normalizeLegacyPollForV2', () => {
  it('normalizes a Live legacy poll: maps price2h -> courtPrice, marks Fallback Option without courtPrice, and keeps stage live', () => {
    const legacyLive: LegacyPoll = {
      id: 'poll-live-legacy',
      messageId: 777,
      question: 'Tuesday Volleyball?',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
        { text: FALLBACK_OPTION_TEXT, price2h: 220 },
        { text: 'Thu 12/17 | 8PM - 10PM | MS4' },
      ],
      createdAt: 1_700_000_000_000,
      isStopped: false,
      voterAnswers: {},
    };

    const imported = normalizeLegacyPollForV2(legacyLive, ' -1002222222222 ');

    expect(imported).toEqual({
      id: 'poll-live-legacy',
      messageId: 777,
      chatId: '-1002222222222',
      question: 'Tuesday Volleyball?',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
        { text: FALLBACK_OPTION_TEXT, isFallback: true },
        { text: 'Thu 12/17 | 8PM - 10PM | MS4', isFallback: false },
      ],
      createdAt: 1_700_000_000_000,
      stage: 'live',
      archived: false,
    });
    expect('courtPrice' in imported.options[1]).toBe(false);
    expect(imported.rosterPlayers).toBeUndefined();
  });

  it('normalizes a Stopped legacy poll: preserves real Telegram IDs, converts synthetic timestamp manual IDs cleanly, cleans usernames, and preserves optionVoterOrder', () => {
    const manualId1 = 1_735_000_111_222;
    const manualId2 = 1_735_000_999_888;
    const legacyStopped: LegacyPoll = {
      id: 'poll-stopped-legacy',
      messageId: 888,
      question: 'Stopped Legacy Poll',
      options: [
        { text: 'Wed 12/16 | 8PM - 10PM | VB2', price2h: 240 },
        { text: FALLBACK_OPTION_TEXT },
      ],
      createdAt: 1_700_000_100_000,
      isStopped: true,
      voterAnswers: {
        42: {
          userId: 42,
          name: 'Alice Smith',
          username: '@alice',
          optionIds: [0],
          votedAt: 10,
        },
        [manualId1]: {
          userId: manualId1,
          name: 'Manual Bob',
          username: null,
          optionIds: [0],
          votedAt: 20,
        },
        [manualId2]: {
          userId: manualId2,
          name: 'Manual Cara',
          username: '  cara_v  ',
          optionIds: [0, 99],
          votedAt: 5,
        },
        99: {
          userId: 99,
          name: 'Retracted Voter',
          username: null,
          optionIds: [],
          votedAt: 15,
        },
      },
      optionVoterOrder: {
        0: [manualId1, 42, manualId2],
      },
    };

    const imported = normalizeLegacyPollForV2(legacyStopped, '-1001111111111', {
      now: 1_700_000_500_000,
    });

    expect(imported.stage).toBe('stopped');
    expect(imported.stoppedAt).toBe(1_700_000_500_000);
    expect(imported.archived).toBe(false);
    expect(imported.chatId).toBe('-1001111111111');
    expect(imported.options).toEqual([
      { text: 'Wed 12/16 | 8PM - 10PM | VB2', courtPrice: 240, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
    ]);

    const roster = imported.rosterPlayers!;
    expect(Object.keys(roster)).toHaveLength(3);

    // Real Telegram voter preserved as tg_42
    expect(roster.tg_42).toEqual({
      playerId: 'tg_42',
      telegramUserId: 42,
      name: 'Alice Smith',
      username: 'alice',
      optionIds: [0],
      optionVotedAt: { 0: 10 },
    });

    // Synthetic timestamp manual voters normalized into clean manual_* IDs without fake telegramUserId
    const manualEntries = Object.values(roster).filter((entry) => entry.isManual);
    expect(manualEntries).toHaveLength(2);

    const bob = manualEntries.find((entry) => entry.name === 'Manual Bob')!;
    expect(bob.playerId).toMatch(/^manual_/);
    expect(bob.telegramUserId).toBeUndefined();
    expect(bob.isManual).toBe(true);
    expect(bob.username).toBeUndefined();
    expect(bob.optionIds).toEqual([0]);
    expect(bob.optionVotedAt).toEqual({ 0: 20 });

    const cara = manualEntries.find((entry) => entry.name === 'Manual Cara')!;
    expect(cara.playerId).toMatch(/^manual_/);
    expect(cara.playerId).not.toBe(bob.playerId);
    expect(cara.telegramUserId).toBeUndefined();
    expect(cara.isManual).toBe(true);
    expect(cara.username).toBe('cara_v');
    expect(cara.optionIds).toEqual([0]); // out-of-range index 99 stripped
    expect(cara.optionVotedAt).toEqual({ 0: 5 });

    // Custom optionVoterOrder preserved with normalized playerIds
    expect(imported.sessionPlayerOrder?.[0]).toEqual([bob.playerId, 'tg_42', cara.playerId]);

    // Deterministic across repeated calls
    const importedAgain = normalizeLegacyPollForV2(legacyStopped, '-1001111111111', {
      now: 1_700_000_500_000,
    });
    expect(importedAgain).toEqual(imported);
  });

  it('recovers votes from shared rawUpdates when a Stopped legacy poll has an empty voterAnswers snapshot', () => {
    const legacyStoppedEmpty: LegacyPoll = {
      id: 'poll-stopped-empty',
      messageId: 900,
      question: 'Stopped With Empty Snapshot',
      options: [{ text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 }],
      createdAt: 1_700_000_000_000,
      isStopped: true,
      voterAnswers: {},
    };

    const imported = normalizeLegacyPollForV2(legacyStoppedEmpty, '-1001111111111', {
      now: 1_700_000_900_000,
      rawUpdates: [
        {
          update_id: 50,
          poll_answer: {
            poll_id: 'poll-stopped-empty',
            user: { id: 7, first_name: 'Diana', username: 'diana' },
            option_ids: [0],
          },
        },
      ],
    });

    expect(imported.stage).toBe('stopped');
    expect(imported.rosterPlayers?.tg_7).toEqual({
      playerId: 'tg_7',
      telegramUserId: 7,
      name: 'Diana',
      username: 'diana',
      optionIds: [0],
      optionVotedAt: { 0: 50 },
    });
    expect(imported.sessionPlayerOrder?.[0]).toEqual(['tg_7']);
  });

  it('rejects an empty target chatId', () => {
    const legacyLive: LegacyPoll = {
      id: 'poll-x',
      messageId: 1,
      question: 'Test',
      options: [{ text: 'VB1', price2h: 220 }],
      createdAt: 1000,
      isStopped: false,
    };

    expect(() => normalizeLegacyPollForV2(legacyLive, '   ')).toThrow(/chat/i);
  });
});

describe('getLegacyPollPreview', () => {
  it('maps legacy poll options to clean v2 preview DTOs using courtPrice and isFallback', () => {
    const legacyPoll: LegacyPoll = {
      id: 'poll-preview',
      messageId: 1,
      question: 'Preview Poll',
      options: [
        { text: 'Tue 12/15 | 8PM - 10PM | VB1', price2h: 220 },
        { text: FALLBACK_OPTION_TEXT, price2h: 220 },
        { text: 'Thu 12/17 | 8PM - 10PM | VB2' },
      ],
      createdAt: 1000,
      isStopped: false,
    };

    const preview = getLegacyPollPreview(legacyPoll);
    expect(preview).toEqual([
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', isFallback: false },
    ]);
    expect('courtPrice' in preview[1]).toBe(false);
  });
});
