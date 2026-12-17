import fs from 'node:fs';
import path from 'node:path';
import { useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { V2App } from './V2App';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ActivePollsTab } from './components/ActivePollsTab';
import { ConfirmModal } from './components/ConfirmModal';
import { ConfirmPollModal } from './components/ConfirmPollModal';
import { CreatePollTab } from './components/CreatePollTab';
import { ImportLegacyModal } from './components/ImportLegacyModal';
import { ManagePlayersModal } from './components/ManagePlayersModal';
import { PollDetailModal } from './components/PollDetailModal';
import { RosterPreparationView } from './components/RosterPreparationView';
import { SettingsModal } from './components/SettingsModal';
import { ALLOWLISTED_EMAILS } from './constants';
import { projectPollVotes } from './domain/fcfsReplay';
import { useEscapeKey, useModalDialog } from './hooks/useEscapeKey';
import type { LegacyPoll, Player, V2AppSettings, V2Poll } from './types';

function TestModal({
  label,
  enabled = true,
  autoFocusInput = false,
  withInlineEscapeInput = false,
  onClose,
}: {
  label: string;
  enabled?: boolean;
  autoFocusInput?: boolean;
  withInlineEscapeInput?: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [inlineDraft, setInlineDraft] = useState('initial');

  useEscapeKey(onClose, enabled);
  useModalDialog(dialogRef);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
    >
      <button type="button" onClick={onClose}>
        Close {label}
      </button>
      {withInlineEscapeInput && (
        <input
          type="text"
          aria-label={`${label} inline input`}
          value={inlineDraft}
          onChange={(event) => setInlineDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              event.nativeEvent.stopPropagation();
              setInlineDraft('reverted');
            }
          }}
        />
      )}
      {autoFocusInput && (
        <input type="text" autoFocus aria-label={`${label} autofocus input`} />
      )}
      <button type="button">Last {label}</button>
    </div>
  );
}

describe('Issue #24 — Modal Escape Stack & Focus Dialog Infrastructure', () => {
  it('closes only the top-most modal on Escape, and blocks underlying modals when top-most is disabled/busy', async () => {
    const user = userEvent.setup();
    const onCloseParent = vi.fn();
    const onCloseChild = vi.fn();

    const { rerender } = render(
      <>
        <TestModal label="Parent" onClose={onCloseParent} />
        <TestModal label="Child" enabled={true} onClose={onCloseChild} />
      </>,
    );

    await user.keyboard('{Escape}');
    expect(onCloseChild).toHaveBeenCalledTimes(1);
    expect(onCloseParent).not.toHaveBeenCalled();

    // When top-most modal is busy (enabled=false), Escape must be a no-op and NOT fall through.
    rerender(
      <>
        <TestModal label="Parent" onClose={onCloseParent} />
        <TestModal label="Child" enabled={false} onClose={onCloseChild} />
      </>,
    );

    await user.keyboard('{Escape}');
    expect(onCloseChild).toHaveBeenCalledTimes(1);
    expect(onCloseParent).not.toHaveBeenCalled();

    // Once Child unmounts, Escape closes Parent.
    rerender(<TestModal label="Parent" onClose={onCloseParent} />);
    await user.keyboard('{Escape}');
    expect(onCloseParent).toHaveBeenCalledTimes(1);
  });

  it('allows bubble-phase inline inputs calling stopPropagation to cancel Escape without closing the modal', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<TestModal label="Parent" withInlineEscapeInput onClose={onClose} />);

    const input = screen.getByLabelText('Parent inline input');
    await user.click(input);
    await user.keyboard('{Escape}');

    expect(input).toHaveValue('reverted');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('moves focus into dialog preserving autoFocus, traps Tab inside top-most dialog, ref-counts body scroll lock, and restores connected focus on unmount', async () => {
    const user = userEvent.setup();

    function Harness() {
      const [showFirst, setShowFirst] = useState(false);
      const [showSecond, setShowSecond] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setShowFirst(true)}>
            Open First
          </button>
          {showFirst && (
            <>
              <TestModal label="First" onClose={() => setShowFirst(false)} />
              <button type="button" onClick={() => setShowSecond(true)}>
                Open Second
              </button>
            </>
          )}
          {showSecond && (
            <TestModal
              label="Second"
              autoFocusInput
              onClose={() => setShowSecond(false)}
            />
          )}
        </div>
      );
    }

    render(<Harness />);
    expect(document.body.style.overflow).toBe('');

    const trigger = screen.getByRole('button', { name: 'Open First' });
    await user.click(trigger);

    expect(document.body.style.overflow).toBe('hidden');
    const firstDialog = screen.getByRole('dialog', { name: 'First' });
    expect(firstDialog.contains(document.activeElement)).toBe(true);

    // Open stacked Second modal with autoFocus input
    await user.click(screen.getByRole('button', { name: 'Open Second' }));
    const autofocusInput = screen.getByLabelText('Second autofocus input');
    expect(document.activeElement).toBe(autofocusInput);

    // Tab wraps within Second modal
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Last Second' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close Second' }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Last Second' }));

    // Close Second: body overflow stays hidden because First is still open
    fireEvent.click(screen.getByRole('button', { name: 'Close Second' }));
    expect(document.body.style.overflow).toBe('hidden');

    // Close First: body overflow restores and focus returns to connected trigger
    fireEvent.click(screen.getByRole('button', { name: 'Close First' }));
    expect(document.body.style.overflow).toBe('');
    expect(document.activeElement).toBe(trigger);
  });
});

