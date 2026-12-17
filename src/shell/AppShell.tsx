import {
  Component,
  lazy,
  Suspense,
  useMemo,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import type { RuntimeAdapters } from '../v2/adapters/types';
import type { AppVersion } from '../v2/types';
import type { V2AppProps } from '../v2/V2App';
import { persistAppVersion, resolveInitialAppVersion } from './versionStorage';

export interface AppShellProps {
  adapters?: RuntimeAdapters;
  LegacyAppComponent?: ComponentType;
  V2AppComponent?: ComponentType<V2AppProps>;
}

interface AppErrorBoundaryProps {
  version: AppVersion;
  onRetry: () => void;
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[AppShell] App failed to load or render:', error, info);
  }

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const appLabel = this.props.version === 'new' ? 'New (v2)' : 'Legacy';

    return (
      <div className="min-h-screen bg-neutral-50 p-4 md:p-8 flex items-center justify-center font-sans text-neutral-900">
        <div
          role="alert"
          className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-red-200 p-8 text-center space-y-5"
        >
          <div className="mx-auto w-12 h-12 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center text-red-600">
            <AlertTriangle className="w-6 h-6" />
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight text-neutral-900">
              Unable to load {appLabel} app
            </h1>
            <p className="text-sm text-neutral-600">
              An unexpected error occurred or an updated app chunk failed to load. You can retry
              or switch versions below.
            </p>
            {error.message && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2 break-words">
                {error.message}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={this.props.onRetry}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 transition-colors shadow-sm cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Retry
          </button>
        </div>
      </div>
    );
  }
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
  LegacyAppComponent,
  V2AppComponent,
}: AppShellProps) {
  const [version, setVersion] = useState<AppVersion>(() => resolveInitialAppVersion());
  const [retryKey, setRetryKey] = useState(0);

  const ResolvedLegacyApp = useMemo<ComponentType>(() => {
    if (LegacyAppComponent) return LegacyAppComponent;
    return lazy(() => import('@legacy-app'));
  }, [LegacyAppComponent, retryKey]);

  const ResolvedV2App = useMemo<ComponentType>(() => {
    if (V2AppComponent) {
      if (adapters) {
        const ProvidedV2 = V2AppComponent;
        return function V2WithProvidedAdapters() {
          return <ProvidedV2 adapters={adapters} />;
        };
      }
      return lazy(async () => {
        const { getProductionRuntimeAdapters } = await import('../v2/adapters/production');
        const productionAdapters = getProductionRuntimeAdapters();
        const ProvidedV2 = V2AppComponent;
        return {
          default: () => <ProvidedV2 adapters={productionAdapters} />,
        };
      });
    }

    if (adapters) {
      const LazyV2 = lazy(() => import('../v2/V2App'));
      return function LazyV2WithProvidedAdapters() {
        return <LazyV2 adapters={adapters} />;
      };
    }

    return lazy(async () => {
      const [{ default: V2App }, { getProductionRuntimeAdapters }] = await Promise.all([
        import('../v2/V2App'),
        import('../v2/adapters/production'),
      ]);
      const productionAdapters = getProductionRuntimeAdapters();
      return {
        default: () => <V2App adapters={productionAdapters} />,
      };
    });
  }, [V2AppComponent, adapters, retryKey]);

  const handleSelectVersion = (nextVersion: AppVersion) => {
    if (nextVersion === version) return;
    persistAppVersion(nextVersion);
    setVersion(nextVersion);
  };

  const handleRetry = () => {
    setRetryKey((prev) => prev + 1);
  };

  return (
    <div className="min-h-screen bg-neutral-50">
      <AppErrorBoundary key={`${version}-${retryKey}`} version={version} onRetry={handleRetry}>
        {version === 'legacy' ? (
          <Suspense fallback={<AppLoadingFallback label="Loading Legacy app..." />}>
            <ResolvedLegacyApp />
          </Suspense>
        ) : (
          <Suspense fallback={<AppLoadingFallback label="Loading New app..." />}>
            <ResolvedV2App />
          </Suspense>
        )}
      </AppErrorBoundary>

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
