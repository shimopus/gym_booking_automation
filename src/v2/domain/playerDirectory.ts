import type { StoreAuthAdapter } from '../adapters/types';
import type { Player, StoredRawUpdate, TelegramUpdate, V2Poll } from '../types';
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

export interface PlayerIdentityInput {
  name: string;
  username?: string;
  telegramUserId?: number;
}

export type CreateManualPlayerInput = PlayerIdentityInput;

export interface CreateManualPlayerResult {
  player: Player;
  isNew: boolean;
  deleteIds: string[];
}

export type EditPlayerInput = PlayerIdentityInput;

export type PlayerCollisionReason = 'telegramUserId' | 'username';

export interface PlayerEditCollision {
  player: Player;
  reasons: PlayerCollisionReason[];
}

export interface PlayerDirectoryMutationPlan {
  upsert: Player;
  deleteIds: string[];
}

export type PlanPlayerEditResult =
  | { status: 'unchanged'; player: Player }
  | { status: 'ready'; plan: PlayerDirectoryMutationPlan }
  | {
      status: 'collision';
      collisions: PlayerEditCollision[];
      mergePlan: PlayerDirectoryMutationPlan;
    };

export type PlanPlayerAddResult =
  | { status: 'existing'; player: Player }
  | { status: 'ready'; plan: PlayerDirectoryMutationPlan }
  | {
      status: 'collision';
      collisions: PlayerEditCollision[];
      mergePlan: PlayerDirectoryMutationPlan;
    };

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

    const customManualMatch = !existing
      ? matchedManuals.find((manual) => manual.customName === true)
      : undefined;
    const preserveCustomName = existing?.customName === true || customManualMatch !== undefined;
    const resolvedName =
      existing?.customName === true
        ? existing.name
        : customManualMatch
          ? customManualMatch.name
          : cleanedName;

    const existingUsername = stripLeadingAt(existing?.username);
    const needsUpsert =
      !existing ||
      existing.telegramUserId !== candidate.telegramUserId ||
      existing.name !== resolvedName ||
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
      name: resolvedName,
      ...(cleanedUsername ? { username: cleanedUsername } : {}),
      ...(preserveCustomName ? { customName: true } : {}),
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
 * Plans adding a new Player to the Central Player Directory (`v2Players`):
 * - Returns `'existing'` if `telegramUserId` matches or (when no `telegramUserId`) `@handle` matches.
 * - Throws if `@handle` collides with a different Telegram-backed Player.
 * - Returns `'collision'` (with `mergePlan`) when adding a new `telegramUserId` alongside an
 *   existing manual `@handle` so the caller can prompt for merge confirmation.
 * - Otherwise returns `'ready'` with the new Player mutation plan.
 */
export function planPlayerAdd(
  input: CreateManualPlayerInput,
  existingPlayers: readonly Player[],
  options?: { idSuffix?: string; now?: number },
): PlanPlayerAddResult {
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
        status: 'existing',
        player: existingByTelegramId,
      };
    }
  }

  const cleanedUsername = stripLeadingAt(input.username);
  const normalized = cleanedUsername ? normalizeHandle(cleanedUsername) : '';
  const now = options?.now ?? Date.now();

  if (normalized) {
    const matchingPlayers = existingPlayers.filter(
      (player) => player.username && normalizeHandle(player.username) === normalized,
    );
    if (matchingPlayers.length > 0) {
      if (validatedTelegramUserId === undefined) {
        const telegramBacked = matchingPlayers.find((p) => isRealTelegramUserId(p.telegramUserId));
        return {
          status: 'existing',
          player: telegramBacked ?? matchingPlayers[0],
        };
      }

      const conflictingTelegram = matchingPlayers.find((p) =>
        isRealTelegramUserId(p.telegramUserId),
      );
      if (conflictingTelegram) {
        throw new Error(
          `@${cleanedUsername} is already assigned to ${conflictingTelegram.name} (ID: ${conflictingTelegram.telegramUserId}).`,
        );
      }

      const createdAtCandidates = [
        ...matchingPlayers.map((m) => m.createdAt),
        now,
      ].filter((val): val is number => typeof val === 'number' && Number.isFinite(val));
      const earliestCreatedAt = Math.min(...createdAtCandidates);
      const preserveCustomName = matchingPlayers.some((m) => m.customName === true);

      const promotedPlayer: Player = {
        id: telegramPlayerId(validatedTelegramUserId),
        telegramUserId: validatedTelegramUserId,
        name: cleanedName,
        username: cleanedUsername,
        ...(preserveCustomName ? { customName: true } : {}),
        createdAt: earliestCreatedAt,
        updatedAt: now,
      };

      return {
        status: 'collision',
        collisions: matchingPlayers.map((player) => ({
          player,
          reasons: ['username'],
        })),
        mergePlan: {
          upsert: promotedPlayer,
          deleteIds: matchingPlayers.map((m) => m.id),
        },
      };
    }
  }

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

  return {
    status: 'ready',
    plan: {
      upsert: player,
      deleteIds: [],
    },
  };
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
  const result = planPlayerAdd(input, existingPlayers, options);
  if (result.status === 'existing') {
    return {
      player: result.player,
      isNew: false,
      deleteIds: [],
    };
  }
  if (result.status === 'collision') {
    return {
      player: result.mergePlan.upsert,
      isNew: true,
      deleteIds: result.mergePlan.deleteIds,
    };
  }
  return {
    player: result.plan.upsert,
    isNew: true,
    deleteIds: result.plan.deleteIds,
  };
}

