import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Download,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  Send,
  Settings,
  ShieldAlert,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { RuntimeAdapters } from './adapters/types';
import { useEscapeKey, useModalDialog } from './hooks/useEscapeKey';
import { ActivePollsTab } from './components/ActivePollsTab';
import { ConfirmModal } from './components/ConfirmModal';
import {
  CreatePollTab,
  createInitialPollDraft,
  type CreatePollDraftState,
} from './components/CreatePollTab';
import { ImportLegacyModal } from './components/ImportLegacyModal';
import { ManagePlayersModal } from './components/ManagePlayersModal';
import { PaymentTrackerView } from './components/PaymentTrackerView';
import { PollDetailModal } from './components/PollDetailModal';
import { PublishPreviewSection } from './components/PublishPreviewSection';
import { RosterPreparationView } from './components/RosterPreparationView';
import { SettingsModal } from './components/SettingsModal';
import { DEFAULT_V2_SETTINGS, isAllowlistedUser } from './constants';
import { projectPollVotes, type PollVoteProjection } from './domain/fcfsReplay';
import {
  addPaymentSummaryRow,
  removePaymentSummaryRow,
  resendPaymentSummary,
  retryPaymentSummarySync,
  togglePaymentRowPaid,
  updatePaymentSummaryHeader,
  updatePaymentSummaryRow,
} from './domain/paymentTracker';
import {
  applyPlayerMutationPlan,
  createManualPlayerRecord,
  extractTelegramVoterCandidatesFromUpdates,
  planTelegramVoterReconciliation,
  reconcileTelegramVotersToStore,
  type CreateManualPlayerInput,
  type CreateManualPlayerResult,
  type PlayerDirectoryMutationPlan,
} from './domain/playerDirectory';
import {
  archivePoll,
  permanentlyDeleteArchivedPoll,
  unarchivePoll,
} from './domain/pollArchive';
import { publishPoll, type PublishPollResult } from './domain/publishPoll';
import {
  reconcileSettingsWithPlayerMutation,
  resolveV2Settings,
} from './domain/settings';
import {
  createVoteSyncController,
  snapshotPollAsStopped,
  stopAndSnapshotPoll,
  type StopAndSnapshotPollResult,
} from './domain/voteSync';
import {
  filterImportableLegacyPolls,
  importLegacyPoll,
} from './legacyBridge';
import type {
  AuthUser,
  LegacyPoll,
  Player,
  SharedTelegramSettings,
  StoredRawUpdate,
  TelegramUpdate,
  V2AppSettings,
  V2Poll,
} from './types';

const AUTO_REFRESH_INTERVAL_MS = 30_000;
const MAX_VOTER_RECONCILE_RETRIES = 5;
const VOTER_RECONCILE_RETRY_BASE_MS = 1000;

export interface V2AppProps {
  adapters: RuntimeAdapters;
}

type MainTab = 'polls' | 'create';
type PollListView = 'active' | 'archived';

interface PendingArchiveAction {
  kind: 'archive' | 'delete';
  poll: V2Poll;
}

