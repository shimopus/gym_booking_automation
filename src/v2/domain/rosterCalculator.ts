import type { Player, RosterPlayerEntry, V2Poll } from '../types';
import { calculateSessionShare, roundUpToHalfDollar } from './fcfsReplay';

export { calculateSessionShare, roundUpToHalfDollar };

export const MIN_SELECTED_PLAYERS_PER_SESSION = 3;

export interface RosterSessionPlayer {
  playerId: string;
  telegramUserId?: number;
  isManual?: boolean;
  name: string;
  username?: string;
  selected: boolean;
  votedAt: number;
}

export interface CalculatedSessionRoster {
  optionIndex: number;
  text: string;
  courtPrice?: number;
  isFallback: boolean;
  /** True iff `!isFallback` and not in `poll.excludedSessionIndices`. */
  isIncluded: boolean;
  /** All Players in this Session's working Roster in display order (both selected and unselected). */
  players: RosterSessionPlayer[];
  /** Only the selected Players in display order (used for Lineup and cost split). */
  selectedPlayers: RosterSessionPlayer[];
  selectedCount: number;
  /** Per-Player $0.50-ceiling share if included & priced & selectedCount > 0; otherwise 0. */
  sharePerPlayer: number;
  /** True iff included and courtPrice is missing, NaN, or <= 0. */
  hasMissingPrice: boolean;
  /** True iff included and selectedCount < MIN_SELECTED_PLAYERS_PER_SESSION. */
  isBelowMinPlayers: boolean;
}

export interface CalculatedPlayerPayment {
  playerId: string;
  telegramUserId?: number;
  isManual?: boolean;
  name: string;
  username?: string;
  sessionIndices: number[];
  /** Rounded shares summed across all included Sessions where this Player is selected. */
  total: number;
}

export interface PollRosterCalculation {
  options: CalculatedSessionRoster[];
  sessions: CalculatedSessionRoster[];
  includedSessions: CalculatedSessionRoster[];
  fallbackOptions: CalculatedSessionRoster[];
  playerPayments: CalculatedPlayerPayment[];
  /** App-only total amount to collect across all playing Players. */
  totalToCollect: number;
  /** True iff any included Session has missing or $0 Court Price. */
  hasMissingPriceWarning: boolean;
  /** Included Sessions with fewer than MIN_SELECTED_PLAYERS_PER_SESSION selected Players. */
  sessionsBelowMinPlayers: CalculatedSessionRoster[];
  /** True iff at least one Session is included and every included Session has >= 3 selected Players. */
  canPublish: boolean;
}

function getOrderedEntriesForOption(
  rosterPlayers: Readonly<Record<string, RosterPlayerEntry>>,
  explicitOrder: readonly string[] | undefined,
  optionIndex: number,
): RosterPlayerEntry[] {
  const eligible = Object.values(rosterPlayers).filter((entry) =>
    entry.optionIds.includes(optionIndex),
  );

  if (explicitOrder && explicitOrder.length > 0) {
    const rankMap = new Map<string, number>();
    explicitOrder.forEach((playerId, index) => rankMap.set(playerId, index));

    return [...eligible].sort((a, b) => {
      const rankA = rankMap.get(a.playerId);
      const rankB = rankMap.get(b.playerId);
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;
      const votedA = a.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
      const votedB = b.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
      if (votedA !== votedB) return votedA - votedB;
      return a.playerId.localeCompare(b.playerId);
    });
  }

  return [...eligible].sort((a, b) => {
    const votedA = a.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
    const votedB = b.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
    if (votedA !== votedB) return votedA - votedB;
    return a.playerId.localeCompare(b.playerId);
  });
}

function isValidEditableSession(poll: V2Poll, optionIndex: number): boolean {
  const option = poll.options[optionIndex];
  return Boolean(option && !option.isFallback);
}

/**
 * Calculates working Rosters, included/excluded Sessions, `$0.50`-ceiling cost splits,
 * multi-Session Player totals, app-only `totalToCollect`, and publish guardrails for a poll.
 */
