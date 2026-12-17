import { useEffect, useRef, type RefObject } from 'react';

interface EscapeStackEntry {
  onEscape: () => void;
  enabled: boolean;
}

const escapeStack: EscapeStackEntry[] = [];

function handleGlobalEscapeKeyDown(event: globalThis.KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented) {
    return;
  }
  const top = escapeStack[escapeStack.length - 1];
  if (!top || !top.enabled) {
    return;
  }
  top.onEscape();
}

function attachEscapeListenerIfNeeded() {
  if (escapeStack.length === 1) {
    window.addEventListener('keydown', handleGlobalEscapeKeyDown, false);
  }
}

function detachEscapeListenerIfEmpty() {
  if (escapeStack.length === 0) {
    window.removeEventListener('keydown', handleGlobalEscapeKeyDown, false);
  }
}

/**
 * Registers a LIFO modal-stack Escape handler in bubble phase (`capture: false`).
 * Only the top-most stack entry receives Escape; if the top-most entry is
 * disabled (e.g., busy/in-flight), Escape is a no-op and never falls through.
 */
export function useEscapeKey(onEscape: () => void, enabled = true): void {
  const entryRef = useRef<EscapeStackEntry | null>(null);
  if (entryRef.current === null) {
    entryRef.current = { onEscape, enabled };
  }

  useEffect(() => {
    if (entryRef.current) {
      entryRef.current.onEscape = onEscape;
      entryRef.current.enabled = enabled;
    }
  }, [onEscape, enabled]);

  useEffect(() => {
    const entry = entryRef.current!;
    entry.onEscape = onEscape;
    entry.enabled = enabled;
    escapeStack.push(entry);
    attachEscapeListenerIfNeeded();

    return () => {
      const index = escapeStack.indexOf(entry);
      if (index !== -1) {
        escapeStack.splice(index, 1);
      }
      detachEscapeListenerIfEmpty();
    };
    // Mount/unmount only so toggling `enabled` never reorders the LIFO stack.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => {
      if (element.hasAttribute('disabled')) return false;
      if (element.tabIndex === -1) return false;
      if (element.closest('[hidden], [aria-hidden="true"]')) return false;
      return true;
    },
  );
}

interface ModalDialogEntry {
  ref: RefObject<HTMLElement | null>;
}

const modalDialogStack: ModalDialogEntry[] = [];
let bodyScrollLockCount = 0;
let savedBodyOverflow = '';

function handleGlobalTabKeyDown(event: globalThis.KeyboardEvent) {
  if (event.key !== 'Tab' || event.defaultPrevented) {
    return;
  }
  const top = modalDialogStack[modalDialogStack.length - 1];
  const container = top?.ref.current;
  if (!container) {
    return;
  }

  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus();
    return;
  }

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!active || !container.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? focusables[focusables.length - 1] : focusables[0]).focus();
    return;
  }

  if (event.shiftKey) {
    if (active === focusables[0] || active === container) {
      event.preventDefault();
      focusables[focusables.length - 1].focus();
    }
  } else if (active === focusables[focusables.length - 1]) {
    event.preventDefault();
    focusables[0].focus();
  }
}

/**
 * Manages modal dialog focus entry, top-most Tab/Shift+Tab trapping, connected
 * focus restoration on unmount, and reference-counted body scroll locking.
 */
export function useModalDialog(dialogRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const entry: ModalDialogEntry = { ref: dialogRef };
    modalDialogStack.push(entry);
    if (modalDialogStack.length === 1) {
      window.addEventListener('keydown', handleGlobalTabKeyDown, false);
    }

    if (bodyScrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    bodyScrollLockCount += 1;

    const container = dialogRef.current;
    if (container && !container.contains(document.activeElement)) {
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    }

    return () => {
      const index = modalDialogStack.indexOf(entry);
      if (index !== -1) {
        modalDialogStack.splice(index, 1);
      }
      if (modalDialogStack.length === 0) {
        window.removeEventListener('keydown', handleGlobalTabKeyDown, false);
      }

      bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
      if (bodyScrollLockCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }

      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [dialogRef]);
}
