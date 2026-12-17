import type { RuntimeAdapters, TelegramError } from '../adapters/types';
import { mirrorStoppedPollToLegacy } from '../legacyBridge';
import type { Player, TelegramUpdate, V2Poll } from '../types';
import { buildStoppedPollSnapshot } from './fcfsReplay';

const GET_UPDATES_PAGE_LIMIT = 100;
const ALLOWED_UPDATES = ['poll', 'poll_answer'];
const MAX_PAGES_PER_SYNC = 50;

export type VoteSyncStatus = 'synced' | 'skipped_in_flight' | 'no_bot_token' | 'error';

export interface VoteSyncResult {
  status: VoteSyncStatus;
  fetchedCount: number;
  externallyClosedPollIds: string[];
  error?: string;
}

export interface SyncUpdatesOptions {
  /** If true, wait for any currently running sync to finish, then execute a fresh sync. */
  waitForInFlight?: boolean;
  /** Poll IDs to exclude from automatic external-close snapshotting during this sync pass. */
  skipAutoClosePollIds?: ReadonlySet<string>;
  /** Central Player Directory entries used to preserve custom names and edited handles on auto-close. */
  directoryPlayers?: readonly Player[];
}

export interface VoteSyncController {
  syncUpdates(
    knownPolls: readonly V2Poll[],
    options?: SyncUpdatesOptions,
  ): Promise<VoteSyncResult>;
  isInFlight(): boolean;
  waitForIdle?(): Promise<void>;
}

export type StopAndSnapshotPollResult =
  | { ok: true; poll: V2Poll; legacyMirrorError?: string }
  | { ok: false; error: string };

export interface VoteSyncControllerOptions {
  now?: () => number;
  /** Invoked with newly fetched `poll_answer` updates belonging to known `v2Polls` after persistence. */
  onPollAnswerUpdates?: (updates: TelegramUpdate[]) => void;
  /** Optional accessor returning current Central Player Directory entries. */
  getDirectoryPlayers?: () => readonly Player[];
}

export interface StopAndSnapshotPollOptions {
  syncController?: VoteSyncController;
  knownPolls?: readonly V2Poll[];
  now?: () => number;
  directoryPlayers?: readonly Player[];
  getDirectoryPlayers?: () => readonly Player[];
}

function isPollClosedOrDeletedError(error: TelegramError): boolean {
  if (error.code === 'message_not_found') {
    return true;
  }
  const normalized = error.message.toLowerCase();
  return (
    normalized.includes('poll has already been closed') ||
    normalized.includes('message not found') ||
    normalized.includes('message_id_invalid') ||
    normalized.includes('message to stop not found')
  );
}

/**
 * Freezes a Live poll from its persisted `rawUpdates` into the `Stopped` Poll Stage
 * inside a store transaction, then mirrors the stopped snapshot to legacy `polls`.
 *
 * Returns the newly stopped `V2Poll`, or `null` if the poll no longer exists or is no longer `live`.
 */
export async function snapshotPollAsStopped(
  adapters: RuntimeAdapters,
  poll: Pick<V2Poll, 'id'>,
  options?: {
    now?: () => number;
    onLegacyMirrorError?: (error: string) => void;
    directoryPlayers?: readonly Player[];
    getDirectoryPlayers?: () => readonly Player[];
  },
): Promise<V2Poll | null> {
  const now = options?.now ?? (() => Date.now());
  const rawUpdates = await adapters.store.getRawUpdatesForPoll(poll.id);
  const directoryPlayers = options?.getDirectoryPlayers?.() ?? options?.directoryPlayers;

  const stoppedPoll = await adapters.store.updateV2PollTransaction(poll.id, (current) => {
    if (!current || current.stage !== 'live') {
      return null;
    }
    return buildStoppedPollSnapshot(current, rawUpdates, now(), { directoryPlayers });
  });

  if (!stoppedPoll) {
    return null;
  }

  try {
    await mirrorStoppedPollToLegacy(adapters.store, stoppedPoll);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to mirror stopped poll to legacy polls.';
    options?.onLegacyMirrorError?.(message);
  }
  return stoppedPoll;
}