export function calculatePollRoster(poll: V2Poll): PollRosterCalculation {
  const rosterPlayers = poll.rosterPlayers ?? {};
  const excludedSet = new Set(poll.excludedSessionIndices ?? []);

  const options: CalculatedSessionRoster[] = [];

  for (let optionIndex = 0; optionIndex < poll.options.length; optionIndex += 1) {
    const option = poll.options[optionIndex];
    const isIncluded = !option.isFallback && !excludedSet.has(optionIndex);
    const unselectedSet = new Set(poll.unselectedSessionPlayers?.[optionIndex] ?? []);

    const orderedEntries = getOrderedEntriesForOption(
      rosterPlayers,
      poll.sessionPlayerOrder?.[optionIndex],
      optionIndex,
    );

    const players: RosterSessionPlayer[] = orderedEntries.map((entry) => ({
      playerId: entry.playerId,
      telegramUserId: entry.telegramUserId,
      ...(entry.isManual ? { isManual: true } : {}),
      name: entry.name,
      username: entry.username,
      selected: !unselectedSet.has(entry.playerId),
      votedAt: entry.optionVotedAt[optionIndex] ?? 0,
    }));

    const selectedPlayers = players.filter((p) => p.selected);
    const selectedCount = selectedPlayers.length;

    const hasPositivePrice =
      option.courtPrice !== undefined &&
      Number.isFinite(option.courtPrice) &&
      option.courtPrice > 0;

    const hasMissingPrice = isIncluded && !hasPositivePrice;
    const sharePerPlayer =
      isIncluded && hasPositivePrice && selectedCount > 0
        ? calculateSessionShare(option.courtPrice, selectedCount)
        : 0;

    const isBelowMinPlayers =
      isIncluded && selectedCount < MIN_SELECTED_PLAYERS_PER_SESSION;

    options.push({
      optionIndex,
      text: option.text,
      courtPrice: option.courtPrice,
      isFallback: option.isFallback,
      isIncluded,
      players,
      selectedPlayers,
      selectedCount,
      sharePerPlayer,
      hasMissingPrice,
      isBelowMinPlayers,
    });
  }

  const sessions = options.filter((opt) => !opt.isFallback);
  const includedSessions = sessions.filter((opt) => opt.isIncluded);
  const fallbackOptions = options.filter((opt) => opt.isFallback);

  const paymentMap = new Map<string, CalculatedPlayerPayment>();
  for (const session of includedSessions) {
    for (const player of session.selectedPlayers) {
      const existing = paymentMap.get(player.playerId);
      if (existing) {
        existing.sessionIndices.push(session.optionIndex);
        existing.total = Number((existing.total + session.sharePerPlayer).toFixed(2));
      } else {
        paymentMap.set(player.playerId, {
          playerId: player.playerId,
          telegramUserId: player.telegramUserId,
          ...(player.isManual ? { isManual: true } : {}),
          name: player.name,
          username: player.username,
          sessionIndices: [session.optionIndex],
          total: session.sharePerPlayer,
        });
      }
    }
  }

  const playerPayments = Array.from(paymentMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const totalToCollect = Number(
    playerPayments.reduce((sum, item) => sum + item.total, 0).toFixed(2),
  );
  const hasMissingPriceWarning = includedSessions.some((session) => session.hasMissingPrice);
  const sessionsBelowMinPlayers = includedSessions.filter(
    (session) => session.isBelowMinPlayers,
  );
  const canPublish =
    includedSessions.length > 0 && sessionsBelowMinPlayers.length === 0;

  return {
    options,
    sessions,
    includedSessions,
    fallbackOptions,
    playerPayments,
    totalToCollect,
    hasMissingPriceWarning,
    sessionsBelowMinPlayers,
    canPublish,
  };
}

/**
 * Toggles whether a Session is included or excluded from final Lineups and cost splits.
 * Fallback Options are never selectable.
 */
export function toggleSessionIncluded(poll: V2Poll, optionIndex: number): V2Poll {
  if (!isValidEditableSession(poll, optionIndex)) {
    return poll;
  }

  const excludedSet = new Set(poll.excludedSessionIndices ?? []);
  if (excludedSet.has(optionIndex)) {
    excludedSet.delete(optionIndex);
  } else {
    excludedSet.add(optionIndex);
  }

  const nextExcluded = Array.from(excludedSet).sort((a, b) => a - b);
  return {
    ...poll,
    excludedSessionIndices: nextExcluded,
  };
}

/**
 * Updates a Session's Court Price inline. Ignores Fallback Options.
 */
export function updateSessionCourtPrice(
  poll: V2Poll,
  optionIndex: number,
  courtPrice: number | undefined,
): V2Poll {
  if (!isValidEditableSession(poll, optionIndex)) {
    return poll;
  }

  const normalizedPrice =
    courtPrice !== undefined && Number.isFinite(courtPrice) && courtPrice >= 0
      ? Number(courtPrice.toFixed(2))
      : undefined;

  const nextOptions = poll.options.map((option, idx) => {
    if (idx !== optionIndex) return option;
    if (normalizedPrice === undefined) {
      const { courtPrice: _removed, ...rest } = option;
      return rest;
    }
    return { ...option, courtPrice: normalizedPrice };
  });

  return {
    ...poll,
    options: nextOptions,
  };
}

/**
 * Toggles a Player's selected/unselected state within a single Session Roster.
 */
export function togglePlayerSelectedInSession(
  poll: V2Poll,
  optionIndex: number,
  playerId: string,
): V2Poll {
  if (!isValidEditableSession(poll, optionIndex)) {
    return poll;
  }

  const currentUnselected = poll.unselectedSessionPlayers ?? {};
  const optionSet = new Set(currentUnselected[optionIndex] ?? []);

  if (optionSet.has(playerId)) {
    optionSet.delete(playerId);
  } else {
    optionSet.add(playerId);
  }

  return {
    ...poll,
    unselectedSessionPlayers: {
      ...currentUnselected,
      [optionIndex]: Array.from(optionSet),
    },
  };
}

/**
 * Reorders a Player within a Session Roster (`'up'`, `'down'`, or an explicit target index).
 */
export function reorderPlayerInSession(
  poll: V2Poll,
  optionIndex: number,
  playerId: string,
  directionOrIndex: 'up' | 'down' | number,
): V2Poll {
  if (!isValidEditableSession(poll, optionIndex)) {
    return poll;
  }

  const orderedEntries = getOrderedEntriesForOption(
    poll.rosterPlayers ?? {},
    poll.sessionPlayerOrder?.[optionIndex],
    optionIndex,
  );
  const currentOrder = orderedEntries.map((entry) => entry.playerId);
  const currentIdx = currentOrder.indexOf(playerId);
  if (currentIdx === -1) {
    return poll;
  }

  let targetIdx: number;
  if (directionOrIndex === 'up') {
    targetIdx = currentIdx - 1;
  } else if (directionOrIndex === 'down') {
    targetIdx = currentIdx + 1;
  } else {
    targetIdx = directionOrIndex;
  }

  const clampedTargetIdx = Math.max(0, Math.min(currentOrder.length - 1, targetIdx));
  if (clampedTargetIdx === currentIdx) {
    return poll;
  }

  const nextOrder = [...currentOrder];
  const [moved] = nextOrder.splice(currentIdx, 1);
  nextOrder.splice(clampedTargetIdx, 0, moved);

  return {
    ...poll,
    sessionPlayerOrder: {
      ...(poll.sessionPlayerOrder ?? {}),
      [optionIndex]: nextOrder,
    },
  };
}

/**
 * Adds a Player (from another Session, the Central Player Directory, or a newly created
 * manual Player) to a Session Roster. If the Player was already present but unselected,
 * re-selects them without creating duplicates.
 */
export function addPlayerToSessionRoster(
  poll: V2Poll,
  optionIndex: number,
  player: Pick<Player, 'id' | 'telegramUserId' | 'name' | 'username'>,
  votedAt: number = Date.now(),
): V2Poll {
  if (!isValidEditableSession(poll, optionIndex)) {
    return poll;
  }

  const currentRosterPlayers = poll.rosterPlayers ?? {};
  const existingEntry = currentRosterPlayers[player.id];

  const nextOptionIds = existingEntry
    ? existingEntry.optionIds.includes(optionIndex)
      ? existingEntry.optionIds
      : [...existingEntry.optionIds, optionIndex]
    : [optionIndex];

  const nextOptionVotedAt: Record<number, number> = {
    ...(existingEntry?.optionVotedAt ?? {}),
  };
  if (nextOptionVotedAt[optionIndex] === undefined) {
    nextOptionVotedAt[optionIndex] = votedAt;
  }

  const resolvedTelegramUserId =
    player.telegramUserId !== undefined
      ? player.telegramUserId
      : existingEntry?.telegramUserId;

  const nextEntry: RosterPlayerEntry = {
    playerId: player.id,
    ...(resolvedTelegramUserId !== undefined
      ? { telegramUserId: resolvedTelegramUserId }
      : { isManual: true }),
    name: player.name,
    ...(player.username !== undefined
      ? { username: player.username }
      : existingEntry?.username !== undefined
        ? { username: existingEntry.username }
        : {}),
    optionIds: nextOptionIds,
    optionVotedAt: nextOptionVotedAt,
  };

  const currentOrdered = getOrderedEntriesForOption(
    currentRosterPlayers,
    poll.sessionPlayerOrder?.[optionIndex],
    optionIndex,
  ).map((entry) => entry.playerId);

  const nextOrder = currentOrdered.includes(player.id)
    ? currentOrdered
    : [...currentOrdered, player.id];

  const currentUnselected = poll.unselectedSessionPlayers ?? {};
  const nextOptionUnselected = (currentUnselected[optionIndex] ?? []).filter(
    (id) => id !== player.id,
  );

  return {
    ...poll,
    rosterPlayers: {
      ...currentRosterPlayers,
      [player.id]: nextEntry,
    },
    sessionPlayerOrder: {
      ...(poll.sessionPlayerOrder ?? {}),
      [optionIndex]: nextOrder,
    },
    unselectedSessionPlayers: {
      ...currentUnselected,
      [optionIndex]: nextOptionUnselected,
    },
  };
}

/**
 * Returns Players from the current poll who voted for (or were added to) another Poll Option
 * and are not already on `optionIndex`'s Roster.
 */
export function getOtherSessionVotersForOption(
  poll: V2Poll,
  optionIndex: number,
): RosterPlayerEntry[] {
  const rosterPlayers = poll.rosterPlayers ?? {};
  return Object.values(rosterPlayers)
    .filter(
      (entry) =>
        entry.optionIds.length > 0 && !entry.optionIds.includes(optionIndex),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}
