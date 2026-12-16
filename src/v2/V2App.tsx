import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, LogIn, LogOut, Plus, Send, Settings, ShieldAlert } from 'lucide-react';
import type { RuntimeAdapters } from './adapters/types';
import { ActivePollsTab } from './components/ActivePollsTab';
import { CreatePollTab } from './components/CreatePollTab';
import { PollDetailModal } from './components/PollDetailModal';
import { RosterPreparationView } from './components/RosterPreparationView';
import { SettingsModal } from './components/SettingsModal';
import { isAllowlistedUser } from './constants';
import { projectPollVotes, type PollVoteProjection } from './domain/fcfsReplay';
import {
  createManualPlayerRecord,
  extractTelegramVoterCandidates,
  planTelegramVoterReconciliation,
  reconcileTelegramVotersToStore,
  type CreateManualPlayerInput,
} from './domain/playerDirectory';
import { resolveV2Settings } from './domain/settings';
import {
  createVoteSyncController,
  snapshotPollAsStopped,
  stopAndSnapshotPoll,
  type StopAndSnapshotPollResult,
} from './domain/voteSync';
import type {
  AuthUser,
  Player,
  SharedTelegramSettings,
  StoredRawUpdate,
  V2AppSettings,
  V2Poll,
} from './types';

const AUTO_REFRESH_INTERVAL_MS = 30_000;

export interface V2AppProps {
  adapters: RuntimeAdapters;
}

type MainTab = 'polls' | 'create';

