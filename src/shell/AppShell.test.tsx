import { useEffect } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from '../v2/adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS } from '../v2/constants';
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

  it('renders the version switcher as a bottom-right floating pill below modals with no sticky top bar', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const FakeLegacyApp = () => <header>Legacy Header</header>;
    const FakeV2App = () => <header>V2 Header</header>;

    const { container } = render(
      <AppShell
        adapters={adapters}
        LegacyAppComponent={FakeLegacyApp}
        V2AppComponent={FakeV2App}
      />,
    );

    const legacyHeader = await screen.findByText('Legacy Header');
    expect(legacyHeader).toBeInTheDocument();

    // No sticky top bar or "Version" bar chrome above the mounted app
    expect(screen.queryByText(/^version$/i)).not.toBeInTheDocument();
    expect(container.querySelector('.sticky')).toBeNull();
    expect(container.querySelector('.top-0')).toBeNull();

    // Mounted app starts flush as the first element inside the shell container
    const shellRoot = container.firstElementChild as HTMLElement;
    expect(shellRoot.firstElementChild).toBe(legacyHeader);

    // Floating bottom-right pill layered at z-30 (below modal backdrops)
    const switcherGroup = screen.getByRole('group', { name: /app version/i });
    expect(switcherGroup).toHaveClass('fixed', 'bottom-4', 'right-4', 'z-30', 'rounded-full');
    expect(switcherGroup).not.toHaveClass('sticky', 'top-0', 'z-40', 'z-50');

    const legacyButton = screen.getByRole('button', { name: /^legacy$/i });
    const newButton = screen.getByRole('button', { name: /^new$/i });
    expect(legacyButton).toHaveAttribute('aria-pressed', 'true');
    expect(newButton).toHaveAttribute('aria-pressed', 'false');
    expect(legacyButton.className).toMatch(/bg-(indigo|emerald)-600/);
    expect(newButton.className).not.toMatch(/bg-(indigo|emerald)-600/);

    // Switching to New updates active pill styling and keeps mounted app first
    await user.click(newButton);
    const v2Header = await screen.findByText('V2 Header');
    expect(shellRoot.firstElementChild).toBe(v2Header);
    expect(newButton).toHaveAttribute('aria-pressed', 'true');
    expect(legacyButton).toHaveAttribute('aria-pressed', 'false');
    expect(newButton.className).toMatch(/bg-(indigo|emerald)-600/);
    expect(legacyButton.className).not.toMatch(/bg-(indigo|emerald)-600/);
  });

  it('unmounts V2App and tears down protected subscriptions when switching back to Legacy', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-admin',
        email: ALLOWLISTED_EMAILS[0],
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
    expect(await screen.findByText(ALLOWLISTED_EMAILS[0])).toBeInTheDocument();
    expect(adapters.controls.getProtectedSubscriptionCount()).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: /^legacy$/i }));
    expect(await screen.findByText('Legacy Workspace')).toBeInTheDocument();
    expect(adapters.controls.getProtectedSubscriptionCount()).toBe(0);
  });
});
