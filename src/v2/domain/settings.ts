import {
  DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE,
  DEFAULT_V2_SETTINGS,
  normalizeHandle,
} from '../constants';
import type { OrganizerConfig, SavedChat, V2AppSettings } from '../types';
import { stripLeadingAt } from './formatters';
import {
  isRealTelegramUserId,
  renderPaymentInstructions,
  resolveDefaultCollector,
  resolveDefaultPaymentInstructions,
} from './telegramFormatter';

export {
  normalizeHandle,
  renderPaymentInstructions,
  resolveDefaultCollector,
  resolveDefaultPaymentInstructions,
};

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
