import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Lock,
  Plus,
  UserPlus,
} from 'lucide-react';
import { formatCurrency } from '../domain/formatters';
import type { CreateManualPlayerInput } from '../domain/playerDirectory';
import {
  addPlayerToSessionRoster,
  calculatePollRoster,
  getOtherSessionVotersForOption,
  MIN_SELECTED_PLAYERS_PER_SESSION,
  reorderPlayerInSession,
  togglePlayerSelectedInSession,
  toggleSessionIncluded,
  updateSessionCourtPrice,
  type CalculatedSessionRoster,
  type PollRosterCalculation,
} from '../domain/rosterCalculator';
import type { Player, V2Poll } from '../types';
import { FallbackOptionSection } from './FallbackOptionCard';
import { PlayerPicker, type PlayerPickerOption } from './PlayerPicker';

export interface RosterPreparationViewProps {
  poll: V2Poll;
  directoryPlayers: readonly Player[];
  isPublishing?: boolean;
  onUpdatePoll: (updater: (current: V2Poll) => V2Poll) => Promise<void>;
  onCreateManualPlayer: (input: CreateManualPlayerInput) => Promise<Player>;
  /** Slot for Ticket #9 (Live Lineup & Payment Previews + Publish & Finalize controls). */
  renderPublishSection?: (context: {
    poll: V2Poll;
    calculation: PollRosterCalculation;
  }) => ReactNode;
}

interface SessionCourtPriceInputProps {
  optionIndex: number;
  sessionText: string;
  courtPrice: number | undefined;
  disabled: boolean;
  onChangePrice: (nextPrice: number | undefined) => void;
}

const COURT_PRICE_DEBOUNCE_MS = 300;

function formatCourtPriceDraft(price: number | undefined): string {
  if (price === undefined || !Number.isFinite(price) || price < 0) {
    return '';
  }
  return String(Number(price.toFixed(2)));
}

function parseCourtPriceDraft(
  rawValue: string,
): { valid: true; value: number | undefined } | { valid: false } {
  const trimmed = rawValue.trim();
  if (trimmed === '') {
    return { valid: true, value: undefined };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { valid: false };
  }
  return { valid: true, value: Number(parsed.toFixed(2)) };
}

function SessionCourtPriceInput({
  optionIndex,
  sessionText,
  courtPrice,
  disabled,
  onChangePrice,
}: SessionCourtPriceInputProps) {
  const [draft, setDraft] = useState<string>(() => formatCourtPriceDraft(courtPrice));
  const isFocusedRef = useRef(false);
  const revertingRef = useRef(false);
  const lastCommittedPriceRef = useRef<number | undefined>(courtPrice);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangePriceRef = useRef(onChangePrice);
  onChangePriceRef.current = onChangePrice;

  const clearDebounceTimer = () => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearDebounceTimer();
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      clearDebounceTimer();
    }
  }, [disabled]);

  useEffect(() => {
    lastCommittedPriceRef.current = courtPrice;
    if (isFocusedRef.current) {
      return;
    }
    setDraft(formatCourtPriceDraft(courtPrice));
  }, [courtPrice]);

  const commitPrice = (nextPrice: number | undefined) => {
    if (nextPrice === lastCommittedPriceRef.current) {
      return;
    }
    lastCommittedPriceRef.current = nextPrice;
    onChangePriceRef.current(nextPrice);
  };

  const handleChange = (rawValue: string) => {
    revertingRef.current = false;
    setDraft(rawValue);
    clearDebounceTimer();

    const parsed = parseCourtPriceDraft(rawValue);
    if (!parsed.valid) {
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      commitPrice(parsed.value);
    }, COURT_PRICE_DEBOUNCE_MS);
  };

  const handleBlur = () => {
    isFocusedRef.current = false;
    clearDebounceTimer();

    if (revertingRef.current) {
      revertingRef.current = false;
      setDraft(formatCourtPriceDraft(lastCommittedPriceRef.current));
      return;
    }

    const parsed = parseCourtPriceDraft(draft);
    if (!parsed.valid) {
      setDraft(formatCourtPriceDraft(lastCommittedPriceRef.current));
      return;
    }

    setDraft(formatCourtPriceDraft(parsed.value));
    commitPrice(parsed.value);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      clearDebounceTimer();
      revertingRef.current = true;
      setDraft(formatCourtPriceDraft(lastCommittedPriceRef.current));
      event.currentTarget.blur();
    }
  };

  const inputId = `court-price-${optionIndex}`;

  return (
    <div className="inline-flex items-center gap-1.5">
      <label htmlFor={inputId} className="text-xs font-medium text-neutral-500">
        Court Price
      </label>
      <div className="relative">
        <DollarSign className="w-3.5 h-3.5 text-neutral-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          id={inputId}
          type="number"
          min="0"
          step="0.5"
          value={draft}
          disabled={disabled}
          aria-label={`Court Price for ${sessionText}`}
          placeholder="0"
          onFocus={() => {
            isFocusedRef.current = true;
            revertingRef.current = false;
          }}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          className="w-24 pl-6 pr-2 py-1 text-xs font-semibold text-neutral-900 bg-white border border-neutral-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 disabled:bg-neutral-100 disabled:text-neutral-400"
        />
      </div>
    </div>
  );
}