async function runPaginatedSync(
  adapters: RuntimeAdapters,
  knownPolls: readonly V2Poll[],
  now: () => number,
  skipAutoClosePollIds?: ReadonlySet<string>,
  onPollAnswerUpdates?: (updates: TelegramUpdate[]) => void,
  getDirectoryPlayers?: () => readonly Player[] | undefined,
): Promise<VoteSyncResult> {
  let fetchedCount = 0;
  const externallyClosedPollIds: string[] = [];

  try {
    const telegramSettings = await adapters.store.getTelegramSettings();
    const botToken = telegramSettings.tgBotToken.trim();
    if (!botToken) {
      return {
        status: 'no_bot_token',
        fetchedCount: 0,
        externallyClosedPollIds: [],
      };
    }

    let currentLastUpdateId = telegramSettings.lastUpdateId ?? 0;
    const externallyClosedCandidateIds = new Set<string>();

    const knownPollIds = new Set(knownPolls.map((poll) => poll.id));
    const knownLivePollsById = new Map<string, V2Poll>();
    for (const poll of knownPolls) {
      if (poll.stage === 'live') {
        knownLivePollsById.set(poll.id, poll);
      }
    }

    for (let page = 0; page < MAX_PAGES_PER_SYNC; page += 1) {
      const offset = currentLastUpdateId > 0 ? currentLastUpdateId + 1 : 0;
      const response = await adapters.telegram.getUpdates({
        botToken,
        offset,
        limit: GET_UPDATES_PAGE_LIMIT,
        allowedUpdates: ALLOWED_UPDATES,
      });

      if (!response.ok) {
        return {
          status: 'error',
          fetchedCount,
          externallyClosedPollIds: [],
          error: response.error.message,
        };
      }

      const batch: TelegramUpdate[] = response.data;
      if (batch.length === 0) {
        break;
      }

      // Persist rawUpdates BEFORE advancing lastUpdateId so failed writes never lose updates.
      await adapters.store.saveRawUpdates(batch);

      const pageMaxUpdateId = Math.max(...batch.map((update) => update.update_id));
      currentLastUpdateId = await adapters.store.advanceLastUpdateId(pageMaxUpdateId);
      fetchedCount += batch.length;

      // Only react to updates belonging to known polls in v2Polls; ignore unknown external polls.
      const pagePollAnswers: TelegramUpdate[] = [];
      for (const update of batch) {
        if (update.poll_answer && knownPollIds.has(update.poll_answer.poll_id)) {
          pagePollAnswers.push(update);
        }
        if (
          update.poll?.is_closed &&
          knownLivePollsById.has(update.poll.id) &&
          !skipAutoClosePollIds?.has(update.poll.id)
        ) {
          externallyClosedCandidateIds.add(update.poll.id);
        }
      }

      if (pagePollAnswers.length > 0 && onPollAnswerUpdates) {
        onPollAnswerUpdates(pagePollAnswers);
      }

      if (batch.length < GET_UPDATES_PAGE_LIMIT) {
        break;
      }
    }

    for (const pollId of externallyClosedCandidateIds) {
      const targetPoll = knownLivePollsById.get(pollId);
      if (!targetPoll) continue;
      const stopped = await snapshotPollAsStopped(adapters, targetPoll, {
        now,
        directoryPlayers: getDirectoryPlayers?.(),
      });
      if (stopped) {
        externallyClosedPollIds.push(pollId);
      }
    }

    return {
      status: 'synced',
      fetchedCount,
      externallyClosedPollIds,
    };
  } catch (err) {
    return {
      status: 'error',
      fetchedCount,
      externallyClosedPollIds,
      error: err instanceof Error ? err.message : 'Failed to sync Telegram votes.',
    };
  }
}

/**
 * Creates a stateful vote sync controller enforcing an in-flight lock so overlapping
 * triggers (30s interval, visibility return, tab mount, Refresh Results) never race.
 */
