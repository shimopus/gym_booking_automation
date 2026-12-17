import { useRef } from 'react';
import { Loader2, Send, X } from 'lucide-react';
import { formatCurrency } from '../domain/formatters';
import type { BuiltPollPayload } from '../domain/pollBuilder';
import { useEscapeKey, useModalDialog } from '../hooks/useEscapeKey';

export interface ConfirmPollModalProps {
  payload: BuiltPollPayload;
  targetChatLabel: string;
  isSending: boolean;
  sendError: string | null;
  isRetrySave?: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}

export function ConfirmPollModal({
  payload,
  targetChatLabel,
  isSending,
  sendError,
  isRetrySave = false,
  onConfirm,
  onCancel,
}: ConfirmPollModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeKey(onCancel, !isSending);
  useModalDialog(dialogRef);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="v2-confirm-poll-title"
      tabIndex={-1}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSending) {
          onCancel();
        }
      }}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
    >
      <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl border border-neutral-200 overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100 bg-neutral-50/50">
          <div>
            <h3 id="v2-confirm-poll-title" className="text-lg font-bold text-neutral-900">
              Confirm Poll
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              Target Chat:{' '}
              <span className="font-semibold text-neutral-700">{targetChatLabel}</span>{' '}
              <span className="font-mono text-[11px] text-neutral-400">({payload.chatId})</span>
            </p>
          </div>
          <button
            type="button"
            disabled={isSending}
            onClick={onCancel}
            aria-label="Close confirmation preview"
            className="text-neutral-400 hover:text-neutral-600 transition-colors bg-white hover:bg-neutral-100 p-1.5 rounded-full border border-neutral-200 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 bg-neutral-200/50 overflow-y-auto space-y-3">
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-neutral-200">
            <h4 className="font-bold text-neutral-900 text-base mb-1 break-words">
              {payload.question}
            </h4>
            <p className="text-xs text-neutral-500 mb-4">Public Poll · Multiple Answers</p>
            <ul aria-label="Telegram poll options preview" className="space-y-3">
              {payload.options.map((option, index) => (
                <li key={`${option.text}-${index}`} className="flex items-start gap-3">
                  <div
                    aria-hidden="true"
                    className="w-5 h-5 mt-0.5 shrink-0 border-2 border-neutral-300 rounded-md"
                  />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium text-neutral-800 break-words">
                      {option.text}
                    </span>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {option.isFallback ? (
                        <span className="text-[10px] font-semibold uppercase tracking-wider bg-neutral-100 text-neutral-600 px-2 py-0.5 rounded-full">
                          Fallback Option · No Court Price
                        </span>
                      ) : option.courtPrice !== undefined && option.courtPrice > 0 ? (
                        <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md">
                          {formatCurrency(option.courtPrice)}
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                          Price TBD
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {payload.hasFallbackOption && (
            <p className="text-xs text-neutral-600 bg-white/80 border border-neutral-200 rounded-xl px-3.5 py-2.5">
              Single-Session poll: <span className="font-semibold">{payload.options[1].text}</span>{' '}
              is included upfront as a Fallback Option for Telegram and will be excluded from
              Rosters, Lineups, and cost splits.
            </p>
          )}

          {isRetrySave && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs font-medium text-amber-800">
              Poll was already sent to Telegram. Retrying will only save it locally without sending
              a duplicate poll.
            </div>
          )}

          {sendError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {sendError}
            </div>
          )}
        </div>

        <div className="px-5 py-4 border-t border-neutral-100 bg-white flex gap-3">
          <button
            type="button"
            disabled={isSending}
            onClick={onCancel}
            className="flex-1 py-2.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 rounded-xl text-sm font-semibold transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSending}
            onClick={() => {
              void onConfirm();
            }}
            className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition-colors flex items-center justify-center gap-2 disabled:opacity-60 shadow-sm"
          >
            {isSending ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {isRetrySave ? 'Saving...' : 'Sending...'}
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                {isRetrySave ? 'Retry Save' : 'Send Poll'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
