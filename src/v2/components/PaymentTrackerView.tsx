import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  DollarSign,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { PollVoteProjection } from '../domain/fcfsReplay';
import { formatCurrency, stripLeadingAt } from '../domain/formatters';
import type {
  AddPaymentSummaryRowInput,
  PaymentTrackerResult,
  UpdatePaymentSummaryHeaderInput,
  UpdatePaymentSummaryRowPatch,
} from '../domain/paymentTracker';
import type { CreateManualPlayerInput } from '../domain/playerDirectory';
import {
  calculatePollRoster,
  type CalculatedSessionRoster,
} from '../domain/rosterCalculator';
import {
  computePaymentSummaryTotal,
  isRealTelegramUserId,
  MISSING_PRICE_WARNING_TEXT,
  parsePublishedLineupLines,
  parseTelegramUserIdInput,
} from '../domain/telegramFormatter';
import type { PaymentSummaryRow, Player, V2Poll } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { FallbackOptionSection } from './FallbackOptionCard';
import { PlayerPicker, type PlayerPickerOption } from './PlayerPicker';

export interface PaymentTrackerViewProps {
  poll: V2Poll;
  projection: PollVoteProjection;
  directoryPlayers: readonly Player[];
  hasBotToken: boolean;
  onTogglePaid: (rowId: string) => Promise<PaymentTrackerResult>;
  onUpdateHeader: (
    input: UpdatePaymentSummaryHeaderInput,
  ) => Promise<PaymentTrackerResult>;
  onUpdateRow: (
    rowId: string,
    patch: UpdatePaymentSummaryRowPatch,
  ) => Promise<PaymentTrackerResult>;
  onAddPlayer: (
    input: AddPaymentSummaryRowInput,
  ) => Promise<PaymentTrackerResult>;
  onRemoveRow: (rowId: string) => Promise<PaymentTrackerResult>;
  onResendSummary: () => Promise<PaymentTrackerResult>;
  onRetrySync?: () => Promise<PaymentTrackerResult>;
  onCreateManualPlayer: (input: CreateManualPlayerInput) => Promise<Player>;
}

interface SyncErrorBannerState {
  message: string;
  canResend: boolean;
  canRetrySync: boolean;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

interface PaymentRowCardProps {
  row: PaymentSummaryRow;
  onTogglePaid: (rowId: string) => Promise<void>;
  onUpdateRow: (
    rowId: string,
    patch: UpdatePaymentSummaryRowPatch,
  ) => Promise<PaymentTrackerResult>;
  onRequestRemove: (row: PaymentSummaryRow) => void;
}

function PaymentRowCard({
  row,
  onTogglePaid,
  onUpdateRow,
  onRequestRemove,
}: PaymentRowCardProps) {
  const initialRealTgId = isRealTelegramUserId(row.telegramUserId)
    ? row.telegramUserId
    : undefined;
  const [nameDraft, setNameDraft] = useState(row.name);
  const [handleDraft, setHandleDraft] = useState(row.username ?? '');
  const [tgIdDraft, setTgIdDraft] = useState(
    initialRealTgId !== undefined ? String(initialRealTgId) : '',
  );
  const [tgIdError, setTgIdError] = useState<string | null>(null);
  const [amountDraft, setAmountDraft] = useState(row.amount.toFixed(2));
  const [isToggling, setIsToggling] = useState(false);

  const nameFocusedRef = useRef(false);
  const handleFocusedRef = useRef(false);
  const tgIdFocusedRef = useRef(false);
  const amountFocusedRef = useRef(false);

  const lastCommittedNameRef = useRef(row.name);
  const lastCommittedHandleRef = useRef<string | undefined>(stripLeadingAt(row.username));
  const lastCommittedTgIdRef = useRef<number | undefined>(initialRealTgId);
  const lastCommittedAmountRef = useRef(row.amount);

  const committingNameRef = useRef(false);
  const revertingNameRef = useRef(false);
  const committingHandleRef = useRef(false);
  const revertingHandleRef = useRef(false);
  const committingTgIdRef = useRef(false);
  const revertingTgIdRef = useRef(false);
  const committingAmountRef = useRef(false);
  const revertingAmountRef = useRef(false);

  useEffect(() => {
    lastCommittedNameRef.current = row.name;
    if (!nameFocusedRef.current) {
      setNameDraft(row.name);
    }
  }, [row.name]);

  useEffect(() => {
    const cleaned = stripLeadingAt(row.username);
    lastCommittedHandleRef.current = cleaned;
    if (!handleFocusedRef.current) {
      setHandleDraft(cleaned ?? '');
    }
  }, [row.username]);

  useEffect(() => {
    const realId = isRealTelegramUserId(row.telegramUserId) ? row.telegramUserId : undefined;
    lastCommittedTgIdRef.current = realId;
    if (!tgIdFocusedRef.current) {
      setTgIdDraft(realId !== undefined ? String(realId) : '');
      setTgIdError(null);
    }
  }, [row.telegramUserId]);

  useEffect(() => {
    lastCommittedAmountRef.current = row.amount;
    if (!amountFocusedRef.current) {
      setAmountDraft(row.amount.toFixed(2));
    }
  }, [row.amount]);

  const commitName = async () => {
    if (committingNameRef.current) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(lastCommittedNameRef.current);
      return;
    }
    if (trimmed === lastCommittedNameRef.current) {
      setNameDraft(trimmed);
      return;
    }
    committingNameRef.current = true;
    setNameDraft(trimmed);
    try {
      const result = await onUpdateRow(row.id, { name: trimmed });
      if (result.status !== 'store_error') {
        lastCommittedNameRef.current = trimmed;
      } else {
        setNameDraft(lastCommittedNameRef.current);
      }
    } catch {
      setNameDraft(lastCommittedNameRef.current);
    } finally {
      committingNameRef.current = false;
    }
  };

