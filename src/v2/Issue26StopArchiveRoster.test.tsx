import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { PollDetailModal } from './components/PollDetailModal';
import { RosterPreparationView } from './components/RosterPreparationView';
import { ALLOWLISTED_EMAILS } from './constants';
import { projectPollVotes } from './domain/fcfsReplay';
import type { StopAndSnapshotPollResult } from './domain/voteSync';
import type { V2Poll } from './types';
import { V2App } from './V2App';

function makePoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'tg_poll_200',
    messageId: 700,
    chatId: '-1001234567890',
    question: 'Thursday Evening Volleyball?',
    options: [
      { text: 'Thu 7pm-9pm @ Court 1', courtPrice: 60, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'live',
    archived: false,
    ...overrides,
  };
}

describe('PollDetailModal Stop Poll confirmation & error clearing (#26)', () => {
  it('requires confirmation before stopping a Live poll and guards Escape/backdrop while confirming or stopping', async () => {
    const user = userEvent.setup();
    const poll = makePoll();
    let resolveStop: ((result: StopAndSnapshotPollResult) => void) | null = null;
    const onStopPoll = vi.fn(
      () =>
        new Promise<StopAndSnapshotPollResult>((resolve) => {
          resolveStop = resolve;
        }),
    );
    const onClose = vi.fn();

    render(
      <PollDetailModal
        poll={poll}
        projection={projectPollVotes(poll, [])}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={onStopPoll}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Stop Poll' }));
    expect(onStopPoll).not.toHaveBeenCalled();

    const confirmDialog = screen.getByRole('dialog', { name: 'Stop Poll?' });
    expect(confirmDialog).toHaveTextContent(/close|freeze/i);

    // Escape closes ConfirmModal, not PollDetailModal
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Stop Poll?' })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Re-open confirmation and click backdrop of PollDetailModal? First verify confirm dialog blocks backdrop close
    await user.click(screen.getByRole('button', { name: 'Stop Poll' }));
    const pollBackdrop = screen.getByRole('dialog', { name: poll.question });
    fireEvent.click(pollBackdrop);
    expect(onClose).not.toHaveBeenCalled();

    const activeConfirm = screen.getByRole('dialog', { name: 'Stop Poll?' });
    await user.click(within(activeConfirm).getByRole('button', { name: 'Stop Poll' }));
    expect(onStopPoll).toHaveBeenCalledTimes(1);
    expect(onStopPoll).toHaveBeenCalledWith(poll);

    // While stopping is in flight, neither Escape nor backdrop closes PollDetailModal
    await user.keyboard('{Escape}');
    fireEvent.click(pollBackdrop);
    expect(onClose).not.toHaveBeenCalled();

    resolveStop!({ ok: true, poll: { ...poll, stage: 'stopped' } });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Stop Poll?' })).not.toBeInTheDocument();
    });
  });

  it('closes ConfirmModal and shows stopError on failure, then clears stopError when stage transitions or poll changes', async () => {
    const user = userEvent.setup();
    const poll1 = makePoll({ id: 'tg_poll_201', question: 'Poll One' });
    const poll2 = makePoll({ id: 'tg_poll_202', question: 'Poll Two' });
    const onStopPoll = vi.fn<() => Promise<StopAndSnapshotPollResult>>().mockResolvedValue({
      ok: false,
      error: 'Telegram timeout while stopping poll',
    });

    const { rerender } = render(
      <PollDetailModal
        poll={poll1}
        projection={projectPollVotes(poll1, [])}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={onStopPoll}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Stop Poll' }));
    const confirmDialog = screen.getByRole('dialog', { name: 'Stop Poll?' });
    await user.click(within(confirmDialog).getByRole('button', { name: 'Stop Poll' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Stop Poll?' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Telegram timeout while stopping poll');

    // Stage transition out of live clears stopError
    const stoppedPoll1 = { ...poll1, stage: 'stopped' as const };
    rerender(
      <PollDetailModal
        poll={stoppedPoll1}
        projection={projectPollVotes(stoppedPoll1, [])}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={onStopPoll}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText('Telegram timeout while stopping poll')).not.toBeInTheDocument();

    // Trigger stop error again on poll1, then switch to poll2 -> stopError clears
    rerender(
      <PollDetailModal
        poll={poll1}
        projection={projectPollVotes(poll1, [])}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={onStopPoll}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Stop Poll' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Stop Poll?' })).getByRole('button', {
        name: 'Stop Poll',
      }),
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Telegram timeout while stopping poll');
    });

    rerender(
      <PollDetailModal
        poll={poll2}
        projection={projectPollVotes(poll2, [])}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={onStopPoll}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText('Telegram timeout while stopping poll')).not.toBeInTheDocument();
  });
});

