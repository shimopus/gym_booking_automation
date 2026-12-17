import type { ReactNode } from 'react';
import { AlertCircle, CalendarDays, Loader2, RefreshCw, Send } from 'lucide-react';
import type { PollVoteProjection } from '../domain/fcfsReplay';
import type { PollStage, V2Poll } from '../types';

export function PollStageBadge({ stage }: { stage: PollStage }) {
  if (stage === 'live') {
    return (
      <span className="text-[10px] bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1.5 w-fit">
        <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
        Live
      </span>
    );
  }

  if (stage === 'stopped') {
    return (
      <span className="text-[10px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1.5 w-fit">
        <span className="w-1.5 h-1.5 bg-amber-500 rounded-full" />
        Stopped
      </span>
    );
  }

  return (
    <span className="text-[10px] bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1.5 w-fit">
      <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full" />
      Finalized
    </span>
  );
}

export interface ActivePollsTabProps {
  polls: V2Poll[];
  projectionsByPollId: Record<string, PollVoteProjection>;
  isLoading?: boolean;
  isRefreshing: boolean;
  hasBotToken: boolean;
  syncError: string | null;
  onRefresh: () => void;
  onSelectPoll: (poll: V2Poll) => void;
  title?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  showRefresh?: boolean;
  headerActions?: ReactNode;
  renderCardActions?: (poll: V2Poll) => ReactNode;
}

export function ActivePollsTab({
  polls,
  projectionsByPollId,
  isLoading = false,
  isRefreshing,
  hasBotToken,
  syncError,
  onRefresh,
  onSelectPoll,
  title = 'Active Polls',
  emptyTitle = 'No active polls yet.',
  emptyDescription = 'Switch to Create Poll to start a new weekly court poll.',
  showRefresh = true,
  headerActions,
  renderCardActions,
}: ActivePollsTabProps) {
  return (
    <section className="flex-1 flex flex-col">
      <div className="px-6 py-4 border-b border-neutral-100 bg-neutral-50/40 flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
          <h2 className="text-sm font-bold text-neutral-900 uppercase tracking-wider">{title}</h2>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          {headerActions}
          {showRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing || !hasBotToken}
              title={
                hasBotToken
                  ? 'Sync latest votes from Telegram'
                  : 'Configure Telegram Bot Token in Settings to sync votes'
              }
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 inline-flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-lg border border-indigo-200 hover:border-indigo-300 shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isRefreshing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Refresh Results
            </button>
          )}
        </div>
      </div>

      <div className="p-6 flex-1 space-y-4">
        {syncError && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <div>
              <p className="font-semibold">Failed to sync Telegram votes</p>
              <p className="mt-0.5 text-red-600">{syncError}</p>
            </div>
          </div>
        )}

        {isLoading && polls.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-200 bg-neutral-50/50 p-12 text-center space-y-3">
            <div className="mx-auto w-14 h-14 rounded-full bg-white border border-neutral-200 flex items-center justify-center text-indigo-600 shadow-xs">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <div>
              <p className="text-sm font-semibold text-neutral-700">Loading polls...</p>
              <p className="text-xs text-neutral-500 mt-1">
                Fetching latest poll data from Firestore.
              </p>
            </div>
          </div>
        ) : polls.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-200 bg-neutral-50/50 p-12 text-center space-y-3">
            <div className="mx-auto w-14 h-14 rounded-full bg-white border border-neutral-200 flex items-center justify-center text-neutral-300 shadow-xs">
              <Send className="w-6 h-6" />
            </div>
            <div>
              <p className="text-sm font-semibold text-neutral-700">{emptyTitle}</p>
              <p className="text-xs text-neutral-500 mt-1">{emptyDescription}</p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {polls.map((poll) => {
              const projection = projectionsByPollId[poll.id];
              const totalUniqueVoters = projection?.totalUniqueVoters ?? 0;
              const projectedOptions = projection?.options ?? [];

              return (
                <article
                  key={poll.id}
                  data-testid={`poll-card-${poll.id}`}
                  onClick={(event) => {
                    if (event.target === event.currentTarget) {
                      onSelectPoll(poll);
                    }
                  }}
                  className="bg-white rounded-2xl border border-neutral-200 shadow-sm relative group hover:border-indigo-300 hover:shadow-md transition-all flex flex-col"
                >
                  {renderCardActions && (
                    <div className="absolute top-3 right-3 z-10">
                      {renderCardActions(poll)}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectPoll(poll)}
                    className="w-full h-full flex-1 text-left p-4 rounded-2xl flex flex-col justify-between cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                  >
                    <div className="w-full">
                      <div
                        className={`mb-2.5 flex items-center justify-between gap-2 ${
                          renderCardActions ? 'pr-16' : ''
                        }`}
                      >
                        <PollStageBadge stage={poll.stage} />
                      </div>

                      <p className="text-sm font-bold text-neutral-900 mb-4 pr-8 line-clamp-2 leading-snug">
                        {poll.question}
                      </p>

                      <div className="space-y-2.5">
                        {projectedOptions.map((option) => {
                          const percentage =
                            totalUniqueVoters > 0
                              ? Math.round((option.voterCount / totalUniqueVoters) * 100)
                              : 0;

                          return (
                            <div key={option.optionIndex} className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-[11px] font-medium">
                                <span
                                  className={`truncate ${
                                    option.isFallback
                                      ? 'text-neutral-400 italic'
                                      : 'text-neutral-600'
                                  }`}
                                >
                                  {option.text}
                                </span>
                                <span
                                  className={`font-bold shrink-0 ${
                                    option.isFallback ? 'text-neutral-400' : 'text-indigo-600'
                                  }`}
                                >
                                  {option.voterCount}
                                </span>
                              </div>
                              <div className="h-1.5 w-full bg-neutral-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full transition-all duration-500 rounded-full ${
                                    option.isFallback ? 'bg-neutral-300' : 'bg-indigo-500'
                                  }`}
                                  style={{ width: `${percentage}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="w-full mt-4 pt-3 border-t border-neutral-100 text-[11px] text-neutral-400 flex justify-between items-center">
                      <span className="inline-flex items-center gap-1">
                        <CalendarDays className="w-3.5 h-3.5" />
                        {new Date(poll.createdAt).toLocaleDateString()}
                      </span>
                      <span className="font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md">
                        {totalUniqueVoters} {totalUniqueVoters === 1 ? 'voter' : 'voters'}
                      </span>
                    </div>
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
