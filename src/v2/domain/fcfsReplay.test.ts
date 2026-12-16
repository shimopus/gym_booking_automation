import { describe, expect, it } from 'vitest';
import type { PollOption, TelegramUpdate } from '../types';
import {
  buildStoppedPollSnapshot,
  calculateSessionShare,
  projectPollVotes,
  replayPollRawUpdates,
  telegramPlayerId,
} from './fcfsReplay';

const TWO_SESSION_OPTIONS: PollOption[] = [
  { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 220, isFallback: false },
  { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 220, isFallback: false },
];

function makeAnswer(
  updateId: number,
  pollId: string,
  user: { id: number; first_name: string; last_name?: string; username?: string },
  optionIds: number[],
): TelegramUpdate {
  return {
    update_id: updateId,
    poll_answer: {
      poll_id: pollId,
      user,
      option_ids: optionIds,
    },
  };
}

describe('fcfsReplay — continuous per-Session FCFS replay', () => {
  it.each([
    {
      name: 'preserves Session A spot when voter later adds Session B',
      updates: [
        makeAnswer(10, 'poll-1', { id: 1, first_name: 'Alice', username: 'alice' }, [0]),
        makeAnswer(11, 'poll-1', { id: 2, first_name: 'Bob' }, [0]),
        makeAnswer(12, 'poll-1', { id: 1, first_name: 'Alice', username: 'alice' }, [0, 1]),
      ],
      expectedByOption: [
        [
          { playerId: telegramPlayerId(1), votedAt: 10 },
          { playerId: telegramPlayerId(2), votedAt: 11 },
        ],
        [{ playerId: telegramPlayerId(1), votedAt: 12 }],
      ],
      expectedUniqueVoters: 2,
    },
    {
      name: 'moves voter to back of Session A after retracting Session A and re-voting',
      updates: [
        makeAnswer(10, 'poll-1', { id: 1, first_name: 'Alice' }, [0]),
        makeAnswer(11, 'poll-1', { id: 2, first_name: 'Bob' }, [0]),
        makeAnswer(12, 'poll-1', { id: 1, first_name: 'Alice' }, [1]), // retracted 0, kept/added 1
        makeAnswer(13, 'poll-1', { id: 1, first_name: 'Alice' }, [0, 1]), // re-voted 0 -> back of line!
      ],
      expectedByOption: [
        [
          { playerId: telegramPlayerId(2), votedAt: 11 },
          { playerId: telegramPlayerId(1), votedAt: 13 },
        ],
        [{ playerId: telegramPlayerId(1), votedAt: 12 }],
      ],
      expectedUniqueVoters: 2,
    },
    {
      name: 'full retraction (empty option_ids) removes voter and resets priority if they re-vote',
      updates: [
        makeAnswer(20, 'poll-1', { id: 1, first_name: 'Alice' }, [0, 1]),
        makeAnswer(21, 'poll-1', { id: 2, first_name: 'Bob' }, [0]),
        makeAnswer(22, 'poll-1', { id: 1, first_name: 'Alice' }, []),
        makeAnswer(23, 'poll-1', { id: 1, first_name: 'Alice' }, [0]),
      ],
      expectedByOption: [
        [
          { playerId: telegramPlayerId(2), votedAt: 21 },
          { playerId: telegramPlayerId(1), votedAt: 23 },
        ],
        [],
      ],
      expectedUniqueVoters: 2,
    },
    {
      name: 'sorts out-of-order rawUpdates ascending by update_id and ignores other polls',
      updates: [
        makeAnswer(35, 'poll-1', { id: 1, first_name: 'Alice', last_name: 'Smith' }, [0, 1]),
        makeAnswer(30, 'poll-other', { id: 99, first_name: 'Stranger' }, [0]),
        makeAnswer(31, 'poll-1', { id: 2, first_name: 'Bob' }, [0]),
        makeAnswer(29, 'poll-1', { id: 1, first_name: 'Alice' }, [0]),
      ],
      expectedByOption: [
        [
          { playerId: telegramPlayerId(1), votedAt: 29 },
          { playerId: telegramPlayerId(2), votedAt: 31 },
        ],
        [{ playerId: telegramPlayerId(1), votedAt: 35 }],
      ],
      expectedUniqueVoters: 2,
    },
  ])('$name', ({ updates, expectedByOption, expectedUniqueVoters }) => {
    const projection = replayPollRawUpdates(
      { id: 'poll-1', options: TWO_SESSION_OPTIONS },
      updates,
    );

    expect(projection.totalUniqueVoters).toBe(expectedUniqueVoters);
    expect(
      projection.options.map((opt) =>
        opt.voters.map((v) => ({ playerId: v.playerId, votedAt: v.votedAt })),
      ),
    ).toEqual(expectedByOption);
  });

  it('detects external poll.is_closed updates for the matching poll only', () => {
    const otherClosed: TelegramUpdate[] = [
      {
        update_id: 50,
        poll: {
          id: 'poll-other',
          question: 'Other',
          options: [{ text: 'A', voter_count: 0 }],
          total_voter_count: 0,
          is_closed: true,
        },
      },
    ];
    expect(
      replayPollRawUpdates({ id: 'poll-1', options: TWO_SESSION_OPTIONS }, otherClosed)
        .isClosedExternally,
    ).toBe(false);

    const ownClosed: TelegramUpdate[] = [
      ...otherClosed,
      {
        update_id: 51,
        poll: {
          id: 'poll-1',
          question: 'Volleyball',
          options: TWO_SESSION_OPTIONS.map((o) => ({ text: o.text, voter_count: 0 })),
          total_voter_count: 0,
          is_closed: true,
        },
      },
    ];
    expect(
      replayPollRawUpdates({ id: 'poll-1', options: TWO_SESSION_OPTIONS }, ownClosed)
        .isClosedExternally,
    ).toBe(true);
  });
});

