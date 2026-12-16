import { normalizeHandle } from '../constants';
import type { PaymentSummaryRow, V2AppSettings } from '../types';
import type { PollRosterCalculation } from './rosterCalculator';

export const MISSING_PRICE_WARNING_TEXT =
  '⚠️ Note: Some sessions had missing price data. Totals might be incomplete.';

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
 * Returns true strictly for real positive integer Telegram user IDs on non-manual Players.
 */
export function isRealTelegramUserId(
  telegramUserId: number | undefined,
  isManual?: boolean,
): telegramUserId is number {
  return (
    !isManual &&
    typeof telegramUserId === 'number' &&
    Number.isFinite(telegramUserId) &&
    Number.isInteger(telegramUserId) &&
    telegramUserId > 0
  );
}

function cleanHandlePreserveCase(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^@+/, '').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Formats a Player display mention for Telegram HTML messages:
 * - Has handle -> `EscapedName (@escapedHandle)`
 * - No handle + real Telegram user ID -> `<a href="tg://user?id=ID">EscapedName</a>`
 * - Manual Player without handle -> `EscapedName`
 */
export function formatPlayerMention(player: TelegramPlayerMentionInput): string {
  const escapedName = escapeTelegramHtml(player.name);
  const handle = cleanHandlePreserveCase(player.username);

  if (handle) {
    return `${escapedName} (@${escapeTelegramHtml(handle)})`;
  }

  if (isRealTelegramUserId(player.telegramUserId, player.isManual)) {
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
 * - Auto-marks configured organizer handles (case-insensitive) as `paid: true`, everyone else `false`
 * - Preserves `hasMissingPriceWarning` and strips any non-real/manual `telegramUserId`
 */
export function buildInitialPaymentSummaryState(
  calculation: PollRosterCalculation,
  settings: Pick<
    V2AppSettings,
    'paymentSummaryTitle' | 'paymentInstructions' | 'organizerHandles'
  >,
  customHeader?: string,
  customNote?: string,
): InitialPaymentSummaryDraft {
  const title = customHeader !== undefined ? customHeader : settings.paymentSummaryTitle;
  const instructions = customNote !== undefined ? customNote : settings.paymentInstructions;

  const sortedPayments = [...calculation.playerPayments].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  const rows: PaymentSummaryRow[] = sortedPayments.map((payment) => {
    const cleanHandle = cleanHandlePreserveCase(payment.username);
    const hasRealId = isRealTelegramUserId(payment.telegramUserId, payment.isManual);
    return {
      id: payment.playerId,
      playerId: payment.playerId,
      ...(hasRealId ? { telegramUserId: payment.telegramUserId } : {}),
      name: payment.name,
      ...(cleanHandle ? { username: cleanHandle } : {}),
      amount: payment.total,
      paid: isOrganizerHandle(cleanHandle, settings.organizerHandles),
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
