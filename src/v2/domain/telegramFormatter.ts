import { DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE } from '../constants';
import type { OrganizerConfig, PaymentSummaryRow, V2AppSettings } from '../types';
import { normalizeHandle, stripLeadingAt } from './formatters';
import type { PollRosterCalculation } from './rosterCalculator';

export const MISSING_PRICE_WARNING_TEXT =
  '⚠️ Note: Some sessions had missing price data. Totals might be incomplete.';

export const MAX_REAL_TELEGRAM_USER_ID_EXCLUSIVE = 1_000_000_000_000;

export const INVALID_TELEGRAM_USER_ID_MESSAGE =
  'Telegram User ID must be a positive whole number less than 1,000,000,000,000.';

export type ParsedTelegramUserIdResult =
  | { ok: true; value: number | undefined }
  | { ok: false; error: string };

export interface TelegramPlayerMentionInput {
  name: string;
  username?: string;
  telegramUserId?: number;
  isManual?: boolean;
}

export interface PaymentSummaryFormatInput {
  title: string;
  instructions: string;
  rows: readonly PaymentSummaryRow[];
  hasMissingPriceWarning: boolean;
}

export interface InitialPaymentSummaryDraft extends PaymentSummaryFormatInput {
  rows: PaymentSummaryRow[];
  /** App-only total amount to collect across all rows (never included in Telegram HTML). */
  totalToCollect: number;
}

/**
 * Escapes user-controlled text for Telegram Bot API `parse_mode: 'HTML'`.
 */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Returns true strictly for real positive integer Telegram user IDs `< 1e12`
 * (including manually entered Players, while excluding legacy synthetic timestamp IDs `>= 1e12`).
 */
export function isRealTelegramUserId(
  telegramUserId: number | undefined,
): telegramUserId is number {
  return (
    typeof telegramUserId === 'number' &&
    Number.isFinite(telegramUserId) &&
    Number.isInteger(telegramUserId) &&
    telegramUserId > 0 &&
    telegramUserId < MAX_REAL_TELEGRAM_USER_ID_EXCLUSIVE
  );
}

/**
 * Parses an optional Telegram User ID string entered by an organizer.
 * Empty/whitespace strings succeed with `value: undefined`; any non-empty input
 * must be digits representing a positive integer strictly less than `1e12`.
 */
export function parseTelegramUserIdInput(raw: string): ParsedTelegramUserIdResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: INVALID_TELEGRAM_USER_ID_MESSAGE };
  }
  const parsed = Number(trimmed);
  if (!isRealTelegramUserId(parsed)) {
    return { ok: false, error: INVALID_TELEGRAM_USER_ID_MESSAGE };
  }
  return { ok: true, value: parsed };
}

/**
 * Formats a Player display mention for Telegram HTML messages:
 * - Has handle -> `EscapedName (@escapedHandle)`
 * - No handle + real Telegram user ID (`> 0 && < 1e12`) -> `<a href="tg://user?id=ID">EscapedName</a>`
 * - Otherwise -> `EscapedName`
 */
export function formatPlayerMention(player: TelegramPlayerMentionInput): string {
  const escapedName = escapeTelegramHtml(player.name);
  const handle = stripLeadingAt(player.username);

  if (handle) {
    return `${escapedName} (@${escapeTelegramHtml(handle)})`;
  }

  if (isRealTelegramUserId(player.telegramUserId)) {
    return `<a href="tg://user?id=${player.telegramUserId}">${escapedName}</a>`;
  }

  return escapedName;
}

/**
 * Formats a single Session's numbered Lineup message in Telegram HTML.
 */
export function formatLineupHtml(
  sessionTitle: string,
  players: readonly TelegramPlayerMentionInput[],
): string {
  let html = `<b>${escapeTelegramHtml(sessionTitle)}</b>\n\n`;
  players.forEach((player, index) => {
    html += `${index + 1}. ${formatPlayerMention(player)}\n`;
  });
  return html;
}

export interface OrganizerMatchTarget {
  playerId?: string;
  telegramUserId?: number;
  username?: string;
}

