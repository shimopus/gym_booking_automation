import {
  DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE,
  DEFAULT_V2_SETTINGS,
  normalizeHandle,
} from '../constants';
import type { OrganizerConfig, Player, SavedChat, V2AppSettings } from '../types';
import { stripLeadingAt } from './formatters';
import {
  isRealTelegramUserId,
  renderPaymentInstructions,
} from './telegramFormatter';

export { normalizeHandle };

export function normalizeHandles(handles: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of handles) {
    const normalized = normalizeHandle(raw);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

export function normalizeOrganizers(
  organizers: readonly OrganizerConfig[],
): OrganizerConfig[] {
  const seenPlayerIds = new Set<string>();
  const result: OrganizerConfig[] = [];

  for (const organizer of organizers) {
    const playerId = organizer.playerId.trim();
    const name = organizer.name.trim();
    if (!playerId || !name || seenPlayerIds.has(playerId)) {
      continue;
    }
    seenPlayerIds.add(playerId);

    const username = stripLeadingAt(organizer.username);
    const hasRealTelegramId = isRealTelegramUserId(organizer.telegramUserId);
    const zelle = organizer.zelle?.trim();

    result.push({
      playerId,
      name,
      ...(username ? { username } : {}),
      ...(hasRealTelegramId ? { telegramUserId: organizer.telegramUserId } : {}),
      ...(zelle ? { zelle } : {}),
    });
  }

  return result;
}

export function reorderList<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  const copy = [...items];
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= copy.length ||
    toIndex >= copy.length
  ) {
    return copy;
  }
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

function cloneSavedChats(chats: readonly SavedChat[]): SavedChat[] {
  return chats.map((chat) => ({
    id: chat.id.trim(),
    label: chat.label.trim(),
  }));
}

export function resolveV2Settings(
  stored: Partial<V2AppSettings> | null | undefined,
): V2AppSettings {
  const savedChats =
    stored?.savedChats !== undefined
      ? cloneSavedChats(stored.savedChats)
      : cloneSavedChats(DEFAULT_V2_SETTINGS.savedChats);

  const candidateActiveChatId =
    stored?.activeChatId !== undefined
      ? stored.activeChatId.trim()
      : DEFAULT_V2_SETTINGS.activeChatId;

  const activeChatId =
    savedChats.length === 0
      ? ''
      : savedChats.some((chat) => chat.id === candidateActiveChatId)
        ? candidateActiveChatId
        : savedChats[0].id;

  const defaultHourlyRate =
    typeof stored?.defaultHourlyRate === 'number' &&
    Number.isFinite(stored.defaultHourlyRate) &&
    stored.defaultHourlyRate >= 0
      ? stored.defaultHourlyRate
      : DEFAULT_V2_SETTINGS.defaultHourlyRate;

  const courts =
    stored?.courts !== undefined
      ? stored.courts.map((c) => c.trim()).filter((c) => c.length > 0)
      : [...DEFAULT_V2_SETTINGS.courts];

  const paymentSummaryTitle =
    stored?.paymentSummaryTitle !== undefined
      ? stored.paymentSummaryTitle
      : DEFAULT_V2_SETTINGS.paymentSummaryTitle;

  const paymentInstructions =
    stored?.paymentInstructions !== undefined
      ? stored.paymentInstructions
      : DEFAULT_V2_SETTINGS.paymentInstructions;

  const paymentInstructionsTemplate =
    stored?.paymentInstructionsTemplate !== undefined
      ? stored.paymentInstructionsTemplate
      : DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE;

  const organizerHandles =
    stored?.organizerHandles !== undefined
      ? normalizeHandles(stored.organizerHandles)
      : [...DEFAULT_V2_SETTINGS.organizerHandles];

  const organizers =
    stored?.organizers !== undefined
      ? normalizeOrganizers(stored.organizers)
      : [];

  const candidateDefaultCollectorId = stored?.defaultCollectorPlayerId?.trim();
  const defaultCollectorPlayerId =
    candidateDefaultCollectorId &&
    organizers.some((organizer) => organizer.playerId === candidateDefaultCollectorId)
      ? candidateDefaultCollectorId
      : undefined;

  const defaultPollQuestion =
    stored?.defaultPollQuestion !== undefined
      ? stored.defaultPollQuestion
      : DEFAULT_V2_SETTINGS.defaultPollQuestion;

  return {
    savedChats,
    activeChatId,
    defaultHourlyRate,
    courts,
    paymentSummaryTitle,
    paymentInstructions,
    paymentInstructionsTemplate,
    organizerHandles,
    organizers,
    ...(defaultCollectorPlayerId ? { defaultCollectorPlayerId } : {}),
    defaultPollQuestion,
  };
}

/**
 * Resolves the active default Collector Organizer from Settings:
 * prefers `defaultCollectorPlayerId` when it matches a configured Organizer,
 * otherwise picks the first Organizer with a non-empty `zelle` value.
 */
export function resolveDefaultCollector(
  settings: Pick<V2AppSettings, 'organizers' | 'defaultCollectorPlayerId'>,
): OrganizerConfig | undefined {
  const organizers = settings.organizers ?? [];
  const defaultId = settings.defaultCollectorPlayerId?.trim();
  if (defaultId) {
    const matched = organizers.find((organizer) => organizer.playerId === defaultId);
    if (matched) {
      return matched;
    }
  }
  return organizers.find((organizer) => Boolean(organizer.zelle?.trim()));
}

