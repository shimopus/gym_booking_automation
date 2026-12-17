export type AppVersion = 'legacy' | 'new';

export type PollStage = 'live' | 'stopped' | 'finalized';

export interface AuthUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
}

export interface SavedChat {
  id: string;
  label: string;
}

/**
 * A Player designated as an Organizer in Settings (`v2Settings/app`).
 */
export interface OrganizerConfig {
  playerId: string;
  name: string;
  username?: string;
  telegramUserId?: number;
  zelle?: string;
}

/**
 * Stored in Firestore at `v2Settings/app`.
 */
export interface V2AppSettings {
  savedChats: SavedChat[];
  activeChatId: string;
  defaultHourlyRate: number;
  courts: string[];
  paymentSummaryTitle: string;
  paymentInstructions: string;
  paymentInstructionsTemplate?: string;
  organizerHandles: string[];
  organizers?: OrganizerConfig[];
  defaultCollectorPlayerId?: string;
  defaultPollQuestion: string;
}

/**
 * Shared with Legacy at Firestore `settings/telegram`.
 */
export interface SharedTelegramSettings {
  tgBotToken: string;
  tgChatId?: string;
  defaultHourlyPrice?: number;
  lastUpdateId: number;
}

/**
 * Person in the Central Player Directory (`v2Players/{playerId}`).
 */
export interface Player {
  id: string;
  telegramUserId?: number;
  name: string;
  username?: string;
  customName?: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * Selectable choice on a Telegram poll (either a Session or a Fallback Option).
 */
export interface PollOption {
  text: string;
  courtPrice?: number;
  isFallback: boolean;
}

/**
 * Frozen/working Player entry on a Stopped or Finalized poll Roster.
 */
export interface RosterPlayerEntry {
  playerId: string;
  telegramUserId?: number;
  isManual?: boolean;
  name: string;
  username?: string;
  optionIds: number[];
  optionVotedAt: Record<number, number>;
}

export interface PublishedLineup {
  optionIndex: number;
  messageId: number;
  chatId: string;
  text: string;
  sentAt: number;
}

export interface PaymentSummaryRow {
  id: string;
  playerId?: string;
  telegramUserId?: number;
  name: string;
  username?: string;
  amount: number;
  paid: boolean;
}

export interface PaymentSummaryState {
  messageId: number;
  chatId: string;
  title: string;
  instructions: string;
  rows: PaymentSummaryRow[];
  hasMissingPriceWarning: boolean;
  renderedText: string;
  sentAt: number;
  updatedAt: number;
}

/**
 * Stored in Firestore at `v2Polls/{pollId}`.
 */
export interface V2Poll {
  id: string;
  messageId: number;
  chatId: string;
  question: string;
  options: PollOption[];
  createdAt: number;
  stage: PollStage;
  archived: boolean;
  archivedAt?: number;
  stoppedAt?: number;
  finalizedAt?: number;
  rosterPlayers?: Record<string, RosterPlayerEntry>;
  sessionPlayerOrder?: Record<number, string[]>;
  excludedSessionIndices?: number[];
  unselectedSessionPlayers?: Record<number, string[]>;
  draftPaymentTitle?: string;
  draftPaymentInstructions?: string;
  publishedLineups?: PublishedLineup[];
  paymentSummary?: PaymentSummaryState;
}

/**
 * Telegram raw update types (stored verbatim in shared `rawUpdates/{update_id}`).
 */
export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramPollOptionPayload {
  text: string;
  voter_count: number;
}

export interface TelegramPollPayload {
  id: string;
  question: string;
  options: TelegramPollOptionPayload[];
  total_voter_count: number;
  is_closed: boolean;
  is_anonymous?: boolean;
  allows_multiple_answers?: boolean;
}

export interface TelegramVoterChat {
  id: number;
  type?: string;
  title?: string;
  username?: string;
}

export interface TelegramPollAnswerPayload {
  poll_id: string;
  user?: TelegramUser;
  voter_chat?: TelegramVoterChat;
  option_ids: number[];
}

export interface TelegramUpdate {
  update_id: number;
  poll?: TelegramPollPayload;
  poll_answer?: TelegramPollAnswerPayload;
}

export interface StoredRawUpdate extends TelegramUpdate {
  pollId: string | null;
  processed: boolean;
}

/**
 * Legacy poll schema (used strictly inside the removable `legacyBridge` & StoreAuthAdapter).
 */
export interface LegacyPollOption {
  text: string;
  price2h?: number;
}

export interface LegacyVoterAnswer {
  userId: number;
  name: string;
  username?: string | null;
  optionIds: number[];
  votedAt: number;
}

export interface LegacySentLineup {
  optionIndex: number;
  messageId: number;
  chatId: string | number;
  text: string;
  timestamp: number;
}

export interface LegacySentSummaryUser {
  userId?: number;
  name: string;
  username?: string;
  total: number;
  paid: boolean;
}

export interface LegacySentSummary {
  messageId: number;
  chatId: string | number;
  text: string;
  header?: string;
  users: LegacySentSummaryUser[];
  timestamp: number;
}

export interface LegacyPoll {
  id: string;
  messageId: number;
  chatId?: string;
  question: string;
  options: LegacyPollOption[];
  createdAt: number;
  isStopped: boolean;
  voterAnswers?: Record<number, LegacyVoterAnswer>;
  optionVoterOrder?: Record<number, number[]>;
  sentLineups?: LegacySentLineup[];
  sentSummaries?: LegacySentSummary[];
}
