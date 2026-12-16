import { lazy, Suspense, useMemo, useState, type ComponentType } from 'react';
import { Loader2 } from 'lucide-react';
import { getProductionRuntimeAdapters } from '../v2/adapters';
import type { RuntimeAdapters } from '../v2/adapters/types';
import type { AppVersion } from '../v2/types';
import type { V2AppProps } from '../v2/V2App';
import { persistAppVersion, resolveInitialAppVersion } from './versionStorage';

const LazyLegacyApp = lazy(() => import('@legacy-app'));
const LazyV2App = lazy(() => import('../v2/V2App'));

export interface AppShellProps {
  adapters?: RuntimeAdapters;
  LegacyAppComponent?: ComponentType;
  V2AppComponent?: ComponentType<V2AppProps>;
}

function AppLoadingFallback({ label }: { label: string }) {
  return (
    <div className="min-h-screen bg-neutral-50 p-4 md:p-8 flex items-center justify-center font-sans text-neutral-900">
      <div className="flex items-center gap-2 text-sm font-medium text-neutral-500">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
        {label}
      </div>
    </div>
  );
}

export function AppShell({
  adapters,
  LegacyAppComponent = LazyLegacyApp,
  V2AppComponent = LazyV2App,
}: AppShellProps) {
  const [version, setVersion] = useState<AppVersion>(() => resolveInitialAppVersion());

  const resolvedAdapters = useMemo<RuntimeAdapters | null>(() => {
    if (version !== 'new') return null;
    return adapters ?? getProductionRuntimeAdapters();
  }, [version, adapters]);

  const handleSelectVersion = (nextVersion: AppVersion) => {
    if (nextVersion === version) return;
    persistAppVersion(nextVersion);
    setVersion(nextVersion);
  };

  return (
    <div className="min-h-screen bg-neutral-50">
      <div className="border-b border-neutral-200/80 bg-white/90 backdrop-blur-sm sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 md:px-8 py-2 flex items-center justify-between gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Version
          </span>
          <div
            role="group"
            aria-label="App version"
            className="inline-flex items-center rounded-full bg-neutral-100 p-0.5 border border-neutral-200"
          >
            <button
              type="button"
              aria-pressed={version === 'legacy'}
              onClick={() => handleSelectVersion('legacy')}
              className={`px-3 py-1 text-xs rounded-full transition-all ${
                version === 'legacy'
                  ? 'bg-white text-indigo-600 font-semibold shadow-sm'
                  : 'text-neutral-500 hover:text-neutral-800 font-medium'
              }`}
            >
              Legacy
            </button>
            <button
              type="button"
              aria-pressed={version === 'new'}
              onClick={() => handleSelectVersion('new')}
              className={`px-3 py-1 text-xs rounded-full transition-all ${
                version === 'new'
                  ? 'bg-white text-indigo-600 font-semibold shadow-sm'
                  : 'text-neutral-500 hover:text-neutral-800 font-medium'
              }`}
            >
              New
            </button>
          </div>
        </div>
      </div>

      {version === 'legacy' ? (
        <Suspense fallback={<AppLoadingFallback label="Loading Legacy app..." />}>
          <LegacyAppComponent />
        </Suspense>
      ) : (
        <Suspense fallback={<AppLoadingFallback label="Loading New app..." />}>
          {resolvedAdapters && <V2AppComponent adapters={resolvedAdapters} />}
        </Suspense>
      )}
    </div>
  );
}