/**
 * Resolves default Payment Summary instructions from Settings using the default
 * Collector's Zelle + template, falling back gracefully to `settings.paymentInstructions`.
 */
export function resolveDefaultPaymentInstructions(
  settings: Pick<
    V2AppSettings,
    | 'paymentInstructions'
    | 'paymentInstructionsTemplate'
    | 'organizers'
    | 'defaultCollectorPlayerId'
  >,
): string {
  const collector = resolveDefaultCollector(settings);
  const template =
    settings.paymentInstructionsTemplate !== undefined
      ? settings.paymentInstructionsTemplate
      : DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE;
  return renderPaymentInstructions(template, collector?.zelle, settings.paymentInstructions);
}

function organizersEqual(
  a: readonly OrganizerConfig[],
  b: readonly OrganizerConfig[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.playerId !== right.playerId ||
      left.name !== right.name ||
      left.username !== right.username ||
      left.telegramUserId !== right.telegramUserId ||
      left.zelle !== right.zelle
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Reconciles Settings `organizers` and `defaultCollectorPlayerId` when Players in the
 * Central Player Directory are edited, promoted, or merged.
 * Returns `null` when no Settings change is needed so callers avoid unnecessary writes.
 */
export function reconcileSettingsWithPlayerMutation(
  settings: V2AppSettings,
  upserts: readonly Player[],
  deleteIds: readonly string[],
): V2AppSettings | null {
  const existingOrganizers = settings.organizers ?? [];
  if (existingOrganizers.length === 0 || upserts.length === 0) {
    return null;
  }

  const deleteSet = new Set(deleteIds);
  const upsertById = new Map<string, Player>();
  const upsertByTelegramId = new Map<number, Player>();
  const upsertByHandle = new Map<string, Player>();

  for (const player of upserts) {
    upsertById.set(player.id, player);
    if (isRealTelegramUserId(player.telegramUserId)) {
      upsertByTelegramId.set(player.telegramUserId, player);
    }
    const normalized = player.username ? normalizeHandle(player.username) : '';
    if (normalized) {
      upsertByHandle.set(normalized, player);
    }
  }

  const idRemap = new Map<string, string>();
  const mappedOrganizers: OrganizerConfig[] = [];

  for (const organizer of existingOrganizers) {
    let matched = upsertById.get(organizer.playerId);
    if (!matched && isRealTelegramUserId(organizer.telegramUserId)) {
      matched = upsertByTelegramId.get(organizer.telegramUserId);
    }
    if (!matched && deleteSet.has(organizer.playerId)) {
      const normalized = organizer.username ? normalizeHandle(organizer.username) : '';
      if (normalized) {
        matched = upsertByHandle.get(normalized);
      }
      if (!matched && upserts.length === 1) {
        matched = upserts[0];
      }
    }
    if (!matched && !isRealTelegramUserId(organizer.telegramUserId) && organizer.username) {
      const normalized = normalizeHandle(organizer.username);
      if (normalized) {
        matched = upsertByHandle.get(normalized);
      }
    }

    if (!matched) {
      mappedOrganizers.push(organizer);
      continue;
    }

    if (matched.id !== organizer.playerId) {
      idRemap.set(organizer.playerId, matched.id);
    }

    const cleanedUsername = stripLeadingAt(matched.username);
    const cleanedName = matched.name.trim() || organizer.name;
    const zelle = organizer.zelle?.trim();

    mappedOrganizers.push({
      playerId: matched.id,
      name: cleanedName,
      ...(cleanedUsername ? { username: cleanedUsername } : {}),
      ...(isRealTelegramUserId(matched.telegramUserId)
        ? { telegramUserId: matched.telegramUserId }
        : {}),
      ...(zelle ? { zelle } : {}),
    });
  }

  // Deduplicate organizers collapsed onto the same canonical playerId, preserving Zelle.
  const dedupedById = new Map<string, OrganizerConfig>();
  const nextOrganizers: OrganizerConfig[] = [];
  for (const organizer of mappedOrganizers) {
    const existing = dedupedById.get(organizer.playerId);
    if (!existing) {
      const copy = { ...organizer };
      dedupedById.set(organizer.playerId, copy);
      nextOrganizers.push(copy);
    } else if (!existing.zelle && organizer.zelle) {
      existing.zelle = organizer.zelle;
    }
  }

  const normalizedNextOrganizers = normalizeOrganizers(nextOrganizers);
  const currentDefaultCollectorId = settings.defaultCollectorPlayerId?.trim() || undefined;
  let nextDefaultCollectorId = currentDefaultCollectorId
    ? idRemap.get(currentDefaultCollectorId) ?? currentDefaultCollectorId
    : undefined;

  if (
    nextDefaultCollectorId &&
    !normalizedNextOrganizers.some((org) => org.playerId === nextDefaultCollectorId)
  ) {
    nextDefaultCollectorId = undefined;
  }

  if (
    organizersEqual(existingOrganizers, normalizedNextOrganizers) &&
    currentDefaultCollectorId === nextDefaultCollectorId
  ) {
    return null;
  }

  const { defaultCollectorPlayerId: _prevCollector, ...rest } = settings;
  return {
    ...rest,
    organizers: normalizedNextOrganizers,
    ...(nextDefaultCollectorId ? { defaultCollectorPlayerId: nextDefaultCollectorId } : {}),
  };
}
