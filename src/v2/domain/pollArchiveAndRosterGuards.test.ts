import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from '../adapters/inMemoryAdapters';
import { archivePoll, permanentlyDeleteArchivedPoll } from './pollArchive';
import { getOtherSessionVotersForOption } from './rosterCalculator';
import type { V2Poll } from '../types';

function makeLivePoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'tg_poll_100',
    messageId: 500,
    chatId: '-1001234567890',
    question: 'Thursday Volleyball?',
    options: [
      { text: 'Thu 7pm-9pm @ Court 1', courtPrice: 60, isFallback: false },
      { text: 'Fri 7pm-9pm @ Court 2', courtPrice: 70, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'live',
    archived: false,
    ...overrides,
  };
}

describe('pollArchive latest-state re-validation (#26)', () => {
  it('avoids calling telegram.stopPoll when archivePoll receives a stale live poll already stopped in store', async () => {
    const staleLivePoll = makeLivePoll({ stage: 'live' });
    const latestStoppedPoll = makeLivePoll({
      stage: 'stopped',
      stoppedAt: 1_700_000_100_000,
      rosterPlayers: {},
    });

    const adapters = createInMemoryAdapters({
      v2Polls: [latestStoppedPoll],
      telegramSettings: { tgBotToken: 'bot-token-test' },
    });
    const stopPollSpy = vi.spyOn(adapters.telegram, 'stopPoll');

    const result = await archivePoll(adapters, staleLivePoll, {
      now: () => 1_700_000_200_000,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.poll.archived).toBe(true);
      expect(result.poll.stage).toBe('stopped');
    }
    expect(stopPollSpy).not.toHaveBeenCalled();
  });

  it('returns existing archived poll without stopping when latest store state is already archived', async () => {
    const staleLivePoll = makeLivePoll({ stage: 'live', archived: false });
    const latestArchivedPoll = makeLivePoll({
      stage: 'stopped',
      archived: true,
      archivedAt: 1_700_000_050_000,
    });

    const adapters = createInMemoryAdapters({
      v2Polls: [latestArchivedPoll],
      telegramSettings: { tgBotToken: 'bot-token-test' },
    });
    const stopPollSpy = vi.spyOn(adapters.telegram, 'stopPoll');

    const result = await archivePoll(adapters, staleLivePoll);

    expect(result).toEqual({ ok: true, poll: latestArchivedPoll });
    expect(stopPollSpy).not.toHaveBeenCalled();
  });

  it('returns structured error when poll no longer exists or store lookup fails during archivePoll', async () => {
    const missingPoll = makeLivePoll({ id: 'tg_poll_missing' });
    const adapters = createInMemoryAdapters({
      v2Polls: [],
      telegramSettings: { tgBotToken: 'bot-token-test' },
    });

    const missingResult = await archivePoll(adapters, missingPoll);
    expect(missingResult).toEqual({ ok: false, error: 'Poll no longer exists.' });

    vi.spyOn(adapters.store, 'getV2Poll').mockRejectedValueOnce(new Error('Firestore unavailable'));
    const errorResult = await archivePoll(adapters, missingPoll);
    expect(errorResult).toEqual({ ok: false, error: 'Firestore unavailable' });
  });

  it('rejects permanentlyDeleteArchivedPoll when latest store poll was unarchived concurrently and preserves rawUpdates', async () => {
    const staleArchivedSnapshot = makeLivePoll({ stage: 'stopped', archived: true });
    const latestUnarchivedPoll = makeLivePoll({ stage: 'stopped', archived: false });

    const adapters = createInMemoryAdapters({
      v2Polls: [latestUnarchivedPoll],
      rawUpdates: [
        {
          update_id: 1,
          poll_answer: {
            poll_id: latestUnarchivedPoll.id,
            user: { id: 101, first_name: 'Alice' },
            option_ids: [0],
          },
        },
      ],
    });
    const deleteRawSpy = vi.spyOn(adapters.store, 'deleteRawUpdatesForPoll');
    const deletePollSpy = vi.spyOn(adapters.store, 'deleteV2Poll');

    const result = await permanentlyDeleteArchivedPoll(adapters, staleArchivedSnapshot);

    expect(result).toEqual({
      ok: false,
      error: 'This poll was returned to Active Polls and is no longer archived.',
    });
    expect(deleteRawSpy).not.toHaveBeenCalled();
    expect(deletePollSpy).not.toHaveBeenCalled();
    expect(await adapters.store.getRawUpdatesForPoll(latestUnarchivedPoll.id)).toHaveLength(1);
    expect(await adapters.store.getV2Poll(latestUnarchivedPoll.id)).not.toBeNull();
  });

  it('distinguishes missing poll and store read errors during permanentlyDeleteArchivedPoll', async () => {
    const staleArchivedSnapshot = makeLivePoll({ stage: 'stopped', archived: true });
    const adapters = createInMemoryAdapters({
      v2Polls: [],
      rawUpdates: [
        {
          update_id: 2,
          poll_answer: {
            poll_id: staleArchivedSnapshot.id,
            user: { id: 102, first_name: 'Bob' },
            option_ids: [0],
          },
        },
      ],
    });
    const deleteRawSpy = vi.spyOn(adapters.store, 'deleteRawUpdatesForPoll');

    const missingResult = await permanentlyDeleteArchivedPoll(adapters, staleArchivedSnapshot);
    expect(missingResult).toEqual({
      ok: false,
      error: 'Poll no longer exists.',
    });
    expect(deleteRawSpy).not.toHaveBeenCalled();

    vi.spyOn(adapters.store, 'getV2Poll').mockRejectedValueOnce(new Error('Permission denied'));
    const errResult = await permanentlyDeleteArchivedPoll(adapters, staleArchivedSnapshot);
    expect(errResult).toEqual({
      ok: false,
      error: 'Permission denied',
    });
    expect(deleteRawSpy).not.toHaveBeenCalled();
  });
});

describe('getOtherSessionVotersForOption Fallback Option exclusion (#26)', () => {
  it('excludes voters who voted exclusively for a Fallback Option while preserving other-Session voters', () => {
    const poll = makeLivePoll({
      stage: 'stopped',
      options: [
        { text: 'Thu 7pm-9pm @ Court 1', courtPrice: 60, isFallback: false },
        { text: 'Fri 7pm-9pm @ Court 2', courtPrice: 70, isFallback: false },
        { text: "Can't make it ❌", isFallback: true },
      ],
      rosterPlayers: {
        tg_1: {
          playerId: 'tg_1',
          telegramUserId: 1,
          name: 'Fallback Only',
          optionIds: [2],
          optionVotedAt: { 2: 100 },
        },
        tg_2: {
          playerId: 'tg_2',
          telegramUserId: 2,
          name: 'Target Session Voter',
          optionIds: [0, 2],
          optionVotedAt: { 0: 101, 2: 101 },
        },
        tg_3: {
          playerId: 'tg_3',
          telegramUserId: 3,
          name: 'Other Session Voter',
          optionIds: [1],
          optionVotedAt: { 1: 102 },
        },
        tg_4: {
          playerId: 'tg_4',
          telegramUserId: 4,
          name: 'Other And Fallback Voter',
          optionIds: [1, 2],
          optionVotedAt: { 1: 103, 2: 103 },
        },
      },
    });

    const otherForSession0 = getOtherSessionVotersForOption(poll, 0);
    expect(otherForSession0.map((entry) => entry.playerId)).toEqual(['tg_4', 'tg_3']);
  });
});
