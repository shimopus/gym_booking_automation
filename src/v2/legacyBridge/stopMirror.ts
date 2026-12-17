import type { StoreAuthAdapter } from '../adapters/types';
import type {
  LegacyPoll,
  LegacyPollOption,
  LegacyVoterAnswer,
  RosterPlayerEntry,
  V2Poll,
} from '../types';

const SYNTHETIC_MANUAL_ID_BASE = 1_000_000_000_000;

function deterministicSyntheticUserId(playerId: string): number {
  let hash = 0;
  for (let i = 0; i < playerId.length; i += 1) {
    hash = (hash * 31 + playerId.charCodeAt(i)) % 999_999_999;
  }
  return SYNTHETIC_MANUAL_ID_BASE + Math.abs(hash);
}

function resolveLegacyUserId(entry: RosterPlayerEntry): number {
  return entry.telegramUserId ?? deterministicSyntheticUserId(entry.playerId);
}

function earliestVotedAt(entry: RosterPlayerEntry): number {
  const timestamps = entry.optionIds
    .map((optIdx) => entry.optionVotedAt[optIdx])
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (timestamps.length === 0) {
    return 0;
  }
  return Math.min(...timestamps);
}

/**
 * Builds the Legacy `polls/{pollId}` snapshot payload when a v2 poll transitions to `stopped`.
 * Preserves per-option continuous FCFS ordering via `optionVoterOrder` and maps `courtPrice` -> `price2h`.
 */
export function buildLegacyStoppedPoll(poll: V2Poll): LegacyPoll {
  const options: LegacyPollOption[] = poll.options.map((option) => ({
    text: option.text,
    ...(option.courtPrice !== undefined ? { price2h: option.courtPrice } : {}),
  }));

  const rosterPlayers = poll.rosterPlayers ?? {};
  const playerIdToLegacyUserId = new Map<string, number>();
  const voterAnswers: Record<number, LegacyVoterAnswer> = {};

  for (const entry of Object.values(rosterPlayers)) {
    if (entry.optionIds.length === 0) continue;
    const legacyUserId = resolveLegacyUserId(entry);
    playerIdToLegacyUserId.set(entry.playerId, legacyUserId);
    voterAnswers[legacyUserId] = {
      userId: legacyUserId,
      name: entry.name,
      username: entry.username ?? null,
      optionIds: [...entry.optionIds],
      votedAt: earliestVotedAt(entry),
    };
  }

  let optionVoterOrder: Record<number, number[]> | undefined;
  if (poll.sessionPlayerOrder) {
    const mappedOrder: Record<number, number[]> = {};
    for (const [rawIdx, playerIds] of Object.entries(poll.sessionPlayerOrder)) {
      const optionIndex = Number(rawIdx);
      const userIds = playerIds
        .map((playerId) => playerIdToLegacyUserId.get(playerId))
        .filter((id): id is number => id !== undefined);
      if (userIds.length > 0) {
        mappedOrder[optionIndex] = userIds;
      }
    }
    if (Object.keys(mappedOrder).length > 0) {
      optionVoterOrder = mappedOrder;
    }
  }

  return {
    id: poll.id,
    messageId: poll.messageId,
    ...(poll.chatId ? { chatId: poll.chatId } : {}),
    question: poll.question,
    options,
    createdAt: poll.createdAt,
    isStopped: true,
    voterAnswers,
    ...(optionVoterOrder ? { optionVoterOrder } : {}),
  };
}

/**
 * Automatic New -> Legacy fallback mirror on Stop Poll / external `poll.is_closed`.
 */
export async function mirrorStoppedPollToLegacy(
  store: StoreAuthAdapter,
  stoppedPoll: V2Poll,
): Promise<void> {
  const legacyPoll = buildLegacyStoppedPoll(stoppedPoll);
  await store.saveLegacyPoll(legacyPoll);
}