export function isOrganizerHandle(
  username: string | undefined,
  organizerHandles: readonly string[],
): boolean {
  if (!username) return false;
  const normalizedUser = normalizeHandle(username);
  if (!normalizedUser) return false;

  for (const rawOrganizer of organizerHandles) {
    if (normalizeHandle(rawOrganizer) === normalizedUser) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the given Player matches any configured Organizer in Settings
 * by `playerId`, real `telegramUserId`, or case-insensitive normalized `@handle`
 * (including legacy `organizerHandles` entries).
 */
export function isOrganizerPlayer(
  player: OrganizerMatchTarget,
  settings: Pick<V2AppSettings, 'organizerHandles' | 'organizers'>,
): boolean {
  const organizers = settings.organizers ?? [];
  const playerId = player.playerId?.trim();
  const hasRealPlayerTelegramId = isRealTelegramUserId(player.telegramUserId);
  const normalizedPlayerHandle = player.username ? normalizeHandle(player.username) : '';

  for (const organizer of organizers) {
    if (playerId && organizer.playerId.trim() === playerId) {
      return true;
    }
    if (
      hasRealPlayerTelegramId &&
      isRealTelegramUserId(organizer.telegramUserId) &&
      organizer.telegramUserId === player.telegramUserId
    ) {
      return true;
    }
    if (
      normalizedPlayerHandle &&
      organizer.username &&
      normalizeHandle(organizer.username) === normalizedPlayerHandle
    ) {
      return true;
    }
  }

  return isOrganizerHandle(normalizedPlayerHandle, settings.organizerHandles);
}

/**
 * Renders Payment Summary instructions by replacing `{zelle}` in `template`
 * with the trimmed `zelle` value, falling back to `fallbackInstructions` when
 * `zelle` or `template` is blank.
 */
export function renderPaymentInstructions(
  template: string,
  zelle: string | undefined,
  fallbackInstructions: string,
): string {
  const trimmedZelle = zelle?.trim();
  const trimmedTemplate = template.trim();
  if (!trimmedZelle || !trimmedTemplate) {
    return fallbackInstructions;
  }
  return trimmedTemplate.replace(/\{zelle\}/g, () => trimmedZelle);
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

/**
 * Computes the app-only "Total to collect" sum from Payment Summary rows.
 */
export function computePaymentSummaryTotal(
  rows: readonly Pick<PaymentSummaryRow, 'amount'>[],
): number {
  const sum = rows.reduce(
    (acc, row) => acc + (Number.isFinite(row.amount) ? row.amount : 0),
    0,
  );
  return Number(sum.toFixed(2));
}

/**
 * Builds the initial Payment Summary draft state from a Roster calculation and Settings:
 * - Sorted alphabetically by Player name
 * - Auto-marks configured Organizers (by playerId, real telegramUserId, or normalized @handle,
 *   including legacy organizerHandles) as `paid: true`, everyone else `false`
 * - Preserves `hasMissingPriceWarning` and strips any non-real/synthetic `telegramUserId`
 */
export function buildInitialPaymentSummaryState(
  calculation: PollRosterCalculation,
  settings: Pick<
    V2AppSettings,
    | 'paymentSummaryTitle'
    | 'paymentInstructions'
    | 'paymentInstructionsTemplate'
    | 'defaultCollectorPlayerId'
    | 'organizerHandles'
    | 'organizers'
  >,
  customHeader?: string,
  customNote?: string,
): InitialPaymentSummaryDraft {
  const title = customHeader !== undefined ? customHeader : settings.paymentSummaryTitle;
  const instructions =
    customNote !== undefined ? customNote : resolveDefaultPaymentInstructions(settings);

  const sortedPayments = [...calculation.playerPayments].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  const rows: PaymentSummaryRow[] = sortedPayments.map((payment) => {
    const cleanHandle = stripLeadingAt(payment.username);
    const hasRealId = isRealTelegramUserId(payment.telegramUserId);
    return {
      id: payment.playerId,
      playerId: payment.playerId,
      ...(hasRealId ? { telegramUserId: payment.telegramUserId } : {}),
      name: payment.name,
      ...(cleanHandle ? { username: cleanHandle } : {}),
      amount: payment.total,
      paid: isOrganizerPlayer(
        {
          playerId: payment.playerId,
          ...(hasRealId ? { telegramUserId: payment.telegramUserId } : {}),
          ...(cleanHandle ? { username: cleanHandle } : {}),
        },
        settings,
      ),
    };
  });

  return {
    title,
    instructions,
    rows,
    hasMissingPriceWarning: calculation.hasMissingPriceWarning,
    totalToCollect: computePaymentSummaryTotal(rows),
  };
}

/**
 * Deterministic Telegram HTML formatter for Payment Summaries.
 * Shared directly by live previews, initial Publish (#9), and Live Payment Tracker edits/re-sends (#10).
 * Never includes the app-only "Total to collect" figure.
 */
export function formatPaymentSummaryHtml(summary: PaymentSummaryFormatInput): string {
  const trimmedTitle = summary.title.trim();
  const trimmedInstructions = summary.instructions.trim();

  const headerLines: string[] = [];
  if (trimmedTitle) {
    headerLines.push(`<b>${escapeTelegramHtml(trimmedTitle)}</b>`);
  }
  if (trimmedInstructions) {
    headerLines.push(escapeTelegramHtml(trimmedInstructions));
  }

  let html = headerLines.length > 0 ? `${headerLines.join('\n')}\n\n` : '';

  for (const row of summary.rows) {
    const mention = formatPlayerMention(row);
    const marker = row.paid ? '✅' : '❌';
    html += `${mention}: <b>$${row.amount.toFixed(2)}</b> ${marker}\n`;
  }

  if (summary.hasMissingPriceWarning) {
    html += `\n<i>${MISSING_PRICE_WARNING_TEXT}</i>`;
  }

  return html;
}