function SettingsLoadingModal({
  error,
  onClose,
}: {
  error: string | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(onClose, true);
  useModalDialog(dialogRef);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Loading settings"
      tabIndex={-1}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-neutral-200 max-w-md w-full overflow-hidden">
        <div className="px-6 py-4 border-b border-neutral-100 flex items-center justify-between gap-3">
          <h3 className="text-base font-bold text-neutral-900">Settings</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-full text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error ? (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <div>
                <p className="font-semibold">Failed to load settings</p>
                <p className="mt-0.5 text-red-600">{error}</p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 text-sm font-medium text-neutral-600">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
              <span>Loading settings...</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function V2Workspace({
  adapters,
  user,
  authSubscriptionError,
  onSignOut,
}: {
  adapters: RuntimeAdapters;
  user: AuthUser;
  authSubscriptionError: string | null;
  onSignOut: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<MainTab>('polls');
  const [pollView, setPollView] = useState<PollListView>('active');
  const [showSettings, setShowSettings] = useState(false);
  const [showPlayers, setShowPlayers] = useState(false);
  const [showImportLegacy, setShowImportLegacy] = useState(false);
  const [polls, setPolls] = useState<V2Poll[]>([]);
  const [pollsLoaded, setPollsLoaded] = useState(false);
  const [players, setPlayers] = useState<Player[]>([]);
  const [playersLoaded, setPlayersLoaded] = useState(false);
  const [reconcileTick, setReconcileTick] = useState(0);
  const [legacyPolls, setLegacyPolls] = useState<LegacyPoll[]>([]);
  const [rawUpdatesByPoll, setRawUpdatesByPoll] = useState<Record<string, StoredRawUpdate[]>>({});
  const [selectedPollId, setSelectedPollId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingArchiveAction | null>(null);
  const [isConfirmingAction, setIsConfirmingAction] = useState(false);
  const [confirmActionError, setConfirmActionError] = useState<string | null>(null);
  const [unarchivingPollId, setUnarchivingPollId] = useState<string | null>(null);
  const [unarchiveError, setUnarchiveError] = useState<string | null>(null);
  const [isPublishingPoll, setIsPublishingPoll] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [appSettings, setAppSettings] = useState<V2AppSettings | null>(null);
  const [telegramSettings, setTelegramSettings] = useState<SharedTelegramSettings | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [telegramLoaded, setTelegramLoaded] = useState(false);
  const [createPollDraft, setCreatePollDraft] = useState<CreatePollDraftState>(() =>
    createInitialPollDraft(DEFAULT_V2_SETTINGS.defaultPollQuestion),
  );
  const [subscriptionErrors, setSubscriptionErrors] = useState<Record<string, string>>({});

  const setSubscriptionError = useCallback((key: string, message: string | null) => {
    setSubscriptionErrors((prev) => {
      if (message === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === message) return prev;
      return { ...prev, [key]: message };
    });
  }, []);

  const pollsRef = useRef<V2Poll[]>(polls);
  pollsRef.current = polls;
  const playersRef = useRef<Player[]>(players);
  playersRef.current = players;
  const isMountedRef = useRef(true);
  const autoClosingPollIdsRef = useRef<Set<string>>(new Set());
  const reconcilingPlayersRef = useRef(false);
  const seenRawUpdateIdsRef = useRef<Set<number>>(new Set());
  const initializedRawUpdatePollsRef = useRef<Set<string>>(new Set());
  const pendingVoterUpdatesRef = useRef<TelegramUpdate[]>([]);
  const reconcileRetryTimerRef = useRef<number | null>(null);
  const reconcileRetryCountRef = useRef(0);
  const settingsLoadedRef = useRef(false);
  settingsLoadedRef.current = settingsLoaded;

  const enqueueNewVoterUpdates = useCallback((updates: readonly TelegramUpdate[]) => {
    let added = false;
    for (const update of updates) {
      if (!update.poll_answer) continue;
      if (seenRawUpdateIdsRef.current.has(update.update_id)) continue;
      seenRawUpdateIdsRef.current.add(update.update_id);
      pendingVoterUpdatesRef.current.push(update);
      added = true;
    }
    if (added && isMountedRef.current) {
      reconcileRetryCountRef.current = 0;
      if (reconcileRetryTimerRef.current !== null) {
        window.clearTimeout(reconcileRetryTimerRef.current);
        reconcileRetryTimerRef.current = null;
      }
      setReconcileTick((prev) => prev + 1);
    }
  }, []);

  const syncController = useMemo(
    () =>
      createVoteSyncController(adapters, {
        onPollAnswerUpdates: enqueueNewVoterUpdates,
        getDirectoryPlayers: () => playersRef.current,
      }),
    [adapters, enqueueNewVoterUpdates],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (reconcileRetryTimerRef.current !== null) {
        window.clearTimeout(reconcileRetryTimerRef.current);
        reconcileRetryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    seenRawUpdateIdsRef.current.clear();
    initializedRawUpdatePollsRef.current.clear();
    pendingVoterUpdatesRef.current = [];
    setPollsLoaded(false);
    setPlayersLoaded(false);
    setSettingsLoaded(false);
    setTelegramLoaded(false);
    setSubscriptionErrors({});

    const formatSubError = (label: string, error: Error) =>
      error.message ? `${label}: ${error.message}` : `${label} subscription failed.`;

    const unsubPolls = adapters.store.subscribeV2Polls(
      (nextPolls) => {
        setPolls(nextPolls);
        setPollsLoaded(true);
        setSubscriptionError('v2Polls', null);
      },
      (error) => {
        setPollsLoaded(true);
        setSubscriptionError('v2Polls', formatSubError('Polls', error));
      },
    );
    const unsubPlayers = adapters.store.subscribeV2Players(
      (next) => {
        setPlayers(next);
        setPlayersLoaded(true);
        setSubscriptionError('v2Players', null);
      },
      (error) => {
        setPlayersLoaded(true);
        setSubscriptionError('v2Players', formatSubError('Players', error));
      },
    );
    const unsubLegacyPolls = adapters.store.subscribeLegacyPolls(
      (next) => {
        setLegacyPolls(next);
        setSubscriptionError('legacyPolls', null);
      },
      (error) => {
        setSubscriptionError('legacyPolls', formatSubError('Legacy polls', error));
      },
    );
    const unsubSettings = adapters.store.subscribeV2Settings(
      (next) => {
        setAppSettings(next);
        setSettingsLoaded(true);
        setSubscriptionError('v2Settings', null);
      },
      (error) => {
        setSubscriptionError('v2Settings', formatSubError('App settings', error));
      },
    );
    const unsubTelegram = adapters.store.subscribeTelegramSettings(
      (next) => {
        setTelegramSettings(next);
        setTelegramLoaded(true);
        setSubscriptionError('telegramSettings', null);
      },
      (error) => {
        setSubscriptionError('telegramSettings', formatSubError('Telegram settings', error));
      },
    );

    return () => {
      unsubPolls();
      unsubPlayers();
      unsubLegacyPolls();
      unsubSettings();
      unsubTelegram();
    };
  }, [adapters, setSubscriptionError]);

  const effectiveSettings = resolveV2Settings(appSettings);
  const effectiveSettingsRef = useRef<V2AppSettings>(effectiveSettings);
  effectiveSettingsRef.current = effectiveSettings;

  const reconcileSettingsAfterPlayerMutation = useCallback(
    async (upserts: readonly Player[], deleteIds: readonly string[]) => {
      if (!settingsLoadedRef.current) return;
      const nextSettings = reconcileSettingsWithPlayerMutation(
        effectiveSettingsRef.current,
        upserts,
        deleteIds,
      );
      if (nextSettings) {
        await adapters.store.saveV2Settings(nextSettings);
      }
    },
    [adapters.store],
  );
  const areSettingsReady = settingsLoaded && telegramLoaded;
  const settingsLoadError = useMemo(() => {
    const messages = [
      subscriptionErrors.v2Settings,
      subscriptionErrors.telegramSettings,
    ].filter((msg): msg is string => Boolean(msg));
    return messages.length > 0 ? messages.join(' ') : null;
  }, [subscriptionErrors.telegramSettings, subscriptionErrors.v2Settings]);
  const workspaceSubscriptionErrors = useMemo(() => {
    const messages = Object.values(subscriptionErrors);
    if (authSubscriptionError) {
      messages.unshift(`Authentication: ${authSubscriptionError}`);
    }
    return messages;
  }, [authSubscriptionError, subscriptionErrors]);
  const hasBotToken = Boolean(telegramSettings?.tgBotToken?.trim());
  const activePolls = useMemo(() => polls.filter((poll) => !poll.archived), [polls]);
  const archivedPolls = useMemo(() => polls.filter((poll) => poll.archived), [polls]);
  const displayedPolls = pollView === 'active' ? activePolls : archivedPolls;
  const importableLegacyPolls = useMemo(
    () => filterImportableLegacyPolls(legacyPolls, polls),
    [legacyPolls, polls],
  );
  const defaultLegacyImportChatId =
    telegramSettings?.tgChatId?.trim() || effectiveSettings.activeChatId;
  const livePollIds = useMemo(
    () => activePolls.filter((poll) => poll.stage === 'live').map((poll) => poll.id),
    [activePolls],
  );
  const livePollIdsKey = livePollIds.join(',');
  const hasLivePolls = livePollIds.length > 0;

  // Subscribe to shared rawUpdates ONLY for Live non-archived polls; detaches automatically on Stop/Archive.
  // The first snapshot per pollId records already-persisted update_ids without re-reconciling
  // them into v2Players (preventing reload resurrection or @handle reversion). Subsequent
  // snapshots enqueue any newly observed poll_answer updates (e.g., synced by another tab).
  useEffect(() => {
    if (!livePollIdsKey) {
      return;
    }

    const ids = livePollIdsKey.split(',');
    const unsubscribes = ids.map((pollId) =>
      adapters.store.subscribeRawUpdatesForPoll(
        pollId,
        (updates) => {
          setSubscriptionError(`rawUpdates:${pollId}`, null);
          if (!initializedRawUpdatePollsRef.current.has(pollId)) {
            initializedRawUpdatePollsRef.current.add(pollId);
            for (const update of updates) {
              if (update.poll_answer) {
                seenRawUpdateIdsRef.current.add(update.update_id);
              }
            }
          } else {
            enqueueNewVoterUpdates(updates);
          }
          setRawUpdatesByPoll((prev) => ({
            ...prev,
            [pollId]: updates,
          }));
        },
        (error) => {
          setSubscriptionError(
            `rawUpdates:${pollId}`,
            error.message
              ? `Vote stream (${pollId}): ${error.message}`
              : `Vote stream (${pollId}) failed.`,
          );
        },
      ),
    );

    return () => {
      for (const unsub of unsubscribes) {
        unsub();
      }
      for (const pollId of ids) {
        setSubscriptionError(`rawUpdates:${pollId}`, null);
      }
    };
  }, [adapters, enqueueNewVoterUpdates, livePollIdsKey, setSubscriptionError]);

  const projectionsByPollId = useMemo<Record<string, PollVoteProjection>>(() => {
    const map: Record<string, PollVoteProjection> = {};
    for (const poll of polls) {
      map[poll.id] = projectPollVotes(poll, rawUpdatesByPoll[poll.id] ?? [], {
        directoryPlayers: players,
      });
    }
    return map;
  }, [polls, rawUpdatesByPoll, players]);

  // Auto-upsert genuinely NEW Telegram poll voters into the Central Player Directory (`v2Players`)
  // and automatically merge matching manual Player @handles without duplicates.
  // Historical v2Polls snapshots and already-persisted rawUpdates from before mount are never
  // replayed, so deleted Players stay deleted and organizer-edited @handles persist across reloads.
  useEffect(() => {
    if (!playersLoaded || reconcilingPlayersRef.current) {
      return;
    }
    if (pendingVoterUpdatesRef.current.length === 0) {
      return;
    }

    const queuedUpdates = pendingVoterUpdatesRef.current;
    pendingVoterUpdatesRef.current = [];

    const candidates = extractTelegramVoterCandidatesFromUpdates(queuedUpdates);
    if (candidates.length === 0) {
      return;
    }

    const plan = planTelegramVoterReconciliation(players, candidates);
    if (plan.upserts.length === 0 && plan.deleteIds.length === 0) {
      return;
    }

    reconcilingPlayersRef.current = true;
    void reconcileTelegramVotersToStore(adapters.store, players, candidates)
      .then(async (executedPlan) => {
        reconcileRetryCountRef.current = 0;
        if (executedPlan.upserts.length > 0 || executedPlan.deleteIds.length > 0) {
          await reconcileSettingsAfterPlayerMutation(
            executedPlan.upserts,
            executedPlan.deleteIds,
          );
        }
        if (pendingVoterUpdatesRef.current.length > 0 && isMountedRef.current) {
          setReconcileTick((prev) => prev + 1);
        }
      })
      .catch(() => {
        pendingVoterUpdatesRef.current = [
          ...queuedUpdates,
          ...pendingVoterUpdatesRef.current,
        ];
        reconcileRetryCountRef.current += 1;
        if (
          isMountedRef.current &&
          reconcileRetryCountRef.current <= MAX_VOTER_RECONCILE_RETRIES &&
          reconcileRetryTimerRef.current === null
        ) {
          const delayMs = Math.min(
            10_000,
            VOTER_RECONCILE_RETRY_BASE_MS * 2 ** (reconcileRetryCountRef.current - 1),
          );
          reconcileRetryTimerRef.current = window.setTimeout(() => {
            reconcileRetryTimerRef.current = null;
            if (isMountedRef.current) {
              setReconcileTick((prev) => prev + 1);
            }
          }, delayMs);
        }
      })
      .finally(() => {
        reconcilingPlayersRef.current = false;
      });
  }, [adapters.store, players, playersLoaded, reconcileSettingsAfterPlayerMutation, reconcileTick]);

  // If a Live poll's rawUpdates already contain an external poll.is_closed event, auto-freeze it.
  useEffect(() => {
    for (const poll of activePolls) {
      if (poll.stage !== 'live') continue;
      const projection = projectionsByPollId[poll.id];
      if (!projection?.isClosedExternally) continue;
      if (autoClosingPollIdsRef.current.has(poll.id)) continue;

      autoClosingPollIdsRef.current.add(poll.id);
      void snapshotPollAsStopped(adapters, poll, {
        getDirectoryPlayers: () => playersRef.current,
      }).finally(() => {
        autoClosingPollIdsRef.current.delete(poll.id);
      });
    }
  }, [activePolls, adapters, projectionsByPollId]);

  const handleRefreshPolls = useCallback(async () => {
    if (!hasBotToken) return;
    setIsRefreshing(true);
    try {
      const result = await syncController.syncUpdates(pollsRef.current);
      if (!isMountedRef.current) return;
      if (result.status === 'synced') {
        setSyncError(null);
      } else if (result.status === 'error') {
        setSyncError(result.error ?? 'Failed to sync Telegram votes.');
      } else if (result.status === 'skipped_in_flight') {
        await syncController.waitForIdle?.();
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setSyncError(err instanceof Error ? err.message : 'Failed to sync Telegram votes.');
    } finally {
      if (isMountedRef.current && !syncController.isInFlight()) {
        setIsRefreshing(false);
      }
    }
  }, [hasBotToken, syncController]);

  // Sync on entering Active Polls tab when Live polls exist and bot token is ready.
  useEffect(() => {
    if (activeTab !== 'polls' || !telegramLoaded || !hasBotToken || !hasLivePolls) {
      return;
    }
    void handleRefreshPolls();
  }, [activeTab, telegramLoaded, hasBotToken, hasLivePolls, handleRefreshPolls]);

  // Auto-sync every 30s and on tab visibility return while any poll is Live.
  useEffect(() => {
    if (!telegramLoaded || !hasBotToken || !hasLivePolls) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void handleRefreshPolls();
    }, AUTO_REFRESH_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void handleRefreshPolls();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [telegramLoaded, hasBotToken, hasLivePolls, handleRefreshPolls]);

  const handleStopPoll = useCallback(
    async (poll: V2Poll): Promise<StopAndSnapshotPollResult> => {
      return stopAndSnapshotPoll(adapters, poll, {
        syncController,
        knownPolls: pollsRef.current,
        getDirectoryPlayers: () => playersRef.current,
      });
    },
    [adapters, syncController],
  );

  const handleUpdateStoppedPoll = useCallback(
    async (pollId: string, updater: (current: V2Poll) => V2Poll): Promise<void> => {
      const updated = await adapters.store.updateV2PollTransaction(pollId, (current) => {
        if (!current || current.archived || current.stage !== 'stopped') {
          return null;
        }
        return updater(current);
      });
      if (!updated) {
        throw new Error(
          'Poll can no longer be edited (it may have been finalized, archived, or deleted).',
        );
      }
    },
    [adapters.store],
  );

  const handleCreateManualPlayer = useCallback(
    async (input: CreateManualPlayerInput): Promise<Player> => {
      const result = createManualPlayerRecord(input, playersRef.current);
      if (result.isNew) {
        await applyPlayerMutationPlan(adapters.store, {
          upsert: result.player,
          deleteIds: result.deleteIds,
        });
        await reconcileSettingsAfterPlayerMutation([result.player], result.deleteIds);
      }
      return result.player;
    },
    [adapters.store, reconcileSettingsAfterPlayerMutation],
  );

  const handleCreateDirectoryPlayer = useCallback(
    async (input: CreateManualPlayerInput): Promise<CreateManualPlayerResult> => {
      const result = createManualPlayerRecord(input, playersRef.current);
      if (result.isNew) {
        await applyPlayerMutationPlan(adapters.store, {
          upsert: result.player,
          deleteIds: result.deleteIds,
        });
        await reconcileSettingsAfterPlayerMutation([result.player], result.deleteIds);
      }
      return result;
    },
    [adapters.store, reconcileSettingsAfterPlayerMutation],
  );

  const handleApplyPlayerMutation = useCallback(
    async (plan: PlayerDirectoryMutationPlan): Promise<void> => {
      await applyPlayerMutationPlan(adapters.store, plan);
      await reconcileSettingsAfterPlayerMutation([plan.upsert], plan.deleteIds);
    },
    [adapters.store, reconcileSettingsAfterPlayerMutation],
  );

  const handleDeleteDirectoryPlayer = useCallback(
    async (playerId: string): Promise<void> => {
      await adapters.store.deleteV2Player(playerId);
    },
    [adapters.store],
  );

  const handlePublishPoll = useCallback(
    async (params: {
      poll: V2Poll;
      draftTitle: string;
      draftInstructions: string;
    }): Promise<PublishPollResult> => {
      setIsPublishingPoll(true);
      try {
        return await publishPoll(adapters, params.poll, {
          settings: effectiveSettings,
          draftTitle: params.draftTitle,
          draftInstructions: params.draftInstructions,
        });
      } finally {
        if (isMountedRef.current) {
          setIsPublishingPoll(false);
        }
      }
    },
    [adapters, effectiveSettings],
  );

  const openConfirmAction = (kind: PendingArchiveAction['kind'], poll: V2Poll) => {
    if (isPublishingPoll) return;
    setConfirmActionError(null);
    setUnarchiveError(null);
    setPendingAction({ kind, poll });
  };

  const handleConfirmPendingAction = async () => {
    if (!pendingAction) return;
    setConfirmActionError(null);
    setIsConfirmingAction(true);

    try {
      if (pendingAction.kind === 'archive') {
        const result = await archivePoll(adapters, pendingAction.poll, {
          syncController,
          knownPolls: pollsRef.current,
          getDirectoryPlayers: () => playersRef.current,
        });
        if (!result.ok) {
          setConfirmActionError(result.error);
          return;
        }
        if (selectedPollId === pendingAction.poll.id) {
          setSelectedPollId(null);
        }
        setPendingAction(null);
      } else {
        const result = await permanentlyDeleteArchivedPoll(adapters, pendingAction.poll);
        if (!result.ok) {
          setConfirmActionError(result.error);
          return;
        }
        if (selectedPollId === pendingAction.poll.id) {
          setSelectedPollId(null);
        }
        setPendingAction(null);
      }
    } finally {
      if (isMountedRef.current) {
        setIsConfirmingAction(false);
      }
    }
  };

  const handleUnarchivePoll = async (poll: V2Poll) => {
    setUnarchiveError(null);
    setUnarchivingPollId(poll.id);
    try {
      const result = await unarchivePoll(adapters, poll.id);
      if (!result.ok) {
        if (isMountedRef.current) {
          setUnarchiveError(result.error);
        }
        return;
      }
      if (selectedPollId === poll.id) {
        setSelectedPollId(null);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setUnarchiveError(
          err instanceof Error ? err.message : 'Failed to return poll to Active Polls.',
        );
      }
    } finally {
      if (isMountedRef.current) {
        setUnarchivingPollId(null);
      }
    }
  };

  const selectedPoll = useMemo(
    () => (selectedPollId ? polls.find((poll) => poll.id === selectedPollId) ?? null : null),
    [polls, selectedPollId],
  );

  useEffect(() => {
    if (showImportLegacy && importableLegacyPolls.length === 0) {
      setShowImportLegacy(false);
    }
  }, [showImportLegacy, importableLegacyPolls.length]);

  const handleImportLegacyPoll = async (legacyPoll: LegacyPoll, targetChatId: string) => {
    await importLegacyPoll(adapters.store, legacyPoll, targetChatId);
  };

  const handleSaveSettings = async (nextSettings: V2AppSettings, nextBotToken: string) => {
    const trimmedActiveChatId = nextSettings.activeChatId.trim();
    const hasExistingLegacyChatId = Boolean(telegramSettings?.tgChatId?.trim());
    const telegramPatch: Partial<SharedTelegramSettings> = {
      tgBotToken: nextBotToken,
      ...(trimmedActiveChatId && !hasExistingLegacyChatId
        ? { tgChatId: trimmedActiveChatId }
        : {}),
    };
    await Promise.all([
      adapters.store.saveV2Settings(nextSettings),
      adapters.store.saveTelegramSettings(telegramPatch),
    ]);
  };

  return (
    <div className="min-h-screen bg-neutral-50 p-4 pb-20 md:p-8 md:pb-20 font-sans text-neutral-900">
      <div className="max-w-6xl mx-auto space-y-8">
        <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-neutral-900">
                Volleyball Court Bot
              </h1>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 mt-1">
                <span className="text-sm font-medium text-neutral-500">
                  Telegram Poll Manager
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-neutral-600 font-medium">{user.email}</span>
            <button
              type="button"
              onClick={() => {
                void onSignOut();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-neutral-700 bg-white border border-neutral-200 rounded-lg hover:bg-neutral-50 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
            <button
              type="button"
              onClick={() => setShowPlayers(true)}
              title="Manage Players"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 transition-colors shadow-sm"
            >
              <Users className="w-4 h-4 text-neutral-600" />
              Players
            </button>
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              aria-label="Settings"
              title="Settings"
              className="p-2 rounded-xl border bg-white border-neutral-200 text-neutral-700 hover:bg-neutral-50 transition-colors shadow-sm"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </header>

        {workspaceSubscriptionErrors.length > 0 && (
          <div
            role="alert"
            className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2.5 shadow-xs"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <div className="space-y-1">
              <p className="font-semibold">Firestore connection error</p>
              {workspaceSubscriptionErrors.map((err, index) => (
                <p key={index} className="text-red-600">
                  {err}
                </p>
              ))}
            </div>
          </div>
        )}

        <main className="bg-white rounded-2xl shadow-sm border border-neutral-200 min-h-[500px] flex flex-col overflow-hidden">
          <div
            role="tablist"
            aria-label="Main navigation"
            className="flex border-b border-neutral-200 bg-neutral-50/50"
          >
            <div
              role="tab"
              aria-selected={activeTab === 'polls'}
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setActiveTab('polls');
                  setPollView('active');
                  setUnarchiveError(null);
                }
              }}
              className="flex-1 flex"
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTab('polls');
                  setPollView('active');
                  setUnarchiveError(null);
                }}
                className={`w-full py-4 text-sm font-bold transition-all border-b-2 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${
                  activeTab === 'polls'
                    ? 'border-indigo-600 text-indigo-600 bg-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-600 hover:bg-neutral-50'
                }`}
              >
                <Send className="w-4 h-4" />
                Active Polls
                {activePolls.length > 0 && (
                  <span className="bg-indigo-100 text-indigo-600 px-2 py-0.5 rounded-full text-[10px]">
                    {activePolls.length}
                  </span>
                )}
              </button>
            </div>

            <div
              role="tab"
              aria-selected={activeTab === 'create'}
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setActiveTab('create');
                  setUnarchiveError(null);
                }
              }}
              className="flex-1 flex"
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTab('create');
                  setUnarchiveError(null);
                }}
                className={`w-full py-4 text-sm font-bold transition-all border-b-2 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${
                  activeTab === 'create'
                    ? 'border-indigo-600 text-indigo-600 bg-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-600 hover:bg-neutral-50'
                }`}
              >
                <Plus className="w-4 h-4" />
                Create Poll
              </button>
            </div>
          </div>

          {activeTab === 'polls' ? (
            <>
              {pollView === 'archived' && unarchiveError && (
                <div className="px-6 pt-4">
                  <div
                    role="alert"
                    className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                    <div>
                      <p className="font-semibold">Unable to return poll to Active Polls</p>
                      <p className="mt-0.5 text-red-600">{unarchiveError}</p>
                    </div>
                  </div>
                </div>
              )}

              <ActivePollsTab
                polls={displayedPolls}
                projectionsByPollId={projectionsByPollId}
                isLoading={!pollsLoaded}
                isRefreshing={isRefreshing}
                hasBotToken={hasBotToken}
                syncError={pollView === 'active' ? syncError : null}
                onRefresh={() => {
                  void handleRefreshPolls();
                }}
                onSelectPoll={(poll) => {
                  setUnarchiveError(null);
                  setSelectedPollId(poll.id);
                }}
              title={pollView === 'active' ? 'Active Polls' : 'Archived Polls'}
              emptyTitle={pollView === 'active' ? 'No active polls yet.' : 'No archived polls.'}
              emptyDescription={
                pollView === 'active'
                  ? 'Switch to Create Poll to start a new weekly court poll.'
                  : 'Archived polls can be inspected, returned to Active Polls, or permanently deleted.'
              }
              showRefresh={pollView === 'active'}
              headerActions={
                <>
                  {importableLegacyPolls.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowImportLegacy(true)}
                      className="text-xs font-semibold text-neutral-600 hover:text-indigo-700 inline-flex items-center gap-1.5 bg-white px-2.5 py-1.5 rounded-lg border border-neutral-200 hover:border-indigo-200 shadow-xs transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Import from Legacy
                      <span className="bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded-full text-[10px]">
                        {importableLegacyPolls.length}
                      </span>
                    </button>
                  )}

                  <div className="inline-flex items-center rounded-lg border border-neutral-200 bg-white p-0.5 shadow-xs">
                  <button
                    type="button"
                    aria-pressed={pollView === 'active'}
                    onClick={() => {
                      setPollView('active');
                      setUnarchiveError(null);
                    }}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                      pollView === 'active'
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-neutral-500 hover:text-neutral-700'
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    aria-pressed={pollView === 'archived'}
                    onClick={() => {
                      setPollView('archived');
                      setUnarchiveError(null);
                    }}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors inline-flex items-center gap-1.5 ${
                      pollView === 'archived'
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-neutral-500 hover:text-neutral-700'
                    }`}
                  >
                    <Archive className="w-3.5 h-3.5" />
                    Archived
                    {archivedPolls.length > 0 && (
                      <span className="bg-neutral-100 text-neutral-600 px-1.5 py-0.5 rounded-full text-[10px]">
                        {archivedPolls.length}
                      </span>
                    )}
                  </button>
                </div>
                </>
              }
              renderCardActions={(poll) =>
                poll.archived ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={unarchivingPollId === poll.id}
                      onClick={() => {
                        void handleUnarchivePoll(poll);
                      }}
                      aria-label="Return to Active Polls"
                      title="Return to Active Polls"
                      className="p-1.5 rounded-lg text-neutral-500 hover:text-indigo-600 hover:bg-indigo-50 border border-transparent hover:border-indigo-100 transition-colors disabled:opacity-50"
                    >
                      {unarchivingPollId === poll.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ArchiveRestore className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={unarchivingPollId === poll.id}
                      onClick={() => openConfirmAction('delete', poll)}
                      aria-label="Delete Permanently"
                      title="Delete Permanently"
                      className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-100 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => openConfirmAction('archive', poll)}
                    aria-label="Archive poll"
                    title="Archive poll"
                    className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 border border-transparent hover:border-neutral-200 transition-colors"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                )
              }
            />
            </>
          ) : (
            <CreatePollTab
              settings={effectiveSettings}
              botToken={telegramSettings?.tgBotToken ?? ''}
              adapters={adapters}
              draft={createPollDraft}
              onDraftChange={setCreatePollDraft}
              onOpenSettings={() => setShowSettings(true)}
              onPollCreated={() => {
                setPollView('active');
                setActiveTab('polls');
              }}
            />
          )}
        </main>
      </div>

      {selectedPoll && projectionsByPollId[selectedPoll.id] && (
        <PollDetailModal
          poll={selectedPoll}
          projection={projectionsByPollId[selectedPoll.id]}
          hasBotToken={hasBotToken}
          isRefreshing={isRefreshing}
          syncError={syncError}
          unarchiveError={unarchiveError}
          isPublishing={isPublishingPoll}
          onRefresh={() => {
            void handleRefreshPolls();
          }}
          onStopPoll={handleStopPoll}
          onClose={() => setSelectedPollId(null)}
          renderStoppedContent={(stoppedPoll) => (
            <RosterPreparationView
              poll={stoppedPoll}
              directoryPlayers={players}
              isPublishing={isPublishingPoll}
              onUpdatePoll={(updater) => handleUpdateStoppedPoll(stoppedPoll.id, updater)}
              onCreateManualPlayer={handleCreateManualPlayer}
              renderPublishSection={({ poll: currentPoll, calculation }) => (
                <PublishPreviewSection
                  poll={currentPoll}
                  calculation={calculation}
                  settings={effectiveSettings}
                  hasBotToken={hasBotToken}
                  isPublishing={isPublishingPoll}
                  onUpdatePoll={(updater) => handleUpdateStoppedPoll(currentPoll.id, updater)}
                  onPublish={handlePublishPoll}
                />
              )}
            />
          )}
          renderFinalizedContent={(finalizedPoll, finalizedProjection) => (
            <PaymentTrackerView
              poll={finalizedPoll}
              projection={finalizedProjection}
              directoryPlayers={players}
              hasBotToken={hasBotToken}
              onTogglePaid={(rowId) => togglePaymentRowPaid(adapters, finalizedPoll.id, rowId)}
              onUpdateHeader={(header) =>
                updatePaymentSummaryHeader(adapters, finalizedPoll.id, header)
              }
              onUpdateRow={(rowId, patch) =>
                updatePaymentSummaryRow(adapters, finalizedPoll.id, rowId, patch)
              }
              onAddPlayer={(input) => addPaymentSummaryRow(adapters, finalizedPoll.id, input)}
              onRemoveRow={(rowId) => removePaymentSummaryRow(adapters, finalizedPoll.id, rowId)}
              onResendSummary={() => resendPaymentSummary(adapters, finalizedPoll.id)}
              onRetrySync={() => retryPaymentSummarySync(adapters, finalizedPoll.id)}
              onCreateManualPlayer={handleCreateManualPlayer}
            />
          )}
          headerActions={
            selectedPoll.archived ? (
              <>
                <span className="text-[10px] font-bold uppercase tracking-wider bg-neutral-100 text-neutral-600 border border-neutral-200 px-2 py-0.5 rounded-full">
                  Archived
                </span>
                <button
                  type="button"
                  disabled={unarchivingPollId === selectedPoll.id}
                  onClick={() => {
                    void handleUnarchivePoll(selectedPoll);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-xl hover:bg-indigo-100 transition-colors disabled:opacity-50"
                >
                  {unarchivingPollId === selectedPoll.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ArchiveRestore className="w-3.5 h-3.5" />
                  )}
                  Return to Active
                </button>
                <button
                  type="button"
                  disabled={unarchivingPollId === selectedPoll.id}
                  onClick={() => openConfirmAction('delete', selectedPoll)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl hover:bg-red-100 transition-colors disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Permanently
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={isPublishingPoll}
                onClick={() => openConfirmAction('archive', selectedPoll)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Archive className="w-3.5 h-3.5" />
                Archive
              </button>
            )
          }
        />
      )}

      {pendingAction && (
        <ConfirmModal
          title={
            pendingAction.kind === 'delete'
              ? 'Permanently Delete Poll?'
              : pendingAction.poll.stage === 'live'
                ? 'Stop & Archive Live Poll?'
                : 'Archive Poll?'
          }
          description={
            pendingAction.kind === 'delete' ? (
              <>
                <p>
                  Permanently delete{' '}
                  <strong className="text-neutral-900">{pendingAction.poll.question}</strong>?
                </p>
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  This cannot be undone. Both the poll record and all stored Telegram vote history
                  will be permanently removed.
                </p>
              </>
            ) : pendingAction.poll.stage === 'live' ? (
              <>
                <p>
                  Archiving{' '}
                  <strong className="text-neutral-900">{pendingAction.poll.question}</strong> will{' '}
                  <strong className="text-amber-800">
                    stop voting in Telegram first and freeze all votes
                  </strong>
                  .
                </p>
                <p className="text-xs text-neutral-500">
                  The poll will move to Archived Polls in the Stopped stage so you can inspect or
                  return it later.
                </p>
              </>
            ) : (
              <>
                <p>
                  Move <strong className="text-neutral-900">{pendingAction.poll.question}</strong>{' '}
                  to Archived Polls?
                </p>
                <p className="text-xs text-neutral-500">
                  Its{' '}
                  <strong>
                    {pendingAction.poll.stage === 'finalized' ? 'Finalized' : 'Stopped'}
                  </strong>{' '}
                  Poll Stage will be preserved and you can return it to Active Polls at any time.
                </p>
              </>
            )
          }
          confirmLabel={
            pendingAction.kind === 'delete'
              ? 'Delete Permanently'
              : pendingAction.poll.stage === 'live'
                ? 'Stop & Archive'
                : 'Archive Poll'
          }
          tone={
            pendingAction.kind === 'delete'
              ? 'danger'
              : pendingAction.poll.stage === 'live'
                ? 'amber'
                : 'indigo'
          }
          isConfirming={isConfirmingAction}
          error={confirmActionError}
          onConfirm={handleConfirmPendingAction}
          onClose={() => {
            setConfirmActionError(null);
            setPendingAction(null);
          }}
        />
      )}

      {showImportLegacy && importableLegacyPolls.length > 0 && (
        <ImportLegacyModal
          legacyPolls={importableLegacyPolls}
          defaultChatId={defaultLegacyImportChatId}
          savedChats={effectiveSettings.savedChats}
          onImportPoll={handleImportLegacyPoll}
          onClose={() => setShowImportLegacy(false)}
        />
      )}

      {showPlayers && (
        <ManagePlayersModal
          players={players}
          onCreatePlayer={handleCreateDirectoryPlayer}
          onApplyMutation={handleApplyPlayerMutation}
          onDeletePlayer={handleDeleteDirectoryPlayer}
          onClose={() => setShowPlayers(false)}
        />
      )}

      {showSettings &&
        (areSettingsReady ? (
          <SettingsModal
            initialSettings={effectiveSettings}
            initialBotToken={telegramSettings?.tgBotToken ?? ''}
            directoryPlayers={players}
            onCreateManualPlayer={handleCreateManualPlayer}
            onSave={handleSaveSettings}
            onClose={() => setShowSettings(false)}
          />
        ) : (
          <SettingsLoadingModal
            error={settingsLoadError}
            onClose={() => setShowSettings(false)}
          />
        ))}
    </div>
  );
}

export function V2App({ adapters }: V2AppProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  useEffect(() => {
    const unsubscribe = adapters.store.subscribeAuth(
      (nextUser) => {
        setUser(nextUser);
        setAuthError(null);
        setIsAuthReady(true);
      },
      (error) => {
        setAuthError(error.message || 'Failed to verify authentication session.');
        setIsAuthReady(true);
      },
    );
    return unsubscribe;
  }, [adapters]);

  const handleSignIn = async () => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await adapters.store.signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    await adapters.store.signOut();
  };

  if (!isAuthReady) {
    return (
      <div className="min-h-screen bg-neutral-50 p-4 md:p-8 flex items-center justify-center font-sans text-neutral-900">
        <div className="flex items-center gap-2 text-sm font-medium text-neutral-500">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          Checking session...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-neutral-50 p-4 md:p-8 flex items-center justify-center font-sans text-neutral-900">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-neutral-200 p-8 text-center space-y-6">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-neutral-900">
              Volleyball Court Bot
            </h1>
            <p className="text-sm font-medium text-neutral-500">Telegram Poll Manager</p>
          </div>

          <p className="text-sm text-neutral-600">
            Sign in with an authorized organizer Google account to manage weekly polls, rosters, and
            payments.
          </p>

          {authError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 text-left"
            >
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => {
              void handleSignIn();
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 disabled:opacity-60 transition-colors shadow-sm"
          >
            {isSigningIn ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <LogIn className="w-4 h-4" />
            )}
            Sign In with Google
          </button>
        </div>
      </div>
    );
  }

  if (!isAllowlistedUser(user)) {
    return (
      <div className="min-h-screen bg-neutral-50 p-4 md:p-8 flex items-center justify-center font-sans text-neutral-900">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-neutral-200 p-8 text-center space-y-5">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center text-red-600">
            <ShieldAlert className="w-6 h-6" />
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl font-bold tracking-tight text-neutral-900">
              Access Restricted
            </h1>
            <p className="text-sm text-neutral-600">
              {user.email ? (
                <>
                  The account <span className="font-semibold text-neutral-800">{user.email}</span>{' '}
                  is not authorized to access Volleyball Court Bot.
                </>
              ) : (
                'This account is not authorized to access Volleyball Court Bot.'
              )}
            </p>
            {!user.emailVerified && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
                A verified Google email address is required.
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              void handleSignOut();
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 transition-colors shadow-sm"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  return (
    <V2Workspace
      adapters={adapters}
      user={user}
      authSubscriptionError={authError}
      onSignOut={handleSignOut}
    />
  );
}

export default V2App;
