import { ALLOWLISTED_EMAILS } from '../constants';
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
import type {
  EditMessageTextParams,
  GetUpdatesParams,
  RuntimeAdapters,
  SendMessageParams,
  SendMessageResponse,
  SendPollParams,
  SendPollResponse,
  StopPollParams,
  StoreAuthAdapter,
  TelegramAdapter,
  TelegramError,
  TelegramResult,
  Unsubscribe,
} from './types';

export interface InMemoryAdaptersSeed {
  user?: AuthUser | null;
  signInUser?: AuthUser;
  v2Settings?: V2AppSettings | null;
  telegramSettings?: Partial<SharedTelegramSettings>;
  v2Polls?: V2Poll[];
  v2Players?: Player[];
  rawUpdates?: TelegramUpdate[];
  legacyPolls?: LegacyPoll[];
}

export interface SentTelegramMessageRecord {
  messageId: number;
  chatId: string;
  text: string;
  deleted: boolean;
  editCount: number;
}

export interface SentTelegramPollRecord {
  pollId: string;
  messageId: number;
  chatId: string;
  question: string;
  options: string[];
  isAnonymous: boolean;
  allowsMultipleAnswers: boolean;
  isClosed: boolean;
}

export type InMemorySubscriptionStream =
  | 'auth'
  | 'v2Settings'
  | 'telegramSettings'
  | 'v2Polls'
  | 'v2Players'
  | 'rawUpdates'
  | 'legacyPolls';

export interface InMemoryAdapterControls {
  setAuthUser(user: AuthUser | null): void;
  setNextSignInUser(user: AuthUser): void;
  getProtectedSubscriptionCount(): number;
  getTotalProtectedSubscriptionAttempts(): number;
  failNextRawUpdatesWrite(error: Error): void;
  emitSubscriptionError(
    stream: InMemorySubscriptionStream,
    error: Error,
    pollId?: string,
  ): void;
  enqueueTelegramUpdate(update: TelegramUpdate): void;
  deleteTelegramMessage(chatId: string, messageId: number): void;
  failNextTelegramCall(
    method: keyof TelegramAdapter,
    error: TelegramError,
  ): void;
  getSentPolls(): SentTelegramPollRecord[];
  getSentMessages(): SentTelegramMessageRecord[];
}