/**
 * Plans an organizer-initiated edit to a Player in the Central Player Directory (`v2Players`):
 * - Validates name and optional `telegramUserId` (read-only on Telegram-backed Players).
 * - Sets `customName: true` when the organizer explicitly changes the Player's display name.
 * - Promotes `manual_*` Players to canonical `tg_<id>` (deleting the old doc) when a valid
 *   `telegramUserId` is added.
 * - Detects `@handle` / `telegramUserId` collisions with other Players and returns a canonical
 *   merge plan (preserving `tg_<id>` when either is Telegram-backed and earliest `createdAt`).
 */
export function planPlayerEdit(
  target: Player,
  input: EditPlayerInput,
  existingPlayers: readonly Player[],
  now: number = Date.now(),
): PlanPlayerEditResult {
  const cleanedName = input.name.trim();
  if (!cleanedName) {
    throw new Error('Player name is required.');
  }

  const targetIsTelegram = isRealTelegramUserId(target.telegramUserId);
  let nextTelegramUserId: number | undefined;
  if (targetIsTelegram) {
    if (input.telegramUserId !== undefined && input.telegramUserId !== target.telegramUserId) {
      throw new Error('Telegram User ID cannot be changed for a Telegram-backed Player.');
    }
    nextTelegramUserId = target.telegramUserId;
  } else if (input.telegramUserId !== undefined) {
    if (!isRealTelegramUserId(input.telegramUserId)) {
      throw new Error(INVALID_TELEGRAM_USER_ID_MESSAGE);
    }
    nextTelegramUserId = input.telegramUserId;
  }

  const cleanedUsername = stripLeadingAt(input.username);
  const normalizedHandle = cleanedUsername ? normalizeHandle(cleanedUsername) : '';
  const existingUsername = stripLeadingAt(target.username);
  const nameChanged = cleanedName !== target.name;

  const collisions: PlayerEditCollision[] = [];
  for (const other of existingPlayers) {
    if (other.id === target.id) continue;
    const reasons: PlayerCollisionReason[] = [];
    if (
      nextTelegramUserId !== undefined &&
      (other.telegramUserId === nextTelegramUserId ||
        other.id === telegramPlayerId(nextTelegramUserId))
    ) {
      reasons.push('telegramUserId');
    }
    if (
      normalizedHandle.length > 0 &&
      other.username &&
      normalizeHandle(other.username) === normalizedHandle
    ) {
      reasons.push('username');
    }
    if (reasons.length > 0) {
      collisions.push({ player: other, reasons });
    }
  }

  if (collisions.length > 0) {
    const distinctTelegramIds = new Set<number>();
    if (isRealTelegramUserId(nextTelegramUserId)) {
      distinctTelegramIds.add(nextTelegramUserId);
    }
    for (const collision of collisions) {
      if (isRealTelegramUserId(collision.player.telegramUserId)) {
        distinctTelegramIds.add(collision.player.telegramUserId);
      }
    }
    if (distinctTelegramIds.size > 1) {
      const conflictingCollision =
        collisions.find(
          (c) =>
            isRealTelegramUserId(c.player.telegramUserId) &&
            c.player.telegramUserId !== nextTelegramUserId,
        ) ??
        collisions.find((c) => isRealTelegramUserId(c.player.telegramUserId));
      const handleLabel = cleanedUsername ? `@${cleanedUsername}` : 'This identity';
      throw new Error(
        conflictingCollision
          ? `${handleLabel} belongs to another Telegram-backed Player (${conflictingCollision.player.name}, ID: ${conflictingCollision.player.telegramUserId}). Two distinct Telegram users cannot be merged.`
          : 'Cannot merge two distinct Telegram-backed Players.',
      );
    }

    const collidingTelegramPlayer = collisions.find((c) =>
      isRealTelegramUserId(c.player.telegramUserId),
    )?.player;
    const canonicalTelegramUserId =
      nextTelegramUserId ?? collidingTelegramPlayer?.telegramUserId;
    const upsertId =
      canonicalTelegramUserId !== undefined
        ? telegramPlayerId(canonicalTelegramUserId)
        : target.id;

    const canonicalExisting =
      target.id === upsertId
        ? target
        : collisions.find((c) => c.player.id === upsertId)?.player;

    const canonicalHandle = stripLeadingAt(canonicalExisting?.username);
    const fallbackCollisionHandle =
      canonicalHandle ||
      collisions
        .map((c) => stripLeadingAt(c.player.username))
        .find((h): h is string => Boolean(h)) ||
      '';
    const mergedUsername =
      cleanedUsername &&
      canonicalHandle &&
      normalizeHandle(canonicalHandle) === normalizedHandle
        ? canonicalHandle
        : cleanedUsername || fallbackCollisionHandle;
    const mergedCustomName =
      nameChanged ||
      target.customName === true ||
      canonicalExisting?.customName === true ||
      (canonicalExisting !== undefined && cleanedName !== canonicalExisting.name);

    const createdAtCandidates = [
      target.createdAt,
      ...collisions.map((c) => c.player.createdAt),
      now,
    ].filter((val): val is number => typeof val === 'number' && Number.isFinite(val));
    const earliestCreatedAt = Math.min(...createdAtCandidates);

    const deleteIdSet = new Set<string>();
    for (const candidateId of [target.id, ...collisions.map((c) => c.player.id)]) {
      if (candidateId !== upsertId) {
        deleteIdSet.add(candidateId);
      }
    }

    const upsert: Player = {
      id: upsertId,
      ...(canonicalTelegramUserId !== undefined
        ? { telegramUserId: canonicalTelegramUserId }
        : {}),
      name: cleanedName,
      ...(mergedUsername ? { username: mergedUsername } : {}),
      ...(mergedCustomName ? { customName: true } : {}),
      createdAt: earliestCreatedAt,
      updatedAt: now,
    };

    return {
      status: 'collision',
      collisions,
      mergePlan: {
        upsert,
        deleteIds: Array.from(deleteIdSet),
      },
    };
  }

  const nextId =
    nextTelegramUserId !== undefined ? telegramPlayerId(nextTelegramUserId) : target.id;
  if (
    nextId === target.id &&
    nextTelegramUserId === target.telegramUserId &&
    cleanedName === target.name &&
    cleanedUsername === existingUsername
  ) {
    return { status: 'unchanged', player: target };
  }

  const nextCustomName = nameChanged || target.customName === true;
  const upsert: Player = {
    id: nextId,
    ...(nextTelegramUserId !== undefined ? { telegramUserId: nextTelegramUserId } : {}),
    name: cleanedName,
    ...(cleanedUsername ? { username: cleanedUsername } : {}),
    ...(nextCustomName ? { customName: true } : {}),
    createdAt: target.createdAt,
    updatedAt: now,
  };

  return {
    status: 'ready',
    plan: {
      upsert,
      deleteIds: nextId !== target.id ? [target.id] : [],
    },
  };
}

