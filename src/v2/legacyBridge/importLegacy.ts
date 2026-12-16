import type { StoreAuthAdapter } from '../adapters/types';
import { FALLBACK_OPTION_TEXT } from '../constants';
import { replayPollRawUpdates, telegramPlayerId } from '../domain/fcfsReplay';
import { stripLeadingAt } from '../domain/formatters';
import type {
  LegacyPoll,
  LegacyPollOption,
  PollOption,
  RosterPlayerEntry,
  TelegramUpdate,
  V2Poll,
} from '../types';

export const LEGACY_SYNTHETIC_MANUAL_ID_THRESHOLD = 1_000_000_000_000;

interface LegacyPollWithOptionalLifecycleFlags extends LegacyPoll {
  archived?: boolean;
  deletedAt?: number;
}

export interface NormalizeLegacyPollOptions {
  now?: number;
  rawUpdates?: readonly TelegramUpdate[];
}

export function isLegacySyntheticManualId(userId: number): boolean {
  return !Number.isFinite(userId) || userId <= 0 || userId >= LEGACY_SYNTHETIC_MANUAL_ID_THRESHOLD;
}

export function isLegacyFallbackOption(text: string): boolean {
  return text.trim() === FALLBACK_OPTION_TEXT;
}

function isLegacyPollUnpublishedActive(poll: LegacyPoll): boolean {
  if (!poll || typeof poll.id !== 'string' || !poll.id.trim() || !Array.isArray(poll.options)) {
    return false;
  }

  const flagged = poll as LegacyPollWithOptionalLifecycleFlags;
  if (flagged.archived === true || typeof flagged.deletedAt === 'number') {
    return false;
  }

  const hasSentSummaries = Array.isArray(poll.sentSummaries) && poll.sentSummaries.length > 0;
  const hasSentLineups = Array.isArray(poll.sentLineups) && poll.sentLineups.length > 0;
  return !hasSentSummaries && !hasSentLineups;
}

/**
 * Filters legacy `polls` to only `Live` or `Stopped` (unpublished) polls whose IDs
 * are not already present in `v2Polls`. Already-`Finalized` legacy polls are excluded.
 */
export function filterImportableLegacyPolls(
  legacyPolls: readonly LegacyPoll[],
  existingV2Polls: readonly Pick<V2Poll, 'id'>[],
): LegacyPoll[] {
  const existingIds = new Set(existingV2Polls.map((poll) => poll.id));
  return legacyPolls.filter(
    (legacyPoll) => !existingIds.has(legacyPoll.id) && isLegacyPollUnpublishedActive(legacyPoll),
  );
}

export interface LegacyPollPreviewOption {
  text: string;
  courtPrice?: number;
  isFallback: boolean;
}

/**
 * Maps a legacy poll's options into clean v2 preview DTOs so legacy fields (`price2h`)
 * never leak outside `src/v2/legacyBridge/`.
 */
export function getLegacyPollPreview(legacyPoll: LegacyPoll): LegacyPollPreviewOption[] {
  return legacyPoll.options.map(normalizeLegacyOption);
}

function normalizeLegacyOption(option: LegacyPollOption): PollOption {
  const isFallback = isLegacyFallbackOption(option.text);
  if (isFallback) {
    return {
      text: option.text,
      isFallback: true,
    };
  }

  const courtPrice =
    typeof option.price2h === 'number' && Number.isFinite(option.price2h)
      ? option.price2h
      : undefined;

  return {
    text: option.text,
    ...(courtPrice !== undefined ? { courtPrice } : {}),
    isFallback: false,
  };
}

