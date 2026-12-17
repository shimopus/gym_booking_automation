import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Archive,
  CalendarDays,
  Check,
  Info,
  Loader2,
  OctagonX,
  RefreshCw,
  X,
} from 'lucide-react';
import type { PollVoteProjection, ProjectedOption } from '../domain/fcfsReplay';
import { formatCurrency } from '../domain/formatters';
import {
  computePaymentSummaryTotal,
  MISSING_PRICE_WARNING_TEXT,
} from '../domain/telegramFormatter';
import type { StopAndSnapshotPollResult } from '../domain/voteSync';
import { useEscapeKey } from '../hooks/useEscapeKey';
import type { PaymentSummaryState, V2Poll } from '../types';
import { PollStageBadge } from './ActivePollsTab';
import { ConfirmModal } from './ConfirmModal';
import { FallbackOptionSection } from './FallbackOptionCard';

export interface PollDetailModalProps {
  poll: V2Poll;
  projection: PollVoteProjection;
  hasBotToken: boolean;
  isRefreshing: boolean;
  syncError?: string | null;
  unarchiveError?: string | null;
  onRefresh: () => void;
  onStopPoll: (poll: V2Poll) => Promise<StopAndSnapshotPollResult>;
  onClose: () => void;
  headerActions?: ReactNode;
  renderStoppedContent?: (poll: V2Poll, projection: PollVoteProjection) => ReactNode;
  renderFinalizedContent?: (poll: V2Poll, projection: PollVoteProjection) => ReactNode;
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

function ArchivedPaymentSummarySnapshot({
  summary,
}: {
  summary: PaymentSummaryState;
}) {
  const totalToCollect = computePaymentSummaryTotal(summary.rows);
  const paidCount = summary.rows.filter((row) => row.paid).length;

  return (
    <div data-testid="archived-payment-summary" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
          <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
            Payment Summary (Read-Only)
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
            {paidCount} / {summary.rows.length} paid
          </span>
          <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-lg border border-indigo-100">
            Total to collect: {formatCurrency(totalToCollect)}
          </span>
        </div>
      </div>

      <div className="rounded-2xl border border-neutral-200 bg-neutral-50/50 p-4 space-y-3">
        {(summary.title.trim() || summary.instructions.trim()) && (
          <div className="space-y-0.5">
            {summary.title.trim() && (
              <p className="text-sm font-bold text-neutral-900">{summary.title.trim()}</p>
            )}
            {summary.instructions.trim() && (
              <p className="text-xs text-neutral-600 whitespace-pre-wrap">
                {summary.instructions.trim()}
              </p>
            )}
          </div>
        )}

        {summary.hasMissingPriceWarning && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
            {MISSING_PRICE_WARNING_TEXT}
          </div>
        )}

        {summary.rows.length === 0 ? (
          <p className="text-xs text-neutral-400 italic">No payment rows recorded.</p>
        ) : (
          <div className="space-y-2">
            {summary.rows.map((row) => (
              <div
                key={row.id}
                className={`flex items-center justify-between gap-3 bg-white px-3.5 py-2.5 rounded-xl border ${
                  row.paid ? 'border-emerald-200/80' : 'border-neutral-200'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-neutral-900 truncate">
                    {row.name}
                    {row.username && (
                      <span className="text-neutral-400 font-normal ml-1">@{row.username}</span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-bold text-neutral-900">
                    {formatCurrency(row.amount)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-md border ${
                      row.paid
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-neutral-100 text-neutral-500 border-neutral-200'
                    }`}
                  >
                    {row.paid ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <X className="w-3 h-3 text-neutral-400" />
                    )}
                    {row.paid ? 'Paid' : 'Unpaid'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PollDetailModal({
  poll,
  projection,
  hasBotToken,
  isRefreshing,
  syncError,
  unarchiveError,
  onRefresh,
  onStopPoll,
  onClose,
  headerActions,
  renderStoppedContent,
  renderFinalizedContent,
}: PollDetailModalProps) {
  const [isStopping, setIsStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);

  useEffect(() => {
    setStopError(null);
    setConfirmStopOpen(false);
  }, [poll.id, poll.stage]);

  useEscapeKey(onClose, !isStopping && !confirmStopOpen);

  const handleConfirmStop = async () => {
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
      setConfirmStopOpen(false);
    }
  };

  const sessionOptions = projection.options.filter((option) => !option.isFallback);
  const fallbackOptions = projection.options.filter((option) => option.isFallback);

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={poll.question}
        className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        onClick={() => {
          if (!isStopping && !confirmStopOpen) onClose();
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

              {!poll.archived && poll.stage === 'live' && (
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
                      setConfirmStopOpen(true);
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

          {!poll.archived && poll.stage === 'live' && syncError && (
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

          {poll.archived && unarchiveError && (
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
          )}

          {poll.archived ? (
            <>
              <div
                data-testid="archived-readonly-banner"
                className="rounded-2xl bg-neutral-100 border border-neutral-200 px-4 py-3 flex items-start gap-2.5 text-xs text-neutral-700"
              >
                <Archive className="w-4 h-4 shrink-0 mt-0.5 text-neutral-500" />
                <p>
                  This poll is <strong>Archived</strong> and read-only.{' '}
                  <strong>Return it to Active Polls</strong> to edit Rosters, update payments, or
                  publish.
                </p>
              </div>

              {poll.stage === 'finalized' && poll.paymentSummary && (
                <ArchivedPaymentSummarySnapshot summary={poll.paymentSummary} />
              )}

              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-4 bg-neutral-400 rounded-full" />
                  <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                    {poll.stage === 'finalized'
                      ? 'Original Poll Breakdown'
                      : 'Frozen Session Votes'}
                  </h3>
                </div>

                <div className="space-y-3">
                  {sessionOptions.map((option) => (
                    <SessionVotesCard
                      key={option.optionIndex}
                      option={option}
                      testIdPrefix="archived-session"
                    />
                  ))}
                </div>
              </div>

              {poll.stage !== 'finalized' && <LiveCostEstimatesSection projection={projection} />}

              {poll.publishedLineups && poll.publishedLineups.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
                    <h3 className="text-xs font-bold text-neutral-700 uppercase tracking-wider">
                      Published Lineups ({poll.publishedLineups.length})
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {poll.publishedLineups.map((lineup) => (
                      <span
                        key={lineup.optionIndex}
                        className="inline-flex items-center gap-1.5 text-xs bg-emerald-50 text-emerald-800 border border-emerald-200 px-2.5 py-1 rounded-lg"
                      >
                        <Check className="w-3 h-3 text-emerald-600" />
                        {poll.options[lineup.optionIndex]?.text ??
                          `Session #${lineup.optionIndex + 1}`}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <FallbackOptionSection
                fallbackOptions={fallbackOptions}
                description="Shown for context only — not priced and excluded from Rosters, Lineups, and cost splits."
              />
            </>
          ) : (
            <>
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
                  <FallbackOptionSection
                fallbackOptions={fallbackOptions}
                description="Shown for context only — not priced and excluded from Rosters, Lineups, and cost splits."
              />
                </>
              )}

              {poll.stage === 'stopped' && renderStoppedContent?.(poll, projection)}

              {poll.stage === 'finalized' && renderFinalizedContent?.(poll, projection)}
            </>
          )}
          </div>
        </div>
      </div>

      {confirmStopOpen && !poll.archived && poll.stage === 'live' && (
        <ConfirmModal
          title="Stop Poll?"
          description={
            <>
              <p>
                Stop <strong className="text-neutral-900">{poll.question}</strong> in Telegram?
              </p>
              <p className="text-xs text-neutral-500">
                This will close the poll to new votes in Telegram and freeze the current FCFS voter
                list onto the Roster so you can prepare Lineups and split Court Prices.
              </p>
            </>
          }
          confirmLabel={isStopping ? 'Stopping...' : 'Stop Poll'}
          tone="danger"
          isConfirming={isStopping}
          onConfirm={handleConfirmStop}
          onClose={() => {
            if (!isStopping) {
              setConfirmStopOpen(false);
            }
          }}
        />
      )}
    </>
  );
}