/**
 * Persists a single directory edit/promotion/merge plan against `StoreAuthAdapter`:
 * saves the canonical record first, then removes any superseded duplicate documents.
 */
export async function applyPlayerMutationPlan(
  store: Pick<StoreAuthAdapter, 'saveV2Player' | 'deleteV2Player'>,
  plan: PlayerDirectoryMutationPlan,
): Promise<void> {
  await store.saveV2Player(plan.upsert);
  for (const deleteId of plan.deleteIds) {
    await store.deleteV2Player(deleteId);
  }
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
 * Extracts latest Telegram voter identity observations from raw Telegram updates
 * in ascending `update_id` order.
 */
export function extractTelegramVoterCandidatesFromUpdates(
  updates: readonly TelegramUpdate[],
): TelegramVoterCandidate[] {
  const byTelegramId = new Map<number, TelegramVoterCandidate>();
  const answerUpdates = updates
    .filter((update) => Boolean(update.poll_answer))
    .sort((a, b) => a.update_id - b.update_id);

  for (const update of answerUpdates) {
    const answer = update.poll_answer;
    if (!answer || !answer.user || !isRealTelegramUserId(answer.user.id)) continue;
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

  for (const candidate of extractTelegramVoterCandidatesFromUpdates(allUpdates)) {
    byTelegramId.set(candidate.telegramUserId, candidate);
  }

  return Array.from(byTelegramId.values());
}