export function createVoteSyncController(
  adapters: RuntimeAdapters,
  options?: VoteSyncControllerOptions,
): VoteSyncController {
  const now = options?.now ?? (() => Date.now());
  const onPollAnswerUpdates = options?.onPollAnswerUpdates;
  let inFlightPromise: Promise<VoteSyncResult> | null = null;

  const waitForIdle = async (): Promise<void> => {
    while (inFlightPromise) {
      await inFlightPromise.catch(() => undefined);
    }
  };

  const syncUpdates = async (
    knownPolls: readonly V2Poll[],
    syncOptions?: SyncUpdatesOptions,
  ): Promise<VoteSyncResult> => {
    if (inFlightPromise) {
      if (!syncOptions?.waitForInFlight) {
        return {
          status: 'skipped_in_flight',
          fetchedCount: 0,
          externallyClosedPollIds: [],
        };
      }
      while (inFlightPromise) {
        await inFlightPromise.catch(() => undefined);
      }
    }

    const promise = runPaginatedSync(
      adapters,
      knownPolls,
      now,
      syncOptions?.skipAutoClosePollIds,
      onPollAnswerUpdates,
      () => syncOptions?.directoryPlayers ?? options?.getDirectoryPlayers?.(),
    );
    inFlightPromise = promise;

    try {
      return await promise;
    } finally {
      if (inFlightPromise === promise) {
        inFlightPromise = null;
      }
    }
  };

  return {
    syncUpdates,
    isInFlight: () => inFlightPromise !== null,
    waitForIdle,
  };
}

/**
 * Stops a Live poll in Telegram (targeting the poll's bound `chatId`), runs a final
 * `getUpdates` refresh, freezes the replayed continuous FCFS voters onto `v2Polls`,
 * transitions Poll Stage to `Stopped`, and mirrors the stopped snapshot to legacy `polls`.
 *
 * Designed for direct reuse by both Stop Poll (#6) and Archive a Live Poll (#7).
 */
export async function stopAndSnapshotPoll(
  adapters: RuntimeAdapters,
  poll: V2Poll,
  options?: StopAndSnapshotPollOptions,
): Promise<StopAndSnapshotPollResult> {
  if (poll.stage !== 'live') {
    return { ok: true, poll };
  }

  try {
    const telegramSettings = await adapters.store.getTelegramSettings();
    const botToken = telegramSettings.tgBotToken.trim();
    if (!botToken) {
      return {
        ok: false,
        error: 'Telegram Bot Token is not configured in Settings.',
      };
    }

    const stopResponse = await adapters.telegram.stopPoll({
      botToken,
      chatId: poll.chatId,
      messageId: poll.messageId,
    });

    if (!stopResponse.ok && !isPollClosedOrDeletedError(stopResponse.error)) {
      return {
        ok: false,
        error: stopResponse.error.message,
      };
    }

    const controller = options?.syncController ?? createVoteSyncController(adapters, options);
    const knownPolls = options?.knownPolls ?? [poll];

    const directoryPlayers = options?.getDirectoryPlayers?.() ?? options?.directoryPlayers;
    const finalSync = await controller.syncUpdates(knownPolls, {
      waitForInFlight: true,
      skipAutoClosePollIds: new Set([poll.id]),
      ...(directoryPlayers ? { directoryPlayers } : {}),
    });

    if (finalSync.status === 'error') {
      return {
        ok: false,
        error: finalSync.error ?? 'Failed to sync final votes after stopping poll.',
      };
    }

    let legacyMirrorError: string | undefined;
    const stoppedPoll = await snapshotPollAsStopped(adapters, poll, {
      now: options?.now,
      directoryPlayers: options?.directoryPlayers,
      getDirectoryPlayers: options?.getDirectoryPlayers,
      onLegacyMirrorError: (message) => {
        legacyMirrorError = message;
      },
    });
    if (stoppedPoll) {
      return {
        ok: true,
        poll: stoppedPoll,
        ...(legacyMirrorError ? { legacyMirrorError } : {}),
      };
    }

    // Poll was already stopped concurrently by another tab; return latest snapshot via read-only tx.
    let latestPoll: V2Poll | null = null;
    await adapters.store.updateV2PollTransaction(poll.id, (current) => {
      latestPoll = current;
      return null;
    });

    return {
      ok: true,
      poll: latestPoll ?? { ...poll, stage: 'stopped' },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to stop poll.',
    };
  }
}
