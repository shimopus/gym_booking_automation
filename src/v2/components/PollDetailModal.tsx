import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Info,
  Loader2,
  OctagonX,
  RefreshCw,
  X,
} from 'lucide-react';
import type { PollVoteProjection, ProjectedOption } from '../domain/fcfsReplay';
import type { StopAndSnapshotPollResult } from '../domain/voteSync';
import type { V2Poll } from '../types';
import { PollStageBadge } from './ActivePollsTab';

export interface PollDetailModalProps {
  poll: V2Poll;
  projection: PollVoteProjection;
  hasBotToken: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onStopPoll: (poll: V2Poll) => Promise<StopAndSnapshotPollResult>;
  onClose: () => void;
  headerActions?: ReactNode;
  renderStoppedContent?: (poll: V2Poll, projection: PollVoteProjection) => ReactNode;
  renderFinalizedContent?: (poll: V2Poll, projection: PollVoteProjection) => ReactNode;
}

function formatCurrency(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function SessionVotesCard({
  option,
  testIdPrefix,
}: {
  option: ProjectedOption;
  testIdPrefix: string;
}) {
  return (
    <div
      data-testid={`${testIdPrefix}-${option.optionIndex}`}
      className="rounded-xl border border-neutral-200 bg-white p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="text-sm font-bold text-neutral-900">{option.text}</h4>
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
            <span>
              Court Price:{' '}
              <strong className="text-neutral-700">
                {option.courtPrice !== undefined && option.courtPrice > 0
                  ? formatCurrency(option.courtPrice)
                  : 'TBD'}
              </strong>
            </span>
            {option.estimatedSharePerPlayer !== null && (
              <span className="text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md font-semibold">
                Est. {formatCurrency(option.estimatedSharePerPlayer)} / player
              </span>
            )}
          </div>
        </div>

        <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-lg shrink-0">
          {option.voterCount} {option.voterCount === 1 ? 'voter' : 'voters'}
        </span>
      </div>

      {option.voters.length === 0 ? (
        <p className="text-xs text-neutral-400 italic">No votes yet.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {option.voters.map((voter, index) => (
            <div
              key={voter.playerId}
              data-testid="fcfs-voter-chip"
              className="text-xs border px-2.5 py-1 rounded-lg inline-flex items-center gap-1 bg-emerald-50 border-emerald-200 text-emerald-800"
            >
              <span className="font-bold opacity-60">{index + 1}.</span>
              <span className="font-medium">{voter.name}</span>
              {voter.username && <span className="opacity-70">@{voter.username}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function FallbackContextSection({ fallbackOptions }: { fallbackOptions: ProjectedOption[] }) {
  if (fallbackOptions.length === 0) return null;

  return (
    <div data-testid="fallback-option-context" className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="w-1.5 h-4 bg-neutral-300 rounded-full" />
        <h3 className="text-xs font-bold text-neutral-700 uppercase tracking-wider">
          Fallback Option (Informational Only)
        </h3>
      </div>

      <p className="text-xs text-neutral-500">
        Shown for context only — not priced and excluded from Rosters, Lineups, and cost splits.
      </p>

      <div className="space-y-2.5">
        {fallbackOptions.map((option) => (
          <div
            key={option.optionIndex}
            className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-neutral-600">{option.text}</span>
              <span className="text-[11px] font-semibold text-neutral-500 bg-white border border-neutral-200 px-2 py-0.5 rounded-md">
                {option.voterCount} {option.voterCount === 1 ? 'voter' : 'voters'}
              </span>
            </div>
            {option.voters.length === 0 ? (
              <p className="text-xs text-neutral-400 italic">No voters.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {option.voters.map((voter) => (
                  <span
                    key={voter.playerId}
                    className="text-xs border px-2 py-0.5 rounded-lg inline-flex items-center gap-1 bg-white border-neutral-200 text-neutral-600"
                  >
                    <span className="font-medium">{voter.name}</span>
                    {voter.username && <span className="opacity-70">@{voter.username}</span>}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function LiveCostEstimatesSection({ projection }: { projection: PollVoteProjection }) {
  return (
    <div data-testid="live-cost-estimates" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
          <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
            Live Cost Estimates
          </h3>
        </div>

        <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-lg border border-indigo-100">
          Estimated total: {formatCurrency(projection.totalEstimatedCollect)}
        </span>
      </div>

      <p className="text-xs text-neutral-500">
        Splits each Session&apos;s Court Price evenly among current voters, rounded up to the
        nearest $0.50 (excludes any Fallback Option).
      </p>

      {projection.hasAnyMissingPrice && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-800">
          One or more Sessions with voters do not have a Court Price set yet; estimated totals may
          be incomplete.
        </div>
      )}

      {projection.playerCostEstimates.length === 0 ? (
        <p className="text-xs text-neutral-400 italic">No Session votes yet to estimate costs.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {projection.playerCostEstimates.map((estimate) => (
            <div
              key={estimate.playerId}
              className="flex items-center justify-between gap-3 bg-white px-3.5 py-2.5 rounded-xl border border-neutral-200"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-neutral-900 truncate">
                  {estimate.name}
                  {estimate.username && (
                    <span className="text-neutral-400 font-normal ml-1">@{estimate.username}</span>
                  )}
                </p>
                <p className="text-[11px] text-neutral-400">
                  {estimate.sessionIndices.length}{' '}
                  {estimate.sessionIndices.length === 1 ? 'Session' : 'Sessions'}
                </p>
              </div>
              <span className="text-xs font-bold text-indigo-600 shrink-0">
                {formatCurrency(estimate.estimatedTotal)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PollDetailModal({
  poll,
  projection,
  hasBotToken,
  isRefreshing,
  onRefresh,
  onStopPoll,
  onClose,
  headerActions,
  renderStoppedContent,
  renderFinalizedContent,
}: PollDetailModalProps) {
  const [isStopping, setIsStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isStopping) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isStopping, onClose]);

  const handleStopClick = async () => {
    setStopError(null);
    setIsStopping(true);
    try {
      const result = await onStopPoll(poll);
      if (!result.ok) {
        setStopError(result.error);
      }
    } catch (err) {
      setStopError(err instanceof Error ? err.message : 'Failed to stop poll.');
    } finally {
      setIsStopping(false);
    }
  };

  const sessionOptions = projection.options.filter((option) => !option.isFallback);
  const fallbackOptions = projection.options.filter((option) => option.isFallback);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={poll.question}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!isStopping) onClose();
      }}
    >
      <div
        className="bg-white rounded-3xl shadow-2xl border border-neutral-200 max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-neutral-200 bg-neutral-50/60 flex items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <PollStageBadge stage={poll.stage} />
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-neutral-400">
                <CalendarDays className="w-3.5 h-3.5" />
                Created {new Date(poll.createdAt).toLocaleDateString()}
              </span>
            </div>
            <h2 className="text-lg font-bold text-neutral-900 leading-snug">{poll.question}</h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {headerActions}

            {poll.stage === 'live' && (
              <>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={isRefreshing || isStopping || !hasBotToken}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-600 bg-white border border-indigo-200 rounded-xl hover:bg-indigo-50 transition-colors disabled:opacity-50"
                >
                  {isRefreshing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  Refresh
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void handleStopClick();
                  }}
                  disabled={isStopping || !hasBotToken}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl hover:bg-red-100 transition-colors disabled:opacity-50"
                >
                  {isStopping ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <OctagonX className="w-3.5 h-3.5" />
                  )}
                  {isStopping ? 'Stopping...' : 'Stop Poll'}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              disabled={isStopping}
              aria-label="Close"
              title="Close"
              className="p-2 rounded-full text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {stopError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <div>
                <p className="font-semibold">Unable to stop poll</p>
                <p className="mt-0.5 text-red-600">{stopError}</p>
              </div>
            </div>
          )}

          {poll.stage === 'live' && (
            <>
              <div className="rounded-2xl bg-indigo-50/70 border border-indigo-100 px-4 py-3 flex items-start gap-2.5 text-xs text-indigo-900">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
                <p>
                  This poll is currently <strong>Live</strong> and votes are read-only.{' '}
                  <strong>Stop the poll before editing Rosters</strong> or publishing Lineups.
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
                  <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                    Sessions &amp; FCFS Voters
                  </h3>
                </div>

                <div className="space-y-3">
                  {sessionOptions.map((option) => (
                    <SessionVotesCard
                      key={option.optionIndex}
                      option={option}
                      testIdPrefix="live-session"
                    />
                  ))}
                </div>
              </div>

              <LiveCostEstimatesSection projection={projection} />
              <FallbackContextSection fallbackOptions={fallbackOptions} />
            </>
          )}

          {poll.stage === 'stopped' &&
            (renderStoppedContent ? (
              renderStoppedContent(poll, projection)
            ) : (
              <>
                <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
                  Voting is closed in Telegram and final votes are frozen in continuous FCFS order.
                  Roster preparation is unlocked.
                </div>

                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
                    <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                      Frozen Session Votes
                    </h3>
                  </div>

                  <div className="space-y-3">
                    {sessionOptions.map((option) => (
                      <SessionVotesCard
                        key={option.optionIndex}
                        option={option}
                        testIdPrefix="stopped-session"
                      />
                    ))}
                  </div>
                </div>

                <LiveCostEstimatesSection projection={projection} />
                <FallbackContextSection fallbackOptions={fallbackOptions} />
              </>
            ))}

          {poll.stage === 'finalized' &&
            (renderFinalizedContent ? (
              renderFinalizedContent(poll, projection)
            ) : (
              <>
                <div className="rounded-2xl bg-indigo-50 border border-indigo-200 px-4 py-3 text-xs text-indigo-900">
                  This poll is <strong>Finalized</strong>. Lineups and Payment Summary have been
                  published.
                </div>

                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-4 bg-neutral-300 rounded-full" />
                    <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                      Original Poll Breakdown
                    </h3>
                  </div>

                  <div className="space-y-3">
                    {sessionOptions.map((option) => (
                      <SessionVotesCard
                        key={option.optionIndex}
                        option={option}
                        testIdPrefix="finalized-session"
                      />
                    ))}
                  </div>
                </div>

                <FallbackContextSection fallbackOptions={fallbackOptions} />
              </>
            ))}
        </div>
      </div>
    </div>
  );
}
