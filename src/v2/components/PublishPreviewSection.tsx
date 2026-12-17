import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Send,
} from 'lucide-react';
import { DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE } from '../constants';
import { formatCurrency, stripLeadingAt } from '../domain/formatters';
import type { PublishPollResult } from '../domain/publishPoll';
import {
  MIN_SELECTED_PLAYERS_PER_SESSION,
  type PollRosterCalculation,
} from '../domain/rosterCalculator';
import {
  resolveDefaultCollector,
  resolveDefaultPaymentInstructions,
} from '../domain/settings';
import {
  buildInitialPaymentSummaryState,
  isRealTelegramUserId,
  MISSING_PRICE_WARNING_TEXT,
  renderPaymentInstructions,
  type TelegramPlayerMentionInput,
} from '../domain/telegramFormatter';
import type { OrganizerConfig, V2AppSettings, V2Poll } from '../types';

export interface PublishPreviewSectionProps {
  poll: V2Poll;
  calculation: PollRosterCalculation;
  settings: V2AppSettings;
  hasBotToken: boolean;
  isPublishing?: boolean;
  onPublishingChange?: (isPublishing: boolean) => void;
  onUpdatePoll: (updater: (current: V2Poll) => V2Poll) => Promise<void>;
  onPublish: (params: {
    poll: V2Poll;
    draftTitle: string;
    draftInstructions: string;
  }) => Promise<PublishPollResult>;
}

function PreviewPlayerMention({ player }: { player: TelegramPlayerMentionInput }) {
  const handle = stripLeadingAt(player.username);
  if (handle) {
    return (
      <>
        <span>{player.name}</span>{' '}
        <span className="text-indigo-600">(@{handle})</span>
      </>
    );
  }

  if (isRealTelegramUserId(player.telegramUserId)) {
    return <span className="text-indigo-600 underline decoration-indigo-300">{player.name}</span>;
  }

  return <span>{player.name}</span>;
}

const CUSTOM_COLLECTOR_VALUE = '__custom__';

function inferSelectedCollectorId(
  draftPaymentInstructions: string | undefined,
  organizers: readonly OrganizerConfig[],
  template: string,
  fallbackInstructions: string,
  defaultCollectorId: string,
): string {
  if (draftPaymentInstructions !== undefined) {
    const matched = organizers.find(
      (organizer) =>
        Boolean(organizer.zelle?.trim()) &&
        renderPaymentInstructions(template, organizer.zelle, fallbackInstructions) ===
          draftPaymentInstructions,
    );
    if (matched) {
      return matched.playerId;
    }
    const defaultOrg = organizers.find((organizer) => organizer.playerId === defaultCollectorId);
    if (
      defaultOrg &&
      renderPaymentInstructions(template, defaultOrg.zelle, fallbackInstructions) ===
        draftPaymentInstructions
    ) {
      return defaultOrg.playerId;
    }
    return CUSTOM_COLLECTOR_VALUE;
  }
  return defaultCollectorId;
}