function makeSyntheticSettings(): V2AppSettings {
  return {
    savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
    activeChatId: '-1001234567890',
    defaultHourlyRate: 40,
    courts: ['VB1', 'VB2'],
    paymentSummaryTitle: 'Summary Payments',
    paymentInstructions: 'Zelle: 555-0100',
    organizerHandles: ['org_handle'],
    organizers: [],
    defaultPollQuestion: 'Friday Volleyball?',
  };
}

function makeSyntheticPoll(overrides: Partial<V2Poll> = {}): V2Poll {
  return {
    id: 'poll-1',
    messageId: 101,
    chatId: '-1001234567890',
    question: 'Friday Volleyball?',
    options: [
      { text: 'Fri 6/6 20:00 (2h) · VB1', courtPrice: 80, isFallback: false },
      { text: "Can't make it ❌", isFallback: true },
    ],
    createdAt: 1_700_000_000_000,
    stage: 'stopped',
    archived: false,
    rosterPlayers: {
      p1: {
        playerId: 'p1',
        telegramUserId: 1001,
        name: 'Alice',
        username: 'alice_handle',
        optionIds: [0],
        optionVotedAt: { 0: 1_700_000_000_000 },
      },
      p2: {
        playerId: 'p2',
        telegramUserId: 1002,
        name: 'Bob',
        username: 'bob_handle',
        optionIds: [0],
        optionVotedAt: { 0: 1_700_000_000_001 },
      },
    },
    sessionPlayerOrder: {
      0: ['p1', 'p2'],
    },
    ...overrides,
  };
}

