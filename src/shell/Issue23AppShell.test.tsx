import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from '../v2/adapters/inMemoryAdapters';
import { AppShell } from './AppShell';
import { APP_VERSION_STORAGE_KEY, persistAppVersion } from './versionStorage';

const mockGetProductionRuntimeAdapters = vi.fn();

vi.mock('../v2/adapters/production', () => ({
  getProductionRuntimeAdapters: () => mockGetProductionRuntimeAdapters(),
}));

describe('Issue #23: persistAppVersion sandbox resilience', () => {
  it('ignores SecurityError thrown by history.replaceState in sandboxed iframes', () => {
    window.history.replaceState({}, '', '/?app=legacy');
    const replaceSpy = vi
      .spyOn(window.history, 'replaceState')
      .mockImplementation(() => {
        throw new DOMException('Blocked by sandbox', 'SecurityError');
      });

    try {
      expect(() => persistAppVersion('new')).not.toThrow();
      expect(window.localStorage.getItem(APP_VERSION_STORAGE_KEY)).toBe('new');
      expect(replaceSpy).toHaveBeenCalledTimes(1);
    } finally {
      replaceSpy.mockRestore();
      window.history.replaceState({}, '', '/');
    }
  });
});

describe('Issue #23: AppShell ErrorBoundary and lazy-load isolation', () => {
  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
    mockGetProductionRuntimeAdapters.mockReset();
  });

  it('shows ErrorBoundary fallback when New app crashes while keeping Legacy | New switcher functional', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(APP_VERSION_STORAGE_KEY, 'new');
    const adapters = createInMemoryAdapters({ user: null });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const CrashingNewApp = () => {
      throw new Error('New app boom');
    };
    const HealthyLegacyApp = () => <div>Legacy App Healthy</div>;

    try {
      render(
        <AppShell
          adapters={adapters}
          LegacyAppComponent={HealthyLegacyApp}
          V2AppComponent={CrashingNewApp}
        />,
      );

      expect(await screen.findByRole('alert')).toHaveTextContent('New app boom');
      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Legacy' }));
      expect(await screen.findByText('Legacy App Healthy')).toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('catches production adapter/lazy load failures in ErrorBoundary and recreates lazy() on Retry', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(APP_VERSION_STORAGE_KEY, 'legacy');
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const HealthyLegacyApp = () => <div>Legacy Initial</div>;

    mockGetProductionRuntimeAdapters
      .mockImplementationOnce(() => {
        throw new Error('Chunk or adapter load failed');
      })
      .mockImplementation(() => createInMemoryAdapters({ user: null }));

    try {
      render(<AppShell LegacyAppComponent={HealthyLegacyApp} />);

      expect(screen.getByText('Legacy Initial')).toBeInTheDocument();
      // Legacy mode must not eagerly initialize production v2 adapters
      expect(mockGetProductionRuntimeAdapters).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'New' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Chunk or adapter load failed');
      expect(mockGetProductionRuntimeAdapters).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: /retry/i }));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
      });
      expect(mockGetProductionRuntimeAdapters).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('keeps production entrypoints isolated from inMemoryAdapters and eager v2/adapters barrel imports', () => {
    const appShellSource = readFileSync(resolve(__dirname, './AppShell.tsx'), 'utf8');
    const productionSource = readFileSync(
      resolve(__dirname, '../v2/adapters/production.ts'),
      'utf8',
    );

    expect(appShellSource).not.toMatch(/from\s+['"]\.\.\/v2\/adapters['"]/);
    expect(appShellSource).not.toContain('inMemoryAdapters');
    expect(appShellSource).toContain("import('../v2/adapters/production')");
    expect(productionSource).not.toContain('inMemoryAdapters');
    expect(productionSource).toContain('getProductionRuntimeAdapters');
  });
});

