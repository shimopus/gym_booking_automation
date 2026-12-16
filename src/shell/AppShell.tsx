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
      {version === 'legacy' ? (
        <Suspense fallback={<AppLoadingFallback label="Loading Legacy app..." />}>
          <LegacyAppComponent />
        </Suspense>
      ) : (
        <Suspense fallback={<AppLoadingFallback label="Loading New app..." />}>
          {resolvedAdapters && <V2AppComponent adapters={resolvedAdapters} />}
        </Suspense>
      )}

      <div
        role="group"
        aria-label="App version"
        className="fixed bottom-4 right-4 z-30 inline-flex items-center gap-1 rounded-full bg-white/95 backdrop-blur-md p-1 border border-neutral-300 shadow-lg ring-1 ring-black/5"
      >
        <button
          type="button"
          aria-pressed={version === 'legacy'}
          onClick={() => handleSelectVersion('legacy')}
          className={`px-3.5 py-1.5 text-xs rounded-full transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 ${
            version === 'legacy'
              ? 'bg-indigo-600 text-white font-semibold shadow-sm'
              : 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 font-medium'
          }`}
        >
          Legacy
        </button>
        <button
          type="button"
          aria-pressed={version === 'new'}
          onClick={() => handleSelectVersion('new')}
          className={`px-3.5 py-1.5 text-xs rounded-full transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-1 ${
            version === 'new'
              ? 'bg-emerald-600 text-white font-semibold shadow-sm'
              : 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 font-medium'
          }`}
        >
          New
        </button>
      </div>
    </div>
  );
}