  const commitHandle = async () => {
    if (committingHandleRef.current) return;
    const cleaned = stripLeadingAt(handleDraft);
    if (cleaned === lastCommittedHandleRef.current) {
      setHandleDraft(cleaned ?? '');
      return;
    }
    committingHandleRef.current = true;
    setHandleDraft(cleaned ?? '');
    try {
      const result = await onUpdateRow(row.id, { username: cleaned ?? '' });
      if (result.status !== 'store_error') {
        lastCommittedHandleRef.current = cleaned;
      } else {
        setHandleDraft(lastCommittedHandleRef.current ?? '');
      }
    } catch {
      setHandleDraft(lastCommittedHandleRef.current ?? '');
    } finally {
      committingHandleRef.current = false;
    }
  };

  const commitTgId = async () => {
    if (committingTgIdRef.current) return;
    const parsed = parseTelegramUserIdInput(tgIdDraft);
    if (!parsed.ok) {
      setTgIdError(parsed.error);
      return;
    }

    setTgIdError(null);
    const nextTgId = parsed.value;
    if (nextTgId === lastCommittedTgIdRef.current) {
      setTgIdDraft(nextTgId !== undefined ? String(nextTgId) : '');
      return;
    }

    committingTgIdRef.current = true;
    setTgIdDraft(nextTgId !== undefined ? String(nextTgId) : '');
    try {
      const result = await onUpdateRow(row.id, { telegramUserId: nextTgId ?? null });
      if (result.status !== 'store_error') {
        lastCommittedTgIdRef.current = nextTgId;
      } else {
        setTgIdDraft(
          lastCommittedTgIdRef.current !== undefined
            ? String(lastCommittedTgIdRef.current)
            : '',
        );
      }
    } catch {
      setTgIdDraft(
        lastCommittedTgIdRef.current !== undefined
          ? String(lastCommittedTgIdRef.current)
          : '',
      );
    } finally {
      committingTgIdRef.current = false;
    }
  };

  const commitAmount = async () => {
    if (committingAmountRef.current) return;
    const trimmed = amountDraft.trim();
    if (!trimmed) {
      setAmountDraft(lastCommittedAmountRef.current.toFixed(2));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setAmountDraft(lastCommittedAmountRef.current.toFixed(2));
      return;
    }
    const rounded = Number(parsed.toFixed(2));
    if (rounded === lastCommittedAmountRef.current) {
      setAmountDraft(rounded.toFixed(2));
      return;
    }
    committingAmountRef.current = true;
    setAmountDraft(rounded.toFixed(2));
    try {
      const result = await onUpdateRow(row.id, { amount: rounded });
      if (result.status !== 'store_error') {
        lastCommittedAmountRef.current = rounded;
      } else {
        setAmountDraft(lastCommittedAmountRef.current.toFixed(2));
      }
    } catch {
      setAmountDraft(lastCommittedAmountRef.current.toFixed(2));
    } finally {
      committingAmountRef.current = false;
    }
  };

