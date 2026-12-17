import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS } from './constants';
import { V2App } from './V2App';

describe('V2App — Auth Gate & Workspace Shell', () => {
  it('shows Sign In screen when signed out and never subscribes to protected data', () => {
    const adapters = createInMemoryAdapters({ user: null });
    render(<V2App adapters={adapters} />);

    expect(screen.getByRole('heading', { name: /volleyball court bot/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
    expect(adapters.controls.getTotalProtectedSubscriptionAttempts()).toBe(0);
  });

  it('renders Access Restricted with Sign Out for non-allowlisted Google accounts and never queries protected data', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: null,
      signInUser: {
        uid: 'uid-stranger',
        email: 'stranger@gmail.com',
        emailVerified: true,
        displayName: 'Stranger',
      },
    });

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByRole('button', { name: /sign in with google/i }));

    expect(screen.getByRole('heading', { name: /access restricted/i })).toBeInTheDocument();
    expect(screen.getByText(/stranger@gmail\.com/i)).toBeInTheDocument();
    expect(adapters.controls.getTotalProtectedSubscriptionAttempts()).toBe(0);
    expect(screen.queryByRole('button', { name: /active polls/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /sign out/i }));
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
    expect(adapters.controls.getTotalProtectedSubscriptionAttempts()).toBe(0);
  });

  it('blocks unverified allowlisted accounts at Access Restricted without querying protected data', () => {
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-unverified',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: false,
        displayName: 'Unverified',
      },
    });

    render(<V2App adapters={adapters} />);

    expect(screen.getByRole('heading', { name: /access restricted/i })).toBeInTheDocument();
    expect(adapters.controls.getTotalProtectedSubscriptionAttempts()).toBe(0);
  });

  it.each([...ALLOWLISTED_EMAILS])(
    'opens the v2 workspace shell for allowlisted organizer %s and cleans up subscriptions on Sign Out',
    async (email) => {
      const user = userEvent.setup();
      const adapters = createInMemoryAdapters({
        user: null,
        signInUser: {
          uid: `uid-${email}`,
          email,
          emailVerified: true,
          displayName: 'Organizer',
        },
        v2Polls: [
          {
            id: 'poll-active',
            messageId: 10,
            chatId: '-1001111111111',
            question: 'Tuesday Volleyball',
            options: [{ text: 'Tue 8PM | VB1', courtPrice: 220, isFallback: false }],
            createdAt: 1_700_000_000_000,
            stage: 'live',
            archived: false,
          },
          {
            id: 'poll-archived',
            messageId: 11,
            chatId: '-1001111111111',
            question: 'Old Poll',
            options: [{ text: 'Mon 8PM | VB1', courtPrice: 220, isFallback: false }],
            createdAt: 1_699_000_000_000,
            stage: 'stopped',
            archived: true,
          },
        ],
      });

      render(<V2App adapters={adapters} />);

      await user.click(screen.getByRole('button', { name: /sign in with google/i }));

      expect(screen.getByRole('heading', { name: /volleyball court bot/i })).toBeInTheDocument();
      expect(screen.getByText(email)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /settings/i })).toBeInTheDocument();

      const activePollsTab = screen.getByRole('button', { name: /active polls/i });
      const createPollTab = screen.getByRole('button', { name: /create poll/i });
      expect(activePollsTab).toBeInTheDocument();
      expect(createPollTab).toBeInTheDocument();
      expect(activePollsTab).toHaveTextContent('1');
      expect(adapters.controls.getProtectedSubscriptionCount()).toBeGreaterThan(0);

      await user.click(createPollTab);
      expect(screen.getByRole('heading', { name: /create poll/i })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /sign out/i }));
      expect(screen.getByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
      expect(adapters.controls.getProtectedSubscriptionCount()).toBe(0);
    },
  );
});
