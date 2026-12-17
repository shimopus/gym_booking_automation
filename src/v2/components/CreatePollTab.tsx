import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import {
  AlertTriangle,
  Plus,
  RotateCcw,
  Send,
  Settings,
  Trash2,
} from 'lucide-react';
import type { RuntimeAdapters } from '../adapters/types';
import {
  MAX_POLL_SESSIONS,
  SESSION_DURATION_OPTIONS,
  createEmptySessionDraft,
  createNextSessionDraft,
  formatSessionOptionText,
  getSessionCourtPriceInputValue,
  validateAndBuildPollPayload,
  type BuiltPollPayload,
  type SessionDraft,
} from '../domain/pollBuilder';
import { mirrorCreatePollToLegacy } from '../legacyBridge';
import type { V2AppSettings, V2Poll } from '../types';
import { ConfirmPollModal } from './ConfirmPollModal';

export interface CreatePollDraftState {
  question: string;
  isQuestionDirty: boolean;
  sessions: SessionDraft[];
  nextRowId: number;
  unsavedSentPoll: V2Poll | null;
}

export function createInitialPollDraft(defaultPollQuestion: string): CreatePollDraftState {
  return {
    question: defaultPollQuestion,
    isQuestionDirty: false,
    sessions: [createEmptySessionDraft('session-row-1')],
    nextRowId: 2,
    unsavedSentPoll: null,
  };
}

export interface CreatePollTabProps {
  settings: V2AppSettings;
  botToken: string;
  adapters: RuntimeAdapters;
  onOpenSettings: () => void;
  onPollCreated: (poll: V2Poll) => void;
  draft?: CreatePollDraftState;
  onDraftChange?: Dispatch<SetStateAction<CreatePollDraftState>>;
}