interface SessionRosterCardProps {
  poll: V2Poll;
  session: CalculatedSessionRoster;
  directoryPlayers: readonly Player[];
  isPublishing: boolean;
  isLineupSent: boolean;
  isPickerOpen: boolean;
  onTogglePicker: () => void;
  onToggleIncluded: () => void;
  onChangeCourtPrice: (nextPrice: number | undefined) => void;
  onTogglePlayerSelected: (playerId: string) => void;
  onReorderPlayer: (playerId: string, direction: 'up' | 'down') => void;
  onAddExistingPlayer: (player: PlayerPickerOption) => Promise<void>;
  onAddManualPlayer: (input: CreateManualPlayerInput) => Promise<void>;
}

function SessionRosterCard({
  poll,
  session,
  directoryPlayers,
  isPublishing,
  isLineupSent,
  isPickerOpen,
  onTogglePicker,
  onToggleIncluded,
  onChangeCourtPrice,
  onTogglePlayerSelected,
  onReorderPlayer,
  onAddExistingPlayer,
  onAddManualPlayer,
}: SessionRosterCardProps) {
  const isLocked = isPublishing || isLineupSent;
  const otherSessionVoters = useMemo<PlayerPickerOption[]>(() => {
    return getOtherSessionVotersForOption(poll, session.optionIndex).map((entry) => ({
      id: entry.playerId,
      telegramUserId: entry.telegramUserId,
      name: entry.name,
      username: entry.username,
    }));
  }, [poll, session.optionIndex]);

  const excludePlayerIds = useMemo(
    () => new Set(session.players.map((p) => p.playerId)),
    [session.players],
  );

  // Compute sequential 1-based roster numbers for selected players only.
  let selectedSequence = 0;

  return (
    <div
      data-testid={`stopped-session-${session.optionIndex}`}
      className={`rounded-2xl border p-4 space-y-3.5 transition-colors ${
        session.isIncluded
          ? 'bg-white border-neutral-200 shadow-xs'
          : 'bg-neutral-50/80 border-neutral-200/80 opacity-80'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <label
            className={`mt-0.5 inline-flex items-center ${
              isLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              checked={session.isIncluded}
              disabled={isLocked}
              onChange={() => {
                if (!isLocked) onToggleIncluded();
              }}
              aria-label={`Include session ${session.text}`}
              className="w-4 h-4 rounded border-neutral-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>

          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4
                className={`text-sm font-bold leading-snug ${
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
              {isLineupSent && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                  <Lock className="w-2.5 h-2.5" />
                  Lineup Sent · Locked
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <SessionCourtPriceInput
                optionIndex={session.optionIndex}
                sessionText={session.text}
                courtPrice={session.courtPrice}
                disabled={!session.isIncluded || isLocked}
                onChangePrice={onChangeCourtPrice}
              />

              {session.isIncluded && session.sharePerPlayer > 0 && (
                <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-lg">
                  {formatCurrency(session.sharePerPlayer)} / player
                </span>
              )}

              {session.isIncluded && session.hasMissingPrice && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-lg">
                  <AlertTriangle className="w-3 h-3" />
                  Missing price ($0)
                </span>
              )}

              {session.isIncluded && session.isBelowMinPlayers && (
                <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-lg">
                  Need ≥ {MIN_SELECTED_PLAYERS_PER_SESSION} selected to publish
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-lg">
            {session.selectedCount}
            {session.players.length !== session.selectedCount
              ? ` / ${session.players.length}`
              : ''}{' '}
            selected
          </span>

          <button
            type="button"
            disabled={isLocked}
            onClick={onTogglePicker}
            aria-label={`Add Player to ${session.text}`}
            aria-expanded={isPickerOpen && !isLocked}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-indigo-700 bg-white border border-indigo-200 rounded-lg hover:bg-indigo-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isPickerOpen && !isLocked ? (
              <Plus className="w-3.5 h-3.5 rotate-45" />
            ) : (
              <UserPlus className="w-3.5 h-3.5" />
            )}
            Add Player
          </button>
        </div>
      </div>

      {session.players.length === 0 ? (
        <p className="text-xs text-neutral-400 italic">
          No Players in this Session Roster yet. Use Add Player to pick from other Sessions or the
          Central Player Directory.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {session.players.map((player, index) => {
            const rosterNumber = player.selected ? ++selectedSequence : null;
            return (
              <div
                key={player.playerId}
                data-testid="roster-player-chip"
                data-player-id={player.playerId}
                data-selected={player.selected ? 'true' : 'false'}
                className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-xs transition-colors ${
                  player.selected
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-neutral-100 border-neutral-200 text-neutral-500 opacity-80'
                }`}
              >
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => onTogglePlayerSelected(player.playerId)}
                  aria-pressed={player.selected}
                  aria-label={
                    player.selected
                      ? `Unselect ${player.name} from ${session.text}`
                      : `Select ${player.name} for ${session.text}`
                  }
                  className="inline-flex items-center gap-1.5 text-left rounded-lg px-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-60"
                  title={
                    isLocked
                      ? 'Roster locked'
                      : player.selected
                        ? 'Click to unselect from Roster'
                        : 'Click to re-select'
                  }
                >
                  <span
                    className={`inline-flex items-center justify-center w-4 h-4 rounded-md text-[10px] font-bold ${
                      player.selected
                        ? 'bg-emerald-200/70 text-emerald-900'
                        : 'bg-neutral-200 text-neutral-500'
                    }`}
                  >
                    {rosterNumber !== null ? `${rosterNumber}.` : '–'}
                  </span>
                  <span
                    className={`font-semibold ${
                      player.selected ? '' : 'line-through text-neutral-500'
                    }`}
                  >
                    {player.name}
                  </span>
                  {player.username && (
                    <span className="opacity-70 text-[11px]">@{player.username}</span>
                  )}
                  {player.selected && <Check className="w-3 h-3 text-emerald-600" />}
                </button>

                <div className="inline-flex items-center border-l border-current/15 pl-1 ml-0.5 gap-0.5">
                  <button
                    type="button"
                    disabled={isLocked || index === 0}
                    onClick={() => onReorderPlayer(player.playerId, 'up')}
                    aria-label={`Move ${player.name} earlier in ${session.text}`}
                    title="Move earlier"
                    className="min-w-[28px] min-h-[28px] inline-flex items-center justify-center rounded hover:bg-black/5 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isLocked || index === session.players.length - 1}
                    onClick={() => onReorderPlayer(player.playerId, 'down')}
                    aria-label={`Move ${player.name} later in ${session.text}`}
                    title="Move later"
                    className="min-w-[28px] min-h-[28px] inline-flex items-center justify-center rounded hover:bg-black/5 disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isPickerOpen && !isLocked && (
        <PlayerPicker
          directoryPlayers={directoryPlayers}
          otherSessionVoters={otherSessionVoters}
          excludePlayerIds={excludePlayerIds}
          onSelectPlayer={onAddExistingPlayer}
          onCreateManualPlayer={onAddManualPlayer}
          onClose={onTogglePicker}
        />
      )}
    </div>
  );
}

