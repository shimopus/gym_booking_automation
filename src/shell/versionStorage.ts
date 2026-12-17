import type { AppVersion } from '../v2/types';

export const APP_VERSION_STORAGE_KEY = 'vcb_app_version';

function parseAppVersion(value: string | null): AppVersion | null {
  if (value === 'legacy' || value === 'new') {
    return value;
  }
  return null;
}

export function resolveInitialAppVersion(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): AppVersion {
  const params = new URLSearchParams(search);
  const queryOverride = parseAppVersion(params.get('app')?.trim().toLowerCase() ?? null);
  if (queryOverride) {
    return queryOverride;
  }

  try {
    const stored =
      typeof window !== 'undefined'
        ? parseAppVersion(window.localStorage.getItem(APP_VERSION_STORAGE_KEY))
        : null;
    if (stored) {
      return stored;
    }
  } catch {
    // Ignore storage access errors (e.g. private browsing restrictions)
  }

  return 'legacy';
}

export function persistAppVersion(version: AppVersion): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(APP_VERSION_STORAGE_KEY, version);
    }
  } catch {
    // Ignore storage write errors
  }

  if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('app')) {
        url.searchParams.set('app', version);
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // Ignore history.replaceState SecurityError in sandboxed iframes
    }
  }
}
