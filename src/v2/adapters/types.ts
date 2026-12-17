import type {
  AuthUser,
  LegacyPoll,
  Player,
  SharedTelegramSettings,
  StoredRawUpdate,
  TelegramPollPayload,
  TelegramUpdate,
  V2AppSettings,
  V2Poll,
} from '../types';

export type TelegramErrorCode =
  | 'message_not_found'
  | 'message_not_modified'
  | 'conflict'
  | 'unauthorized'
  | 'rate_limited'
  | 'bad_request'
  | 'network'
  | 'unknown';

export interface TelegramError {
  code: TelegramErrorCode;
  message: string;
  httpStatus?: number;
  retryAfterSeconds?: number;
}

export type TelegramResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: TelegramError };

export interface SendPollParams {
  botToken: string;
  chatId: string;
  question: string;
  options: string[];
  isAnonymous?: boolean;
  allowsMultipleAnswers?: boolean;
}

export interface SendPollResponse {
  pollId: string;
  messageId: number;
  chatId: string;
}

export interface GetUpdatesParams {
  botToken: string;
  offset: number;
  limit?: number;
  allowedUpdates?: string[];
}

export interface StopPollParams {
  botToken: string;
  chatId: string;
  messageId: number;
}

export interface SendMessageParams {
  botToken: string;
  chatId: string;
  text: string;
  parseMode?: 'HTML';
}

export interface SendMessageResponse {
  messageId: number;
  chatId: string;
}

export interface EditMessageTextParams {
  botToken: string;
  chatId: string;
  messageId: number;
  text: string;
  parseMode?: 'HTML';
}

export interface TelegramAdapter {
  sendPoll(params: SendPollParams): Promise<TelegramResult<SendPollResponse>>;
  getUpdates(params: GetUpdatesParams): Promise<TelegramResult<TelegramUpdate[]>>;
  stopPoll(params: StopPollParams): Promise<TelegramResult<TelegramPollPayload>>;
  sendMessage(params: SendMessageParams): Promise<TelegramResult<SendMessageResponse>>;
  editMessageText(params: EditMessageTextParams): Promise<TelegramResult<SendMessageResponse>>;
}

export type Unsubscribe = () => void;

export interface StoreAuthAdapter {
  // Auth
  subscribeAuth(
    callback: (user: AuthUser | null) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  signInWithGoogle(): Promise<AuthUser>;
  signOut(): Promise<void>;

  // v2Settings/app
  subscribeV2Settings(
    callback: (settings: V2AppSettings | null) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  saveV2Settings(settings: V2AppSettings): Promise<void>;

  // Shared settings/telegram (shared with Legacy)
  subscribeTelegramSettings(
    callback: (settings: SharedTelegramSettings) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  getTelegramSettings(): Promise<SharedTelegramSettings>;
  saveTelegramSettings(patch: Partial<SharedTelegramSettings>): Promise<void>;
  advanceLastUpdateId(candidateLastUpdateId: number): Promise<number>;

  // v2Polls
  subscribeV2Polls(
    callback: (polls: V2Poll[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  getV2Poll(pollId: string): Promise<V2Poll | null>;
  saveV2Poll(poll: V2Poll): Promise<void>;
  updateV2PollTransaction(
    pollId: string,
    updater: (current: V2Poll | null) => V2Poll | null,
  ): Promise<V2Poll | null>;
  deleteV2Poll(pollId: string): Promise<void>;

  // v2Players (Central Player Directory)
  subscribeV2Players(
    callback: (players: Player[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  saveV2Player(player: Player): Promise<void>;
  deleteV2Player(playerId: string): Promise<void>;

  // Shared rawUpdates (shared with Legacy)
  subscribeRawUpdatesForPoll(
    pollId: string,
    callback: (updates: StoredRawUpdate[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  getRawUpdatesForPoll(pollId: string): Promise<StoredRawUpdate[]>;
  saveRawUpdates(updates: TelegramUpdate[]): Promise<void>;
  deleteRawUpdatesForPoll(pollId: string): Promise<number>;

  // Removable Legacy bridge hooks
  subscribeLegacyPolls(
    callback: (polls: LegacyPoll[]) => void,
    onError?: (error: Error) => void,
  ): Unsubscribe;
  saveLegacyPoll(poll: LegacyPoll): Promise<void>;
  deleteLegacyPoll(pollId: string): Promise<void>;
}

export interface RuntimeAdapters {
  telegram: TelegramAdapter;
  store: StoreAuthAdapter;
}