describe('fcfsReplay — live cost-split estimation & Fallback Option exclusion', () => {
  it.each([
    { courtPrice: 220, selectedCount: 12, expected: 18.5 }, // 18.333... -> 18.50
    { courtPrice: 220, selectedCount: 4, expected: 55 }, // exact 55.00
    { courtPrice: 110, selectedCount: 3, expected: 37 }, // 36.666... -> 37.00
    { courtPrice: 165, selectedCount: 6, expected: 27.5 }, // exact 27.50
    { courtPrice: 210, selectedCount: 12, expected: 17.5 }, // exact 17.50
    { courtPrice: 0, selectedCount: 5, expected: 0 },
    { courtPrice: undefined, selectedCount: 5, expected: 0 },
    { courtPrice: 220, selectedCount: 0, expected: 0 },
  ])(
    'calculateSessionShare($courtPrice, $selectedCount) === $expected',
    ({ courtPrice, selectedCount, expected }) => {
      expect(calculateSessionShare(courtPrice, selectedCount)).toBe(expected);
    },
  );

  it('computes live $0.50-rounded cost estimates per voter and excludes Fallback Option from pricing', () => {
    const options: PollOption[] = [
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 110, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ];
    const updates: TelegramUpdate[] = [
      makeAnswer(1, 'poll-single', { id: 1, first_name: 'Zoe', username: '@ZoeVB' }, [0]),
      makeAnswer(2, 'poll-single', { id: 2, first_name: 'Alice' }, [0]),
      makeAnswer(3, 'poll-single', { id: 3, first_name: 'Bob' }, [0]),
      makeAnswer(4, 'poll-single', { id: 4, first_name: 'Charlie' }, [1]), // Fallback only
    ];

    const projection = replayPollRawUpdates({ id: 'poll-single', options }, updates);

    expect(projection.totalUniqueVoters).toBe(4);
    expect(projection.options[0].estimatedSharePerPlayer).toBe(37); // ceil((110/3)/0.5)*0.5 = 37
    expect(projection.options[0].hasMissingPrice).toBe(false);
    expect(projection.options[1].isFallback).toBe(true);
    expect(projection.options[1].voterCount).toBe(1);
    expect(projection.options[1].estimatedSharePerPlayer).toBeNull();
    expect(projection.options[1].hasMissingPrice).toBe(false);

    // Alphabetical cost estimates excluding Charlie (Fallback-only voter)
    expect(projection.playerCostEstimates).toEqual([
      {
        playerId: telegramPlayerId(2),
        telegramUserId: 2,
        name: 'Alice',
        username: undefined,
        sessionIndices: [0],
        estimatedTotal: 37,
      },
      {
        playerId: telegramPlayerId(3),
        telegramUserId: 3,
        name: 'Bob',
        username: undefined,
        sessionIndices: [0],
        estimatedTotal: 37,
      },
      {
        playerId: telegramPlayerId(1),
        telegramUserId: 1,
        name: 'Zoe',
        username: 'ZoeVB',
        sessionIndices: [0],
        estimatedTotal: 37,
      },
    ]);
    expect(projection.totalEstimatedCollect).toBe(111);
    expect(projection.hasAnyMissingPrice).toBe(false);
  });

  it('sums rounded shares across multiple Sessions and flags missing Court Price on non-fallback Sessions', () => {
    const options: PollOption[] = [
      { text: 'Tue | VB1', courtPrice: 100, isFallback: false }, // 3 voters -> 33.50
      { text: 'Thu | VB2', isFallback: false }, // missing price -> $0 + warning
    ];
    const updates: TelegramUpdate[] = [
      makeAnswer(1, 'poll-2', { id: 1, first_name: 'Alice' }, [0, 1]),
      makeAnswer(2, 'poll-2', { id: 2, first_name: 'Bob' }, [0]),
      makeAnswer(3, 'poll-2', { id: 3, first_name: 'Cara' }, [0]),
    ];

    const projection = replayPollRawUpdates({ id: 'poll-2', options }, updates);
    expect(projection.options[0].estimatedSharePerPlayer).toBe(33.5);
    expect(projection.options[1].estimatedSharePerPlayer).toBeNull();
    expect(projection.options[1].hasMissingPrice).toBe(true);
    expect(projection.hasAnyMissingPrice).toBe(true);

    const alice = projection.playerCostEstimates.find((p) => p.name === 'Alice');
    expect(alice?.estimatedTotal).toBe(33.5);
    expect(alice?.sessionIndices).toEqual([0, 1]);
  });
});

