import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CalendarDays, Download, Loader2, X } from 'lucide-react';
import { formatCurrency } from '../domain/formatters';
import { useEscapeKey, useModalDialog } from '../hooks/useEscapeKey';
import { getLegacyPollPreview } from '../legacyBridge';
import type { LegacyPoll, SavedChat } from '../types';
import { PollStageBadge } from './ActivePollsTab';

export interface ImportLegacyModalProps {
  legacyPolls: LegacyPoll[];
  defaultChatId: string;
  savedChats: SavedChat[];
  onImportPoll: (legacyPoll: LegacyPoll, targetChatId: string) => Promise<void>;
  onClose: () => void;
}

export function ImportLegacyModal({
  legacyPolls,
  defaultChatId,
  savedChats,
  onImportPoll,
  onClose,
}: ImportLegacyModalProps) {
  const [targetChatId, setTargetChatId] = useState(defaultChatId);
  const [importingPollId, setImportingPollId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const hasEditedChatIdRef = useRef(false);

  const isImporting = importingPollId !== null;
  const trimmedChatId = targetChatId.trim();

  useEffect(() => {
    if (!hasEditedChatIdRef.current) {
      setTargetChatId(defaultChatId);
      setImportError(null);
    }
  }, [defaultChatId]);

  const updateTargetChatId = (nextValue: string) => {
    hasEditedChatIdRef.current = true;
    setTargetChatId(nextValue);
    setImportError(null);
  };

  useEffect(() => {
    if (legacyPolls.length === 0) {
      onClose();
    }
  }, [legacyPolls.length, onClose]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(onClose, !isImporting);
  useModalDialog(dialogRef);

  const handleImportClick = async (poll: LegacyPoll) => {
    if (!trimmedChatId) {
      setImportError('Please confirm a Target Chat ID before importing.');
      return;
    }

    setImportError(null);
    setImportingPollId(poll.id);
    try {
      await onImportPoll(poll, trimmedChatId);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import legacy poll.');
    } finally {
      setImportingPollId(null);
    }
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Import from Legacy"
      tabIndex={-1}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isImporting) {
          onClose();
        }
      }}
    >
      <div className="bg-white rounded-3xl shadow-2xl border border-neutral-200 max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-neutral-200 bg-neutral-50/60 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
              <h2 className="text-base font-bold text-neutral-900">Import from Legacy</h2>
            </div>
            <p className="text-xs text-neutral-500">
              Bring active or unpublished stopped polls from Legacy into this workspace. Live polls
              immediately replay full vote history from shared Telegram updates.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isImporting}
            aria-label="Close import modal"
            className="p-2 rounded-full text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          <div className="rounded-2xl border border-neutral-200 bg-neutral-50/60 p-4 space-y-3">
            <div className="space-y-1">
              <label
                htmlFor="import-target-chat-id"
                className="block text-xs font-bold text-neutral-700 uppercase tracking-wider"
              >
                Target Chat ID
              </label>
              <p className="text-xs text-neutral-500">
                Confirm the Telegram group chat this poll belongs to (pre-filled from Legacy
                settings).
              </p>
            </div>

            <input
              id="import-target-chat-id"
              type="text"
              value={targetChatId}
              disabled={isImporting}
              onChange={(event) => updateTargetChatId(event.target.value)}
              placeholder="e.g. -1001234567890"
              className="w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-sm text-neutral-900 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 disabled:opacity-60"
            />

            {savedChats.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-neutral-400 mr-1">Saved chats:</span>
                {savedChats.map((chat) => {
                  const isSelected = trimmedChatId === chat.id;
                  return (
                    <button
                      key={chat.id}
                      type="button"
                      disabled={isImporting}
                      onClick={() => updateTargetChatId(chat.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                        isSelected
                          ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                          : 'bg-white border-neutral-200 text-neutral-600 hover:border-indigo-200 hover:text-indigo-600'
                      }`}
                    >
                      {chat.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {importError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{importError}</span>
            </div>
          )}

          <div className="space-y-3">
            {legacyPolls.map((poll) => {
              const isRowImporting = importingPollId === poll.id;
              return (
                <div
                  key={poll.id}
                  data-testid={`legacy-import-row-${poll.id}`}
                  className="rounded-2xl border border-neutral-200 bg-white p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <PollStageBadge stage={poll.isStopped ? 'stopped' : 'live'} />
                      <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
                        <CalendarDays className="w-3.5 h-3.5" />
                        {new Date(poll.createdAt).toLocaleDateString()}
                      </span>
                    </div>

                    <p className="text-sm font-bold text-neutral-900 leading-snug">
                      {poll.question}
                    </p>

                    <ul className="space-y-1">
                      {getLegacyPollPreview(poll).map((opt, idx) => (
                        <li
                          key={`${poll.id}-opt-${idx}`}
                          className="text-xs text-neutral-600 flex items-center gap-2"
                        >
                          <span className={opt.isFallback ? 'italic text-neutral-400' : ''}>
                            {opt.text}
                          </span>
                          {opt.isFallback ? (
                            <span className="text-[10px] font-semibold bg-neutral-100 text-neutral-500 px-1.5 py-0.5 rounded">
                              Fallback Option
                            </span>
                          ) : (
                            opt.courtPrice !== undefined && (
                              <span className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">
                                {formatCurrency(opt.courtPrice)}
                              </span>
                            )
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    disabled={isImporting || !trimmedChatId}
                    onClick={() => {
                      void handleImportClick(poll);
                    }}
                    className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-sm transition-colors disabled:opacity-50"
                  >
                    {isRowImporting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    {isRowImporting ? 'Importing...' : 'Import'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
