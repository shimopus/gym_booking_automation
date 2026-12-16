import { useEffect, useState } from 'react';
import { Loader2, LogIn, LogOut, Plus, Send, Settings, ShieldAlert } from 'lucide-react';
import type { RuntimeAdapters } from './adapters/types';
import { SettingsModal } from './components/SettingsModal';
import { isAllowlistedUser } from './constants';
import { resolveV2Settings } from './domain/settings';
import type { AuthUser, SharedTelegramSettings, V2AppSettings, V2Poll } from './types';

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
  const [appSettings, setAppSettings] = useState<V2AppSettings | null>(null);
  const [telegramSettings, setTelegramSettings] = useState<SharedTelegramSettings | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [telegramLoaded, setTelegramLoaded] = useState(false);

  useEffect(() => {
    const unsubPolls = adapters.store.subscribeV2Polls(setPolls);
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
      unsubSettings();
      unsubTelegram();
    };
  }, [adapters]);

  const effectiveSettings = resolveV2Settings(appSettings);
  const areSettingsReady = settingsLoaded && telegramLoaded;
  const activePolls = polls.filter((poll) => !poll.archived);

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
            <section className="flex-1 p-6">
              <div className="flex items-center gap-2 mb-4">
                <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
                <h2 className="text-sm font-bold text-neutral-900 uppercase tracking-wider">
                  Active Polls
                </h2>
              </div>
              {activePolls.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-neutral-200 bg-neutral-50/50 p-10 text-center">
                  <p className="text-sm font-medium text-neutral-600">No active polls yet.</p>
                  <p className="text-xs text-neutral-400 mt-1">
                    Switch to Create Poll to start a new weekly court poll.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {activePolls.map((poll) => (
                    <div
                      key={poll.id}
                      className="bg-white p-4 rounded-2xl border border-neutral-200 shadow-sm"
                    >
                      <p className="font-semibold text-neutral-900 text-sm">{poll.question}</p>
                      <p className="text-xs text-neutral-500 mt-1">
                        {poll.options.length} options
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : (
            <section className="flex-1 p-6">
              <div className="flex items-center gap-2 mb-4">
                <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
                <h2 className="text-sm font-bold text-neutral-900 uppercase tracking-wider">
                  Create Poll
                </h2>
              </div>
              <p className="text-sm text-neutral-500">
                Structured Session builder is ready to be mounted here.
              </p>
            </section>
          )}
        </main>
      </div>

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
