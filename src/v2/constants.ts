import { normalizeHandle } from './domain/formatters';
import type { AuthUser, V2AppSettings } from './types';

export { normalizeHandle };

export const ALLOWLISTED_EMAILS = [
  'shimopus@gmail.com',
  'oulmacheva.a@gmail.com',
] as const;

export const FALLBACK_OPTION_TEXT = "Can't make it ❌";

export const DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE =
  'Деньги переводим по Zelle: {zelle}';

export const DEFAULT_V2_SETTINGS: V2AppSettings = {
  savedChats: [],
  activeChatId: '',
  defaultHourlyRate: 110,
  courts: ['VB1', 'VB2', 'VB3', 'MS4', 'MS5', 'MS6', 'MS7', 'BBallA', 'BBallB'],
  paymentSummaryTitle: '💰 Summary Payments',
  paymentInstructions: '',
  paymentInstructionsTemplate: DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE,
  organizerHandles: [],
  organizers: [],
  defaultPollQuestion: 'Кто готов закоммититься на зал - голосуем! 🏐',
};

export function isAllowlistedUser(user: AuthUser | null): boolean {
  if (!user || !user.email || !user.emailVerified) {
    return false;
  }
  const normalized = user.email.trim().toLowerCase();
  return (ALLOWLISTED_EMAILS as readonly string[]).includes(normalized);
}
