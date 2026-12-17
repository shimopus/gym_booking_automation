import type {
  Player,
  PollOption,
  RosterPlayerEntry,
  TelegramUpdate,
  V2Poll,
} from '../types';
import { buildTelegramDisplayName, stripLeadingAt } from './formatters';

export interface ReplayPollOptions {
  directoryPlayers?: readonly Player[];
}

export interface ProjectedOptionVoter {
  playerId: string;
  telegramUserId?: number;
  name: string;
  username?: string;
  votedAt: number;
}

export interface ProjectedOption {
  optionIndex: number;
  text: string;
  courtPrice?: number;
  isFallback: boolean;
  voters: ProjectedOptionVoter[];
  voterCount: number;
  /** Per-Player $0.50-rounded estimated share for this Session; null for Fallback Option or missing/$0 Court Price or 0 voters. */
  estimatedSharePerPlayer: number | null;
  hasMissingPrice: boolean;
}

export interface LivePlayerCostEstimate {
  playerId: string;
  telegramUserId?: number;
  name: string;
  username?: string;
  sessionIndices: number[];
  estimatedTotal: number;
}

export interface PollVoteProjection {
  pollId: string;
  options: ProjectedOption[];
  rosterPlayers: Record<string, RosterPlayerEntry>;
  sessionPlayerOrder: Record<number, string[]>;
  totalUniqueVoters: number;
  playerCostEstimates: LivePlayerCostEstimate[];
  totalEstimatedCollect: number;
  hasAnyMissingPrice: boolean;
  isClosedExternally: boolean;
}

export function telegramPlayerId(telegramUserId: number): string {
  return `tg_${telegramUserId}`;
}

export function roundUpToHalfDollar(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }
  return Math.ceil(amount / 0.5 - 1e-9) * 0.5;
}

export function calculateSessionShare(
  courtPrice: number | undefined,
  selectedCount: number,
): number {
  if (
    courtPrice === undefined ||
    !Number.isFinite(courtPrice) ||
    courtPrice <= 0 ||
    selectedCount <= 0
  ) {
    return 0;
  }
  return roundUpToHalfDollar(courtPrice / selectedCount);
}

/**
 * Orders eligible Players for a Poll Option by explicit `sessionPlayerOrder` first,
 * falling back to continuous FCFS `optionVotedAt[optionIndex]` then `playerId`.
 */
