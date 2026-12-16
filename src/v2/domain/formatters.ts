/**
 * Strips whitespace and any leading `@` characters from a Telegram handle while
 * preserving its original letter casing for display. Returns `undefined` when empty.
 */
export function stripLeadingAt(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^@+/, '').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Normalizes a Telegram handle by stripping leading `@` characters, trimming whitespace,
 * and converting to lowercase for case-insensitive matching.
 */
export function normalizeHandle(handle: string): string {
  return (stripLeadingAt(handle) ?? '').toLowerCase();
}

/**
 * Formats a numeric USD amount consistently with two decimal places (e.g., `$25.00`).
 */
export function formatCurrency(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/**
 * Builds a display name for a Telegram user from `first_name`, optional `last_name`,
 * optional cleaned `username`, falling back to stringified `telegramUserId`.
 */
export function buildTelegramDisplayName(
  firstName: string | undefined,
  lastName: string | undefined,
  username: string | undefined,
  telegramUserId: number,
): string {
  const joined = [firstName, lastName]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part && part.length > 0))
    .join(' ');
  if (joined) return joined;
  if (username) return username;
  return String(telegramUserId);
}