function makeSyntheticPlayers(): Player[] {
  return [
    {
      id: 'p1',
      name: 'Alice',
      username: 'alice_handle',
      telegramUserId: 1001,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
    {
      id: 'p2',
      name: 'Bob',
      username: 'bob_handle',
      telegramUserId: 1002,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
  ];
}

describe('Issue #24 — Real Modal Stacking, Nested Picker Escape, and Backdrop onMouseDown', () => {
  it('closes only ConfirmModal on Escape when stacked over PollDetailModal, and blocks PollDetailModal Escape when ConfirmModal is in-flight', async () => {
    const user = userEvent.setup();
    const poll = makeSyntheticPoll();
    const projection = projectPollVotes(poll, []);
    const onCloseDetail = vi.fn();
    const onCloseConfirm = vi.fn();

    const { rerender } = render(
      <>
        <PollDetailModal
          poll={poll}
          projection={projection}
          hasBotToken={true}
          isRefreshing={false}
          onRefresh={vi.fn()}
          onStopPoll={vi.fn(async () => ({ ok: true as const, poll }))}
          onClose={onCloseDetail}
        />
        <ConfirmModal
          title="Archive Poll?"
          description="Confirm archive?"
          confirmLabel="Archive Poll"
          isConfirming={false}
          onConfirm={vi.fn()}
          onClose={onCloseConfirm}
        />
      </>,
    );

    await user.keyboard('{Escape}');
    expect(onCloseConfirm).toHaveBeenCalledTimes(1);
    expect(onCloseDetail).not.toHaveBeenCalled();

    // When ConfirmModal is in flight (isConfirming=true), Escape must not fall through to PollDetailModal
    rerender(
      <>
        <PollDetailModal
          poll={poll}
          projection={projection}
          hasBotToken={true}
          isRefreshing={false}
          onRefresh={vi.fn()}
          onStopPoll={vi.fn(async () => ({ ok: true as const, poll }))}
          onClose={onCloseDetail}
        />
        <ConfirmModal
          title="Archive Poll?"
          description="Confirm archive?"
          confirmLabel="Archive Poll"
          isConfirming={true}
          onConfirm={vi.fn()}
          onClose={onCloseConfirm}
        />
      </>,
    );

    await user.keyboard('{Escape}');
    expect(onCloseConfirm).toHaveBeenCalledTimes(1);
    expect(onCloseDetail).not.toHaveBeenCalled();
  });

  it('closes nested PlayerPicker on Escape without closing parent PollDetailModal, while embedded PlayerPicker in SettingsModal still allows Escape to close SettingsModal', async () => {
    const user = userEvent.setup();
    const poll = makeSyntheticPoll();
    const projection = projectPollVotes(poll, []);
    const players = makeSyntheticPlayers();
    const onCloseDetail = vi.fn();

    const { unmount } = render(
      <PollDetailModal
        poll={poll}
        projection={projection}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={vi.fn(async () => ({ ok: true as const, poll }))}
        onClose={onCloseDetail}
        renderStoppedContent={(stoppedPoll) => (
          <RosterPreparationView
            poll={stoppedPoll}
            directoryPlayers={players}
            onUpdatePoll={vi.fn(async () => {})}
            onCreateManualPlayer={vi.fn(async () => players[0])}
          />
        )}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Add Player to Fri 6\/6/i }));
    const searchInput = screen.getByLabelText('Search Players');
    expect(searchInput).toBeInTheDocument();

    await user.click(searchInput);
    await user.keyboard('{Escape}');

    expect(screen.queryByTestId('player-picker')).not.toBeInTheDocument();
    expect(onCloseDetail).not.toHaveBeenCalled();

    unmount();

    const onCloseSettings = vi.fn();
    render(
      <SettingsModal
        initialSettings={makeSyntheticSettings()}
        initialBotToken="123456:TEST_TOKEN"
        directoryPlayers={players}
        onCreateManualPlayer={vi.fn(async () => players[0])}
        onSave={vi.fn(async () => {})}
        onClose={onCloseSettings}
      />,
    );

    const settingsSearch = screen.getByLabelText('Search Players');
    await user.click(settingsSearch);
    await user.keyboard('{Escape}');
    expect(onCloseSettings).toHaveBeenCalledTimes(1);
  });

  it('does not dismiss modals on drag-release from inside modal onto backdrop, and dismisses on backdrop mouseDown when not busy', () => {
    const poll = makeSyntheticPoll();
    const projection = projectPollVotes(poll, []);
    const players = makeSyntheticPlayers();
    const legacyPoll: LegacyPoll = {
      id: 'legacy-1',
      messageId: 201,
      question: 'Legacy Game',
      options: [
        { text: 'Fri 6/6 20:00 (2h) · VB1', price2h: 80 },
        { text: "Can't make it ❌" },
      ],
      createdAt: 1_700_000_000_000,
      isStopped: false,
    };

    const modals = [
      {
        name: 'ConfirmModal',
        render: (onClose: () => void) => (
          <ConfirmModal
            title="Confirm Action"
            description="Proceed?"
            confirmLabel="Confirm"
            onConfirm={vi.fn()}
            onClose={onClose}
          />
        ),
        innerText: 'Confirm Action',
      },
      {
        name: 'ConfirmPollModal',
        render: (onClose: () => void) => (
          <ConfirmPollModal
            payload={{
              botToken: '123456:TEST_TOKEN',
              chatId: '-1001234567890',
              question: 'Friday Volleyball?',
              options: [
                { text: 'Fri 6/6 20:00 (2h) · VB1', courtPrice: 80, isFallback: false },
                { text: "Can't make it ❌", isFallback: true },
              ],
              hasFallbackOption: true,
            }}
            targetChatLabel="Main Group"
            isSending={false}
            sendError={null}
            onConfirm={vi.fn(async () => {})}
            onCancel={onClose}
          />
        ),
        innerText: 'Confirm Poll',
      },
      {
        name: 'ImportLegacyModal',
        render: (onClose: () => void) => (
          <ImportLegacyModal
            legacyPolls={[legacyPoll]}
            defaultChatId="-1001234567890"
            savedChats={[{ id: '-1001234567890', label: 'Main Group' }]}
            onImportPoll={vi.fn(async () => {})}
            onClose={onClose}
          />
        ),
        innerText: 'Import from Legacy',
      },
      {
        name: 'ManagePlayersModal',
        render: (onClose: () => void) => (
          <ManagePlayersModal
            players={players}
            onCreatePlayer={vi.fn(async () => ({
              player: players[0],
              isNew: true,
              deleteIds: [],
            }))}
            onApplyMutation={vi.fn(async () => {})}
            onDeletePlayer={vi.fn(async () => {})}
            onClose={onClose}
          />
        ),
        innerText: 'Manage the Central Player Directory, handles, and Telegram User IDs.',
      },
      {
        name: 'PollDetailModal',
        render: (onClose: () => void) => (
          <PollDetailModal
            poll={poll}
            projection={projection}
            hasBotToken={true}
            isRefreshing={false}
            onRefresh={vi.fn()}
            onStopPoll={vi.fn(async () => ({ ok: true as const, poll }))}
            onClose={onClose}
          />
        ),
        innerText: 'Friday Volleyball?',
      },
      {
        name: 'SettingsModal',
        render: (onClose: () => void) => (
          <SettingsModal
            initialSettings={makeSyntheticSettings()}
            initialBotToken="123456:TEST_TOKEN"
            directoryPlayers={players}
            onCreateManualPlayer={vi.fn(async () => players[0])}
            onSave={vi.fn(async () => {})}
            onClose={onClose}
          />
        ),
        innerText: 'Telegram Bot Token',
      },
    ];

    for (const modal of modals) {
      const onClose = vi.fn();
      const { unmount } = render(modal.render(onClose));
      const dialog = screen.getByRole('dialog');
      const innerEl = screen.getByText(modal.innerText);

      // Simulate text selection drag starting inside modal and releasing on backdrop
      fireEvent.mouseDown(innerEl);
      fireEvent.mouseUp(dialog);
      fireEvent.click(dialog);
      expect(onClose, `${modal.name} should NOT close on drag-release`).not.toHaveBeenCalled();

      // Direct mouseDown on backdrop dismisses
      fireEvent.mouseDown(dialog);
      expect(onClose, `${modal.name} should close on backdrop mouseDown`).toHaveBeenCalledTimes(1);

      unmount();
    }
  });

  it('makes the V2App Settings loading dialog dismissible via Close button, Escape, and backdrop mouseDown', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
    });
    // Override subscribeV2Settings so settings never finish loading
    adapters.store.subscribeV2Settings = () => () => {};

    render(<V2App adapters={adapters} />);

    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const loadingDialog = screen.getByRole('dialog', { name: 'Loading settings' });
    expect(loadingDialog).toBeInTheDocument();

    // Backdrop drag-release does not close
    const loadingText = screen.getByText('Loading settings...');
    fireEvent.mouseDown(loadingText);
    fireEvent.mouseUp(loadingDialog);
    fireEvent.click(loadingDialog);
    expect(screen.getByRole('dialog', { name: 'Loading settings' })).toBeInTheDocument();

    // Escape closes
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();
    });

    // Reopen and close via backdrop mouseDown
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.mouseDown(screen.getByRole('dialog', { name: 'Loading settings' }));
    expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();

    // Reopen and close via Close button
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog', { name: 'Loading settings' })).not.toBeInTheDocument();
  });
});

