import type { AuthUser, V2AppSettings } from './types';

export const ALLOWLISTED_EMAILS = [
  'shimopus@gmail.com',
  'oulmacheva.a@gmail.com',
] as const;

export const FALLBACK_OPTION_TEXT = "Can't make it ❌";

export const DEFAULT_V2_SETTINGS: V2AppSettings = {
  savedChats: [
    { id: '-5037930746', label: 'Test chat' },
    { id: '-1002692599988', label: 'Сильный Состав' },
  ],
  activeChatId: '-5037930746',
  defaultHourlyRate: 110,
  courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
  paymentSummaryTitle: '💰 Summary Payments',
  paymentInstructions: 'Деньги переводим по Zelle: 6692045921',
  organizerHandles: ['shimopus'],
  defaultPollQuestion: 'Кто готов закоммититься на зал - голосуем! 🏐',
};

export function isAllowlistedUser(user: AuthUser | null): boolean {
  if (!user || !user.email || !user.emailVerified) {
    return false;
  }
  const normalized = user.email.trim().toLowerCase();
  return (ALLOWLISTED_EMAILS as readonly string[]).includes(normalized);
}

/**
 * Normalizes a Telegram handle by stripping leading `@` characters, trimming whitespace,
 * and converting to lowercase.
 */
export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, '').trim().toLowerCase();
}