export function RosterPreparationView({
  poll,
  directoryPlayers,
  isPublishing = false,
  onUpdatePoll,
  onCreateManualPlayer,
  renderPublishSection,
}: RosterPreparationViewProps) {
  const [openPickerOptionIndex, setOpenPickerOptionIndex] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const calculation = useMemo(() => calculatePollRoster(poll), [poll]);
  const publishedOptionIndices = useMemo(
    () => new Set((poll.publishedLineups ?? []).map((lineup) => lineup.optionIndex)),
    [poll.publishedLineups],
  );

  useEffect(() => {
    if (
      openPickerOptionIndex !== null &&
      (isPublishing || publishedOptionIndices.has(openPickerOptionIndex))
    ) {
      setOpenPickerOptionIndex(null);
    }
  }, [isPublishing, openPickerOptionIndex, publishedOptionIndices]);

  const runPollUpdate = async (updater: (current: V2Poll) => V2Poll) => {
    if (isPublishing) return;
    setSaveError(null);
    try {
      await onUpdatePoll(updater);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save Roster changes.');
    }
  };

  return (
    <div data-testid="roster-preparation-view" className="space-y-6">
      <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900">
        Voting is closed in Telegram and votes are frozen. Include or exclude Sessions, confirm
        Court Prices, and adjust Rosters below — changes save automatically.
      </div>

      {saveError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 font-medium"
        >
          {saveError}
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
            <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
              Sessions &amp; Rosters
            </h3>
          </div>
          <span className="text-[11px] font-semibold text-neutral-500">
            {calculation.includedSessions.length} of {calculation.sessions.length} Sessions
            included
          </span>
        </div>

        <div className="space-y-3">
          {calculation.sessions.map((session) => (
            <SessionRosterCard
              key={session.optionIndex}
              poll={poll}
              session={session}
              directoryPlayers={directoryPlayers}
              isPublishing={isPublishing}
              isLineupSent={publishedOptionIndices.has(session.optionIndex)}
              isPickerOpen={openPickerOptionIndex === session.optionIndex}
              onTogglePicker={() =>
                setOpenPickerOptionIndex((prev) =>
                  prev === session.optionIndex ? null : session.optionIndex,
                )
              }
              onToggleIncluded={() => {
                void runPollUpdate((current) =>
                  toggleSessionIncluded(current, session.optionIndex),
                );
              }}
              onChangeCourtPrice={(nextPrice) => {
                void runPollUpdate((current) =>
                  updateSessionCourtPrice(current, session.optionIndex, nextPrice),
                );
              }}
              onTogglePlayerSelected={(playerId) => {
                void runPollUpdate((current) =>
                  togglePlayerSelectedInSession(current, session.optionIndex, playerId),
                );
              }}
              onReorderPlayer={(playerId, direction) => {
                void runPollUpdate((current) =>
                  reorderPlayerInSession(current, session.optionIndex, playerId, direction),
                );
              }}
              onAddExistingPlayer={async (player) => {
                setSaveError(null);
                await onUpdatePoll((current) =>
                  addPlayerToSessionRoster(current, session.optionIndex, player),
                );
              }}
              onAddManualPlayer={async (input) => {
                setSaveError(null);
                const created = await onCreateManualPlayer(input);
                await onUpdatePoll((current) =>
                  addPlayerToSessionRoster(current, session.optionIndex, created),
                );
              }}
            />
          ))}
        </div>
      </div>

      <div data-testid="roster-cost-summary" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
            <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
              Cost Split Summary
            </h3>
          </div>

          <span
            data-testid="roster-total-to-collect"
            className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-100"
          >
            Total to collect: {formatCurrency(calculation.totalToCollect)}
          </span>
        </div>

        <p className="text-xs text-neutral-500">
          Splits each included Session&apos;s Court Price evenly across selected Players, rounded up
          to the nearest $0.50 and summed per Player (excludes unselected Players, excluded
          Sessions, and Fallback Options).
        </p>

        {calculation.hasMissingPriceWarning && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-800">
            One or more included Sessions have a missing or $0 Court Price and contribute $0.00 to
            totals.
          </div>
        )}

        {calculation.playerPayments.length === 0 ? (
          <p className="text-xs text-neutral-400 italic">
            No selected Players in included Sessions yet.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {calculation.playerPayments.map((payment) => (
              <div
                key={payment.playerId}
                data-testid={`player-cost-${payment.playerId}`}
                className="flex items-center justify-between gap-3 bg-white px-3.5 py-2.5 rounded-xl border border-neutral-200"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-neutral-900 truncate">
                    {payment.name}
                    {payment.username && (
                      <span className="text-neutral-400 font-normal ml-1">
                        @{payment.username}
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-neutral-400">
                    {payment.sessionIndices.length}{' '}
                    {payment.sessionIndices.length === 1 ? 'Session' : 'Sessions'}
                  </p>
                </div>
                <span className="text-xs font-bold text-indigo-600 shrink-0">
                  {formatCurrency(payment.total)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {renderPublishSection?.({ poll, calculation })}

      <FallbackOptionSection
        fallbackOptions={calculation.fallbackOptions.map((option) => ({
          optionIndex: option.optionIndex,
          text: option.text,
          voters: option.players,
        }))}
        description="Shown for context only — never selectable as an included Session, not priced, and excluded from Rosters, Lineups, and cost splits."
      />
    </div>
  );
}