describe('Issue #24 — Poll Card Keyboard Isolation & ARIA Semantics', () => {
  it('decouples poll card trigger button from card action buttons so Space/Enter on Archive/Return/Delete never opens the poll modal', async () => {
    const user = userEvent.setup();
    const activePoll = makeSyntheticPoll({ id: 'poll-active', archived: false, stage: 'live' });
    const archivedPoll = makeSyntheticPoll({ id: 'poll-archived', archived: true, stage: 'stopped' });

    const onSelectPoll = vi.fn();
    const onArchive = vi.fn();
    const onUnarchive = vi.fn();
    const onDelete = vi.fn();

    render(
      <ActivePollsTab
        polls={[activePoll, archivedPoll]}
        projectionsByPollId={{
          [activePoll.id]: projectPollVotes(activePoll, []),
          [archivedPoll.id]: projectPollVotes(archivedPoll, []),
        }}
        isRefreshing={false}
        hasBotToken={true}
        syncError={null}
        onRefresh={vi.fn()}
        onSelectPoll={onSelectPoll}
        renderCardActions={(poll) =>
          poll.archived ? (
            <div>
              <button
                type="button"
                aria-label="Return to Active Polls"
                onClick={() => onUnarchive(poll)}
              >
                Return
              </button>
              <button
                type="button"
                aria-label="Delete Permanently"
                onClick={() => onDelete(poll)}
              >
                Delete
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label="Archive poll"
              onClick={() => onArchive(poll)}
            >
              Archive
            </button>
          )
        }
      />,
    );

    const activeCard = screen.getByTestId('poll-card-poll-active');
    expect(activeCard).not.toHaveAttribute('role', 'button');
    expect(activeCard).not.toHaveAttribute('tabindex');

    const archiveBtn = screen.getByRole('button', { name: 'Archive poll' });
    archiveBtn.focus();
    await user.keyboard('{Enter}');
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onSelectPoll).not.toHaveBeenCalled();

    const returnBtn = screen.getByRole('button', { name: 'Return to Active Polls' });
    returnBtn.focus();
    await user.keyboard(' ');
    expect(onUnarchive).toHaveBeenCalledTimes(1);
    expect(onSelectPoll).not.toHaveBeenCalled();

    const deleteBtn = screen.getByRole('button', { name: 'Delete Permanently' });
    deleteBtn.focus();
    await user.keyboard('{Enter}');
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onSelectPoll).not.toHaveBeenCalled();

    // Action buttons must not be nested inside another <button>
    expect(archiveBtn.closest('button')).toBe(archiveBtn);
    expect(archiveBtn.parentElement?.querySelector('button[aria-label="Archive poll"]')).toBe(archiveBtn);

    // Card trigger button itself opens the poll modal
    const cardTrigger = activeCard.querySelector('button:not([aria-label="Archive poll"])') as HTMLButtonElement;
    expect(cardTrigger).toBeTruthy();
    await user.click(cardTrigger);
    expect(onSelectPoll).toHaveBeenCalledWith(activePoll);
  });

  it('exposes tablist/tab/aria-selected semantics on V2App main navigation tabs', async () => {
    const user = userEvent.setup();
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: makeSyntheticSettings(),
      telegramSettings: { tgBotToken: '123456:TEST_TOKEN' },
    });

    render(<V2App adapters={adapters} />);

    const tablist = await screen.findByRole('tablist');
    expect(tablist).toBeInTheDocument();

    const pollsTab = screen.getByRole('tab', { name: /Active Polls/i });
    const createTab = screen.getByRole('tab', { name: /Create Poll/i });
    expect(pollsTab).toHaveAttribute('aria-selected', 'true');
    expect(createTab).toHaveAttribute('aria-selected', 'false');

    await user.click(createTab);
    expect(pollsTab).toHaveAttribute('aria-selected', 'false');
    expect(createTab).toHaveAttribute('aria-selected', 'true');
  });

  it('associates ManagePlayersModal inline edit labels with their inputs via htmlFor/id', async () => {
    const user = userEvent.setup();
    const players = makeSyntheticPlayers();

    render(
      <ManagePlayersModal
        players={players}
        onCreatePlayer={vi.fn(async () => ({
          player: players[0],
          isNew: true,
          deleteIds: [],
        }))}
        onApplyMutation={vi.fn(async () => {})}
        onDeletePlayer={vi.fn(async () => {})}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit Alice' }));

    const row = screen.getByTestId('directory-player-p1');
    const nameInput = within(row).getByLabelText('Name') as HTMLInputElement;
    const handleInput = within(row).getByLabelText('@handle') as HTMLInputElement;
    const tgIdInput = within(row).getByLabelText(/Telegram User ID/i) as HTMLInputElement;

    expect(nameInput.id).toBeTruthy();
    expect(handleInput.id).toBeTruthy();
    expect(tgIdInput.id).toBeTruthy();
    expect(nameInput.labels?.length).toBe(1);
    expect(handleInput.labels?.length).toBe(1);
    expect(tgIdInput.labels?.length).toBe(1);
    expect(nameInput).toHaveValue('Alice');
  });

  it('provides visible focus-visible ring on Roster player toggle chips and >=28px reorder tap targets', () => {
    const poll = makeSyntheticPoll();
    const players = makeSyntheticPlayers();

    render(
      <RosterPreparationView
        poll={poll}
        directoryPlayers={players}
        onUpdatePoll={vi.fn(async () => {})}
        onCreateManualPlayer={vi.fn(async () => players[0])}
      />,
    );

    const toggleChip = screen.getByRole('button', { name: /Unselect Alice/i });
    expect(toggleChip.className).toContain('focus-visible:ring-2');

    const moveLaterBtn = screen.getByRole('button', { name: /Move Alice later/i });
    expect(moveLaterBtn.className).toContain('min-w-[28px]');
    expect(moveLaterBtn.className).toContain('min-h-[28px]');
  });
});