describe('fcfsReplay — buildStoppedPollSnapshot & projectPollVotes', () => {
  it('freezes continuous FCFS voters and session order onto V2Poll when stopping', () => {
    const livePoll = {
      id: 'poll-1',
      messageId: 42,
      chatId: '-1001111111111',
      question: 'Weekly VB',
      options: TWO_SESSION_OPTIONS,
      createdAt: 1_700_000_000_000,
      stage: 'live' as const,
      archived: false,
    };
    const updates: TelegramUpdate[] = [
      makeAnswer(10, 'poll-1', { id: 1, first_name: 'Alice', username: 'alice' }, [0]),
      makeAnswer(11, 'poll-1', { id: 2, first_name: 'Bob' }, [0]),
      makeAnswer(12, 'poll-1', { id: 1, first_name: 'Alice', username: 'alice' }, [0, 1]),
    ];

    const stopped = buildStoppedPollSnapshot(livePoll, updates, 1_700_000_500_000);
    expect(stopped.stage).toBe('stopped');
    expect(stopped.stoppedAt).toBe(1_700_000_500_000);
    expect(stopped.sessionPlayerOrder).toEqual({
      0: [telegramPlayerId(1), telegramPlayerId(2)],
      1: [telegramPlayerId(1)],
    });
    expect(stopped.rosterPlayers?.[telegramPlayerId(1)]).toEqual({
      playerId: telegramPlayerId(1),
      telegramUserId: 1,
      name: 'Alice',
      username: 'alice',
      optionIds: [0, 1],
      optionVotedAt: { 0: 10, 1: 12 },
    });

    // Projecting a stopped poll uses its snapshotted rosterPlayers & sessionPlayerOrder (ignores rawUpdates)
    const projectedStopped = projectPollVotes(stopped, []);
    expect(projectedStopped.totalUniqueVoters).toBe(2);
    expect(projectedStopped.options[0].voters.map((v) => v.name)).toEqual(['Alice', 'Bob']);
    expect(projectedStopped.options[1].voters.map((v) => v.name)).toEqual(['Alice']);
  });
});