describe('V2App & PollDetailModal unarchive loading, disable, and error UI (#26)', () => {
  it('disables Delete Permanently while unarchiving is in flight and surfaces unarchiveError in Archived Polls and PollDetailModal', async () => {
    const user = userEvent.setup();
    const archivedPoll = makePoll({
      id: 'tg_poll_arch_1',
      question: 'Archived Session Poll',
      stage: 'stopped',
      archived: true,
      archivedAt: 1_700_000_050_000,
    });

    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: {
        savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
        activeChatId: '-1001234567890',
        defaultHourlyRate: 25,
        courts: ['Court 1'],
        paymentSummaryTitle: 'Volleyball Payments',
        paymentInstructions: 'Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Thursday Volleyball?',
      },
      telegramSettings: { tgBotToken: 'bot-token-test', lastUpdateId: 0 },
      v2Polls: [archivedPoll],
    });

    let rejectTx: ((err: Error) => void) | null = null;
    vi.spyOn(adapters.store, 'updateV2PollTransaction').mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectTx = reject;
        }),
    );

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByRole('button', { name: /Archived/i }));
    expect(screen.getByText('Archived Session Poll')).toBeInTheDocument();

    // Open modal and trigger Return to Active while in-flight
    await user.click(screen.getByText('Archived Session Poll'));
    const modal = screen.getByRole('dialog', { name: 'Archived Session Poll' });

    const modalReturnBtn = within(modal).getByRole('button', { name: /Return to Active/i });
    const modalDeleteBtn = within(modal).getByRole('button', { name: /Delete Permanently/i });
    await user.click(modalReturnBtn);

    expect(modalReturnBtn).toBeDisabled();
    expect(modalDeleteBtn).toBeDisabled();
    expect(modalReturnBtn.querySelector('.animate-spin')).not.toBeNull();

    // Card Delete Permanently is also disabled while unarchiving is in flight
    const card = screen.getByTestId(`poll-card-${archivedPoll.id}`);
    const cardReturnBtn = within(card).getByRole('button', { name: 'Return to Active Polls' });
    const cardDeleteBtn = within(card).getByRole('button', { name: 'Delete Permanently' });
    expect(cardReturnBtn).toBeDisabled();
    expect(cardDeleteBtn).toBeDisabled();
    expect(cardReturnBtn.querySelector('.animate-spin')).not.toBeNull();

    // Reject unarchive -> error appears inside PollDetailModal AND in Archived Polls
    rejectTx!(new Error('Firestore write failed during unarchive'));

    await waitFor(() => {
      expect(within(modal).getByRole('alert')).toHaveTextContent(
        'Firestore write failed during unarchive',
      );
    });
    expect(modalDeleteBtn).not.toBeDisabled();

    // Close modal -> error banner is also surfaced in Archived Polls
    await user.click(within(modal).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Firestore write failed during unarchive',
    );
  });
});