export interface InMemoryRuntimeAdapters extends RuntimeAdapters {
  controls: InMemoryAdapterControls;
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function extractPollId(update: TelegramUpdate): string | null {
  return update.poll?.id ?? update.poll_answer?.poll_id ?? null;
}

export function createInMemoryAdapters(
  seed: InMemoryAdaptersSeed = {},
): InMemoryRuntimeAdapters {
  let currentUser: AuthUser | null = seed.user ?? null;
  let nextSignInUser: AuthUser = seed.signInUser ?? {
    uid: 'uid-allowlisted',
    email: ALLOWLISTED_EMAILS[0],
    emailVerified: true,
    displayName: 'Organizer',
  };

  let v2Settings: V2AppSettings | null = seed.v2Settings ? deepClone(seed.v2Settings) : null;
  let telegramSettings: SharedTelegramSettings = {
    tgBotToken: seed.telegramSettings?.tgBotToken ?? '',
    tgChatId: seed.telegramSettings?.tgChatId,
    defaultHourlyPrice: seed.telegramSettings?.defaultHourlyPrice,
    lastUpdateId: seed.telegramSettings?.lastUpdateId ?? 0,
  };

  const v2PollsMap = new Map<string, V2Poll>();
  for (const poll of seed.v2Polls ?? []) {
    v2PollsMap.set(poll.id, deepClone(poll));
  }

  const v2PlayersMap = new Map<string, Player>();
  for (const player of seed.v2Players ?? []) {
    v2PlayersMap.set(player.id, deepClone(player));
  }

  const rawUpdatesMap = new Map<number, StoredRawUpdate>();
  for (const update of seed.rawUpdates ?? []) {
    rawUpdatesMap.set(update.update_id, {
      ...deepClone(update),
      pollId: extractPollId(update),
      processed: false,
    });
  }

  const legacyPollsMap = new Map<string, LegacyPoll>();
  for (const poll of seed.legacyPolls ?? []) {
    legacyPollsMap.set(poll.id, deepClone(poll));
  }

  interface SubscriptionEntry<T> {
    callback: (value: T) => void;
    onError?: (error: Error) => void;
  }

  const authSubscribers = new Set<SubscriptionEntry<AuthUser | null>>();
  const settingsSubscribers = new Set<SubscriptionEntry<V2AppSettings | null>>();
  const telegramSettingsSubscribers = new Set<SubscriptionEntry<SharedTelegramSettings>>();
  const pollsSubscribers = new Set<SubscriptionEntry<V2Poll[]>>();
  const playersSubscribers = new Set<SubscriptionEntry<Player[]>>();
  const rawUpdatesSubscribers = new Map<string, Set<SubscriptionEntry<StoredRawUpdate[]>>>();
  const legacyPollsSubscribers = new Set<SubscriptionEntry<LegacyPoll[]>>();

  let activeProtectedSubscriptions = 0;
  let totalProtectedSubscriptionAttempts = 0;
  let pendingRawUpdatesWriteError: Error | null = null;
  let transactionQueue: Promise<unknown> = Promise.resolve();

  const enqueueTransaction = <T>(work: () => Promise<T> | T): Promise<T> => {
    const next = transactionQueue.then(work, work);
    transactionQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const trackProtectedSubscription = (unsubscribe: Unsubscribe): Unsubscribe => {
    activeProtectedSubscriptions += 1;
    totalProtectedSubscriptionAttempts += 1;
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      activeProtectedSubscriptions -= 1;
      unsubscribe();
    };
  };

  const getSortedPolls = (): V2Poll[] =>
    Array.from(v2PollsMap.values())
      .map((p) => deepClone(p))
      .sort((a, b) => b.createdAt - a.createdAt);

  const getSortedPlayers = (): Player[] =>
    Array.from(v2PlayersMap.values())
      .map((p) => deepClone(p))
      .sort((a, b) => a.name.localeCompare(b.name));

  const getSortedRawUpdatesForPoll = (pollId: string): StoredRawUpdate[] =>
    Array.from(rawUpdatesMap.values())
      .filter((u) => u.pollId === pollId)
      .map((u) => deepClone(u))
      .sort((a, b) => a.update_id - b.update_id);

  const getSortedLegacyPolls = (): LegacyPoll[] =>
    Array.from(legacyPollsMap.values())
      .map((p) => deepClone(p))
      .sort((a, b) => b.createdAt - a.createdAt);

  const notifyAuth = () => {
    for (const entry of authSubscribers) entry.callback(currentUser ? deepClone(currentUser) : null);
  };
  const notifySettings = () => {
    for (const entry of settingsSubscribers) entry.callback(v2Settings ? deepClone(v2Settings) : null);
  };
  const notifyTelegramSettings = () => {
    for (const entry of telegramSettingsSubscribers) entry.callback(deepClone(telegramSettings));
  };
  const notifyPolls = () => {
    const snapshot = getSortedPolls();
    for (const entry of pollsSubscribers) entry.callback(deepClone(snapshot));
  };
  const notifyPlayers = () => {
    const snapshot = getSortedPlayers();
    for (const entry of playersSubscribers) entry.callback(deepClone(snapshot));
  };
  const notifyRawUpdatesForPolls = (pollIds: Set<string>) => {
    for (const pollId of pollIds) {
      const subscribers = rawUpdatesSubscribers.get(pollId);
      if (!subscribers) continue;
      const snapshot = getSortedRawUpdatesForPoll(pollId);
      for (const entry of subscribers) entry.callback(deepClone(snapshot));
    }
  };
  const notifyLegacyPolls = () => {
    const snapshot = getSortedLegacyPolls();
    for (const entry of legacyPollsSubscribers) entry.callback(deepClone(snapshot));
  };

  // In-memory Telegram state
  let nextPollCounter = 1;
  let nextMessageCounter = 1000;
  let telegramUpdateQueue: TelegramUpdate[] = [];
  const sentPolls: SentTelegramPollRecord[] = [];
  const sentMessages: SentTelegramMessageRecord[] = [];
  const pendingTelegramFailures = new Map<keyof TelegramAdapter, TelegramError[]>();

  const consumeInjectedFailure = <T>(
    method: keyof TelegramAdapter,
  ): TelegramResult<T> | null => {
    const queue = pendingTelegramFailures.get(method);
    if (!queue || queue.length === 0) return null;
    const error = queue.shift()!;
    return { ok: false, error };
  };

  const telegram: TelegramAdapter = {
    async sendPoll(params: SendPollParams): Promise<TelegramResult<SendPollResponse>> {
      const injected = consumeInjectedFailure<SendPollResponse>('sendPoll');
      if (injected) return injected;

      if (!params.botToken.trim()) {
        return {
          ok: false,
          error: { code: 'unauthorized', message: 'Missing bot token', httpStatus: 401 },
        };
      }
      if (params.options.length < 2) {
        return {
          ok: false,
          error: {
            code: 'bad_request',
            message: 'Bad Request: poll must have at least 2 option',
            httpStatus: 400,
          },
        };
      }

      const pollId = `tg_poll_${nextPollCounter++}`;
      const messageId = nextMessageCounter++;
      sentPolls.push({
        pollId,
        messageId,
        chatId: params.chatId,
        question: params.question,
        options: [...params.options],
        isAnonymous: params.isAnonymous ?? false,
        allowsMultipleAnswers: params.allowsMultipleAnswers ?? true,
        isClosed: false,
      });

      return {
        ok: true,
        data: { pollId, messageId, chatId: params.chatId },
      };
    },

    async getUpdates(params: GetUpdatesParams): Promise<TelegramResult<TelegramUpdate[]>> {
      const injected = consumeInjectedFailure<TelegramUpdate[]>('getUpdates');
      if (injected) return injected;

      if (!params.botToken.trim()) {
        return {
          ok: false,
          error: { code: 'unauthorized', message: 'Unauthorized', httpStatus: 401 },
        };
      }

      // Telegram permanently acknowledges updates with update_id < offset
      if (params.offset > 0) {
        telegramUpdateQueue = telegramUpdateQueue.filter(
          (u) => u.update_id >= params.offset,
        );
      }

      const limit = params.limit ?? 100;
      const batch = telegramUpdateQueue
        .slice()
        .sort((a, b) => a.update_id - b.update_id)
        .slice(0, limit)
        .map((u) => deepClone(u));

      return { ok: true, data: batch };
    },

    async stopPoll(params: StopPollParams): Promise<TelegramResult<TelegramPollPayload>> {
      const injected = consumeInjectedFailure<TelegramPollPayload>('stopPoll');
      if (injected) return injected;

      const poll = sentPolls.find(
        (p) => p.chatId === params.chatId && p.messageId === params.messageId,
      );
      if (poll) {
        poll.isClosed = true;
      }

      return {
        ok: true,
        data: {
          id: poll?.pollId ?? `external_${params.messageId}`,
          question: poll?.question ?? '',
          options: (poll?.options ?? []).map((text) => ({ text, voter_count: 0 })),
          total_voter_count: 0,
          is_closed: true,
        },
      };
    },

    async sendMessage(params: SendMessageParams): Promise<TelegramResult<SendMessageResponse>> {
      const injected = consumeInjectedFailure<SendMessageResponse>('sendMessage');
      if (injected) return injected;

      const messageId = nextMessageCounter++;
      sentMessages.push({
        messageId,
        chatId: params.chatId,
        text: params.text,
        deleted: false,
        editCount: 0,
      });

      return {
        ok: true,
        data: { messageId, chatId: params.chatId },
      };
    },

    async editMessageText(
      params: EditMessageTextParams,
    ): Promise<TelegramResult<SendMessageResponse>> {
      const injected = consumeInjectedFailure<SendMessageResponse>('editMessageText');
      if (injected) return injected;

      const record = sentMessages.find(
        (m) => m.chatId === params.chatId && m.messageId === params.messageId,
      );
      if (!record || record.deleted) {
        return {
          ok: false,
          error: {
            code: 'message_not_found',
            message: 'Bad Request: message to edit not found',
            httpStatus: 400,
          },
        };
      }

      if (record.text === params.text) {
        return {
          ok: false,
          error: {
            code: 'message_not_modified',
            message: 'Bad Request: message is not modified',
            httpStatus: 400,
          },
        };
      }

      record.text = params.text;
      record.editCount += 1;

      return {
        ok: true,
        data: { messageId: record.messageId, chatId: record.chatId },
      };
    },
  };

  const store: StoreAuthAdapter = {
    subscribeAuth(
      callback: (user: AuthUser | null) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      authSubscribers.add(entry);
      callback(currentUser ? deepClone(currentUser) : null);
      return () => {
        authSubscribers.delete(entry);
      };
    },

    async signInWithGoogle(): Promise<AuthUser> {
      currentUser = deepClone(nextSignInUser);
      notifyAuth();
      return deepClone(currentUser);
    },

    async signOut(): Promise<void> {
      currentUser = null;
      notifyAuth();
    },

    subscribeV2Settings(
      callback: (settings: V2AppSettings | null) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      settingsSubscribers.add(entry);
      callback(v2Settings ? deepClone(v2Settings) : null);
      return trackProtectedSubscription(() => {
        settingsSubscribers.delete(entry);
      });
    },

    async saveV2Settings(settings: V2AppSettings): Promise<void> {
      v2Settings = deepClone(settings);
      notifySettings();
    },

    subscribeTelegramSettings(
      callback: (settings: SharedTelegramSettings) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      telegramSettingsSubscribers.add(entry);
      callback(deepClone(telegramSettings));
      return trackProtectedSubscription(() => {
        telegramSettingsSubscribers.delete(entry);
      });
    },

    async getTelegramSettings(): Promise<SharedTelegramSettings> {
      return deepClone(telegramSettings);
    },

    async saveTelegramSettings(patch: Partial<SharedTelegramSettings>): Promise<void> {
      telegramSettings = {
        ...telegramSettings,
        ...deepClone(patch),
      };
      notifyTelegramSettings();
    },

    async advanceLastUpdateId(candidateLastUpdateId: number): Promise<number> {
      return enqueueTransaction(() => {
        const next = Math.max(telegramSettings.lastUpdateId ?? 0, candidateLastUpdateId);
        telegramSettings = { ...telegramSettings, lastUpdateId: next };
        notifyTelegramSettings();
        return next;
      });
    },

    subscribeV2Polls(
      callback: (polls: V2Poll[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      pollsSubscribers.add(entry);
      callback(getSortedPolls());
      return trackProtectedSubscription(() => {
        pollsSubscribers.delete(entry);
      });
    },

    async getV2Poll(pollId: string): Promise<V2Poll | null> {
      const poll = v2PollsMap.get(pollId);
      return poll ? deepClone(poll) : null;
    },

    async saveV2Poll(poll: V2Poll): Promise<void> {
      v2PollsMap.set(poll.id, deepClone(poll));
      notifyPolls();
    },

    async updateV2PollTransaction(
      pollId: string,
      updater: (current: V2Poll | null) => V2Poll | null,
    ): Promise<V2Poll | null> {
      return enqueueTransaction(() => {
        const current = v2PollsMap.get(pollId);
        const next = updater(current ? deepClone(current) : null);
        if (!next) return null;
        v2PollsMap.set(pollId, deepClone(next));
        notifyPolls();
        return deepClone(next);
      });
    },

    async deleteV2Poll(pollId: string): Promise<void> {
      v2PollsMap.delete(pollId);
      notifyPolls();
    },

    subscribeV2Players(
      callback: (players: Player[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      playersSubscribers.add(entry);
      callback(getSortedPlayers());
      return trackProtectedSubscription(() => {
        playersSubscribers.delete(entry);
      });
    },

    async saveV2Player(player: Player): Promise<void> {
      v2PlayersMap.set(player.id, deepClone(player));
      notifyPlayers();
    },

    async deleteV2Player(playerId: string): Promise<void> {
      v2PlayersMap.delete(playerId);
      notifyPlayers();
    },

    subscribeRawUpdatesForPoll(
      pollId: string,
      callback: (updates: StoredRawUpdate[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      let set = rawUpdatesSubscribers.get(pollId);
      if (!set) {
        set = new Set();
        rawUpdatesSubscribers.set(pollId, set);
      }
      const entry = { callback, onError };
      set.add(entry);
      callback(getSortedRawUpdatesForPoll(pollId));
      return trackProtectedSubscription(() => {
        const currentSet = rawUpdatesSubscribers.get(pollId);
        currentSet?.delete(entry);
        if (currentSet && currentSet.size === 0) {
          rawUpdatesSubscribers.delete(pollId);
        }
      });
    },

    async getRawUpdatesForPoll(pollId: string): Promise<StoredRawUpdate[]> {
      return getSortedRawUpdatesForPoll(pollId);
    },

    async saveRawUpdates(updates: TelegramUpdate[]): Promise<void> {
      if (pendingRawUpdatesWriteError) {
        const err = pendingRawUpdatesWriteError;
        pendingRawUpdatesWriteError = null;
        throw err;
      }

      const touchedPollIds = new Set<string>();
      for (const update of updates) {
        const pollId = extractPollId(update);
        rawUpdatesMap.set(update.update_id, {
          ...deepClone(update),
          pollId,
          processed: false,
        });
        if (pollId) touchedPollIds.add(pollId);
      }
      notifyRawUpdatesForPolls(touchedPollIds);
    },

    async deleteRawUpdatesForPoll(pollId: string): Promise<number> {
      let deleted = 0;
      for (const [updateId, update] of Array.from(rawUpdatesMap.entries())) {
        if (update.pollId === pollId) {
          rawUpdatesMap.delete(updateId);
          deleted += 1;
        }
      }
      notifyRawUpdatesForPolls(new Set([pollId]));
      return deleted;
    },

    subscribeLegacyPolls(
      callback: (polls: LegacyPoll[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const entry = { callback, onError };
      legacyPollsSubscribers.add(entry);
      callback(getSortedLegacyPolls());
      return trackProtectedSubscription(() => {
        legacyPollsSubscribers.delete(entry);
      });
    },

    async saveLegacyPoll(poll: LegacyPoll): Promise<void> {
      legacyPollsMap.set(poll.id, deepClone(poll));
      notifyLegacyPolls();
    },

    async deleteLegacyPoll(pollId: string): Promise<void> {
      if (legacyPollsMap.delete(pollId)) {
        notifyLegacyPolls();
      }
    },
  };

  const controls: InMemoryAdapterControls = {
    setAuthUser(user: AuthUser | null) {
      currentUser = user ? deepClone(user) : null;
      notifyAuth();
    },
    setNextSignInUser(user: AuthUser) {
      nextSignInUser = deepClone(user);
    },
    getProtectedSubscriptionCount() {
      return activeProtectedSubscriptions;
    },
    getTotalProtectedSubscriptionAttempts() {
      return totalProtectedSubscriptionAttempts;
    },
    failNextRawUpdatesWrite(error: Error) {
      pendingRawUpdatesWriteError = error;
    },
    emitSubscriptionError(
      stream: InMemorySubscriptionStream,
      error: Error,
      pollId?: string,
    ) {
      if (stream === 'auth') {
        for (const entry of Array.from(authSubscribers)) entry.onError?.(error);
      } else if (stream === 'v2Settings') {
        for (const entry of Array.from(settingsSubscribers)) entry.onError?.(error);
      } else if (stream === 'telegramSettings') {
        for (const entry of Array.from(telegramSettingsSubscribers)) entry.onError?.(error);
      } else if (stream === 'v2Polls') {
        for (const entry of Array.from(pollsSubscribers)) entry.onError?.(error);
      } else if (stream === 'v2Players') {
        for (const entry of Array.from(playersSubscribers)) entry.onError?.(error);
      } else if (stream === 'rawUpdates') {
        if (pollId !== undefined) {
          const set = rawUpdatesSubscribers.get(pollId);
          if (set) {
            for (const entry of Array.from(set)) entry.onError?.(error);
          }
        } else {
          for (const set of Array.from(rawUpdatesSubscribers.values())) {
            for (const entry of Array.from(set)) entry.onError?.(error);
          }
        }
      } else if (stream === 'legacyPolls') {
        for (const entry of Array.from(legacyPollsSubscribers)) entry.onError?.(error);
      }
    },
    enqueueTelegramUpdate(update: TelegramUpdate) {
      telegramUpdateQueue.push(deepClone(update));
    },
    deleteTelegramMessage(chatId: string, messageId: number) {
      const record = sentMessages.find(
        (m) => m.chatId === chatId && m.messageId === messageId,
      );
      if (record) {
        record.deleted = true;
      }
    },
    failNextTelegramCall(method: keyof TelegramAdapter, error: TelegramError) {
      const existing = pendingTelegramFailures.get(method) ?? [];
      existing.push(error);
      pendingTelegramFailures.set(method, existing);
    },
    getSentPolls() {
      return deepClone(sentPolls);
    },
    getSentMessages() {
      return deepClone(sentMessages);
    },
  };

  return { telegram, store, controls };
}
