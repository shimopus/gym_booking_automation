import { describe, expect, it } from 'vitest';
import { FALLBACK_OPTION_TEXT } from '../constants';
import type { V2Poll } from '../types';
import {
  addPlayerToSessionRoster,
  calculatePollRoster,
  getOtherSessionVotersForOption,
  MIN_SELECTED_PLAYERS_PER_SESSION,
  reorderPlayerInSession,
  togglePlayerSelectedInSession,
  toggleSessionIncluded,
  updateSessionCourtPrice,
} from './rosterCalculator';

function buildBaseStoppedPoll(): V2Poll {
  return {
    id: 'poll-1',
    messageId: 10,
    chatId: '-1001111111111',
    question: 'Weekly Volleyball',
    options: [
      { text: 'Tue 12/15 | 8PM - 10PM | VB1', courtPrice: 100, isFallback: false },
      { text: 'Thu 12/17 | 8PM - 10PM | VB2', courtPrice: 110, isFallback: false },
      { text: FALLBACK_OPTION_TEXT, isFallback: true },
    ],
    createdAt: 1_000_000,
    stage: 'stopped',
    stoppedAt: 1_001_000,
    archived: false,
    rosterPlayers: {
      tg_1: {
        playerId: 'tg_1',
        telegramUserId: 1,
        name: 'Alice',
        username: 'alice',
        optionIds: [0, 1],
        optionVotedAt: { 0: 1, 1: 4 },
      },
      tg_2: {
        playerId: 'tg_2',
        telegramUserId: 2,
        name: 'Bob',
        username: 'bob',
        optionIds: [0],
        optionVotedAt: { 0: 2 },
      },
      tg_3: {
        playerId: 'tg_3',
        telegramUserId: 3,
        name: 'Charlie',
        optionIds: [0, 1],
        optionVotedAt: { 0: 3, 1: 5 },
      },
      tg_4: {
        playerId: 'tg_4',
        telegramUserId: 4,
        name: 'Dana',
        username: 'dana',
        optionIds: [1],
        optionVotedAt: { 1: 6 },
      },
      tg_5: {
        playerId: 'tg_5',
        telegramUserId: 5,
        name: 'Eve Fallback',
        optionIds: [2],
        optionVotedAt: { 2: 7 },
      },
    },
    sessionPlayerOrder: {
      0: ['tg_1', 'tg_2', 'tg_3'],
      1: ['tg_1', 'tg_3', 'tg_4'],
      2: ['tg_5'],
    },
  };
}