describe('RosterPreparationView debounced/blur Court Price commits (#26)', () => {
  it('debounces Court Price typing, flushes rounded value on blur, and reverts invalid input', () => {
    vi.useFakeTimers();
    try {
      const stoppedPoll = makePoll({
        stage: 'stopped',
        options: [
          { text: 'Thu 7pm-9pm @ Court 1', courtPrice: 60, isFallback: false },
          { text: "Can't make it ❌", isFallback: true },
        ],
        rosterPlayers: {},
      });
      const committedPrices: Array<number | undefined> = [];
      const onUpdatePoll = vi.fn(async (updater: (current: V2Poll) => V2Poll) => {
        const next = updater(stoppedPoll);
        committedPrices.push(next.options[0].courtPrice);
      });

      render(
        <RosterPreparationView
          poll={stoppedPoll}
          directoryPlayers={[]}
          onUpdatePoll={onUpdatePoll}
          onCreateManualPlayer={vi.fn()}
        />,
      );

      const input = screen.getByLabelText('Court Price for Thu 7pm-9pm @ Court 1') as HTMLInputElement;
      expect(input.value).toBe('60');

      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '7' } });
      fireEvent.change(input, { target: { value: '75.126' } });

      // No commit fired synchronously during typing
      expect(onUpdatePoll).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(onUpdatePoll).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onUpdatePoll).toHaveBeenCalledTimes(1);
      expect(committedPrices).toEqual([75.13]);

      // Blur formats draft cleanly and does not duplicate already-committed value
      fireEvent.blur(input);
      expect(input.value).toBe('75.13');
      expect(onUpdatePoll).toHaveBeenCalledTimes(1);

      // Immediate blur flushes pending debounce and rounds to 2 decimals
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '82.456' } });
      expect(onUpdatePoll).toHaveBeenCalledTimes(1);
      fireEvent.blur(input);
      expect(onUpdatePoll).toHaveBeenCalledTimes(2);
      expect(committedPrices).toEqual([75.13, 82.46]);
      expect(input.value).toBe('82.46');

      // Invalid input reverts to lastCommittedPriceRef on blur without committing
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '-10' } });
      fireEvent.blur(input);
      expect(input.value).toBe('82.46');
      expect(onUpdatePoll).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels pending Court Price debounce timer on Escape (without closing parent) and on unmount', () => {
    vi.useFakeTimers();
    try {
      const stoppedPoll = makePoll({
        stage: 'stopped',
        options: [
          { text: 'Thu 7pm-9pm @ Court 1', courtPrice: 60, isFallback: false },
          { text: "Can't make it ❌", isFallback: true },
        ],
        rosterPlayers: {},
      });
      const onUpdatePoll = vi.fn(async (updater: (current: V2Poll) => V2Poll) => {
        updater(stoppedPoll);
      });
      const onCloseModal = vi.fn();

      const { unmount } = render(
        <PollDetailModal
          poll={stoppedPoll}
          projection={projectPollVotes(stoppedPoll, [])}
          hasBotToken={true}
          isRefreshing={false}
          onRefresh={vi.fn()}
          onStopPoll={vi.fn()}
          onClose={onCloseModal}
          renderStoppedContent={(current) => (
            <RosterPreparationView
              poll={current}
              directoryPlayers={[]}
              onUpdatePoll={onUpdatePoll}
              onCreateManualPlayer={vi.fn()}
            />
          )}
        />,
      );

      const input = screen.getByLabelText('Court Price for Thu 7pm-9pm @ Court 1') as HTMLInputElement;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '99' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(input.value).toBe('60');
      expect(onCloseModal).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onUpdatePoll).not.toHaveBeenCalled();

      // Unmount with pending timer cancels commit
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '120' } });
      unmount();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(onUpdatePoll).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RosterPreparationView & V2App PlayerPicker error propagation (#26)', () => {
  it('propagates onUpdatePoll errors to PlayerPicker and keeps entered manual Player inputs intact', async () => {
    const user = userEvent.setup();
    const stoppedPoll = makePoll({
      stage: 'stopped',
      rosterPlayers: {},
    });
    const onUpdatePoll = vi.fn().mockRejectedValue(new Error('Transaction aborted: poll archived'));
    const onCreateManualPlayer = vi.fn().mockResolvedValue({
      id: 'manual_1',
      name: 'Alex Morgan',
      username: 'alexm',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    });

    render(
      <RosterPreparationView
        poll={stoppedPoll}
        directoryPlayers={[
          {
            id: 'tg_901',
            telegramUserId: 901,
            name: 'Jordan Lee',
            username: 'jordanl',
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
          },
        ]}
        onUpdatePoll={onUpdatePoll}
        onCreateManualPlayer={onCreateManualPlayer}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add Player to Thu 7pm-9pm @ Court 1' }));
    const picker = screen.getByTestId('player-picker');

    // Selecting existing Player surfaces error inside PlayerPicker
    await user.click(within(picker).getByRole('button', { name: /Jordan Lee/i }));
    await waitFor(() => {
      expect(within(picker).getByRole('alert')).toHaveTextContent(
        'Transaction aborted: poll archived',
      );
    });

    // Adding manual Player surfaces error inside PlayerPicker and preserves entered inputs
    const nameInput = within(picker).getByLabelText('Manual Player name') as HTMLInputElement;
    const handleInput = within(picker).getByLabelText('Manual Player handle') as HTMLInputElement;
    const tgIdInput = within(picker).getByLabelText(
      'Manual Player Telegram User ID',
    ) as HTMLInputElement;

    await user.type(nameInput, 'Alex Morgan');
    await user.type(handleInput, 'alexm');
    await user.type(tgIdInput, '5550101');
    await user.click(within(picker).getByRole('button', { name: 'Add Manual Player' }));

    await waitFor(() => {
      expect(within(picker).getByRole('alert')).toHaveTextContent(
        'Transaction aborted: poll archived',
      );
    });
    expect(nameInput.value).toBe('Alex Morgan');
    expect(handleInput.value).toBe('alexm');
    expect(tgIdInput.value).toBe('5550101');
  });

  it('throws from V2App handleUpdateStoppedPoll when updateV2PollTransaction returns null so PlayerPicker preserves inputs', async () => {
    const user = userEvent.setup();
    const stoppedPoll = makePoll({
      id: 'tg_poll_stopped_guard',
      question: 'Concurrent Finalize Poll',
      stage: 'stopped',
      archived: false,
      rosterPlayers: {},
    });

    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-org',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: {
        savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
        activeChatId: '-1001234567890',
        defaultHourlyRate: 25,
        courts: ['Court 1'],
        paymentSummaryTitle: 'Volleyball Payments',
        paymentInstructions: 'Zelle',
        organizerHandles: ['org_handle'],
        defaultPollQuestion: 'Thursday Volleyball?',
      },
      telegramSettings: { tgBotToken: 'bot-token-test', lastUpdateId: 0 },
      v2Polls: [stoppedPoll],
    });

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByText('Concurrent Finalize Poll'));
    const modal = screen.getByRole('dialog', { name: 'Concurrent Finalize Poll' });
    await user.click(
      within(modal).getByRole('button', { name: 'Add Player to Thu 7pm-9pm @ Court 1' }),
    );

    const picker = within(modal).getByTestId('player-picker');
    const nameInput = within(picker).getByLabelText('Manual Player name') as HTMLInputElement;
    const handleInput = within(picker).getByLabelText('Manual Player handle') as HTMLInputElement;
    await user.type(nameInput, 'Sam Taylor');
    await user.type(handleInput, 'samt');

    // Simulate concurrent transaction returning null (e.g. another organizer archived/finalized)
    vi.spyOn(adapters.store, 'updateV2PollTransaction').mockResolvedValueOnce(null);

    await user.click(within(picker).getByRole('button', { name: 'Add Manual Player' }));

    await waitFor(() => {
      expect(within(picker).getByRole('alert')).toHaveTextContent(
        /no longer be edited|archived|finalized/i,
      );
    });
    expect(nameInput.value).toBe('Sam Taylor');
    expect(handleInput.value).toBe('samt');
  });
});