function createDeterministicManualPlayerId(
  pollId: string,
  legacyUserId: number,
  usedIds: Set<string>,
): string {
  const input = `${pollId}:${legacyUserId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }

  const base = `manual_${(hash >>> 0).toString(36)}`;
  let candidate = base;
  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function normalizeStoppedRoster(
  legacyPoll: LegacyPoll,
  normalizedOptions: readonly PollOption[],
): {
  rosterPlayers: Record<string, RosterPlayerEntry>;
  sessionPlayerOrder: Record<number, string[]>;
} {
  const rosterPlayers: Record<string, RosterPlayerEntry> = {};
  const legacyUserIdToPlayerId = new Map<number, string>();
  const usedManualIds = new Set<string>();

  const rawEntries = Object.entries(legacyPoll.voterAnswers ?? {});
  // Sort deterministically by numeric legacy key so hash collision suffixes are stable.
  rawEntries.sort(([keyA], [keyB]) => Number(keyA) - Number(keyB));

  for (const [rawKey, answer] of rawEntries) {
    if (!answer) continue;

    const legacyUserId =
      typeof answer.userId === 'number' && Number.isFinite(answer.userId)
        ? answer.userId
        : Number(rawKey);

    const validOptionIds: number[] = [];
    const seenOptions = new Set<number>();
    for (const rawIdx of answer.optionIds ?? []) {
      if (
        Number.isInteger(rawIdx) &&
        rawIdx >= 0 &&
        rawIdx < normalizedOptions.length &&
        !seenOptions.has(rawIdx)
      ) {
        seenOptions.add(rawIdx);
        validOptionIds.push(rawIdx);
      }
    }

    if (validOptionIds.length === 0) {
      continue;
    }

    const votedAt =
      typeof answer.votedAt === 'number' && Number.isFinite(answer.votedAt) ? answer.votedAt : 0;
    const optionVotedAt: Record<number, number> = {};
    for (const optionIndex of validOptionIds) {
      optionVotedAt[optionIndex] = votedAt;
    }

    const username = stripLeadingAt(answer.username);
    const trimmedName = typeof answer.name === 'string' ? answer.name.trim() : '';
    const name = trimmedName || username || 'Unknown Player';

    const syntheticManual = isLegacySyntheticManualId(legacyUserId);
    const playerId = syntheticManual
      ? createDeterministicManualPlayerId(legacyPoll.id, legacyUserId, usedManualIds)
      : telegramPlayerId(legacyUserId);

    legacyUserIdToPlayerId.set(legacyUserId, playerId);

    const entry: RosterPlayerEntry = syntheticManual
      ? {
          playerId,
          isManual: true,
          name,
          ...(username ? { username } : {}),
          optionIds: validOptionIds,
          optionVotedAt,
        }
      : {
          playerId,
          telegramUserId: legacyUserId,
          name,
          ...(username ? { username } : {}),
          optionIds: validOptionIds,
          optionVotedAt,
        };

    rosterPlayers[playerId] = entry;
  }

  const sessionPlayerOrder: Record<number, string[]> = {};
  for (let optionIndex = 0; optionIndex < normalizedOptions.length; optionIndex += 1) {
    const eligibleEntries = Object.values(rosterPlayers).filter((entry) =>
      entry.optionIds.includes(optionIndex),
    );
    const eligibleById = new Map(eligibleEntries.map((entry) => [entry.playerId, entry]));

    const orderedPlayerIds: string[] = [];
    const added = new Set<string>();

    const legacyOrder = legacyPoll.optionVoterOrder?.[optionIndex];
    if (Array.isArray(legacyOrder)) {
      for (const legacyUserId of legacyOrder) {
        const mappedPlayerId = legacyUserIdToPlayerId.get(legacyUserId);
        if (mappedPlayerId && eligibleById.has(mappedPlayerId) && !added.has(mappedPlayerId)) {
          added.add(mappedPlayerId);
          orderedPlayerIds.push(mappedPlayerId);
        }
      }
    }

    const remaining = eligibleEntries
      .filter((entry) => !added.has(entry.playerId))
      .sort((a, b) => {
        const votedA = a.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
        const votedB = b.optionVotedAt[optionIndex] ?? Number.MAX_SAFE_INTEGER;
        if (votedA !== votedB) return votedA - votedB;
        return a.playerId.localeCompare(b.playerId);
      });

    for (const entry of remaining) {
      orderedPlayerIds.push(entry.playerId);
    }

    sessionPlayerOrder[optionIndex] = orderedPlayerIds;
  }

  return { rosterPlayers, sessionPlayerOrder };
}

/**
 * Pure Legacy -> V2 poll normalization:
 * - Maps `price2h` -> `courtPrice`
 * - Marks `"Can't make it ❌"` as `isFallback: true` (omitting `courtPrice`)
 * - Preserves `Live` stage (leaving `rosterPlayers` empty so shared `rawUpdates` replay live)
 * - Normalizes `Stopped` snapshots: real Telegram IDs -> `tg_<id>`, synthetic timestamp manual
 *   IDs (`>= 1e12`) -> clean manual `RosterPlayerEntry` (`isManual: true`, no fake `telegramUserId`).
 */
export function normalizeLegacyPollForV2(
  legacyPoll: LegacyPoll,
  targetChatId: string,
  options?: NormalizeLegacyPollOptions,
): V2Poll {
  const trimmedChatId = targetChatId.trim();
  if (!trimmedChatId) {
    throw new Error('Target Telegram Chat ID is required to import a poll.');
  }

  const normalizedOptions = legacyPoll.options.map(normalizeLegacyOption);

  if (!legacyPoll.isStopped) {
    return {
      id: legacyPoll.id,
      messageId: legacyPoll.messageId,
      chatId: trimmedChatId,
      question: legacyPoll.question,
      options: normalizedOptions,
      createdAt: legacyPoll.createdAt,
      stage: 'live',
      archived: false,
    };
  }

  const { rosterPlayers, sessionPlayerOrder } = normalizeStoppedRoster(
    legacyPoll,
    normalizedOptions,
  );

  let finalRosterPlayers = rosterPlayers;
  let finalSessionPlayerOrder = sessionPlayerOrder;

  // If a stopped legacy poll had an empty voterAnswers snapshot but rawUpdates exist, recover them.
  if (
    Object.keys(finalRosterPlayers).length === 0 &&
    options?.rawUpdates &&
    options.rawUpdates.length > 0
  ) {
    const replayed = replayPollRawUpdates(
      { id: legacyPoll.id, options: normalizedOptions },
      options.rawUpdates,
    );
    finalRosterPlayers = replayed.rosterPlayers;
    finalSessionPlayerOrder = replayed.sessionPlayerOrder;
  }

  return {
    id: legacyPoll.id,
    messageId: legacyPoll.messageId,
    chatId: trimmedChatId,
    question: legacyPoll.question,
    options: normalizedOptions,
    createdAt: legacyPoll.createdAt,
    stage: 'stopped',
    stoppedAt: options?.now ?? Date.now(),
    archived: false,
    rosterPlayers: finalRosterPlayers,
    sessionPlayerOrder: finalSessionPlayerOrder,
  };
}

/**
 * Persists a normalized legacy poll into `v2Polls`.
 * For `Live` polls, `V2App` immediately subscribes to shared `rawUpdates` for full vote replay.
 */
export async function importLegacyPoll(
  store: StoreAuthAdapter,
  legacyPoll: LegacyPoll,
  targetChatId: string,
  options?: { now?: () => number },
): Promise<V2Poll> {
  const hasLegacyVoters = Object.keys(legacyPoll.voterAnswers ?? {}).length > 0;
  const fallbackRawUpdates =
    legacyPoll.isStopped && !hasLegacyVoters
      ? await store.getRawUpdatesForPoll(legacyPoll.id)
      : undefined;

  const v2Poll = normalizeLegacyPollForV2(legacyPoll, targetChatId, {
    now: options?.now ? options.now() : Date.now(),
    rawUpdates: fallbackRawUpdates,
  });

  await store.saveV2Poll(v2Poll);
  return v2Poll;
}