describe('rosterCalculator domain', () => {
  it('calculates $0.50-ceiling per-Session shares, multi-Session sums, and totalToCollect while excluding Fallback Options', () => {
    const poll = buildBaseStoppedPoll();
    // Session 0: $100 / 3 = $33.333... -> $33.50 (Alice, Bob, Charlie)
    // Session 1: $110 / 3 = $36.666... -> $37.00 (Alice, Charlie, Dana)
    // Fallback Option 2 (Eve Fallback): MUST be excluded
    const calc = calculatePollRoster(poll);

    expect(calc.sessions).toHaveLength(2);
    expect(calc.includedSessions).toHaveLength(2);
    expect(calc.fallbackOptions).toHaveLength(1);
    expect(calc.fallbackOptions[0].isIncluded).toBe(false);

    expect(calc.includedSessions[0].sharePerPlayer).toBe(33.5);
    expect(calc.includedSessions[1].sharePerPlayer).toBe(37);
    expect(calc.hasMissingPriceWarning).toBe(false);
    expect(calc.canPublish).toBe(true);
    expect(calc.sessionsBelowMinPlayers).toEqual([]);

    // Alphabetical Player totals:
    // Alice: 33.50 + 37.00 = 70.50
    // Bob: 33.50
    // Charlie: 33.50 + 37.00 = 70.50
    // Dana: 37.00
    // Eve Fallback: excluded!
    expect(calc.playerPayments).toEqual([
      {
        playerId: 'tg_1',
        telegramUserId: 1,
        name: 'Alice',
        username: 'alice',
        sessionIndices: [0, 1],
        total: 70.5,
      },
      {
        playerId: 'tg_2',
        telegramUserId: 2,
        name: 'Bob',
        username: 'bob',
        sessionIndices: [0],
        total: 33.5,
      },
      {
        playerId: 'tg_3',
        telegramUserId: 3,
        name: 'Charlie',
        username: undefined,
        sessionIndices: [0, 1],
        total: 70.5,
      },
      {
        playerId: 'tg_4',
        telegramUserId: 4,
        name: 'Dana',
        username: 'dana',
        sessionIndices: [1],
        total: 37,
      },
    ]);
    expect(calc.totalToCollect).toBe(211.5);
  });

  it('excludes unselected Players from Session share denominator and summed totals', () => {
    let poll = buildBaseStoppedPoll();
    // Unselect Bob from Session 0 -> Session 0 now has 2 selected players ($100 / 2 = $50.00)
    // and Session 0 drops below MIN_SELECTED_PLAYERS_PER_SESSION (3)
    poll = togglePlayerSelectedInSession(poll, 0, 'tg_2');

    const calc = calculatePollRoster(poll);
    const session0 = calc.sessions[0];

    expect(session0.players.map((p) => ({ id: p.playerId, selected: p.selected }))).toEqual([
      { id: 'tg_1', selected: true },
      { id: 'tg_2', selected: false },
      { id: 'tg_3', selected: true },
    ]);
    expect(session0.selectedCount).toBe(2);
    expect(session0.sharePerPlayer).toBe(50);
    expect(session0.isBelowMinPlayers).toBe(true);
    expect(MIN_SELECTED_PLAYERS_PER_SESSION).toBe(3);
    expect(calc.canPublish).toBe(false);
    expect(calc.sessionsBelowMinPlayers.map((s) => s.optionIndex)).toEqual([0]);

    // Bob is excluded from playerPayments entirely because he plays in 0 included Sessions
    expect(calc.playerPayments.map((p) => p.name)).toEqual(['Alice', 'Charlie', 'Dana']);
    expect(calc.playerPayments.find((p) => p.name === 'Alice')?.total).toBe(87); // 50 + 37

    // Re-selecting Bob restores him
    const reselected = togglePlayerSelectedInSession(poll, 0, 'tg_2');
    const calcAfter = calculatePollRoster(reselected);
    expect(calcAfter.sessions[0].selectedCount).toBe(3);
    expect(calcAfter.canPublish).toBe(true);
  });

  it('excludes toggled-off Sessions from cost splits and publish blockers, and ignores toggles on Fallback Options', () => {
    let poll = buildBaseStoppedPoll();
    poll = toggleSessionIncluded(poll, 1); // Exclude Session 1
    poll = toggleSessionIncluded(poll, 2); // No-op on Fallback Option 2

    const calc = calculatePollRoster(poll);
    expect(calc.includedSessions.map((s) => s.optionIndex)).toEqual([0]);
    expect(calc.sessions[1].isIncluded).toBe(false);
    expect(calc.sessions[1].sharePerPlayer).toBe(0);
    expect(calc.fallbackOptions[0].isIncluded).toBe(false);

    // Dana only voted for excluded Session 1 -> not in playerPayments
    expect(calc.playerPayments.map((p) => ({ name: p.name, total: p.total }))).toEqual([
      { name: 'Alice', total: 33.5 },
      { name: 'Bob', total: 33.5 },
      { name: 'Charlie', total: 33.5 },
    ]);
    expect(calc.totalToCollect).toBe(100.5);
  });

  it('handles missing or $0 Court Price on an included Session by contributing $0 and setting hasMissingPriceWarning', () => {
    let poll = buildBaseStoppedPoll();
    poll = updateSessionCourtPrice(poll, 0, undefined);
    poll = updateSessionCourtPrice(poll, 1, 0);

    const calc = calculatePollRoster(poll);
    expect(calc.hasMissingPriceWarning).toBe(true);
    expect(calc.includedSessions[0].hasMissingPrice).toBe(true);
    expect(calc.includedSessions[0].sharePerPlayer).toBe(0);
    expect(calc.includedSessions[1].hasMissingPrice).toBe(true);
    expect(calc.includedSessions[1].sharePerPlayer).toBe(0);
    expect(calc.canPublish).toBe(true); // Missing/$0 price does not block publish!
    expect(calc.playerPayments.map((p) => ({ name: p.name, total: p.total }))).toEqual([
      { name: 'Alice', total: 0 },
      { name: 'Bob', total: 0 },
      { name: 'Charlie', total: 0 },
      { name: 'Dana', total: 0 },
    ]);
    expect(calc.totalToCollect).toBe(0);
  });

  it('reorders Players within a Session Roster cleanly and clamps at boundaries', () => {
    let poll = buildBaseStoppedPoll();
    // Initial Session 0 order: tg_1 (Alice), tg_2 (Bob), tg_3 (Charlie)
    poll = reorderPlayerInSession(poll, 0, 'tg_3', 'up');
    expect(calculatePollRoster(poll).sessions[0].players.map((p) => p.playerId)).toEqual([
      'tg_1',
      'tg_3',
      'tg_2',
    ]);

    poll = reorderPlayerInSession(poll, 0, 'tg_1', 'up'); // boundary clamp
    expect(calculatePollRoster(poll).sessions[0].players.map((p) => p.playerId)).toEqual([
      'tg_1',
      'tg_3',
      'tg_2',
    ]);

    poll = reorderPlayerInSession(poll, 0, 'tg_1', 'down');
    expect(calculatePollRoster(poll).sessions[0].players.map((p) => p.playerId)).toEqual([
      'tg_3',
      'tg_1',
      'tg_2',
    ]);
  });

  it('adds Players from other Sessions or Central Player Directory and re-selects if previously unselected', () => {
    let poll = buildBaseStoppedPoll();

    // Other-session voters for Session 0 should include Dana (voted Session 1) and exclude Eve Fallback (Fallback-only voter)
    const otherVoters = getOtherSessionVotersForOption(poll, 0);
    expect(otherVoters.map((p) => p.playerId)).toEqual(['tg_4']);

    // Add Dana to Session 0
    poll = addPlayerToSessionRoster(
      poll,
      0,
      { id: 'tg_4', telegramUserId: 4, name: 'Dana', username: 'dana' },
      99,
    );
    // Add manual Player Sam to Session 0
    poll = addPlayerToSessionRoster(
      poll,
      0,
      { id: 'manual_sam', name: 'Sam Walkin', username: 'samw' },
      100,
    );

    const calc = calculatePollRoster(poll);
    // Session 0 now has 5 players: $100 / 5 = $20.00
    expect(calc.sessions[0].selectedPlayers.map((p) => p.playerId)).toEqual([
      'tg_1',
      'tg_2',
      'tg_3',
      'tg_4',
      'manual_sam',
    ]);
    expect(calc.sessions[0].sharePerPlayer).toBe(20);

    // Unselect Sam, then re-add Sam -> should become selected again without duplicating
    poll = togglePlayerSelectedInSession(poll, 0, 'manual_sam');
    poll = addPlayerToSessionRoster(poll, 0, {
      id: 'manual_sam',
      name: 'Sam Walkin',
      username: 'samw',
    });
    const calcAfter = calculatePollRoster(poll);
    expect(calcAfter.sessions[0].selectedPlayers.map((p) => p.playerId)).toEqual([
      'tg_1',
      'tg_2',
      'tg_3',
      'tg_4',
      'manual_sam',
    ]);
  });

  it('handles exact $0.50 rounding edge cases ($220/12 -> $18.50, $220/11 -> $20.00)', () => {
    const players: NonNullable<V2Poll['rosterPlayers']> = {};
    const order: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const id = `tg_${i}`;
      order.push(id);
      players[id] = {
        playerId: id,
        telegramUserId: i,
        name: `Player ${String(i).padStart(2, '0')}`,
        optionIds: [0],
        optionVotedAt: { 0: i },
      };
    }

    const poll12: V2Poll = {
      id: 'poll-12',
      messageId: 1,
      chatId: '-1',
      question: '12 players',
      options: [{ text: 'Tue | VB1', courtPrice: 220, isFallback: false }],
      createdAt: 1,
      stage: 'stopped',
      archived: false,
      rosterPlayers: players,
      sessionPlayerOrder: { 0: order },
    };

    expect(calculatePollRoster(poll12).includedSessions[0].sharePerPlayer).toBe(18.5);
    expect(calculatePollRoster(poll12).totalToCollect).toBe(222);

    const poll11 = togglePlayerSelectedInSession(poll12, 0, 'tg_12');
    expect(calculatePollRoster(poll11).includedSessions[0].sharePerPlayer).toBe(20);
    expect(calculatePollRoster(poll11).totalToCollect).toBe(220);
  });
});