export function PublishPreviewSection({
  poll,
  calculation,
  settings,
  hasBotToken,
  isPublishing: controlledIsPublishing,
  onPublishingChange,
  onUpdatePoll,
  onPublish,
}: PublishPreviewSectionProps) {
  const organizers = useMemo(() => settings.organizers ?? [], [settings.organizers]);
  const hasOrganizerWithZelle = useMemo(
    () => organizers.some((organizer) => Boolean(organizer.zelle?.trim())),
    [organizers],
  );
  const paymentTemplate =
    settings.paymentInstructionsTemplate !== undefined
      ? settings.paymentInstructionsTemplate
      : DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE;
  const defaultCollector = useMemo(() => resolveDefaultCollector(settings), [settings]);
  const defaultInstructions = useMemo(
    () => resolveDefaultPaymentInstructions(settings),
    [settings],
  );

  const initialTitle =
    poll.draftPaymentTitle !== undefined
      ? poll.draftPaymentTitle
      : settings.paymentSummaryTitle;
  const initialInstructions =
    poll.draftPaymentInstructions !== undefined
      ? poll.draftPaymentInstructions
      : defaultInstructions;

  const [draftTitle, setDraftTitle] = useState<string>(initialTitle);
  const [draftInstructions, setDraftInstructions] = useState<string>(initialInstructions);
  const [selectedCollectorId, setSelectedCollectorId] = useState<string>(() =>
    inferSelectedCollectorId(
      poll.draftPaymentInstructions,
      organizers,
      paymentTemplate,
      settings.paymentInstructions,
      defaultCollector?.playerId ?? '',
    ),
  );
  const [localIsPublishing, setLocalIsPublishing] = useState(false);
  const isPublishing = controlledIsPublishing ?? localIsPublishing;
  const setPublishing = (next: boolean) => {
    if (controlledIsPublishing === undefined) {
      setLocalIsPublishing(next);
    }
    onPublishingChange?.(next);
  };
  const [publishError, setPublishError] = useState<string | null>(null);
  const titleFocusedRef = useRef(false);
  const instructionsFocusedRef = useRef(false);
  const lastPollIdRef = useRef(poll.id);

  useEffect(() => {
    if (titleFocusedRef.current) return;
    const nextTitle =
      poll.draftPaymentTitle !== undefined
        ? poll.draftPaymentTitle
        : settings.paymentSummaryTitle;
    setDraftTitle(nextTitle);
  }, [poll.id, poll.draftPaymentTitle, settings.paymentSummaryTitle]);

  useEffect(() => {
    if (instructionsFocusedRef.current) return;
    const nextInstructions =
      poll.draftPaymentInstructions !== undefined
        ? poll.draftPaymentInstructions
        : defaultInstructions;
    setDraftInstructions(nextInstructions);
  }, [poll.id, poll.draftPaymentInstructions, defaultInstructions]);

  useEffect(() => {
    if (instructionsFocusedRef.current) return;
    const defaultId = defaultCollector?.playerId ?? '';
    const pollChanged = lastPollIdRef.current !== poll.id;
    lastPollIdRef.current = poll.id;
    setSelectedCollectorId((prev) => {
      if (poll.draftPaymentInstructions === undefined) {
        return defaultId;
      }
      if (!pollChanged && prev && prev !== CUSTOM_COLLECTOR_VALUE) {
        const prevOrg = organizers.find((org) => org.playerId === prev);
        if (
          prevOrg &&
          renderPaymentInstructions(
            paymentTemplate,
            prevOrg.zelle,
            settings.paymentInstructions,
          ) === poll.draftPaymentInstructions
        ) {
          return prev;
        }
      }
      return inferSelectedCollectorId(
        poll.draftPaymentInstructions,
        organizers,
        paymentTemplate,
        settings.paymentInstructions,
        defaultId,
      );
    });
  }, [
    poll.id,
    poll.draftPaymentInstructions,
    defaultCollector?.playerId,
    organizers,
    paymentTemplate,
    settings.paymentInstructions,
  ]);

  const sentOptionIndices = useMemo(
    () => new Set((poll.publishedLineups ?? []).map((lineup) => lineup.optionIndex)),
    [poll.publishedLineups],
  );

  const alreadySentIncludedCount = useMemo(
    () =>
      calculation.includedSessions.filter((session) =>
        sentOptionIndices.has(session.optionIndex),
      ).length,
    [calculation.includedSessions, sentOptionIndices],
  );

  const paymentSummaryDraft = useMemo(
    () =>
      buildInitialPaymentSummaryState(
        calculation,
        settings,
        draftTitle,
        draftInstructions,
      ),
    [calculation, settings, draftTitle, draftInstructions],
  );

  const targetChatLabel = useMemo(() => {
    const match = settings.savedChats.find((chat) => chat.id === poll.chatId);
    return match ? `${match.label} (${match.id})` : poll.chatId || 'Not set';
  }, [settings.savedChats, poll.chatId]);

  const blockingReasons = useMemo(() => {
    const reasons: string[] = [];
    if (!hasBotToken) {
      reasons.push('Configure a Telegram Bot Token in Settings before publishing.');
    }
    if (!poll.chatId.trim()) {
      reasons.push('This poll does not have a target Telegram chat ID.');
    }
    if (calculation.includedSessions.length === 0) {
      reasons.push('Include at least one Session to publish Lineups and Payment Summary.');
    }
    if (calculation.sessionsBelowMinPlayers.length > 0) {
      const names = calculation.sessionsBelowMinPlayers.map((s) => s.text).join(', ');
      reasons.push(
        `Every included Session needs at least ${MIN_SELECTED_PLAYERS_PER_SESSION} selected Players before publishing (add Players or exclude: ${names}).`,
      );
    }
    return reasons;
  }, [
    hasBotToken,
    poll.chatId,
    calculation.includedSessions.length,
    calculation.sessionsBelowMinPlayers,
  ]);

  const canPublishNow = blockingReasons.length === 0 && !isPublishing;
  const isRetryMode = alreadySentIncludedCount > 0;

  const handleTitleChange = (value: string) => {
    setDraftTitle(value);
  };

  const handleTitleBlur = () => {
    titleFocusedRef.current = false;
    const persistedTitle =
      poll.draftPaymentTitle !== undefined
        ? poll.draftPaymentTitle
        : settings.paymentSummaryTitle;
    if (draftTitle !== persistedTitle) {
      void onUpdatePoll((current) => ({
        ...current,
        draftPaymentTitle: draftTitle,
      }));
    }
  };

  const handleCollectorChange = (nextCollectorId: string) => {
    if (isPublishing) return;
    if (nextCollectorId === CUSTOM_COLLECTOR_VALUE) {
      setSelectedCollectorId(CUSTOM_COLLECTOR_VALUE);
      return;
    }
    setSelectedCollectorId(nextCollectorId);
    const chosen = organizers.find((organizer) => organizer.playerId === nextCollectorId);
    const nextInstructions = renderPaymentInstructions(
      paymentTemplate,
      chosen?.zelle,
      settings.paymentInstructions,
    );
    setDraftInstructions(nextInstructions);
    void onUpdatePoll((current) => ({
      ...current,
      draftPaymentInstructions: nextInstructions,
    }));
  };

  const handleInstructionsChange = (value: string) => {
    setDraftInstructions(value);
    setSelectedCollectorId(
      inferSelectedCollectorId(
        value,
        organizers,
        paymentTemplate,
        settings.paymentInstructions,
        defaultCollector?.playerId ?? '',
      ),
    );
  };

  const handleInstructionsBlur = () => {
    instructionsFocusedRef.current = false;
    const persistedInstructions =
      poll.draftPaymentInstructions !== undefined
        ? poll.draftPaymentInstructions
        : defaultInstructions;
    if (draftInstructions !== persistedInstructions) {
      void onUpdatePoll((current) => ({
        ...current,
        draftPaymentInstructions: draftInstructions,
      }));
    }
  };

  const handlePublishClick = async () => {
    if (!canPublishNow) return;
    setPublishError(null);
    setPublishing(true);
    try {
      const result = await onPublish({
        poll,
        draftTitle,
        draftInstructions,
      });
      if (!result.ok) {
        setPublishError(result.error);
      }
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : 'Failed to publish to Telegram.');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div data-testid="publish-preview-section" className="space-y-6 pt-2 border-t border-neutral-200">
      {/* Live Lineup Previews */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
            <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
              Live Lineup Previews
            </h3>
          </div>
          <span className="text-[11px] font-semibold text-neutral-500">
            {calculation.includedSessions.length}{' '}
            {calculation.includedSessions.length === 1 ? 'message' : 'messages'}
          </span>
        </div>

        {calculation.includedSessions.length === 0 ? (
          <p className="text-xs text-neutral-400 italic">
            Include at least one Session above to preview its Lineup message.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {calculation.includedSessions.map((session) => {
              const isAlreadySent = sentOptionIndices.has(session.optionIndex);
              return (
                <div
                  key={session.optionIndex}
                  data-testid={`lineup-preview-${session.optionIndex}`}
                  className="bg-neutral-200/50 p-3 rounded-2xl space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[11px] font-semibold text-neutral-500">
                      Telegram Lineup Preview
                    </span>
                    {isAlreadySent && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
                        <CheckCircle2 className="w-3 h-3" />
                        Sent
                      </span>
                    )}
                  </div>

                  <div className="bg-white rounded-2xl p-3.5 shadow-sm border border-neutral-200 text-xs text-neutral-900 leading-relaxed">
                    <p className="font-bold text-neutral-900 mb-2">{session.text}</p>
                    {session.selectedPlayers.length === 0 ? (
                      <p className="text-neutral-400 italic">No selected Players.</p>
                    ) : (
                      <ol className="space-y-0.5">
                        {session.selectedPlayers.map((player, index) => (
                          <li key={player.playerId}>
                            {index + 1}. <PreviewPlayerMention player={player} />
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Payment Summary Preview */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
            <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
              Live Payment Summary Preview
            </h3>
          </div>

          <div className="flex items-center gap-2">
            <span
              data-testid="preview-total-to-collect"
              className="text-xs font-bold text-indigo-700 bg-indigo-50 px-3 py-1.5 rounded-lg border border-indigo-100"
            >
              Total to collect: {formatCurrency(paymentSummaryDraft.totalToCollect)}
            </span>
            <span className="text-[10px] font-medium text-neutral-400">App only</span>
          </div>
        </div>

        {hasOrganizerWithZelle && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-neutral-50 border border-neutral-200 rounded-xl px-3 py-2">
            <label
              htmlFor={`payment-collector-${poll.id}`}
              className="text-xs font-semibold text-neutral-600 shrink-0"
            >
              Collector (Organizer)
            </label>
            <select
              id={`payment-collector-${poll.id}`}
              value={selectedCollectorId}
              onChange={(event) => handleCollectorChange(event.target.value)}
              disabled={isPublishing}
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-medium text-neutral-900 bg-white border border-neutral-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 disabled:bg-neutral-50"
            >
              {organizers.map((organizer) => (
                <option key={organizer.playerId} value={organizer.playerId}>
                  {organizer.name}
                  {organizer.zelle ? ` (${organizer.zelle})` : ' (no Zelle — fallback)'}
                </option>
              ))}
              {selectedCollectorId === CUSTOM_COLLECTOR_VALUE && (
                <option value={CUSTOM_COLLECTOR_VALUE}>Custom instructions</option>
              )}
            </select>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor={`payment-summary-title-${poll.id}`}
              className="block text-xs font-semibold text-neutral-600"
            >
              Payment Summary title
            </label>
            <input
              id={`payment-summary-title-${poll.id}`}
              type="text"
              value={draftTitle}
              onFocus={() => {
                titleFocusedRef.current = true;
              }}
              onChange={(event) => handleTitleChange(event.target.value)}
              onBlur={handleTitleBlur}
              disabled={isPublishing}
              placeholder="💰 Summary Payments"
              className="w-full px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 disabled:bg-neutral-50"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={`payment-instructions-${poll.id}`}
              className="block text-xs font-semibold text-neutral-600"
            >
              Payment instructions
            </label>
            <textarea
              id={`payment-instructions-${poll.id}`}
              rows={2}
              value={draftInstructions}
              onFocus={() => {
                instructionsFocusedRef.current = true;
              }}
              onChange={(event) => handleInstructionsChange(event.target.value)}
              onBlur={handleInstructionsBlur}
              disabled={isPublishing}
              placeholder="Zelle details..."
              className="w-full px-3 py-2 text-xs text-neutral-900 bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 disabled:bg-neutral-50 resize-y"
            />
          </div>
        </div>

        <div className="bg-neutral-200/50 p-3 sm:p-4 rounded-2xl">
          <div
            data-testid="payment-summary-preview"
            className="bg-white rounded-2xl p-4 shadow-sm border border-neutral-200 text-xs text-neutral-900 leading-relaxed space-y-2.5"
          >
            {(paymentSummaryDraft.title.trim() || paymentSummaryDraft.instructions.trim()) && (
              <div>
                {paymentSummaryDraft.title.trim() && (
                  <p className="font-bold text-neutral-900">{paymentSummaryDraft.title.trim()}</p>
                )}
                {paymentSummaryDraft.instructions.trim() && (
                  <p className="text-neutral-700 whitespace-pre-wrap">
                    {paymentSummaryDraft.instructions.trim()}
                  </p>
                )}
              </div>
            )}

            {paymentSummaryDraft.rows.length === 0 ? (
              <p className="text-neutral-400 italic">No playing Players to bill yet.</p>
            ) : (
              <ul className="space-y-0.5">
                {paymentSummaryDraft.rows.map((row) => (
                  <li key={row.id}>
                    <PreviewPlayerMention player={row} />:{' '}
                    <strong>{formatCurrency(row.amount)}</strong> {row.paid ? '✅' : '❌'}
                  </li>
                ))}
              </ul>
            )}

            {paymentSummaryDraft.hasMissingPriceWarning && (
              <p className="italic text-neutral-600 pt-1">{MISSING_PRICE_WARNING_TEXT}</p>
            )}
          </div>
        </div>
      </div>

      {/* Guardrails, Partial Publish Status & Publish Action */}
      <div className="space-y-3">
        {alreadySentIncludedCount > 0 && (
          <div
            data-testid="publish-partial-status"
            className="rounded-xl bg-indigo-50 border border-indigo-200 px-4 py-3 text-xs text-indigo-900 flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
            <div>
              <p className="font-semibold">
                {alreadySentIncludedCount} of {calculation.includedSessions.length} Lineups
                already sent
              </p>
              <p className="mt-0.5 text-indigo-700">
                Retrying will skip already-sent messages and post only the remaining unsent
                Lineups and Payment Summary.
              </p>
            </div>
          </div>
        )}

        {blockingReasons.length > 0 && (
          <div
            data-testid="publish-guardrail-alert"
            className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-1">
              <p className="font-semibold">Publishing blocked</p>
              <ul className="list-disc pl-4 space-y-0.5 text-amber-800">
                {blockingReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {blockingReasons.length === 0 && calculation.hasMissingPriceWarning && (
          <div className="rounded-xl bg-amber-50/70 border border-amber-200 px-4 py-2.5 text-xs text-amber-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <p>
              One or more included Sessions have a missing or $0 Court Price — publishing is
              allowed and the Payment Summary will include the missing-price warning footer.
            </p>
          </div>
        )}

        {publishError && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <div>
              <p className="font-semibold">Publishing interrupted</p>
              <p className="mt-0.5 text-red-600">{publishError}</p>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <p className="text-xs text-neutral-500">
            Target chat: <strong className="text-neutral-700">{targetChatLabel}</strong>
          </p>

          <button
            type="button"
            disabled={!canPublishNow}
            onClick={() => {
              void handlePublishClick();
            }}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isPublishing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            {isPublishing
              ? 'Publishing...'
              : isRetryMode
                ? 'Retry Publish & Finalize'
                : 'Publish & Finalize'}
          </button>
        </div>
      </div>
    </div>
  );
}