export function CreatePollTab({
  settings,
  botToken,
  adapters,
  onOpenSettings,
  onPollCreated,
  draft,
  onDraftChange,
}: CreatePollTabProps) {
  const [internalDraft, setInternalDraft] = useState<CreatePollDraftState>(() =>
    createInitialPollDraft(settings.defaultPollQuestion),
  );
  const isControlled = draft !== undefined && onDraftChange !== undefined;
  const activeDraft = isControlled ? draft : internalDraft;
  const updateDraft = isControlled ? onDraftChange : setInternalDraft;

  const { question, isQuestionDirty, sessions, unsavedSentPoll } = activeDraft;

  const [validationError, setValidationError] = useState<string | null>(null);
  const [pendingPayload, setPendingPayload] = useState<BuiltPollPayload | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (!isQuestionDirty && question !== settings.defaultPollQuestion) {
      updateDraft((prev) =>
        prev.isQuestionDirty ? prev : { ...prev, question: settings.defaultPollQuestion },
      );
    }
  }, [isQuestionDirty, question, settings.defaultPollQuestion, updateDraft]);

  const activeChat = settings.savedChats.find((chat) => chat.id === settings.activeChatId);
  const activeChatId = settings.activeChatId.trim();
  const hasBotToken = botToken.trim().length > 0;
  const hasActiveChat = activeChatId.length > 0;

  const updateSession = (index: number, updater: (row: SessionDraft) => SessionDraft) => {
    setValidationError(null);
    updateDraft((prev) => ({
      ...prev,
      sessions: prev.sessions.map((row, idx) => (idx === index ? updater(row) : row)),
    }));
  };

  const handleAddSession = () => {
    setValidationError(null);
    updateDraft((prev) => {
      if (prev.sessions.length >= MAX_POLL_SESSIONS) return prev;
      const last = prev.sessions[prev.sessions.length - 1];
      const nextId = `session-row-${prev.nextRowId}`;
      return {
        ...prev,
        nextRowId: prev.nextRowId + 1,
        sessions: [...prev.sessions, createNextSessionDraft(nextId, last)],
      };
    });
  };

  const handleClearSession = (index: number) => {
    setValidationError(null);
    updateDraft((prev) => ({
      ...prev,
      sessions: prev.sessions.map((row, idx) => (idx === index ? createEmptySessionDraft(row.id) : row)),
    }));
  };

  const handleRemoveSession = (index: number) => {
    setValidationError(null);
    updateDraft((prev) => {
      if (prev.sessions.length <= 1) {
        if (prev.sessions[0]?.id) {
          return {
            ...prev,
            sessions: [createEmptySessionDraft(prev.sessions[0].id)],
          };
        }
        const nextId = `session-row-${prev.nextRowId}`;
        return {
          ...prev,
          nextRowId: prev.nextRowId + 1,
          sessions: [createEmptySessionDraft(nextId)],
        };
      }
      return {
        ...prev,
        sessions: prev.sessions.filter((_, idx) => idx !== index),
      };
    });
  };

  const handlePreviewClick = () => {
    if (unsavedSentPoll) return;
    setValidationError(null);
    setSendError(null);

    const validation = validateAndBuildPollPayload({
      botToken,
      activeChatId,
      question,
      sessions,
      defaultHourlyRate: settings.defaultHourlyRate,
    });

    if (!validation.ok) {
      setValidationError(validation.error);
      return;
    }

    setPendingPayload(validation.payload);
  };

  const saveSentPollToStore = async (pollToSave: V2Poll) => {
    await adapters.store.saveV2Poll(pollToSave);

    try {
      await mirrorCreatePollToLegacy(adapters.store, pollToSave);
    } catch (mirrorErr) {
      console.warn('Failed to mirror created poll to legacy polls collection:', mirrorErr);
    }

    setPendingPayload(null);
    setSendError(null);
    setValidationError(null);
    updateDraft((prev) => {
      const freshId = `session-row-${prev.nextRowId}`;
      return {
        question: settings.defaultPollQuestion,
        isQuestionDirty: false,
        sessions: [createEmptySessionDraft(freshId)],
        nextRowId: prev.nextRowId + 1,
        unsavedSentPoll: null,
      };
    });
    onPollCreated(pollToSave);
  };

  const handleConfirmSend = async () => {
    if (!pendingPayload) return;

    setIsSending(true);
    setSendError(null);

    try {
      if (unsavedSentPoll) {
        await saveSentPollToStore(unsavedSentPoll);
        return;
      }

      const telegramResult = await adapters.telegram.sendPoll({
        botToken: pendingPayload.botToken,
        chatId: pendingPayload.chatId,
        question: pendingPayload.question,
        options: pendingPayload.options.map((option) => option.text),
        isAnonymous: false,
        allowsMultipleAnswers: true,
      });

      if (!telegramResult.ok) {
        setSendError(telegramResult.error.message || 'Telegram failed to create the poll.');
        return;
      }

      const newPoll: V2Poll = {
        id: telegramResult.data.pollId,
        messageId: telegramResult.data.messageId,
        chatId: telegramResult.data.chatId || pendingPayload.chatId,
        question: pendingPayload.question,
        options: pendingPayload.options,
        createdAt: Date.now(),
        stage: 'live',
        archived: false,
      };

      updateDraft((prev) => ({ ...prev, unsavedSentPoll: newPoll }));
      await saveSentPollToStore(newPoll);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to save the created poll.');
    } finally {
      setIsSending(false);
    }
  };

  const handleRetrySaveUnsavedPoll = async () => {
    if (!unsavedSentPoll) return;
    setIsSending(true);
    setSendError(null);
    try {
      await saveSentPollToStore(unsavedSentPoll);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to save the created poll.');
    } finally {
      setIsSending(false);
    }
  };

  const handleDiscardUnsavedPoll = () => {
    updateDraft((prev) => ({ ...prev, unsavedSentPoll: null }));
    setSendError(null);
  };

  const missingConfigMessages: string[] = [];
  if (!hasBotToken) {
    missingConfigMessages.push('Telegram Bot Token is missing');
  }
  if (!hasActiveChat) {
    missingConfigMessages.push('Active Target Chat is missing');
  }

  return (
    <section className="flex-1 p-6 flex flex-col gap-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
          <h2 className="text-sm font-bold text-neutral-900 uppercase tracking-wider">
            Create Poll
          </h2>
        </div>

        {hasActiveChat ? (
          <div className="inline-flex items-center gap-2 text-xs text-neutral-600 bg-neutral-50 border border-neutral-200 px-3 py-1.5 rounded-xl w-fit">
            <span className="font-semibold text-neutral-500">Target Chat:</span>
            <span className="font-bold text-neutral-800">
              {activeChat?.label || activeChatId}
            </span>
            <span className="font-mono text-[11px] text-neutral-400">({activeChatId})</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl w-fit">
            <AlertTriangle className="w-3.5 h-3.5" />
            No Active Target Chat
          </div>
        )}
      </div>

      {missingConfigMessages.length > 0 && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-800">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-bold">Telegram configuration required</p>
              <p className="mt-0.5">
                {missingConfigMessages.join(' and ')}. Open Settings to finish setup before sending
                a poll.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-900 bg-white border border-amber-300 rounded-xl hover:bg-amber-100/60 transition-colors shrink-0"
          >
            <Settings className="w-3.5 h-3.5" />
            Open Settings
          </button>
        </div>
      )}

      <div>
        <label
          htmlFor="v2-poll-question"
          className="block text-sm font-semibold text-neutral-800 mb-1.5"
        >
          Poll Question
        </label>
        <input
          id="v2-poll-question"
          type="text"
          value={question}
          onChange={(event) => {
            setValidationError(null);
            const nextQuestion = event.target.value;
            updateDraft((prev) => ({
              ...prev,
              question: nextQuestion,
              isQuestionDirty: true,
            }));
          }}
          placeholder="Enter poll question..."
          className="w-full p-3 bg-white border border-neutral-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none font-medium text-base"
        />
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <span className="block text-sm font-semibold text-neutral-800">Sessions</span>
            <p className="text-xs text-neutral-500 mt-0.5">
              1 to {MAX_POLL_SESSIONS} court Sessions. Court Price auto-calculates from duration ×
              ${settings.defaultHourlyRate}/hr and can be edited per Session.
            </p>
          </div>
          <span className="text-xs font-semibold text-neutral-400">
            {sessions.length} / {MAX_POLL_SESSIONS}
          </span>
        </div>

        <div className="hidden lg:grid grid-cols-[140px_120px_90px_minmax(140px,1fr)_110px_76px] items-end gap-2 px-3 text-[11px] font-bold text-neutral-500 uppercase tracking-wider">
          <div>Date</div>
          <div>Start Time</div>
          <div>Duration</div>
          <div>Court</div>
          <div>Court Price ($)</div>
          <div className="text-right">Row</div>
        </div>

        <div className="space-y-3">
          {sessions.map((session, index) => {
            const rowNumber = index + 1;
            const formattedPreview = formatSessionOptionText(session);
            const priceValue = getSessionCourtPriceInputValue(session, settings.defaultHourlyRate);
            const courtListIncludesCurrent =
              !session.courtName || settings.courts.includes(session.courtName);

            return (
              <div
                key={session.id}
                className="p-4 lg:p-3 bg-neutral-50 rounded-2xl border border-neutral-200 hover:border-neutral-300 transition-colors shadow-xs space-y-2.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-[140px_120px_90px_minmax(140px,1fr)_110px_76px] gap-3 lg:gap-2 items-center">
                  <div className="flex flex-col">
                    <label
                      htmlFor={`v2-session-date-${session.id}`}
                      className="text-[10px] font-bold text-neutral-400 lg:sr-only mb-1 uppercase tracking-wider"
                    >
                      Date for Session {rowNumber}
                    </label>
                    <input
                      id={`v2-session-date-${session.id}`}
                      type="date"
                      value={session.date}
                      onChange={(event) =>
                        updateSession(index, (row) => ({ ...row, date: event.target.value }))
                      }
                      className="w-full p-2 bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none text-sm"
                    />
                  </div>

                  <div className="flex flex-col">
                    <label
                      htmlFor={`v2-session-start-${session.id}`}
                      className="text-[10px] font-bold text-neutral-400 lg:sr-only mb-1 uppercase tracking-wider"
                    >
                      Start time for Session {rowNumber}
                    </label>
                    <input
                      id={`v2-session-start-${session.id}`}
                      type="time"
                      value={session.startTime}
                      onChange={(event) =>
                        updateSession(index, (row) => ({ ...row, startTime: event.target.value }))
                      }
                      className="w-full p-2 bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none text-sm"
                    />
                  </div>

                  <div className="flex flex-col">
                    <label
                      htmlFor={`v2-session-duration-${session.id}`}
                      className="text-[10px] font-bold text-neutral-400 lg:sr-only mb-1 uppercase tracking-wider"
                    >
                      Duration for Session {rowNumber}
                    </label>
                    <select
                      id={`v2-session-duration-${session.id}`}
                      value={session.durationHours}
                      onChange={(event) => {
                        const nextDuration = Number(event.target.value);
                        updateSession(index, (row) => ({ ...row, durationHours: nextDuration }));
                      }}
                      className="w-full p-2 bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none text-sm"
                    >
                      {SESSION_DURATION_OPTIONS.map((hours) => (
                        <option key={hours} value={hours}>
                          {hours}h
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col">
                    <label
                      htmlFor={`v2-session-court-${session.id}`}
                      className="text-[10px] font-bold text-neutral-400 lg:sr-only mb-1 uppercase tracking-wider"
                    >
                      Court for Session {rowNumber}
                    </label>
                    <select
                      id={`v2-session-court-${session.id}`}
                      value={session.courtName}
                      onChange={(event) =>
                        updateSession(index, (row) => ({ ...row, courtName: event.target.value }))
                      }
                      className="w-full p-2 bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none text-sm"
                    >
                      <option value="">Select court...</option>
                      {!courtListIncludesCurrent && (
                        <option value={session.courtName}>{session.courtName}</option>
                      )}
                      {settings.courts.map((court) => (
                        <option key={court} value={court}>
                          {court}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col">
                    <label
                      htmlFor={`v2-session-price-${session.id}`}
                      className="text-[10px] font-bold text-neutral-400 lg:sr-only mb-1 uppercase tracking-wider"
                    >
                      Court Price for Session {rowNumber}
                    </label>
                    <input
                      id={`v2-session-price-${session.id}`}
                      type="number"
                      min="0"
                      step="any"
                      value={priceValue}
                      onChange={(event) =>
                        updateSession(index, (row) => ({
                          ...row,
                          courtPriceOverride: event.target.value,
                        }))
                      }
                      className="w-full p-2 bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none text-sm font-semibold text-indigo-700"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => handleClearSession(index)}
                      aria-label={`Clear Session ${rowNumber}`}
                      title={`Clear Session ${rowNumber}`}
                      className="p-2 text-neutral-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                    {sessions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveSession(index)}
                        aria-label={`Remove Session ${rowNumber}`}
                        title={`Remove Session ${rowNumber}`}
                        className="p-2 text-neutral-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {(formattedPreview || session.courtPriceOverride !== null) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500 pt-1 border-t border-neutral-200/70">
                    {formattedPreview ? (
                      <span className="font-medium text-neutral-700">{formattedPreview}</span>
                    ) : (
                      <span className="text-neutral-400 italic">
                        Complete date, time, and court to preview option text
                      </span>
                    )}
                    {session.courtPriceOverride !== null && (
                      <div className="flex items-center gap-2 ml-auto">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600">
                          Custom price
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateSession(index, (row) => ({ ...row, courtPriceOverride: null }))
                          }
                          aria-label={`Reset Court Price for Session ${rowNumber} to automatic`}
                          className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded-md transition-colors"
                        >
                          Reset price
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {sessions.length < MAX_POLL_SESSIONS && (
          <button
            type="button"
            onClick={handleAddSession}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-bold text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border border-indigo-200 rounded-xl transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Session
          </button>
        )}
      </div>

      {unsavedSentPoll && !pendingPayload && (
        <div
          role="alert"
          className="rounded-2xl bg-amber-50 border border-amber-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-bold">Poll sent to Telegram, waiting to save</p>
              <p className="mt-0.5">
                &ldquo;{unsavedSentPoll.question}&rdquo; was delivered to Telegram, but saving it
                to the database failed. Retry saving to avoid sending a duplicate poll.
              </p>
              {sendError && <p className="mt-1 font-semibold text-red-700">{sendError}</p>}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSending}
              onClick={() => {
                void handleRetrySaveUnsavedPoll();
              }}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors disabled:opacity-60"
            >
              {isSending ? 'Saving...' : 'Retry Save'}
            </button>
            <button
              type="button"
              disabled={isSending}
              onClick={handleDiscardUnsavedPoll}
              className="px-3.5 py-2 text-xs font-semibold text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-100 rounded-xl transition-colors disabled:opacity-60"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {validationError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-medium text-red-700"
        >
          {validationError}
        </div>
      )}

      <div className="pt-4 border-t border-neutral-100 mt-auto">
        <button
          type="button"
          disabled={isSending || unsavedSentPoll !== null}
          onClick={handlePreviewClick}
          className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-base transition-colors disabled:opacity-60 flex items-center justify-center gap-2 shadow-sm"
        >
          <Send className="w-4 h-4" />
          Preview &amp; Send Poll
        </button>
      </div>

      {pendingPayload && (
        <ConfirmPollModal
          payload={pendingPayload}
          targetChatLabel={activeChat?.label || pendingPayload.chatId}
          isSending={isSending}
          sendError={sendError}
          isRetrySave={unsavedSentPoll !== null}
          onConfirm={handleConfirmSend}
          onCancel={() => {
            setPendingPayload(null);
            setSendError(null);
          }}
        />
      )}
    </section>
  );
}
