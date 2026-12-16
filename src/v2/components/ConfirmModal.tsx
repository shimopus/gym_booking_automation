import { useEffect, type ReactNode } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';

export interface ConfirmModalProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'indigo' | 'amber' | 'danger';
  isConfirming?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

const CONFIRM_BUTTON_STYLES: Record<NonNullable<ConfirmModalProps['tone']>, string> = {
  indigo: 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm',
  amber: 'bg-amber-600 hover:bg-amber-700 text-white shadow-sm',
  danger: 'bg-red-600 hover:bg-red-700 text-white shadow-sm',
};

export function ConfirmModal({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'indigo',
  isConfirming = false,
  error = null,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isConfirming) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isConfirming, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[60] flex items-center justify-center p-4"
      onClick={() => {
        if (!isConfirming) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-neutral-200 max-w-md w-full overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-neutral-100 flex items-center justify-between gap-3">
          <h3 className="text-base font-bold text-neutral-900">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            disabled={isConfirming}
            aria-label="Close confirmation"
            className="p-1.5 rounded-full text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="text-sm text-neutral-600 leading-relaxed space-y-2">{description}</div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isConfirming}
              className="px-4 py-2 text-xs font-semibold text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 transition-colors disabled:opacity-50"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                void onConfirm();
              }}
              disabled={isConfirming}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl transition-colors disabled:opacity-60 ${CONFIRM_BUTTON_STYLES[tone]}`}
            >
              {isConfirming && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
