import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { PaymentTrackerView } from './components/PaymentTrackerView';
import { PublishPreviewSection } from './components/PublishPreviewSection';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS } from './constants';
import { projectPollVotes } from './domain/fcfsReplay';
import type { PaymentTrackerResult } from './domain/paymentTracker';
import { calculatePollRoster } from './domain/rosterCalculator';
import { formatPaymentSummaryHtml } from './domain/telegramFormatter';
import type { PaymentSummaryRow, Player, V2AppSettings, V2Poll } from './types';
import { V2App } from './V2App';

function buildTestPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  const rows: PaymentSummaryRow[] = [
    {
      id: 'tg_101',
      playerId: 'tg_101',
      telegramUserId: 101,
      name: 'Alice',
      username: 'alice_vb',
      amount: 20,
      paid: false,
    },
    {
      id: 'tg_202',
      playerId: 'tg_202',
      telegramUserId: 202,
      name: 'Bob',
      username: 'bob_vb',
      amount: 20,
      paid: true,
    },
  ];

  const summary = {
    messageId: 1000,
    chatId: '-1001234567890',
    title: '💰 Summary Payments',
    instructions: 'Zelle: 555-0101',
    rows,
    hasMissingPriceWarning: false,
    renderedText: '',
    sentAt: 1000,
    updatedAt: 1000,
  };
  summary.renderedText = formatPaymentSummaryHtml(summary);

  return {
    id: 'poll_20',
    messageId: 10,
    chatId: '-1001234567890',
    question: 'Thursday Volleyball?',
    options: [
      { text: 'Thu 8pm VB1 ($40)', courtPrice: 40, isFallback: false },
    ],
    createdAt: 500,
    stage: 'finalized',
    archived: false,
    stoppedAt: 800,
    finalizedAt: 1000,
    paymentSummary: summary,
    ...overrides,
  };
}

function buildDirectoryPlayers(): Player[] {
  return [
    {
      id: 'tg_101',
      telegramUserId: 101,
      name: 'Alice',
      username: 'alice_vb',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'tg_202',
      telegramUserId: 202,
      name: 'Bob',
      username: 'bob_vb',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'tg_303',
      telegramUserId: 303,
      name: 'Dana',
      username: 'dana_vb',
      createdAt: 100,
      updatedAt: 100,
    },
  ];
}

function renderTracker(
  poll: V2Poll = buildTestPoll(),
  overrides: Partial<React.ComponentProps<typeof PaymentTrackerView>> = {},
) {
  const projection = projectPollVotes(poll, []);
  const onTogglePaid = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onUpdateHeader = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onUpdateRow = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onAddPlayer = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onRemoveRow = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onResendSummary = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onRetrySync = vi.fn(async (): Promise<PaymentTrackerResult> => ({
    ok: true,
    status: 'synced',
    poll,
  }));
  const onCreateManualPlayer = vi.fn(async (input) => ({
    id: 'manual_new',
    name: input.name,
    username: input.username,
    telegramUserId: input.telegramUserId,
    createdAt: 200,
    updatedAt: 200,
  }));

  const view = render(
    <PaymentTrackerView
      poll={poll}
      projection={projection}
      directoryPlayers={buildDirectoryPlayers()}
      hasBotToken={true}
      onTogglePaid={onTogglePaid}
      onUpdateHeader={onUpdateHeader}
      onUpdateRow={onUpdateRow}
      onAddPlayer={onAddPlayer}
      onRemoveRow={onRemoveRow}
      onResendSummary={onResendSummary}
      onRetrySync={onRetrySync}
      onCreateManualPlayer={onCreateManualPlayer}
      {...overrides}
    />,
  );

  return {
    ...view,
    onTogglePaid,
    onUpdateHeader,
    onUpdateRow,
    onAddPlayer,
    onRemoveRow,
    onResendSummary,
    onRetrySync,
    onCreateManualPlayer,
  };
}

