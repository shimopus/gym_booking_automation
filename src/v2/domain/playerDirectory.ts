import type { StoreAuthAdapter } from '../adapters/types';
import type { Player, StoredRawUpdate, V2Poll } from '../types';
import { telegramPlayerId } from './fcfsReplay';
import {
  buildTelegramDisplayName,
  normalizeHandle,
  stripLeadingAt,
} from './formatters';
import {
  INVALID_TELEGRAM_USER_ID_MESSAGE,
  isRealTelegramUserId,
} from './telegramFormatter';

export { stripLeadingAt as cleanPlayerHandle };

export interface TelegramVoterCandidate {
  telegramUserId: number;
  name: string;
  username?: string;
}

export interface PlayerReconciliationPlan {
  upserts: Player[];
  deleteIds: string[];
}

export interface CreateManualPlayerInput {
  name: string;
  username?: string;
  telegramUserId?: number;
}

export interface CreateManualPlayerResult {
  player: Player;
  isNew: boolean;
}

let manualIdCounter = 0;

function generateManualSuffix(now: number): string {
  manualIdCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${now}_${manualIdCounter}_${rand}`;
}

export function manualPlayerId(suffix?: string, now: number = Date.now()): string {
  const cleanSuffix = suffix?.trim() || generateManualSuffix(now);
  return cleanSuffix.startsWith('manual_') ? cleanSuffix : `manual_${cleanSuffix}`;
}

/**
 * Computes the minimal set of upserts and manual-doc deletions needed to reconcile
 * observed Telegram voters into the Central Player Directory (`v2Players`):
 * - Keyed by `tg_<telegramUserId>`, keeping latest Telegram name and cleaned handle.
 * - Automatically merges earlier manual Players (`!telegramUserId`) whose normalized
 *   `@handle` matches (case-insensitive, stripping leading `@`).
 */
export function planTelegramVoterReconciliation(
  existingPlayers: readonly Player[],
  candidates: readonly TelegramVoterCandidate[],
  now: number = Date.now(),
): PlayerReconciliationPlan {
  if (candidates.length === 0) {
    return { upserts: [], deleteIds: [] };
  }

  // Deduplicate candidates by telegramUserId, keeping the latest observation in array order.
  const latestByTelegramId = new Map<number, TelegramVoterCandidate>();
  for (const candidate of candidates) {
    latestByTelegramId.set(candidate.telegramUserId, candidate);
  }

  const existingById = new Map<string, Player>();
  const manualByHandle = new Map<string, Player[]>();

  for (const player of existingPlayers) {
    existingById.set(player.id, player);
    if (player.telegramUserId === undefined && player.username) {
      const normalized = normalizeHandle(player.username);
      if (normalized) {
        const list = manualByHandle.get(normalized) ?? [];
        list.push(player);
        manualByHandle.set(normalized, list);
      }
    }
  }

  const upserts: Player[] = [];
  const deleteIds: string[] = [];

  for (const candidate of latestByTelegramId.values()) {
    const id = telegramPlayerId(candidate.telegramUserId);
    const cleanedUsername = stripLeadingAt(candidate.username);
    const normalizedHandle = cleanedUsername ? normalizeHandle(cleanedUsername) : '';
    const cleanedName =
      candidate.name.trim() || cleanedUsername || String(candidate.telegramUserId);

    const existing = existingById.get(id);
    const matchedManuals = normalizedHandle ? (manualByHandle.get(normalizedHandle) ?? []) : [];

    if (matchedManuals.length > 0) {
      for (const manual of matchedManuals) {
        deleteIds.push(manual.id);
      }
      manualByHandle.delete(normalizedHandle);
    }

    const existingUsername = stripLeadingAt(existing?.username);
    const needsUpsert =
      !existing ||
      existing.telegramUserId !== candidate.telegramUserId ||
      existing.name !== cleanedName ||
      existingUsername !== cleanedUsername ||
      matchedManuals.length > 0;

    if (!needsUpsert) {
      continue;
    }

    const createdAtCandidates = [
      existing?.createdAt,
      ...matchedManuals.map((m) => m.createdAt),
      now,
    ].filter((val): val is number => typeof val === 'number' && Number.isFinite(val));

    const earliestCreatedAt = Math.min(...createdAtCandidates);

    const nextPlayer: Player = {
      id,
      telegramUserId: candidate.telegramUserId,
      name: cleanedName,
      ...(cleanedUsername ? { username: cleanedUsername } : {}),
      createdAt: earliestCreatedAt,
      updatedAt: now,
    };

    upserts.push(nextPlayer);
  }

  return { upserts, deleteIds };
}

/**
 * Executes a Telegram voter reconciliation plan against `StoreAuthAdapter`:
 * saves all upserts first, then deletes any superseded manual Player documents.
 */
export async function reconcileTelegramVotersToStore(
  store: Pick<StoreAuthAdapter, 'saveV2Player' | 'deleteV2Player'>,
  existingPlayers: readonly Player[],
  candidates: readonly TelegramVoterCandidate[],
  now: number = Date.now(),
): Promise<PlayerReconciliationPlan> {
  const plan = planTelegramVoterReconciliation(existingPlayers, candidates, now);
  if (plan.upserts.length === 0 && plan.deleteIds.length === 0) {
    return plan;
  }

  for (const player of plan.upserts) {
    await store.saveV2Player(player);
  }
  for (const deleteId of plan.deleteIds) {
    await store.deleteV2Player(deleteId);
  }

  return plan;
}

/**
 * Builds a manual `Player` record (`tg_<telegramUserId>` when a real Telegram User ID is
 * provided, otherwise `manual_<id>`) or returns an existing Player when the same
 * `telegramUserId` or normalized `@handle` already exists in the Central Player Directory.
 */
export function createManualPlayerRecord(
  input: CreateManualPlayerInput,
  existingPlayers: readonly Player[],
  options?: { idSuffix?: string; now?: number },
): CreateManualPlayerResult {
  const cleanedName = input.name.trim();
  if (!cleanedName) {
    throw new Error('Player name is required.');
  }

  let validatedTelegramUserId: number | undefined;
  if (input.telegramUserId !== undefined) {
    if (!isRealTelegramUserId(input.telegramUserId)) {
      throw new Error(INVALID_TELEGRAM_USER_ID_MESSAGE);
    }
    validatedTelegramUserId = input.telegramUserId;
  }

  if (validatedTelegramUserId !== undefined) {
    const canonicalId = telegramPlayerId(validatedTelegramUserId);
    const existingByTelegramId = existingPlayers.find(
      (player) =>
        player.telegramUserId === validatedTelegramUserId || player.id === canonicalId,
    );
    if (existingByTelegramId) {
      return {
        player: existingByTelegramId,
        isNew: false,
      };
    }
  }

  const cleanedUsername = stripLeadingAt(input.username);
  const normalized = cleanedUsername ? normalizeHandle(cleanedUsername) : '';

  if (normalized && validatedTelegramUserId === undefined) {
    const matchingPlayers = existingPlayers.filter(
      (player) => player.username && normalizeHandle(player.username) === normalized,
    );
    if (matchingPlayers.length > 0) {
      const telegramBacked = matchingPlayers.find((p) => p.telegramUserId !== undefined);
      return {
        player: telegramBacked ?? matchingPlayers[0],
        isNew: false,
      };
    }
  }

  const now = options?.now ?? Date.now();
  const player: Player = {
    id:
      validatedTelegramUserId !== undefined
        ? telegramPlayerId(validatedTelegramUserId)
        : manualPlayerId(options?.idSuffix, now),
    ...(validatedTelegramUserId !== undefined
      ? { telegramUserId: validatedTelegramUserId }
      : {}),
    name: cleanedName,
    ...(cleanedUsername ? { username: cleanedUsername } : {}),
    createdAt: now,
    updatedAt: now,
  };

  return { player, isNew: true };
}

/**
 * Filters and ranks Players in the Central Player Directory by name, `@handle`
 * (case-insensitive, stripping leading `@`), or `telegramUserId` (exact or prefix match).
 */
export function searchPlayers(
  players: readonly Player[],
  query: string,
  options?: { excludePlayerIds?: ReadonlySet<string> },
): Player[] {
  const exclude = options?.excludePlayerIds;
  const trimmed = query.trim();

  const available = exclude
    ? players.filter((player) => !exclude.has(player.id))
    : [...players];

  if (!trimmed) {
    return available.sort((a, b) => a.name.localeCompare(b.name));
  }

  const isHandleOnlyQuery = trimmed.startsWith('@');
  const lowerQuery = trimmed.toLowerCase();
  const handleQuery = normalizeHandle(trimmed);
  const isNumericQuery = !isHandleOnlyQuery && /^\d+$/.test(trimmed);

  const matched = available.filter((player) => {
    const normalizedHandle = player.username ? normalizeHandle(player.username) : '';
    if (isHandleOnlyQuery) {
      return handleQuery ? normalizedHandle.includes(handleQuery) : normalizedHandle.length > 0;
    }
    const nameMatches = player.name.toLowerCase().includes(lowerQuery);
    const handleMatches = handleQuery.length > 0 && normalizedHandle.includes(handleQuery);
    const idMatches =
      isNumericQuery &&
      isRealTelegramUserId(player.telegramUserId) &&
      String(player.telegramUserId).startsWith(trimmed);
    return nameMatches || handleMatches || idMatches;
  });

  return matched.sort((a, b) => {
    const aExactId =
      isNumericQuery &&
      isRealTelegramUserId(a.telegramUserId) &&
      String(a.telegramUserId) === trimmed;
    const bExactId =
      isNumericQuery &&
      isRealTelegramUserId(b.telegramUserId) &&
      String(b.telegramUserId) === trimmed;
    if (aExactId !== bExactId) return aExactId ? -1 : 1;

    const aStarts =
      a.name.toLowerCase().startsWith(lowerQuery) ||
      (a.username ? normalizeHandle(a.username).startsWith(handleQuery) : false) ||
      (isNumericQuery &&
        isRealTelegramUserId(a.telegramUserId) &&
        String(a.telegramUserId).startsWith(trimmed));
    const bStarts =
      b.name.toLowerCase().startsWith(lowerQuery) ||
      (b.username ? normalizeHandle(b.username).startsWith(handleQuery) : false) ||
      (isNumericQuery &&
        isRealTelegramUserId(b.telegramUserId) &&
        String(b.telegramUserId).startsWith(trimmed));
    if (aStarts !== bStarts) return aStarts ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Extracts Telegram voter identity observations from frozen poll snapshots and live `rawUpdates`.
 * Live `rawUpdates` are applied after older poll snapshots in ascending `update_id` order
 * so the latest Telegram name and handle win.
 */
export function extractTelegramVoterCandidates(
  polls: readonly V2Poll[],
  rawUpdatesByPoll: Readonly<Record<string, readonly StoredRawUpdate[]>>,
): TelegramVoterCandidate[] {
  const byTelegramId = new Map<number, TelegramVoterCandidate>();

  // First process stopped/finalized poll snapshots oldest -> newest
  const sortedPolls = [...polls].sort((a, b) => a.createdAt - b.createdAt);
  for (const poll of sortedPolls) {
    if (!poll.rosterPlayers) continue;
    for (const entry of Object.values(poll.rosterPlayers)) {
      if (!isRealTelegramUserId(entry.telegramUserId)) continue;
      byTelegramId.set(entry.telegramUserId, {
        telegramUserId: entry.telegramUserId,
        name: entry.name,
        username: entry.username,
      });
    }
  }

  // Then replay live rawUpdates across all polls in ascending update_id order
  const allUpdates: StoredRawUpdate[] = [];
  for (const updates of Object.values(rawUpdatesByPoll)) {
    for (const update of updates) {
      if (update.poll_answer) {
        allUpdates.push(update);
      }
    }
  }
  allUpdates.sort((a, b) => a.update_id - b.update_id);

  for (const update of allUpdates) {
    const answer = update.poll_answer;
    if (!answer) continue;
    const username = stripLeadingAt(answer.user.username);
    const name = buildTelegramDisplayName(
      answer.user.first_name,
      answer.user.last_name,
      username,
      answer.user.id,
    );
    byTelegramId.set(answer.user.id, {
      telegramUserId: answer.user.id,
      name,
      username,
    });
  }

  return Array.from(byTelegramId.values());
}