function V2Workspace({
  adapters,
  user,
  onSignOut,
}: {
  adapters: RuntimeAdapters;
  user: AuthUser;
  onSignOut: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<MainTab>('polls');
  const [showSettings, setShowSettings] = useState(false);
  const [polls, setPolls] = useState<V2Poll[]>([]);
  const [players, setPlayers] = useState<Player[]>([]);
  const [playersLoaded, setPlayersLoaded] = useState(false);
  const [reconcileTick, setReconcileTick] = useState(0);
  const [rawUpdatesByPoll, setRawUpdatesByPoll] = useState<Record<string, StoredRawUpdate[]>>({});
  const [selectedPollId, setSelectedPollId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [appSettings, setAppSettings] = useState<V2AppSettings | null>(null);
  const [telegramSettings, setTelegramSettings] = useState<SharedTelegramSettings | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [telegramLoaded, setTelegramLoaded] = useState(false);

  const syncController = useMemo(() => createVoteSyncController(adapters), [adapters]);
  const pollsRef = useRef<V2Poll[]>(polls);
  pollsRef.current = polls;
  const playersRef = useRef<Player[]>(players);
  playersRef.current = players;
  const isMountedRef = useRef(true);
  const autoClosingPollIdsRef = useRef<Set<string>>(new Set());
  const reconcilingPlayersRef = useRef(false);
  const pendingReconcileRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const unsubPolls = adapters.store.subscribeV2Polls(setPolls);
    const unsubPlayers = adapters.store.subscribeV2Players((next) => {
      setPlayers(next);
      setPlayersLoaded(true);
    });
    const unsubSettings = adapters.store.subscribeV2Settings((next) => {
      setAppSettings(next);
      setSettingsLoaded(true);
    });
    const unsubTelegram = adapters.store.subscribeTelegramSettings((next) => {
      setTelegramSettings(next);
      setTelegramLoaded(true);
    });

    return () => {
      unsubPolls();
      unsubPlayers();
      unsubSettings();
      unsubTelegram();
    };
  }, [adapters]);

  const effectiveSettings = resolveV2Settings(appSettings);
  const areSettingsReady = settingsLoaded && telegramLoaded;
  const hasBotToken = Boolean(telegramSettings?.tgBotToken?.trim());
  const activePolls = useMemo(() => polls.filter((poll) => !poll.archived), [polls]);
  const livePollIds = useMemo(
    () => activePolls.filter((poll) => poll.stage === 'live').map((poll) => poll.id),
    [activePolls],
  );
  const livePollIdsKey = livePollIds.join(',');
  const hasLivePolls = livePollIds.length > 0;

  // Subscribe to shared rawUpdates ONLY for Live non-archived polls; detaches automatically on Stop/Archive.
  useEffect(() => {
    if (!livePollIdsKey) {
      return;
    }

    const ids = livePollIdsKey.split(',');
    const unsubscribes = ids.map((pollId) =>
      adapters.store.subscribeRawUpdatesForPoll(pollId, (updates) => {
        setRawUpdatesByPoll((prev) => ({
          ...prev,
          [pollId]: updates,
        }));
      }),
    );

    return () => {
      for (const unsub of unsubscribes) {
        unsub();
      }
    };
  }, [adapters, livePollIdsKey]);

  const projectionsByPollId = useMemo<Record<string, PollVoteProjection>>(() => {
    const map: Record<string, PollVoteProjection> = {};
    for (const poll of polls) {
      map[poll.id] = projectPollVotes(poll, rawUpdatesByPoll[poll.id] ?? []);
    }
    return map;
  }, [polls, rawUpdatesByPoll]);

  // Auto-upsert observed Telegram voters into the Central Player Directory (`v2Players`)
  // and automatically merge matching manual Player @handles without duplicates.
  useEffect(() => {
    if (!playersLoaded) {
      return;
    }
    if (reconcilingPlayersRef.current) {
      pendingReconcileRef.current = true;
      return;
    }

    const candidates = extractTelegramVoterCandidates(polls, rawUpdatesByPoll);
    if (candidates.length === 0) {
      return;
    }

    const plan = planTelegramVoterReconciliation(players, candidates);
    if (plan.upserts.length === 0 && plan.deleteIds.length === 0) {
      return;
    }

    reconcilingPlayersRef.current = true;
    pendingReconcileRef.current = false;
    void reconcileTelegramVotersToStore(adapters.store, players, candidates).finally(() => {
      reconcilingPlayersRef.current = false;
      if (pendingReconcileRef.current && isMountedRef.current) {
        pendingReconcileRef.current = false;
        setReconcileTick((prev) => prev + 1);
      }
    });
  }, [adapters.store, players, playersLoaded, polls, rawUpdatesByPoll, reconcileTick]);

  // If a Live poll's rawUpdates already contain an external poll.is_closed event, auto-freeze it.
  useEffect(() => {
    for (const poll of activePolls) {
      if (poll.stage !== 'live') continue;
      const projection = projectionsByPollId[poll.id];
      if (!projection?.isClosedExternally) continue;
      if (autoClosingPollIdsRef.current.has(poll.id)) continue;

      autoClosingPollIdsRef.current.add(poll.id);
      void snapshotPollAsStopped(adapters, poll).finally(() => {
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
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setSyncError(err instanceof Error ? err.message : 'Failed to sync Telegram votes.');
    } finally {
      if (isMountedRef.current) {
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
      });
    },
    [adapters, syncController],
  );

  const handleUpdateStoppedPoll = useCallback(
    async (pollId: string, updater: (current: V2Poll) => V2Poll): Promise<void> => {
      await adapters.store.updateV2PollTransaction(pollId, (current) => {
        if (!current || current.stage !== 'stopped') {
          return null;
        }
        return updater(current);
      });
    },
    [adapters.store],
  );

  const handleCreateManualPlayer = useCallback(
    async (input: CreateManualPlayerInput): Promise<Player> => {
      const { player, isNew } = createManualPlayerRecord(input, playersRef.current);
      if (isNew) {
        await adapters.store.saveV2Player(player);
      }
      return player;
    },
    [adapters.store],
  );

  const selectedPoll = useMemo(
    () => (selectedPollId ? polls.find((poll) => poll.id === selectedPollId) ?? null : null),
    [polls, selectedPollId],
  );

  const handleSaveSettings = async (nextSettings: V2AppSettings, nextBotToken: string) => {
    await Promise.all([
      adapters.store.saveV2Settings(nextSettings),
      adapters.store.saveTelegramSettings({ tgBotToken: nextBotToken }),
    ]);
  };

  return (
    <div className="min-h-screen bg-neutral-50 p-4 md:p-8 font-sans text-neutral-900">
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
              onClick={() => setShowSettings(true)}
              aria-label="Settings"
              title="Settings"
              className="p-2 rounded-xl border bg-white border-neutral-200 text-neutral-700 hover:bg-neutral-50 transition-colors shadow-sm"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </header>

        <main className="bg-white rounded-2xl shadow-sm border border-neutral-200 min-h-[500px] flex flex-col overflow-hidden">
          <div className="flex border-b border-neutral-200 bg-neutral-50/50">
            <button
              type="button"
              onClick={() => setActiveTab('polls')}
              className={`flex-1 py-4 text-sm font-bold transition-all border-b-2 flex items-center justify-center gap-2 ${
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

            <button
              type="button"
              onClick={() => setActiveTab('create')}
              className={`flex-1 py-4 text-sm font-bold transition-all border-b-2 flex items-center justify-center gap-2 ${
                activeTab === 'create'
                  ? 'border-indigo-600 text-indigo-600 bg-white'
                  : 'border-transparent text-neutral-400 hover:text-neutral-600 hover:bg-neutral-50'
              }`}
            >
              <Plus className="w-4 h-4" />
              Create Poll
            </button>
          </div>

          {activeTab === 'polls' ? (
            <ActivePollsTab
              polls={activePolls}
              projectionsByPollId={projectionsByPollId}
              isRefreshing={isRefreshing}
              hasBotToken={hasBotToken}
              syncError={syncError}
              onRefresh={() => {
                void handleRefreshPolls();
              }}
              onSelectPoll={(poll) => setSelectedPollId(poll.id)}
            />
          ) : (
            <CreatePollTab
              settings={effectiveSettings}
              botToken={telegramSettings?.tgBotToken ?? ''}
              adapters={adapters}
              onOpenSettings={() => setShowSettings(true)}
              onPollCreated={() => setActiveTab('polls')}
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
          onRefresh={() => {
            void handleRefreshPolls();
          }}
          onStopPoll={handleStopPoll}
          onClose={() => setSelectedPollId(null)}
          renderStoppedContent={(stoppedPoll) => (
            <RosterPreparationView
              poll={stoppedPoll}
              directoryPlayers={players}
              onUpdatePoll={(updater) => handleUpdateStoppedPoll(stoppedPoll.id, updater)}
              onCreateManualPlayer={handleCreateManualPlayer}
            />
          )}
        />
      )}

      {showSettings &&
        (areSettingsReady ? (
          <SettingsModal
            initialSettings={effectiveSettings}
            initialBotToken={telegramSettings?.tgBotToken ?? ''}
            onSave={handleSaveSettings}
            onClose={() => setShowSettings(false)}
          />
        ) : (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Loading settings"
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <div className="bg-white rounded-2xl shadow-2xl border border-neutral-200 px-6 py-5 flex items-center gap-3 text-sm font-medium text-neutral-600">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              Loading settings...
            </div>
          </div>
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
    const unsubscribe = adapters.store.subscribeAuth((nextUser) => {
      setUser(nextUser);
      setIsAuthReady(true);
    });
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

  return <V2Workspace adapters={adapters} user={user} onSignOut={handleSignOut} />;
}

export default V2App;