describe('PaymentTrackerView & PublishPreviewSection (Issue #20)', () => {
  describe('Escape cancellation across all 6 inline inputs', () => {
    it('reverts and blurs without saving on Escape in name, handle, Telegram ID, amount, header title, and instructions', async () => {
      const user = userEvent.setup();
      const parentEscapeSpy = vi.fn();
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') parentEscapeSpy();
      });

      const { onUpdateRow, onUpdateHeader } = renderTracker();

      // 1. Player name
      const nameInput = screen.getByTestId('payment-row-name-tg_101') as HTMLInputElement;
      await user.click(nameInput);
      await user.clear(nameInput);
      await user.type(nameInput, 'Edited Alice');
      await user.keyboard('{Escape}');
      expect(nameInput.value).toBe('Alice');
      expect(document.activeElement).not.toBe(nameInput);
      expect(onUpdateRow).not.toHaveBeenCalled();

      // 2. Telegram handle
      const handleInput = screen.getByTestId('payment-row-handle-tg_101') as HTMLInputElement;
      await user.click(handleInput);
      await user.clear(handleInput);
      await user.type(handleInput, 'wrong_handle');
      await user.keyboard('{Escape}');
      expect(handleInput.value).toBe('alice_vb');
      expect(document.activeElement).not.toBe(handleInput);
      expect(onUpdateRow).not.toHaveBeenCalled();

      // 3. Telegram User ID
      const tgIdInput = screen.getByTestId('payment-row-tgid-tg_101') as HTMLInputElement;
      await user.click(tgIdInput);
      await user.clear(tgIdInput);
      await user.type(tgIdInput, '99999');
      await user.keyboard('{Escape}');
      expect(tgIdInput.value).toBe('101');
      expect(document.activeElement).not.toBe(tgIdInput);
      expect(onUpdateRow).not.toHaveBeenCalled();

      // 4. Dollar amount
      const amountInput = screen.getByTestId('payment-row-amount-tg_101') as HTMLInputElement;
      await user.click(amountInput);
      await user.clear(amountInput);
      await user.type(amountInput, '99');
      await user.keyboard('{Escape}');
      expect(amountInput.value).toBe('20.00');
      expect(document.activeElement).not.toBe(amountInput);
      expect(onUpdateRow).not.toHaveBeenCalled();

      // 5. Header title
      const titleInput = screen.getByLabelText('Payment Summary title') as HTMLInputElement;
      await user.click(titleInput);
      await user.clear(titleInput);
      await user.type(titleInput, 'Wrong Title');
      await user.keyboard('{Escape}');
      expect(titleInput.value).toBe('💰 Summary Payments');
      expect(document.activeElement).not.toBe(titleInput);
      expect(onUpdateHeader).not.toHaveBeenCalled();

      // 6. Payment instructions
      const instructionsInput = screen.getByLabelText('Payment instructions') as HTMLTextAreaElement;
      await user.click(instructionsInput);
      await user.clear(instructionsInput);
      await user.type(instructionsInput, 'Wrong Zelle');
      await user.keyboard('{Escape}');
      expect(instructionsInput.value).toBe('Zelle: 555-0101');
      expect(document.activeElement).not.toBe(instructionsInput);
      expect(onUpdateHeader).not.toHaveBeenCalled();

      expect(parentEscapeSpy).not.toHaveBeenCalled();
    });
  });

  describe('multi-line payment instructions textarea', () => {
    it('preserves multi-line instructions in PublishPreviewSection textarea and allows Enter newlines', async () => {
      const user = userEvent.setup();
      const stoppedPoll: V2Poll = {
        id: 'poll_stopped_20',
        messageId: 11,
        chatId: '-1001234567890',
        question: 'Friday Volleyball?',
        options: [{ text: 'Fri 8pm VB1 ($40)', courtPrice: 40, isFallback: false }],
        createdAt: 500,
        stage: 'stopped',
        archived: false,
        stoppedAt: 800,
        rosterPlayers: {
          tg_101: {
            playerId: 'tg_101',
            telegramUserId: 101,
            name: 'Alice',
            username: 'alice_vb',
            optionIds: [0],
            optionVotedAt: { 0: 600 },
          },
          tg_202: {
            playerId: 'tg_202',
            telegramUserId: 202,
            name: 'Bob',
            username: 'bob_vb',
            optionIds: [0],
            optionVotedAt: { 0: 610 },
          },
          tg_303: {
            playerId: 'tg_303',
            telegramUserId: 303,
            name: 'Dana',
            username: 'dana_vb',
            optionIds: [0],
            optionVotedAt: { 0: 620 },
          },
        },
        sessionPlayerOrder: { 0: ['tg_101', 'tg_202', 'tg_303'] },
      };

      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructions: 'Line 1: Zelle 555-0101\nLine 2: Include name',
      };
      const calculation = calculatePollRoster(stoppedPoll);
      const onUpdatePoll = vi.fn(async () => {});
      const onPublish = vi.fn(async () => ({
        ok: true as const,
        poll: stoppedPoll,
        sentLineupCount: 1,
        skippedLineupCount: 0,
        sentSummary: true,
      }));

      render(
        <PublishPreviewSection
          poll={stoppedPoll}
          calculation={calculation}
          settings={settings}
          hasBotToken={true}
          onUpdatePoll={onUpdatePoll}
          onPublish={onPublish}
        />,
      );

      const textarea = screen.getByLabelText('Payment instructions') as HTMLTextAreaElement;
      expect(textarea.tagName).toBe('TEXTAREA');
      expect(textarea.rows).toBe(2);
      expect(textarea.value).toBe('Line 1: Zelle 555-0101\nLine 2: Include name');

      await user.click(textarea);
      await user.type(textarea, '{Enter}Line 3: Thanks!');
      expect(textarea.value).toBe('Line 1: Zelle 555-0101\nLine 2: Include name\nLine 3: Thanks!');
      await user.tab();

      await user.click(screen.getByRole('button', { name: /Publish & Finalize/i }));
      expect(onPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          draftInstructions: 'Line 1: Zelle 555-0101\nLine 2: Include name\nLine 3: Thanks!',
        }),
      );
    });

    it('allows Enter newlines in PaymentTrackerView instructions textarea and commits multi-line text on blur', async () => {
      const user = userEvent.setup();
      const poll = buildTestPoll();
      const { onUpdateHeader } = renderTracker(poll);

      const textarea = screen.getByLabelText('Payment instructions') as HTMLTextAreaElement;
      expect(textarea.tagName).toBe('TEXTAREA');
      expect(textarea.rows).toBe(2);

      await user.click(textarea);
      await user.type(textarea, '{Enter}Line 2: Memo volleyball');
      expect(document.activeElement).toBe(textarea);
      expect(onUpdateHeader).not.toHaveBeenCalled();

      await user.tab();
      await waitFor(() => {
        expect(onUpdateHeader).toHaveBeenCalledWith({
          title: '💰 Summary Payments',
          instructions: 'Zelle: 555-0101\nLine 2: Memo volleyball',
        });
      });
    });
  });

  describe('Retry Sync & syncError retention', () => {
    it('retains syncError when hasBotToken changes false -> true and enables Retry Sync', async () => {
      const user = userEvent.setup();
      const poll = buildTestPoll();
      const projection = projectPollVotes(poll, []);
      const onTogglePaid = vi.fn(async (): Promise<PaymentTrackerResult> => ({
        ok: false,
        status: 'missing_bot_token',
        poll,
        error: 'Telegram Bot Token is missing in Settings.',
        canRetrySync: true,
      }));
      const onRetrySync = vi.fn(async (): Promise<PaymentTrackerResult> => ({
        ok: true,
        status: 'synced',
        poll,
      }));
      const noop = vi.fn(async (): Promise<PaymentTrackerResult> => ({
        ok: true,
        status: 'synced',
        poll,
      }));
      const onCreateManualPlayer = vi.fn(async (input) => ({
        id: 'manual_new',
        name: input.name,
        createdAt: 200,
        updatedAt: 200,
      }));

      const { rerender } = render(
        <PaymentTrackerView
          poll={poll}
          projection={projection}
          directoryPlayers={buildDirectoryPlayers()}
          hasBotToken={false}
          onTogglePaid={onTogglePaid}
          onUpdateHeader={noop}
          onUpdateRow={noop}
          onAddPlayer={noop}
          onRemoveRow={noop}
          onResendSummary={noop}
          onRetrySync={onRetrySync}
          onCreateManualPlayer={onCreateManualPlayer}
        />,
      );

      await user.click(screen.getByTestId('payment-row-toggle-tg_101'));

      const alert = await screen.findByTestId('payment-sync-error');
      expect(alert).toHaveTextContent(/missing in Settings/i);
      const retryButton = screen.getByRole('button', { name: /Retry Sync/i });
      expect(retryButton).toBeDisabled();

      // Simulate organizer adding Bot Token in Settings
      rerender(
        <PaymentTrackerView
          poll={poll}
          projection={projection}
          directoryPlayers={buildDirectoryPlayers()}
          hasBotToken={true}
          onTogglePaid={onTogglePaid}
          onUpdateHeader={noop}
          onUpdateRow={noop}
          onAddPlayer={noop}
          onRemoveRow={noop}
          onResendSummary={noop}
          onRetrySync={onRetrySync}
          onCreateManualPlayer={onCreateManualPlayer}
        />,
      );

      expect(screen.getByTestId('payment-sync-error')).toBeInTheDocument();
      const enabledRetry = screen.getByRole('button', { name: /Retry Sync/i });
      expect(enabledRetry).toBeEnabled();

      await user.click(enabledRetry);
      expect(onRetrySync).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(screen.queryByTestId('payment-sync-error')).not.toBeInTheDocument();
      });
    });

    it('wires onRetrySync in V2App so transient Telegram failures recover via Retry Sync', async () => {
      const user = userEvent.setup();
      const poll = buildTestPoll();
      const adapters = createInMemoryAdapters({
        user: {
          uid: 'uid-org',
          email: ALLOWLISTED_EMAILS[0],
          emailVerified: true,
          displayName: 'Organizer',
        },
        v2Settings: DEFAULT_V2_SETTINGS,
        telegramSettings: {
          tgBotToken: 'bot-token-test',
          tgChatId: '-1001234567890',
        },
        v2Polls: [poll],
        v2Players: buildDirectoryPlayers(),
      });

      const sent = await adapters.telegram.sendMessage({
        botToken: 'bot-token-test',
        chatId: poll.paymentSummary!.chatId,
        text: poll.paymentSummary!.renderedText,
        parseMode: 'HTML',
      });
      if (sent.ok) {
        await adapters.store.saveV2Poll({
          ...poll,
          paymentSummary: {
            ...poll.paymentSummary!,
            messageId: sent.data.messageId,
          },
        });
      }

      adapters.controls.failNextTelegramCall('editMessageText', {
        code: 'network',
        message: 'Connection reset by peer',
      });

      render(<V2App adapters={adapters} />);

      const pollCard = await screen.findByText('Thursday Volleyball?');
      await user.click(pollCard);

      await screen.findByTestId('payment-tracker-view');
      await user.click(screen.getByTestId('payment-row-toggle-tg_101'));

      const alert = await screen.findByTestId('payment-sync-error');
      expect(alert).toHaveTextContent(/Connection reset by peer/i);

      await user.click(screen.getByRole('button', { name: /Retry Sync/i }));
      await waitFor(() => {
        expect(screen.queryByTestId('payment-sync-error')).not.toBeInTheDocument();
      });

      const messages = adapters.controls.getSentMessages();
      expect(messages[0].text).toContain('Alice (@alice_vb): <b>$20.00</b> ✅');
    });
  });

  describe('draft revert and PlayerPicker retention on store_error', () => {
    it('reverts inline row and header drafts back to lastCommitted values when store_error occurs', async () => {
      const user = userEvent.setup();
      const poll = buildTestPoll();
      const onUpdateRow = vi.fn(async (): Promise<PaymentTrackerResult> => ({
        ok: false,
        status: 'store_error',
        poll,
        error: 'Transaction rejected by store.',
      }));
      const onUpdateHeader = vi.fn(async (): Promise<PaymentTrackerResult> => ({
        ok: false,
        status: 'store_error',
        poll,
        error: 'Payment Summary exceeds 4096 characters.',
      }));
      renderTracker(poll, {
        onUpdateRow,
        onUpdateHeader,
      });

      const nameInput = screen.getByTestId('payment-row-name-tg_101') as HTMLInputElement;
      await user.click(nameInput);
      await user.clear(nameInput);
      await user.type(nameInput, 'Rejected Name');
      await user.tab();
      await waitFor(() => expect(onUpdateRow).toHaveBeenCalled());
      expect(nameInput.value).toBe('Alice');

      const handleInput = screen.getByTestId('payment-row-handle-tg_101') as HTMLInputElement;
      await user.click(handleInput);
      await user.clear(handleInput);
      await user.type(handleInput, 'rejected_handle');
      await user.tab();
      await waitFor(() => expect(onUpdateRow).toHaveBeenCalledTimes(2));
      expect(handleInput.value).toBe('alice_vb');

      const tgIdInput = screen.getByTestId('payment-row-tgid-tg_101') as HTMLInputElement;
      await user.click(tgIdInput);
      await user.clear(tgIdInput);
      await user.type(tgIdInput, '77777');
      await user.tab();
      await waitFor(() => expect(onUpdateRow).toHaveBeenCalledTimes(3));
      expect(tgIdInput.value).toBe('101');

      const amountInput = screen.getByTestId('payment-row-amount-tg_101') as HTMLInputElement;
      await user.click(amountInput);
      await user.clear(amountInput);
      await user.type(amountInput, '88');
      await user.tab();
      await waitFor(() => expect(onUpdateRow).toHaveBeenCalledTimes(4));
      expect(amountInput.value).toBe('20.00');

      const titleInput = screen.getByLabelText('Payment Summary title') as HTMLInputElement;
      await user.click(titleInput);
      await user.clear(titleInput);
      await user.type(titleInput, 'Rejected Title');
      await user.tab();
      await waitFor(() => expect(onUpdateHeader).toHaveBeenCalledTimes(1));
      expect(titleInput.value).toBe('💰 Summary Payments');

      const instructionsInput = screen.getByLabelText('Payment instructions') as HTMLTextAreaElement;
      await user.click(instructionsInput);
      await user.clear(instructionsInput);
      await user.type(instructionsInput, 'Rejected Instructions');
      await user.tab();
      await waitFor(() => expect(onUpdateHeader).toHaveBeenCalledTimes(2));
      expect(instructionsInput.value).toBe('Zelle: 555-0101');
    });

    it('keeps PlayerPicker open with inputs and amount intact and displays formError when onAddPlayer returns store_error', async () => {
      const user = userEvent.setup();
      const poll = buildTestPoll();
      renderTracker(poll, {
        onAddPlayer: vi.fn(async (): Promise<PaymentTrackerResult> => ({
          ok: false,
          status: 'store_error',
          poll,
          error: '@alice_vb is already billed under Alice in this Payment Summary.',
        })),
      });

      await user.click(screen.getByRole('button', { name: /Add Player/i }));
      const amountInput = screen.getByLabelText('Initial amount for added Player') as HTMLInputElement;
      await user.clear(amountInput);
      await user.type(amountInput, '25');

      // 1. Directory selection error keeps picker open and preserves amount
      const danaButton = screen.getByRole('button', { name: /Dana/i });
      await user.click(danaButton);

      const picker = screen.getByTestId('player-picker');
      expect(picker).toBeInTheDocument();
      expect(picker).toHaveTextContent(/@alice_vb is already billed/i);
      expect(amountInput.value).toBe('25');

      // 2. Manual player submission error keeps picker open, preserves manual fields and amount
      const manualName = screen.getByLabelText('Manual Player name') as HTMLInputElement;
      const manualHandle = screen.getByLabelText('Manual Player handle') as HTMLInputElement;
      await user.type(manualName, 'Alice Clone');
      await user.type(manualHandle, 'alice_vb');

      const submitButtons = screen.getAllByRole('button', { name: /Add Player/i });
      await user.click(submitButtons[submitButtons.length - 1]);

      await waitFor(() => {
        expect(screen.getByTestId('player-picker')).toHaveTextContent(
          /@alice_vb is already billed/i,
        );
      });
      expect(manualName.value).toBe('Alice Clone');
      expect(manualHandle.value).toBe('alice_vb');
      expect(amountInput.value).toBe('25');
    });
  });

  describe('row removal confirmation', () => {
    it('requires ConfirmModal confirmation before invoking onRemoveRow', async () => {
      const user = userEvent.setup();
      const { onRemoveRow } = renderTracker();

      await user.click(screen.getByTestId('payment-row-remove-tg_101'));
      expect(onRemoveRow).not.toHaveBeenCalled();

      const dialog = screen.getByRole('dialog', { name: /Remove Player/i });
      expect(dialog).toHaveTextContent(/Alice/);

      // Cancel closes modal without removing
      await user.click(screen.getByRole('button', { name: /^Cancel$/i }));
      expect(screen.queryByRole('dialog', { name: /Remove Player/i })).not.toBeInTheDocument();
      expect(onRemoveRow).not.toHaveBeenCalled();

      // Open again and confirm
      await user.click(screen.getByTestId('payment-row-remove-tg_101'));
      await user.click(screen.getByRole('button', { name: /Remove Player/i }));

      await waitFor(() => {
        expect(onRemoveRow).toHaveBeenCalledWith('tg_101');
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Remove Player/i })).not.toBeInTheDocument();
      });
    });
  });
});