export function orderRosterEntriesForOption(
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

function buildProjectionFromRoster(
  pollId: string,
  pollOptions: readonly PollOption[],
  rosterPlayers: Record<string, RosterPlayerEntry>,
  explicitSessionOrder: Record<number, string[]> | undefined,
  isClosedExternally: boolean,
): PollVoteProjection {
  const sessionPlayerOrder: Record<number, string[]> = {};
  const projectedOptions: ProjectedOption[] = [];

  for (let optionIndex = 0; optionIndex < pollOptions.length; optionIndex += 1) {
    const option = pollOptions[optionIndex];
    const orderedEntries = orderRosterEntriesForOption(
      rosterPlayers,
      explicitSessionOrder?.[optionIndex],
      optionIndex,
    );

    sessionPlayerOrder[optionIndex] = orderedEntries.map((entry) => entry.playerId);

    const voters: ProjectedOptionVoter[] = orderedEntries.map((entry) => ({
      playerId: entry.playerId,
      telegramUserId: entry.telegramUserId,
      name: entry.name,
      username: entry.username,
      votedAt: entry.optionVotedAt[optionIndex] ?? 0,
    }));

    const voterCount = voters.length;
    const hasPrice =
      !option.isFallback &&
      option.courtPrice !== undefined &&
      Number.isFinite(option.courtPrice) &&
      option.courtPrice > 0;

    const estimatedSharePerPlayer =
      !option.isFallback && hasPrice && voterCount > 0
        ? calculateSessionShare(option.courtPrice, voterCount)
        : null;

    const hasMissingPrice = !option.isFallback && voterCount > 0 && !hasPrice;

    projectedOptions.push({
      optionIndex,
      text: option.text,
      courtPrice: option.courtPrice,
      isFallback: option.isFallback,
      voters,
      voterCount,
      estimatedSharePerPlayer,
      hasMissingPrice,
    });
  }

  // Per-Player live cost estimates strictly exclude Fallback Options.
  const costMap = new Map<string, LivePlayerCostEstimate>();
  for (const option of projectedOptions) {
    if (option.isFallback) continue;
    const share = option.estimatedSharePerPlayer ?? 0;

    for (const voter of option.voters) {
      const existing = costMap.get(voter.playerId);
      if (existing) {
        existing.sessionIndices.push(option.optionIndex);
        existing.estimatedTotal = Number((existing.estimatedTotal + share).toFixed(2));
      } else {
        costMap.set(voter.playerId, {
          playerId: voter.playerId,
          telegramUserId: voter.telegramUserId,
          name: voter.name,
          username: voter.username,
          sessionIndices: [option.optionIndex],
          estimatedTotal: share,
        });
      }
    }
  }

  const playerCostEstimates = Array.from(costMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const totalEstimatedCollect = Number(
    playerCostEstimates.reduce((sum, item) => sum + item.estimatedTotal, 0).toFixed(2),
  );
  const hasAnyMissingPrice = projectedOptions.some((opt) => opt.hasMissingPrice);
  const totalUniqueVoters = Object.values(rosterPlayers).filter(
    (entry) => entry.optionIds.length > 0,
  ).length;

  return {
    pollId,
    options: projectedOptions,
    rosterPlayers,
    sessionPlayerOrder,
    totalUniqueVoters,
    playerCostEstimates,
    totalEstimatedCollect,
    hasAnyMissingPrice,
    isClosedExternally,
  };
}

/**
 * Replays append-only `rawUpdates` ascending by `update_id` for a single poll
 * using strict continuous per-Session FCFS ordering.
 */
export function replayPollRawUpdates(
  poll: Pick<V2Poll, 'id' | 'options'>,
  rawUpdates: readonly TelegramUpdate[],
  options?: ReplayPollOptions,
): PollVoteProjection {
  const sorted = [...rawUpdates].sort((a, b) => a.update_id - b.update_id);

  let directoryById: Map<string, Player> | undefined;
  if (options?.directoryPlayers) {
    directoryById = new Map<string, Player>();
    for (const player of options.directoryPlayers) {
      directoryById.set(player.id, player);
      if (typeof player.telegramUserId === 'number' && Number.isFinite(player.telegramUserId)) {
        directoryById.set(telegramPlayerId(player.telegramUserId), player);
      }
    }
  }

  let isClosedExternally = false;
  const activeVoters = new Map<string, RosterPlayerEntry>();

  for (const update of sorted) {
    if (update.poll && update.poll.id === poll.id) {
      if (update.poll.is_closed) {
        isClosedExternally = true;
      }
    }

    const answer = update.poll_answer;
    if (!answer || answer.poll_id !== poll.id) {
      continue;
    }

    let playerId: string;
    let telegramUserId: number | undefined;
    let username: string | undefined;
    let name: string;

    if (answer.user && typeof answer.user.id === 'number' && Number.isFinite(answer.user.id)) {
      playerId = telegramPlayerId(answer.user.id);
      telegramUserId = answer.user.id;
      const directoryPlayer = directoryById?.get(playerId);
      if (directoryPlayer) {
        username = stripLeadingAt(directoryPlayer.username);
        const telegramName = buildTelegramDisplayName(
          answer.user.first_name,
          answer.user.last_name,
          stripLeadingAt(answer.user.username),
          answer.user.id,
        );
        name =
          directoryPlayer.customName === true && directoryPlayer.name.trim()
            ? directoryPlayer.name.trim()
            : telegramName;
      } else {
        username = stripLeadingAt(answer.user.username);
        name = buildTelegramDisplayName(
          answer.user.first_name,
          answer.user.last_name,
          username,
          answer.user.id,
        );
      }
    } else if (
      answer.voter_chat &&
      typeof answer.voter_chat.id === 'number' &&
      Number.isFinite(answer.voter_chat.id)
    ) {
      playerId = `chat_${answer.voter_chat.id}`;
      telegramUserId = undefined;
      username = stripLeadingAt(answer.voter_chat.username);
      name = answer.voter_chat.title?.trim() || username || `Channel ${answer.voter_chat.id}`;
    } else {
      continue;
    }

    const rawOptionIds = Array.isArray(answer.option_ids) ? answer.option_ids : [];
    const validOptionIds: number[] = [];
    const seen = new Set<number>();
    for (const rawIdx of rawOptionIds) {
      if (
        Number.isInteger(rawIdx) &&
        rawIdx >= 0 &&
        rawIdx < poll.options.length &&
        !seen.has(rawIdx)
      ) {
        seen.add(rawIdx);
        validOptionIds.push(rawIdx);
      }
    }

    if (validOptionIds.length === 0) {
      activeVoters.delete(playerId);
      continue;
    }

    const previous = activeVoters.get(playerId);
    const nextOptionVotedAt: Record<number, number> = {};
    for (const optionIndex of validOptionIds) {
      const priorTimestamp = previous?.optionVotedAt[optionIndex];
      nextOptionVotedAt[optionIndex] =
        priorTimestamp !== undefined ? priorTimestamp : update.update_id;
    }

    activeVoters.set(playerId, {
      playerId,
      ...(telegramUserId !== undefined ? { telegramUserId } : {}),
      name,
      ...(username ? { username } : {}),
      optionIds: validOptionIds,
      optionVotedAt: nextOptionVotedAt,
    });
  }

  const rosterPlayers: Record<string, RosterPlayerEntry> = {};
  for (const [playerId, entry] of activeVoters.entries()) {
    rosterPlayers[playerId] = entry;
  }

  return buildProjectionFromRoster(
    poll.id,
    poll.options,
    rosterPlayers,
    undefined,
    isClosedExternally,
  );
}

/**
 * Projects a Stopped or Finalized poll from its frozen `rosterPlayers` and `sessionPlayerOrder`.
 */
export function projectPollFromSnapshot(poll: V2Poll): PollVoteProjection {
  return buildProjectionFromRoster(
    poll.id,
    poll.options,
    poll.rosterPlayers ?? {},
    poll.sessionPlayerOrder,
    false,
  );
}

/**
 * Projects a poll regardless of Poll Stage:
 * - `live`: replays `rawUpdates` with strict continuous FCFS ordering
 * - `stopped` / `finalized`: uses frozen `rosterPlayers` snapshot
 */
export function projectPollVotes(
  poll: V2Poll,
  rawUpdates: readonly TelegramUpdate[] = [],
  options?: ReplayPollOptions,
): PollVoteProjection {
  if (poll.stage === 'live') {
    return replayPollRawUpdates(poll, rawUpdates, options);
  }
  return projectPollFromSnapshot(poll);
}

/**
 * Freezes a Live poll's replayed continuous FCFS voters onto the `V2Poll` document
 * and transitions Poll Stage to `stopped`.
 */
export function buildStoppedPollSnapshot(
  poll: V2Poll,
  rawUpdates: readonly TelegramUpdate[],
  stoppedAt: number = Date.now(),
  options?: ReplayPollOptions,
): V2Poll {
  if (poll.stage === 'finalized') {
    return poll;
  }

  const projection = replayPollRawUpdates(poll, rawUpdates, options);
  return {
    ...poll,
    stage: 'stopped',
    stoppedAt: poll.stoppedAt ?? stoppedAt,
    rosterPlayers: projection.rosterPlayers,
    sessionPlayerOrder: projection.sessionPlayerOrder,
  };
}