  const handleNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitName();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingNameRef.current = true;
      setNameDraft(lastCommittedNameRef.current);
      event.currentTarget.blur();
    }
  };

  const handleHandleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitHandle();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingHandleRef.current = true;
      setHandleDraft(lastCommittedHandleRef.current ?? '');
      event.currentTarget.blur();
    }
  };

  const handleTgIdKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitTgId();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingTgIdRef.current = true;
      setTgIdError(null);
      setTgIdDraft(
        lastCommittedTgIdRef.current !== undefined ? String(lastCommittedTgIdRef.current) : '',
      );
      event.currentTarget.blur();
    }
  };

  const handleAmountKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitAmount();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingAmountRef.current = true;
      setAmountDraft(lastCommittedAmountRef.current.toFixed(2));
      event.currentTarget.blur();
    }
  };

  const handleToggle = async () => {
    setIsToggling(true);
    try {
      await onTogglePaid(row.id);
    } finally {
      setIsToggling(false);
    }
  };

  return (
    <div
      data-testid={`payment-row-${row.id}`}
      className={`flex flex-col gap-2 bg-white p-3 rounded-xl border shadow-xs transition-colors ${
        row.paid ? 'border-emerald-200/80' : 'border-neutral-200/80'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div
            aria-hidden="true"
            className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-colors ${
              row.paid
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-neutral-100 text-neutral-500'
            }`}
          >
            {getInitials(row.name)}
          </div>

          <div className="min-w-0 flex-1 grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2">
            <input
              type="text"
              value={nameDraft}
              aria-label={`Player name for ${row.name}`}
              data-testid={`payment-row-name-${row.id}`}
              onFocus={() => {
                nameFocusedRef.current = true;
                revertingNameRef.current = false;
              }}
              onChange={(event) => {
                revertingNameRef.current = false;
                setNameDraft(event.target.value);
              }}
              onBlur={() => {
                nameFocusedRef.current = false;
                if (revertingNameRef.current) {
                  revertingNameRef.current = false;
                  return;
                }
                void commitName();
              }}
              onKeyDown={handleNameKeyDown}
              placeholder="Player name"
              className="w-full px-1.5 py-0.5 text-sm font-semibold text-neutral-900 bg-transparent border-b border-transparent hover:border-neutral-200 focus:border-indigo-400 focus:outline-none truncate"
            />

            <div className="flex items-center gap-0.5 min-w-0">
              <span className="text-xs text-neutral-400 select-none">@</span>
              <input
                type="text"
                value={handleDraft}
                aria-label={`Telegram handle for ${row.name}`}
                data-testid={`payment-row-handle-${row.id}`}
                onFocus={() => {
                  handleFocusedRef.current = true;
                  revertingHandleRef.current = false;
                }}
                onChange={(event) => {
                  revertingHandleRef.current = false;
                  setHandleDraft(event.target.value);
                }}
                onBlur={() => {
                  handleFocusedRef.current = false;
                  if (revertingHandleRef.current) {
                    revertingHandleRef.current = false;
                    return;
                  }
                  void commitHandle();
                }}
                onKeyDown={handleHandleKeyDown}
                placeholder="handle"
                className="w-full px-1 py-0.5 text-xs text-neutral-600 placeholder:text-neutral-300 bg-transparent border-b border-transparent hover:border-neutral-200 focus:border-indigo-400 focus:outline-none truncate"
              />
            </div>

            <div className="flex items-center gap-1 min-w-0">
              <span className="text-[11px] text-neutral-400 select-none shrink-0">ID</span>
              <input
                type="text"
                inputMode="numeric"
                value={tgIdDraft}
                aria-label={`Telegram User ID for ${row.name}`}
                data-testid={`payment-row-tgid-${row.id}`}
                onFocus={() => {
                  tgIdFocusedRef.current = true;
                  revertingTgIdRef.current = false;
                }}
                onChange={(event) => {
                  revertingTgIdRef.current = false;
                  setTgIdDraft(event.target.value);
                  if (tgIdError) setTgIdError(null);
                }}
                onBlur={() => {
                  tgIdFocusedRef.current = false;
                  if (revertingTgIdRef.current) {
                    revertingTgIdRef.current = false;
                    return;
                  }
                  void commitTgId();
                }}
                onKeyDown={handleTgIdKeyDown}
                placeholder="Telegram ID"
                className={`w-full px-1 py-0.5 text-xs text-neutral-600 placeholder:text-neutral-300 bg-transparent border-b hover:border-neutral-200 focus:outline-none truncate ${
                  tgIdError
                    ? 'border-red-400 focus:border-red-500'
                    : 'border-transparent focus:border-indigo-400'
                }`}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0">
          <div className="relative flex items-center">
            <DollarSign className="w-3.5 h-3.5 text-neutral-400 absolute left-2 pointer-events-none" />
            <input
              type="number"
              min="0"
              step="0.5"
              value={amountDraft}
              aria-label={`Amount for ${row.name}`}
              data-testid={`payment-row-amount-${row.id}`}
              onFocus={() => {
                amountFocusedRef.current = true;
                revertingAmountRef.current = false;
              }}
              onChange={(event) => {
                revertingAmountRef.current = false;
                setAmountDraft(event.target.value);
              }}
              onBlur={() => {
                amountFocusedRef.current = false;
                if (revertingAmountRef.current) {
                  revertingAmountRef.current = false;
                  return;
                }
                void commitAmount();
              }}
              onKeyDown={handleAmountKeyDown}
              className="w-24 pl-6 pr-2 py-1 text-xs font-bold text-neutral-900 bg-neutral-50/70 border border-neutral-200 rounded-lg hover:border-neutral-300 focus:bg-white focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-right"
            />
          </div>

          <button
            type="button"
            disabled={isToggling}
            aria-pressed={row.paid}
            aria-label={row.paid ? `Mark ${row.name} unpaid` : `Mark ${row.name} paid`}
            data-testid={`payment-row-toggle-${row.id}`}
            onClick={() => {
              void handleToggle();
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors disabled:opacity-50 min-w-[84px] justify-center ${
              row.paid
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 shadow-xs hover:bg-emerald-100/80'
                : 'bg-white text-neutral-500 border-neutral-200 hover:border-indigo-300 hover:text-indigo-600'
            }`}
          >
            {isToggling ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : row.paid ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <X className="w-3.5 h-3.5 text-neutral-400" />
            )}
            {row.paid ? 'Paid' : 'Unpaid'}
          </button>

          <button
            type="button"
            disabled={isToggling}
            aria-label={`Remove ${row.name} from Payment Summary`}
            data-testid={`payment-row-remove-${row.id}`}
            title="Remove row"
            onClick={() => {
              onRequestRemove(row);
            }}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {tgIdError && (
        <p role="alert" className="text-[11px] text-red-600 font-medium pl-11">
          {tgIdError}
        </p>
      )}
    </div>
  );
}

export function PublishedLineupsSection({ poll }: { poll: V2Poll }) {
  const lineups = useMemo(
    () => [...(poll.publishedLineups ?? [])].sort((a, b) => a.optionIndex - b.optionIndex),
    [poll.publishedLineups],
  );

  if (lineups.length === 0) {
    return null;
  }

  return (
    <div data-testid="published-lineups-section" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
          <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
            Published Lineups ({lineups.length})
          </h3>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {lineups.map((lineup) => {
          const sessionTitle =
            poll.options[lineup.optionIndex]?.text ?? `Session #${lineup.optionIndex + 1}`;
          const lines = parsePublishedLineupLines(lineup.text);
          return (
            <div
              key={lineup.optionIndex}
              data-testid={`published-lineup-${lineup.optionIndex}`}
              className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-neutral-900">{sessionTitle}</h4>
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full shrink-0">
                  <Check className="w-3 h-3 text-emerald-600" />
                  Sent
                </span>
              </div>

              {lines.length === 0 ? (
                <p className="text-xs text-neutral-400 italic">
                  No Players recorded in this Lineup.
                </p>
              ) : (
                <ul className="space-y-0.5 text-xs text-neutral-800 bg-white rounded-xl border border-neutral-200/80 p-3">
                  {lines.map((line, index) => (
                    <li key={`${lineup.optionIndex}-${index}`}>{line}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PostStopSessionBreakdownCard({ session }: { session: CalculatedSessionRoster }) {
  let selectedSequence = 0;

  return (
    <div
      data-testid={`finalized-session-${session.optionIndex}`}
      className={`rounded-xl border p-3.5 space-y-2.5 ${
        session.isIncluded
          ? 'bg-white border-neutral-200'
          : 'bg-neutral-50/80 border-neutral-200/80 opacity-85'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4
              className={`text-xs font-bold ${
                session.isIncluded ? 'text-neutral-900' : 'text-neutral-500 line-through'
              }`}
            >
              {session.text}
            </h4>
            <span
              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                session.isIncluded
                  ? 'bg-emerald-100 text-emerald-700'
                  : 'bg-neutral-200 text-neutral-600'
              }`}
            >
              {session.isIncluded ? 'Included' : 'Excluded'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500">
            <span>
              Court Price:{' '}
              <strong className="text-neutral-700">
                {session.courtPrice !== undefined && session.courtPrice > 0
                  ? formatCurrency(session.courtPrice)
                  : 'TBD'}
              </strong>
            </span>
            {session.isIncluded && session.sharePerPlayer > 0 && (
              <span className="text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md font-semibold">
                {formatCurrency(session.sharePerPlayer)} / player
              </span>
            )}
          </div>
        </div>
        <span className="text-[11px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md shrink-0">
          {session.selectedCount}
          {session.players.length !== session.selectedCount ? ` / ${session.players.length}` : ''}{' '}
          selected
        </span>
      </div>

      {session.players.length === 0 ? (
        <p className="text-xs text-neutral-400 italic">No Players in this Roster.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {session.players.map((player) => {
            const rosterNumber = player.selected ? ++selectedSequence : null;
            return (
              <div
                key={player.playerId}
                data-selected={player.selected ? 'true' : 'false'}
                className={`text-xs border px-2 py-0.5 rounded-lg inline-flex items-center gap-1 ${
                  player.selected
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-neutral-100 border-neutral-200 text-neutral-500'
                }`}
              >
                <span className="font-bold opacity-60">
                  {rosterNumber !== null ? `${rosterNumber}.` : '–'}
                </span>
                <span className={`font-medium ${player.selected ? '' : 'line-through'}`}>
                  {player.name}
                </span>
                {player.username && <span className="opacity-70">@{player.username}</span>}
                {!player.selected && (
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500 ml-0.5">
                    Unselected
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PostStopRosterBreakdown({
  poll,
  defaultExpanded = false,
}: {
  poll: V2Poll;
  defaultExpanded?: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);

  useEffect(() => {
    setIsExpanded(defaultExpanded);
  }, [poll.id, defaultExpanded]);

  const rosterCalculation = useMemo(() => calculatePollRoster(poll), [poll]);

  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 py-1 text-left group"
      >
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-neutral-300 rounded-full" />
          <span className="text-xs font-bold text-neutral-700 group-hover:text-neutral-900 uppercase tracking-wider transition-colors">
            Post-Stop Roster Breakdown &middot; Original Poll Results
          </span>
          <span className="text-[11px] font-medium text-neutral-400">
            ({rosterCalculation.includedSessions.length} of {rosterCalculation.sessions.length}{' '}
            Sessions included)
          </span>
        </div>
        {isExpanded ? (
          <ChevronDown className="w-4 h-4 text-neutral-400" />
        ) : (
          <ChevronRight className="w-4 h-4 text-neutral-400" />
        )}
      </button>

      {isExpanded && (
        <div data-testid="original-poll-results" className="space-y-4">
          <div data-testid="post-stop-roster-breakdown" className="space-y-4">
            <div className="space-y-2.5">
              {rosterCalculation.sessions.map((session) => (
                <PostStopSessionBreakdownCard key={session.optionIndex} session={session} />
              ))}
            </div>

            <FallbackOptionSection
              fallbackOptions={rosterCalculation.fallbackOptions.map((option) => ({
                optionIndex: option.optionIndex,
                text: option.text,
                voters: option.players,
              }))}
              headingLevel="h4"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function PaymentTrackerView({
  poll,
  projection: _projection,
  directoryPlayers,
  hasBotToken,
  onTogglePaid,
  onUpdateHeader,
  onUpdateRow,
  onAddPlayer,
  onRemoveRow,
  onResendSummary,
  onRetrySync,
  onCreateManualPlayer,
}: PaymentTrackerViewProps) {
  const summary = poll.paymentSummary;

  const [titleDraft, setTitleDraft] = useState(summary?.title ?? '');
  const [instructionsDraft, setInstructionsDraft] = useState(summary?.instructions ?? '');
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [addAmountDraft, setAddAmountDraft] = useState('0');
  const [syncError, setSyncError] = useState<SyncErrorBannerState | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [pendingRemoveRow, setPendingRemoveRow] = useState<PaymentSummaryRow | null>(null);
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);

  const titleFocusedRef = useRef(false);
  const instructionsFocusedRef = useRef(false);
  const lastCommittedTitleRef = useRef((summary?.title ?? '').trim());
  const lastCommittedInstructionsRef = useRef((summary?.instructions ?? '').trim());
  const committingHeaderRef = useRef(false);
  const revertingTitleRef = useRef(false);
  const revertingInstructionsRef = useRef(false);

  useEffect(() => {
    const committedTitle = (summary?.title ?? '').trim();
    lastCommittedTitleRef.current = committedTitle;
    if (!titleFocusedRef.current) {
      setTitleDraft(summary?.title ?? '');
    }
  }, [poll.id, summary?.title]);

  useEffect(() => {
    const committedInstructions = (summary?.instructions ?? '').trim();
    lastCommittedInstructionsRef.current = committedInstructions;
    if (!instructionsFocusedRef.current) {
      setInstructionsDraft(summary?.instructions ?? '');
    }
  }, [poll.id, summary?.instructions]);

  const hasPaymentSummary = Boolean(summary);

  useEffect(() => {
    setSyncError(null);
    setIsPickerOpen(false);
    setAddAmountDraft('0');
    setPendingRemoveRow(null);
  }, [poll.id, hasPaymentSummary]);

  const rows = summary?.rows ?? [];
  const totalToCollect = useMemo(() => computePaymentSummaryTotal(rows), [rows]);
  const paidCount = useMemo(() => rows.filter((row) => row.paid).length, [rows]);

  const excludePlayerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.id);
      if (row.playerId) {
        ids.add(row.playerId);
      }
    }
    return ids;
  }, [rows]);

  const runMutation = async (
    action: () => Promise<PaymentTrackerResult>,
  ): Promise<PaymentTrackerResult> => {
    setPendingSyncCount((count) => count + 1);
    try {
      const result = await action();
      if (result.ok) {
        setSyncError(null);
      } else {
        setSyncError({
          message: result.error ?? 'Failed to sync Payment Summary with Telegram.',
          canResend: Boolean(result.canResend),
          canRetrySync: Boolean(result.canRetrySync),
        });
      }
      return result;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to sync Payment Summary with Telegram.';
      setSyncError({ message, canResend: false, canRetrySync: false });
      return { ok: false, status: 'store_error', poll, error: message };
    } finally {
      setPendingSyncCount((count) => Math.max(0, count - 1));
    }
  };

  const commitHeaderIfChanged = async () => {
    if (committingHeaderRef.current) return;
    const nextTitle = titleDraft.trim();
    const nextInstructions = instructionsDraft.trim();
    if (
      nextTitle === lastCommittedTitleRef.current &&
      nextInstructions === lastCommittedInstructionsRef.current
    ) {
      return;
    }
    committingHeaderRef.current = true;
    try {
      const result = await runMutation(() =>
        onUpdateHeader({ title: nextTitle, instructions: nextInstructions }),
      );
      if (result.status !== 'store_error') {
        lastCommittedTitleRef.current = nextTitle;
        lastCommittedInstructionsRef.current = nextInstructions;
      } else {
        setTitleDraft(lastCommittedTitleRef.current);
        setInstructionsDraft(lastCommittedInstructionsRef.current);
      }
    } catch {
      setTitleDraft(lastCommittedTitleRef.current);
      setInstructionsDraft(lastCommittedInstructionsRef.current);
    } finally {
      committingHeaderRef.current = false;
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitHeaderIfChanged();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingTitleRef.current = true;
      setTitleDraft(lastCommittedTitleRef.current);
      event.currentTarget.blur();
    }
  };

  const handleInstructionsKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      revertingInstructionsRef.current = true;
      setInstructionsDraft(lastCommittedInstructionsRef.current);
      event.currentTarget.blur();
    }
  };

  const parseInitialAddAmount = (): number => {
    const parsed = Number(addAmountDraft.trim());
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Number(parsed.toFixed(2));
  };

  const handleSelectDirectoryPlayer = async (player: PlayerPickerOption) => {
    const result = await runMutation(() =>
      onAddPlayer({
        playerId: player.id,
        telegramUserId: player.telegramUserId,
        name: player.name,
        username: player.username,
        amount: parseInitialAddAmount(),
      }),
    );
    if (result.status === 'store_error') {
      throw new Error(result.error ?? 'Failed to add Player to Payment Summary.');
    }
    setAddAmountDraft('0');
    setIsPickerOpen(false);
  };

  const handleCreateAndAddManualPlayer = async (input: CreateManualPlayerInput) => {
    const created = await onCreateManualPlayer(input);
    const result = await runMutation(() =>
      onAddPlayer({
        playerId: created.id,
        telegramUserId: created.telegramUserId,
        name: created.name,
        username: created.username,
        amount: parseInitialAddAmount(),
      }),
    );
    if (result.status === 'store_error') {
      throw new Error(result.error ?? 'Failed to add Player to Payment Summary.');
    }
    setAddAmountDraft('0');
    setIsPickerOpen(false);
  };

  const handleResendClick = async () => {
    setIsResending(true);
    try {
      await runMutation(() => onResendSummary());
    } finally {
      setIsResending(false);
    }
  };

  const handleRetrySyncClick = async () => {
    if (!onRetrySync) return;
    setIsRetryingSync(true);
    try {
      await runMutation(() => onRetrySync());
    } finally {
      setIsRetryingSync(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!pendingRemoveRow) return;
    setIsConfirmingRemove(true);
    try {
      await runMutation(() => onRemoveRow(pendingRemoveRow.id));
    } finally {
      setIsConfirmingRemove(false);
      setPendingRemoveRow(null);
    }
  };

  return (
    <div data-testid="payment-tracker-view" className="space-y-6">
      <div className="rounded-2xl bg-indigo-50 border border-indigo-200 px-4 py-3 text-xs text-indigo-900 flex flex-wrap items-center justify-between gap-2">
        <p>
          This poll is <strong>Finalized</strong> — edits below update the live Telegram Payment
          Summary automatically.
        </p>
        {pendingSyncCount > 0 && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Syncing...
          </span>
        )}
      </div>

      {!hasBotToken && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <p>
            Telegram Bot Token is not configured in Settings. Changes will be saved in-app, but
            cannot sync to Telegram until a token is added.
          </p>
        </div>
      )}

      {syncError && (
        <div
          role="alert"
          data-testid="payment-sync-error"
          className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800 space-y-2.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <div>
                <p className="font-semibold text-red-900">Telegram sync failed</p>
                <p className="mt-0.5 text-red-700">{syncError.message}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSyncError(null)}
              aria-label="Dismiss error"
              className="p-1 rounded-lg text-red-400 hover:text-red-700 hover:bg-red-100 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {syncError.canResend && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={isResending || isRetryingSync || !hasBotToken}
                onClick={() => {
                  void handleResendClick();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs transition-colors disabled:opacity-50"
              >
                {isResending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                {isResending ? 'Re-sending...' : 'Re-send Payment Summary'}
              </button>
              <span className="text-[11px] text-red-700">
                Posts a fresh Payment Summary message and re-links future edits to it.
              </span>
            </div>
          )}

          {syncError.canRetrySync && onRetrySync && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={isRetryingSync || isResending || !hasBotToken}
                onClick={() => {
                  void handleRetrySyncClick();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs transition-colors disabled:opacity-50"
              >
                {isRetryingSync ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {isRetryingSync ? 'Retrying sync...' : 'Retry Sync'}
              </button>
              <span className="text-[11px] text-red-700">
                Pushes the latest saved Payment Summary to Telegram.
              </span>
            </div>
          )}
        </div>
      )}

      {!summary ? (
        <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-5 text-xs text-neutral-500">
          No Payment Summary is attached to this finalized poll.
        </div>
      ) : (
        <div className="space-y-5">
          {/* Header Bar & Live App-Only Total to Collect */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
              <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                Live Payment Tracker
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                {paidCount} / {rows.length} paid
              </span>
              <span
                data-testid="payment-tracker-total"
                className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-100"
              >
                Total to collect: {formatCurrency(totalToCollect)}
              </span>
              <span className="text-[10px] font-medium text-neutral-400">App only</span>
            </div>
          </div>

          {/* Header / Payment Note Inline Editors (sync on blur / Enter) */}
          <div className="rounded-2xl border border-neutral-200 bg-neutral-50/50 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor={`tracker-title-${poll.id}`}
                className="block text-[11px] font-semibold text-neutral-600"
              >
                Payment Summary title
              </label>
              <input
                id={`tracker-title-${poll.id}`}
                type="text"
                value={titleDraft}
                aria-label="Payment Summary title"
                onFocus={() => {
                  titleFocusedRef.current = true;
                  revertingTitleRef.current = false;
                }}
                onChange={(event) => {
                  revertingTitleRef.current = false;
                  setTitleDraft(event.target.value);
                }}
                onBlur={() => {
                  titleFocusedRef.current = false;
                  if (revertingTitleRef.current) {
                    revertingTitleRef.current = false;
                    return;
                  }
                  void commitHeaderIfChanged();
                }}
                onKeyDown={handleTitleKeyDown}
                placeholder="💰 Summary Payments"
                className="w-full px-3 py-1.5 text-xs font-semibold text-neutral-900 bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`tracker-instructions-${poll.id}`}
                className="block text-[11px] font-semibold text-neutral-600"
              >
                Payment instructions / note
              </label>
              <textarea
                id={`tracker-instructions-${poll.id}`}
                rows={2}
                value={instructionsDraft}
                aria-label="Payment instructions"
                onFocus={() => {
                  instructionsFocusedRef.current = true;
                  revertingInstructionsRef.current = false;
                }}
                onChange={(event) => {
                  revertingInstructionsRef.current = false;
                  setInstructionsDraft(event.target.value);
                }}
                onBlur={() => {
                  instructionsFocusedRef.current = false;
                  if (revertingInstructionsRef.current) {
                    revertingInstructionsRef.current = false;
                    return;
                  }
                  void commitHeaderIfChanged();
                }}
                onKeyDown={handleInstructionsKeyDown}
                placeholder="Zelle details..."
                className="w-full px-3 py-1.5 text-xs text-neutral-800 bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 resize-y"
              />
            </div>
          </div>

          {summary.hasMissingPriceWarning && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-xs text-amber-800">
              {MISSING_PRICE_WARNING_TEXT}
            </div>
          )}

          {/* Player Payment Rows */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-neutral-500">
                Toggle Paid/Unpaid or add/remove rows to sync immediately; text &amp; amount edits
                sync on blur or Enter.
              </p>
              <button
                type="button"
                aria-expanded={isPickerOpen}
                onClick={() => setIsPickerOpen((open) => !open)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 rounded-xl hover:bg-indigo-50 transition-colors shrink-0"
              >
                {isPickerOpen ? (
                  <Plus className="w-3.5 h-3.5 rotate-45" />
                ) : (
                  <UserPlus className="w-3.5 h-3.5" />
                )}
                Add Player
              </button>
            </div>

            {isPickerOpen && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-100 bg-white px-3 py-2">
                  <label
                    htmlFor={`tracker-add-amount-${poll.id}`}
                    className="text-xs font-semibold text-neutral-600"
                  >
                    Initial amount ($)
                  </label>
                  <div className="relative">
                    <DollarSign className="w-3.5 h-3.5 text-neutral-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id={`tracker-add-amount-${poll.id}`}
                      type="number"
                      min="0"
                      step="0.5"
                      value={addAmountDraft}
                      aria-label="Initial amount for added Player"
                      onChange={(event) => setAddAmountDraft(event.target.value)}
                      className="w-24 pl-6 pr-2 py-1 text-xs font-semibold text-neutral-900 bg-neutral-50 border border-neutral-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
                    />
                  </div>
                  <span className="text-[11px] text-neutral-400">
                    Other Players&apos; amounts stay unchanged.
                  </span>
                </div>

                <PlayerPicker
                  directoryPlayers={directoryPlayers}
                  excludePlayerIds={excludePlayerIds}
                  onSelectPlayer={handleSelectDirectoryPlayer}
                  onCreateManualPlayer={handleCreateAndAddManualPlayer}
                  submitLabel="Add Player"
                  onClose={() => setIsPickerOpen(false)}
                />
              </div>
            )}

            {rows.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-200 bg-neutral-50/50 px-4 py-6 text-center text-xs text-neutral-400 italic">
                No payment rows yet. Click &ldquo;Add Player&rdquo; to add someone to this Payment
                Summary.
              </div>
            ) : (
              <div data-testid="payment-rows-list" className="space-y-2">
                {rows.map((row) => (
                  <PaymentRowCard
                    key={row.id}
                    row={row}
                    onTogglePaid={async (rowId) => {
                      await runMutation(() => onTogglePaid(rowId));
                    }}
                    onUpdateRow={(rowId, patch) =>
                      runMutation(() => onUpdateRow(rowId, patch))
                    }
                    onRequestRemove={(targetRow) => setPendingRemoveRow(targetRow)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Published Lineups & Collapsible Post-Stop Roster Breakdown */}
      <div className="pt-2 border-t border-neutral-200 space-y-5">
        <PublishedLineupsSection poll={poll} />
        <PostStopRosterBreakdown poll={poll} defaultExpanded={!hasPaymentSummary} />
      </div>

      {pendingRemoveRow && (
        <ConfirmModal
          title="Remove Player from Payment Summary?"
          description={
            <p>
              Remove <strong className="text-neutral-900">{pendingRemoveRow.name}</strong> (
              {formatCurrency(pendingRemoveRow.amount)}) from this Payment Summary? This will
              immediately update the live Telegram message.
            </p>
          }
          confirmLabel="Remove Player"
          tone="danger"
          isConfirming={isConfirmingRemove}
          onConfirm={handleConfirmRemove}
          onClose={() => {
            if (!isConfirmingRemove) setPendingRemoveRow(null);
          }}
        />
      )}
    </div>
  );
}