describe('Issue #24 — Responsive Layout, Bottom Clearance, and CSS Polish', () => {
  it('wraps PollDetailModal header and action controls cleanly for narrow mobile viewports', () => {
    const poll = makeSyntheticPoll({ archived: true });
    const projection = projectPollVotes(poll, []);

    render(
      <PollDetailModal
        poll={poll}
        projection={projection}
        hasBotToken={true}
        isRefreshing={false}
        onRefresh={vi.fn()}
        onStopPoll={vi.fn(async () => ({ ok: true as const, poll }))}
        onClose={vi.fn()}
        headerActions={
          <>
            <button type="button">Return to Active</button>
            <button type="button">Delete Permanently</button>
          </>
        }
      />,
    );

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    const actionsBar = closeBtn.parentElement!;
    const header = actionsBar.parentElement!;

    expect(header.className).toContain('flex-col');
    expect(header.className).toContain('sm:flex-row');
    expect(actionsBar.className).toContain('flex-wrap');
    expect(actionsBar.className).not.toMatch(/(^|\s)shrink-0(\s|$)/);
  });

  it('gives CreatePollTab Court selector adequate column sizing around 768px tablet viewports', () => {
    const adapters = createInMemoryAdapters();
    render(
      <CreatePollTab
        settings={makeSyntheticSettings()}
        botToken="123456:TEST_TOKEN"
        adapters={adapters}
        onOpenSettings={vi.fn()}
        onPollCreated={vi.fn()}
      />,
    );

    const courtSelect = screen.getByLabelText(/Court for Session 1/i);
    const rowGrid = courtSelect.closest('div.grid')!;
    expect(rowGrid.className).not.toContain('md:grid-cols-[140px_120px_90px_1fr_110px_76px]');
    expect(rowGrid.className).toContain('lg:grid-cols-[140px_120px_90px_minmax(140px,1fr)_110px_76px]');
  });

  it('reserves pb-20 bottom clearance in V2App and Legacy App wrappers and replaces invalid py-0.2 utilities', async () => {
    const adapters = createInMemoryAdapters({
      user: {
        uid: 'uid-1',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      },
      v2Settings: makeSyntheticSettings(),
      telegramSettings: { tgBotToken: '123456:TEST_TOKEN' },
      v2Polls: [makeSyntheticPoll({ id: 'poll-arch', archived: true })],
    });

    const { container } = render(<V2App adapters={adapters} />);
    await screen.findByRole('tablist');

    const rootWrapper = container.firstElementChild as HTMLElement;
    expect(rootWrapper.className).toContain('pb-20');

    const srcRoot = path.resolve(__dirname, '..');
    const filesToCheck = [
      'v2/V2App.tsx',
      'App.tsx',
      'components/ActivePollsTab.tsx',
      'components/TelegramMessageEditor.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(srcRoot, rel), 'utf8');
      expect(content, `${rel} should not contain invalid py-0.2`).not.toContain('py-0.2');
    }

    const legacyAppContent = fs.readFileSync(path.join(srcRoot, 'App.tsx'), 'utf8');
    expect(legacyAppContent).toContain('pb-20');

    const indexCss = fs.readFileSync(path.join(srcRoot, 'index.css'), 'utf8');
    expect(indexCss).toContain('@layer base');
    expect(indexCss).toContain('button:not(:disabled)');
    expect(indexCss).toContain('cursor: pointer');
  });
});



