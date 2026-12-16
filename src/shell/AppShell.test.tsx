import { useEffect } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../v2/adapters/inMemoryAdapters';
import { V2App } from '../v2/V2App';
import { AppShell } from './AppShell';
import { APP_VERSION_STORAGE_KEY } from './versionStorage';

describe('AppShell — Dual-App Switcher & Single-Mount Isolation', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('defaults to Legacy on initial launch and persists toggle between Legacy and New with only one app mounted at a time', async () => {
    const user = userEvent.setup();
    let mountedCount = 0;
    let maxSimultaneousMounted = 0;
    let legacyMountEvents = 0;
    let legacyUnmountEvents = 0;
    let v2MountEvents = 0;
    let v2UnmountEvents = 0;

    function FakeLegacyApp() {
      useEffect(() => {
        legacyMountEvents += 1;
        mountedCount += 1;
        maxSimultaneousMounted = Math.max(maxSimultaneousMounted, mountedCount);
        return () => {
          legacyUnmountEvents += 1;
          mountedCount -= 1;
        };
      }, []);
      return <div>Legacy App Content</div>;
    }

    function FakeV2App() {
      useEffect(() => {
        v2MountEvents += 1;
        mountedCount += 1;
        maxSimultaneousMounted = Math.max(maxSimultaneousMounted, mountedCount);
        return () => {
          v2UnmountEvents += 1;
          mountedCount -= 1;
        };
      }, []);
      return <div>V2 App Content</div>;
    }

    const adapters = createInMemoryAdapters();
    const { unmount } = render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={FakeV2App}
      />,
    );

    expect(await screen.findByText('Legacy App Content')).toBeInTheDocument();
    expect(screen.queryByText('V2 App Content')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^legacy$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^new$/i })).toHaveAttribute('aria-pressed', 'false');

    // Toggle to New
    await user.click(screen.getByRole('button', { name: /^new$/i }));

    expect(await screen.findByText('V2 App Content')).toBeInTheDocument();
    expect(screen.queryByText('Legacy App Content')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(APP_VERSION_STORAGE_KEY)).toBe('new');
    expect(legacyUnmountEvents).toBe(1);
    expect(v2MountEvents).toBe(1);
    expect(maxSimultaneousMounted).toBe(1);

    // Remounting in same browser restores persisted "new" selection
    unmount();
    expect(v2UnmountEvents).toBe(1);

    const remounted = render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={FakeV2App}
      />,
    );
    expect(await screen.findByText('V2 App Content')).toBeInTheDocument();

    // Toggle back to Legacy
    await user.click(screen.getByRole('button', { name: /^legacy$/i }));
    expect(await screen.findByText('Legacy App Content')).toBeInTheDocument();
    expect(window.localStorage.getItem(APP_VERSION_STORAGE_KEY)).toBe('legacy');
    expect(legacyMountEvents).toBe(2);
    expect(maxSimultaneousMounted).toBe(1);

    remounted.unmount();
  });

  it('honors ?app=new and ?app=legacy URL query overrides over stored preference', async () => {
    const adapters = createInMemoryAdapters();
    const FakeLegacyApp = () => <div>Legacy Surface</div>;
    const FakeV2App = () => <div>New Surface</div>;

    // Stored legacy, overridden by ?app=new
    window.localStorage.setItem(APP_VERSION_STORAGE_KEY, 'legacy');
    window.history.replaceState({}, '', '/?app=new');

    const first = render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={FakeV2App}
      />,
    );
    expect(await screen.findByText('New Surface')).toBeInTheDocument();
    first.unmount();

    // Stored new, overridden by ?app=legacy
    window.localStorage.setItem(APP_VERSION_STORAGE_KEY, 'new');
    window.history.replaceState({}, '', '/?app=legacy');

    render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={FakeV2App}
      />,
    );
    expect(await screen.findByText('Legacy Surface')).toBeInTheDocument();
  });

  it('unmounts V2App and tears down protected subscriptions when switching back to Legacy', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-admin',
        email: 'shimopus@gmail.com',
        emailVerified: true,
        displayName: 'Admin',
      },
    });
    const FakeLegacyApp = () => <div>Legacy Workspace</div>;

    render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={V2App}
      />,
    );

    expect(await screen.findByText('Legacy Workspace')).toBeInTheDocument();
    expect(adapters.controls.getProtectedSubscriptionCount()).toBe(0);

    await user.click(screen.getByRole('button', { name: /^new$/i }));
    expect(await screen.findByText('shimopus@gmail.com')).toBeInTheDocument();
    expect(adapters.controls.getProtectedSubscriptionCount()).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: /^legacy$/i }));
    expect(await screen.findByText('Legacy Workspace')).toBeInTheDocument();
    expect(adapters.controls.getProtectedSubscriptionCount()).toBe(0);
  });
});
