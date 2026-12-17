import type { RuntimeAdapters } from '../adapters/types';
import { deleteLegacyPollMirror } from '../legacyBridge';
import type { Player, V2Poll } from '../types';
import { stopAndSnapshotPoll, type VoteSyncController } from './voteSync';

export type ArchivePollResult =
  | { ok: true; poll: V2Poll }
  | { ok: false; error: string };

export interface ArchivePollOptions {
  syncController?: VoteSyncController;
  knownPolls?: readonly V2Poll[];
  now?: () => number;
  directoryPlayers?: readonly Player[];
  getDirectoryPlayers?: () => readonly Player[];
}

export type PermanentDeletePollResult =
  | { ok: true; deletedUpdatesCount: number }
  | { ok: false; error: string };

/**
 * Archives a poll in `v2Polls`.
 * If the poll is currently `Live`, stops voting in Telegram first, runs a final vote sync,
 * freezes continuous FCFS votes onto `v2Polls` (and mirrors the stopped poll to legacy `polls`),
 * and only then sets `archived: true` in the `Stopped` Poll Stage.
 */
export async function archivePoll(
  adapters: RuntimeAdapters,
  poll: V2Poll,
  options?: ArchivePollOptions,
): Promise<ArchivePollResult> {
  const now = options?.now ?? (() => Date.now());

  let latest: V2Poll | null;
  try {
    latest = await adapters.store.getV2Poll(poll.id);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load poll from store.',
    };
  }

  if (!latest) {
    return {
      ok: false,
      error: 'Poll no longer exists.',
    };
  }

  if (latest.archived) {
    return { ok: true, poll: latest };
  }

  if (latest.stage === 'live') {
    const stopResult = await stopAndSnapshotPoll(adapters, latest, {
      syncController: options?.syncController,
      knownPolls: options?.knownPolls,
      now,
      directoryPlayers: options?.directoryPlayers,
      getDirectoryPlayers: options?.getDirectoryPlayers,
    });
    if (!stopResult.ok) {
      return { ok: false, error: stopResult.error };
    }
  }

  try {
    const archivedPoll = await adapters.store.updateV2PollTransaction(poll.id, (current) => {
      if (!current) {
        return null;
      }
      if (current.stage === 'live') {
        return null;
      }
      if (current.archived) {
        return current;
      }
      return {
        ...current,
        archived: true,
        archivedAt: now(),
      };
    });

    if (!archivedPoll) {
      return {
        ok: false,
        error: 'Unable to archive poll because it could not be updated in the store.',
      };
    }

    return { ok: true, poll: archivedPoll };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to archive poll.',
    };
  }
}

/**
 * Returns (unarchives) an archived poll back to Active Polls, preserving its
 * `Stopped` or `Finalized` Poll Stage.
 */
export async function unarchivePoll(
  adapters: RuntimeAdapters,
  pollId: string,
): Promise<ArchivePollResult> {
  try {
    const restoredPoll = await adapters.store.updateV2PollTransaction(pollId, (current) => {
      if (!current) {
        return null;
      }
      const { archivedAt: _removed, ...rest } = current;
      return {
        ...rest,
        archived: false,
      };
    });

    if (!restoredPoll) {
      return {
        ok: false,
        error: 'Poll no longer exists.',
      };
    }

    return { ok: true, poll: restoredPoll };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to return poll to Active Polls.',
    };
  }
}

/**
 * Permanently deletes an archived poll, all matching `rawUpdates` documents, and any
 * mirrored/imported legacy `polls/{id}` document via `legacyBridge`.
 * Deletes `rawUpdates` first via `store.deleteRawUpdatesForPoll` (which chunks batches safely
 * under Firestore's 500-op limit), then removes `v2Polls/{id}`, then cleans up legacy `polls/{id}`.
 */
export async function permanentlyDeleteArchivedPoll(
  adapters: RuntimeAdapters,
  poll: Pick<V2Poll, 'id' | 'archived'>,
): Promise<PermanentDeletePollResult> {
  if (!poll.archived) {
    return {
      ok: false,
      error: 'Only archived polls can be permanently deleted.',
    };
  }

  let latest: V2Poll | null;
  try {
    latest = await adapters.store.getV2Poll(poll.id);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to verify poll state before deletion.',
    };
  }

  if (!latest) {
    return {
      ok: false,
      error: 'Poll no longer exists.',
    };
  }

  if (!latest.archived) {
    return {
      ok: false,
      error: 'This poll was returned to Active Polls and is no longer archived.',
    };
  }

  try {
    const deletedUpdatesCount = await adapters.store.deleteRawUpdatesForPoll(poll.id);
    await adapters.store.deleteV2Poll(poll.id);
    await deleteLegacyPollMirror(adapters.store, poll.id);
    return { ok: true, deletedUpdatesCount };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to permanently delete poll.',
    };
  }
}
