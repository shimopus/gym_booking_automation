import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { V2App } from './V2App';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ConfirmPollModal } from './components/ConfirmPollModal';
import { CreatePollTab } from './components/CreatePollTab';
import { ALLOWLISTED_EMAILS } from './constants';
import type { BuiltPollPayload } from './domain/pollBuilder';
import { resolveV2Settings } from './domain/settings';

describe('Issue #22 — Create Poll limits, duplicate-send recovery, and draft persistence', () => {
  it('formats positive Court Prices with two decimals and shows Price TBD for $0 or unset prices in ConfirmPollModal', () => {
    const payload: BuiltPollPayload = {
      botToken: '123456:synthetic-bot-token',
      chatId: '-1001234567890',
      question: 'Wednesday Volleyball',
      hasFallbackOption: false,
      options: [
        {
          text: 'Wed 04/15 | 8PM - 10PM | VB1',
          courtPrice: 220,
          isFallback: false,
        },
        {
          text: 'Wed 04/15 | 8PM - 9:30PM | VB2',
          courtPrice: 165.5,
          isFallback: false,
        },
        {
          text: 'Wed 04/15 | 8PM - 10PM | VB3',
          courtPrice: 0,
          isFallback: false,
        },
        {
          text: 'Wed 04/15 | 8PM - 10PM | MS4',
          isFallback: false,
        },
      ],
    };

    render(
      <ConfirmPollModal
        payload={payload}
        targetChatLabel="Main Group"
        isSending={false}
        sendError={null}
        onConfirm={async () => {}}
        onCancel={() => {}}
      />,
    );

    const list = screen.getByRole('list', { name: 'Telegram poll options preview' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);

    expect(within(items[0]).getByText('$220.00')).toBeInTheDocument();
    expect(within(items[1]).getByText('$165.50')).toBeInTheDocument();

    const zeroPriceBadge = within(items[2]).getByText('Price TBD');
    expect(zeroPriceBadge).toHaveClass('text-amber-700');

    const unsetPriceBadge = within(items[3]).getByText('Price TBD');
    expect(unsetPriceBadge).toHaveClass('text-amber-700');
  });

  it('shows Reset price button for overridden Court Price even on incomplete rows and resets without clearing other fields', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const settings = resolveV2Settings({
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
      defaultHourlyRate: 100,
    });

    render(
      <CreatePollTab
        settings={settings}
        botToken="123456:synthetic-bot-token"
        adapters={adapters}
        onOpenSettings={() => {}}
        onPollCreated={() => {}}
      />,
    );

    const dateInput = screen.getByLabelText('Date for Session 1') as HTMLInputElement;
    const durationSelect = screen.getByLabelText('Duration for Session 1') as HTMLSelectElement;
    const priceInput = screen.getByLabelText('Court Price for Session 1') as HTMLInputElement;

    await user.type(dateInput, '2026-04-15');
    await user.selectOptions(durationSelect, '2.5');
    expect(priceInput.value).toBe('250');

    // Still incomplete (no court selected yet) -> override Court Price manually
    await user.clear(priceInput);
    await user.type(priceInput, '325');
    expect(priceInput.value).toBe('325');

    const resetBtn = screen.getByRole('button', {
      name: 'Reset Court Price for Session 1 to automatic',
    });
    expect(resetBtn).toHaveTextContent('Reset price');

    await user.click(resetBtn);

    expect(priceInput.value).toBe('250');
    expect(dateInput.value).toBe('2026-04-15');
    expect(durationSelect.value).toBe('2.5');
    expect(
      screen.queryByRole('button', {
        name: 'Reset Court Price for Session 1 to automatic',
      }),
    ).not.toBeInTheDocument();

    // Changing duration after reset recalculates automatically
    await user.selectOptions(durationSelect, '3');
    expect(priceInput.value).toBe('300');
  });

  it('recovers from post-sendPoll Firestore save failure inside ConfirmPollModal without sending a duplicate Telegram poll', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const settings = resolveV2Settings({
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
      defaultHourlyRate: 110,
    });

    const saveSpy = vi
      .spyOn(adapters.store, 'saveV2Poll')
      .mockRejectedValueOnce(new Error('Firestore temporarily unavailable'));
    const sendPollSpy = vi.spyOn(adapters.telegram, 'sendPoll');
    const onPollCreated = vi.fn();

    render(
      <CreatePollTab
        settings={settings}
        botToken="123456:synthetic-bot-token"
        adapters={adapters}
        onOpenSettings={() => {}}
        onPollCreated={onPollCreated}
      />,
    );

    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-15');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB1');
    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));

    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Send Poll/i }));

    // sendPoll succeeded once, saveV2Poll failed once
    expect(sendPollSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(onPollCreated).not.toHaveBeenCalled();

    // Modal switches to Retry Save mode with error alert
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /Firestore temporarily unavailable/,
    );
    const retryBtn = within(dialog).getByRole('button', { name: /Retry Save/i });
    expect(within(dialog).queryByRole('button', { name: /^Send Poll$/i })).not.toBeInTheDocument();

    // Retrying saves the already-sent poll without calling sendPoll again
    await user.click(retryBtn);

    await waitFor(() => {
      expect(onPollCreated).toHaveBeenCalledTimes(1);
    });
    expect(sendPollSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(adapters.controls.getSentPolls()).toHaveLength(1);
    const saved = await adapters.store.getV2Poll(adapters.controls.getSentPolls()[0].pollId);
    expect(saved).not.toBeNull();
  });

  it('prevents duplicate sendPoll when canceling modal after save failure and allows Retry Save or Discard from recovery banner', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const settings = resolveV2Settings({
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
      defaultHourlyRate: 110,
    });

    const saveSpy = vi
      .spyOn(adapters.store, 'saveV2Poll')
      .mockRejectedValueOnce(new Error('Network write timeout'));
    const sendPollSpy = vi.spyOn(adapters.telegram, 'sendPoll');
    const onPollCreated = vi.fn();

    render(
      <CreatePollTab
        settings={settings}
        botToken="123456:synthetic-bot-token"
        adapters={adapters}
        onOpenSettings={() => {}}
        onPollCreated={onPollCreated}
      />,
    );

    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-16');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB2');
    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));

    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Send Poll/i }));
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /Retry Save/i })).toBeInTheDocument();
    });

    // User cancels out of the confirmation modal
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Preview & Send Poll is disabled and recovery banner offers Retry Save / Discard
    const previewBtn = screen.getByRole('button', { name: /Preview & Send Poll/i });
    expect(previewBtn).toBeDisabled();

    const bannerRetryBtn = screen.getByRole('button', { name: /Retry Save/i });
    expect(screen.getByRole('button', { name: /Discard/i })).toBeInTheDocument();

    await user.click(bannerRetryBtn);

    await waitFor(() => {
      expect(onPollCreated).toHaveBeenCalledTimes(1);
    });
    expect(sendPollSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(adapters.controls.getSentPolls()).toHaveLength(1);
  });

  it('allows discarding an unsaved sent poll recovery banner to re-enable creating a new poll', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const settings = resolveV2Settings({
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
      defaultHourlyRate: 110,
    });

    vi.spyOn(adapters.store, 'saveV2Poll').mockRejectedValueOnce(new Error('Write failed'));

    render(
      <CreatePollTab
        settings={settings}
        botToken="123456:synthetic-bot-token"
        adapters={adapters}
        onOpenSettings={() => {}}
        onPollCreated={() => {}}
      />,
    );

    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-17');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB3');
    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Send Poll/i }));
    await waitFor(() => {
      expect(within(screen.getByRole('dialog')).getByRole('button', { name: /Retry Save/i })).toBeInTheDocument();
    });
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('button', { name: /Preview & Send Poll/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Discard/i }));

    expect(screen.queryByRole('button', { name: /Retry Save/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Preview & Send Poll/i })).toBeEnabled();
  });

  it('shows inline validation error in CreatePollTab when poll question exceeds 300 characters', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters();
    const settings = resolveV2Settings({
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
    });

    render(
      <CreatePollTab
        settings={settings}
        botToken="123456:synthetic-bot-token"
        adapters={adapters}
        onOpenSettings={() => {}}
        onPollCreated={() => {}}
      />,
    );

    const questionInput = screen.getByLabelText('Poll Question') as HTMLInputElement;
    await user.clear(questionInput);
    await user.type(questionInput, 'A'.repeat(301));
    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-15');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB1');

    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));

    expect(screen.getByRole('alert')).toHaveTextContent(/300/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('preserves Create Poll question, sessions, and unsavedSentPoll across tab switches in V2App', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer One',
      },
      v2Settings: resolveV2Settings({
        savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
        activeChatId: '-1001234567890',
        defaultHourlyRate: 110,
      }),
      telegramSettings: {
        tgBotToken: '123456:synthetic-bot-token',
      },
    });

    vi.spyOn(adapters.store, 'saveV2Poll').mockRejectedValueOnce(new Error('Offline error'));

    render(<V2App adapters={adapters} />);

    await user.click(screen.getByRole('button', { name: /Create Poll/i }));

    const questionInput = screen.getByLabelText('Poll Question') as HTMLInputElement;
    await user.clear(questionInput);
    await user.type(questionInput, 'Friday Night Volleyball');

    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-17');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB1');
    await user.click(screen.getByRole('button', { name: /Add Session/i }));
    await user.selectOptions(screen.getByLabelText('Court for Session 2'), 'VB2');

    // Switch to Active Polls and back to Create Poll
    await user.click(screen.getByRole('button', { name: /Active Polls/i }));
    await user.click(screen.getByRole('button', { name: /Create Poll/i }));

    expect((screen.getByLabelText('Poll Question') as HTMLInputElement).value).toBe(
      'Friday Night Volleyball',
    );
    expect((screen.getByLabelText('Date for Session 1') as HTMLInputElement).value).toBe(
      '2026-04-17',
    );
    expect((screen.getByLabelText('Court for Session 1') as HTMLSelectElement).value).toBe('VB1');
    expect((screen.getByLabelText('Court for Session 2') as HTMLSelectElement).value).toBe('VB2');

    // Trigger post-sendPoll Firestore failure, cancel modal, switch tabs, and verify recovery banner persists
    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Send Poll/i }));
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: /Retry Save/i })).toBeInTheDocument();
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: /Active Polls/i }));
    await user.click(screen.getByRole('button', { name: /Create Poll/i }));

    expect(screen.getByRole('button', { name: /Retry Save/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Preview & Send Poll/i })).toBeDisabled();
  });

  it('switches from Archived Polls back to Active Polls when creating a new poll in V2App', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer One',
      },
      v2Settings: resolveV2Settings({
        savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
        activeChatId: '-1001234567890',
        defaultHourlyRate: 110,
      }),
      telegramSettings: {
        tgBotToken: '123456:synthetic-bot-token',
      },
    });

    render(<V2App adapters={adapters} />);

    // Enter Archived Polls view first
    await user.click(screen.getByRole('button', { name: /^Archived$/i }));
    expect(screen.getByRole('heading', { name: 'Archived Polls' })).toBeInTheDocument();

    // Switch to Create Poll and create a poll
    await user.click(screen.getByRole('button', { name: /Create Poll/i }));
    const questionInput = screen.getByLabelText('Poll Question') as HTMLInputElement;
    await user.clear(questionInput);
    await user.type(questionInput, 'Sunday Open Gym');
    await user.type(screen.getByLabelText('Date for Session 1'), '2026-04-19');
    await user.selectOptions(screen.getByLabelText('Court for Session 1'), 'VB1');

    await user.click(screen.getByRole('button', { name: /Preview & Send Poll/i }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Send Poll/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Active Polls' })).toBeInTheDocument();
    });
    expect(screen.getByText('Sunday Open Gym')).toBeInTheDocument();
  });
});
