import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAdapters } from './adapters/inMemoryAdapters';
import { ALLOWLISTED_EMAILS, DEFAULT_V2_SETTINGS } from './constants';
import { ImportLegacyModal } from './components/ImportLegacyModal';
import { ManagePlayersModal } from './components/ManagePlayersModal';
import { PublishPreviewSection } from './components/PublishPreviewSection';
import { SettingsModal } from './components/SettingsModal';
import { calculatePollRoster } from './domain/rosterCalculator';
import type { LegacyPoll, Player, V2AppSettings, V2Poll } from './types';
import V2App from './V2App';

function makePlayer(overrides: Partial<Player> = {}): Player {
  return {
    id: overrides.id ?? 'manual_1',
    name: overrides.name ?? 'Alex',
    ...(overrides.telegramUserId !== undefined
      ? { telegramUserId: overrides.telegramUserId }
      : {}),
    ...(overrides.username !== undefined ? { username: overrides.username } : {}),
    ...(overrides.customName !== undefined ? { customName: overrides.customName } : {}),
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000,
  };
}

describe('Issue #27 — Directory, Organizers, Settings, Collector, and Legacy Import', () => {
  describe('ManagePlayersModal merge recomputation & Add-Player merge prompt', () => {
    it('recomputes edit merge plan against latest players snapshot on confirm', async () => {
      const target = makePlayer({
        id: 'manual_1',
        name: 'Alex',
        username: 'alex_old',
        createdAt: 1000,
      });
      const existingManual = makePlayer({
        id: 'manual_2',
        name: 'Alex Duplicate',
        username: 'alex_shared',
        createdAt: 900,
      });

      const onCreatePlayer = vi.fn();
      const onApplyMutation = vi.fn().mockResolvedValue(undefined);
      const onDeletePlayer = vi.fn();
      const onClose = vi.fn();

      const { rerender } = render(
        <ManagePlayersModal
          players={[target, existingManual]}
          onCreatePlayer={onCreatePlayer}
          onApplyMutation={onApplyMutation}
          onDeletePlayer={onDeletePlayer}
          onClose={onClose}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Edit Alex' }));
      fireEvent.change(screen.getByLabelText('Edit Player handle'), {
        target: { value: '@alex_shared' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByRole('dialog', { name: 'Merge Duplicate Players?' })).toBeInTheDocument();

      // Simulate concurrent remote update: existingManual was promoted to tg_505 with earlier createdAt & customName
      const remotelyPromoted = makePlayer({
        id: 'tg_505',
        telegramUserId: 505,
        name: 'Alex Remote',
        username: 'alex_shared',
        customName: true,
        createdAt: 400,
      });

      rerender(
        <ManagePlayersModal
          players={[target, remotelyPromoted]}
          onCreatePlayer={onCreatePlayer}
          onApplyMutation={onApplyMutation}
          onDeletePlayer={onDeletePlayer}
          onClose={onClose}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Merge Players' }));

      await waitFor(() => {
        expect(onApplyMutation).toHaveBeenCalledTimes(1);
      });

      expect(onApplyMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          upsert: expect.objectContaining({
            id: 'tg_505',
            telegramUserId: 505,
            createdAt: 400,
            customName: true,
          }),
          deleteIds: ['manual_1'],
        }),
      );
    });

    it('prompts with ConfirmModal when adding a Player with an existing manual handle and new telegramUserId', async () => {
      const manual = makePlayer({
        id: 'manual_bob',
        name: 'Bob',
        username: 'bob_handle',
        createdAt: 500,
      });
      const onCreatePlayer = vi.fn();
      const onApplyMutation = vi.fn().mockResolvedValue(undefined);

      const { rerender } = render(
        <ManagePlayersModal
          players={[manual]}
          onCreatePlayer={onCreatePlayer}
          onApplyMutation={onApplyMutation}
          onDeletePlayer={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByLabelText('New Player name'), {
        target: { value: 'Bob Updated' },
      });
      fireEvent.change(screen.getByLabelText('New Player handle'), {
        target: { value: '@bob_handle' },
      });
      fireEvent.change(screen.getByLabelText('New Player Telegram User ID'), {
        target: { value: '888' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add Player' }));

      expect(onCreatePlayer).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Merge Duplicate Players?' })).toBeInTheDocument();

      // Concurrent update sets customName on manual_bob before confirm
      rerender(
        <ManagePlayersModal
          players={[{ ...manual, customName: true, createdAt: 300 }]}
          onCreatePlayer={onCreatePlayer}
          onApplyMutation={onApplyMutation}
          onDeletePlayer={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Merge Players' }));

      await waitFor(() => {
        expect(onApplyMutation).toHaveBeenCalledTimes(1);
      });
      expect(onApplyMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          upsert: expect.objectContaining({
            id: 'tg_888',
            telegramUserId: 888,
            name: 'Bob Updated',
            username: 'bob_handle',
            customName: true,
            createdAt: 300,
          }),
          deleteIds: ['manual_bob'],
        }),
      );
      expect(screen.getByLabelText('New Player name')).toHaveValue('');
    });
  });

  describe('SettingsModal ergonomics & duplicate Organizer protection', () => {
    const baseSettings: V2AppSettings = {
      ...DEFAULT_V2_SETTINGS,
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      activeChatId: '-1001234567890',
      courts: ['VB1', 'VB2'],
      organizers: [
        {
          playerId: 'tg_101',
          telegramUserId: 101,
          name: 'Alice',
          username: 'org_handle',
          zelle: '555-0101',
        },
      ],
      defaultCollectorPlayerId: 'tg_101',
    };

    it('prevents adding a duplicate Organizer sharing telegramUserId or normalized @handle', async () => {
      const duplicateByHandle = makePlayer({
        id: 'manual_dup_handle',
        name: 'Alice Alt',
        username: 'ORG_HANDLE',
      });
      const duplicateByTgId = makePlayer({
        id: 'alt_id_101',
        telegramUserId: 101,
        name: 'Alice SameTG',
      });
      const distinctPlayer = makePlayer({
        id: 'tg_202',
        telegramUserId: 202,
        name: 'Bob',
        username: 'bob_handle',
      });

      const onCreateManualPlayer = vi.fn().mockResolvedValue(duplicateByHandle);

      render(
        <SettingsModal
          initialSettings={baseSettings}
          initialBotToken="token-123"
          directoryPlayers={[duplicateByHandle, duplicateByTgId, distinctPlayer]}
          onCreateManualPlayer={onCreateManualPlayer}
          onSave={vi.fn().mockResolvedValue(undefined)}
          onClose={vi.fn()}
        />,
      );

      // Duplicate by @handle or telegramUserId should be excluded from picker
      expect(screen.queryByRole('button', { name: /Alice Alt/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Alice SameTG/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Bob/i })).toBeInTheDocument();

      // Creating a manual player that resolves to a duplicate @handle/telegramUserId is also rejected
      fireEvent.change(screen.getByLabelText('Manual Player name'), {
        target: { value: 'Alice Alt' },
      });
      fireEvent.change(screen.getByLabelText('Manual Player handle'), {
        target: { value: '@ORG_HANDLE' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add Organizer' }));

      await waitFor(() => {
        expect(screen.getAllByText(/already an Organizer/i).length).toBeGreaterThan(0);
      });
    });

    it('closes immediately when clean, and prompts ConfirmModal when dirty', () => {
      const onClose = vi.fn();
      render(
        <SettingsModal
          initialSettings={baseSettings}
          initialBotToken="token-123"
          directoryPlayers={[]}
          onCreateManualPlayer={vi.fn()}
          onSave={vi.fn().mockResolvedValue(undefined)}
          onClose={onClose}
        />,
      );

      // Clean close
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).toHaveBeenCalledTimes(1);

      onClose.mockClear();
      fireEvent.change(screen.getByLabelText('Default Poll Question'), {
        target: { value: 'Updated Question' },
      });

      // Dirty close via Cancel -> opens ConfirmModal
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Discard Unsaved Changes?' })).toBeInTheDocument();

      // Cancel inside ConfirmModal stays in Settings
      fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));
      expect(screen.queryByRole('dialog', { name: 'Discard Unsaved Changes?' })).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      // Escape while dirty opens ConfirmModal, then confirming closes Settings
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByRole('dialog', { name: 'Discard Unsaved Changes?' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('prevents Enter in chat-rename and Zelle inputs from submitting, guards double-submit, captures unadded chat/court, and uses stable court keys', async () => {
      let resolveSave!: () => void;
      const onSave = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
          }),
      );
      const onClose = vi.fn();

      render(
        <SettingsModal
          initialSettings={baseSettings}
          initialBotToken="token-123"
          directoryPlayers={[]}
          onCreateManualPlayer={vi.fn()}
          onSave={onSave}
          onClose={onClose}
        />,
      );

      // Enter in chat-rename or Zelle does NOT submit
      const chatLabelInput = screen.getByLabelText('Chat label for -1001234567890');
      fireEvent.keyDown(chatLabelInput, { key: 'Enter' });
      const zelleInput = screen.getByLabelText('Zelle for Alice');
      fireEvent.keyDown(zelleInput, { key: 'Enter' });
      expect(onSave).not.toHaveBeenCalled();

      // Stable court keys: DOM node for VB1 moves cleanly without remounting
      const vb1ItemBefore = screen.getByText('VB1').closest('li');
      fireEvent.click(screen.getByRole('button', { name: 'Move VB1 down' }));
      const vb1ItemAfter = screen.getByText('VB1').closest('li');
      expect(vb1ItemAfter).toBe(vb1ItemBefore);

      // Type unadded chat and unadded court without clicking Add Chat / Add Court
      fireEvent.change(screen.getByLabelText('New chat label'), {
        target: { value: 'Second Group' },
      });
      fireEvent.change(screen.getByLabelText('New chat ID'), {
        target: { value: '-1002222222222' },
      });
      fireEvent.change(screen.getByLabelText('New court name'), {
        target: { value: 'VB3' },
      });

      const form = screen.getByRole('button', { name: 'Save Settings' }).closest('form')!;
      fireEvent.submit(form);
      // Double-submit while in flight is ignored
      fireEvent.submit(form);

      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          savedChats: [
            { id: '-1001234567890', label: 'Main Group' },
            { id: '-1002222222222', label: 'Second Group' },
          ],
          courts: ['VB2', 'VB1', 'VB3'],
        }),
        'token-123',
      );

      resolveSave();
      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });

    it('warns on submit when a chat label was typed without a chat ID', () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(
        <SettingsModal
          initialSettings={baseSettings}
          initialBotToken="token-123"
          directoryPlayers={[]}
          onCreateManualPlayer={vi.fn()}
          onSave={onSave}
          onClose={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByLabelText('New chat label'), {
        target: { value: 'Forgotten ID Chat' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }));

      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    });
  });

  describe('PublishPreviewSection Collector dropdown', () => {
    it('switches to __custom__ on custom instructions and allows re-selecting the default Collector cleanly', () => {
      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructionsTemplate: 'Zelle: {zelle}',
        paymentInstructions: 'Fallback instructions',
        organizers: [
          {
            playerId: 'tg_101',
            telegramUserId: 101,
            name: 'Alice',
            zelle: '555-0101',
          },
          {
            playerId: 'tg_202',
            telegramUserId: 202,
            name: 'Bob',
            zelle: '555-0102',
          },
        ],
        defaultCollectorPlayerId: 'tg_101',
      };

      const poll: V2Poll = {
        id: 'poll_pub_1',
        messageId: 10,
        chatId: '-1001234567890',
        question: 'Weekly Volleyball',
        options: [{ text: 'Thu 7pm VB1', courtPrice: 120, isFallback: false }],
        createdAt: 1000,
        stage: 'stopped',
        archived: false,
        rosterPlayers: {
          tg_101: {
            playerId: 'tg_101',
            telegramUserId: 101,
            name: 'Alice',
            optionIds: [0],
            optionVotedAt: { 0: 1 },
          },
          tg_202: {
            playerId: 'tg_202',
            telegramUserId: 202,
            name: 'Bob',
            optionIds: [0],
            optionVotedAt: { 0: 2 },
          },
          tg_303: {
            playerId: 'tg_303',
            telegramUserId: 303,
            name: 'Carol',
            optionIds: [0],
            optionVotedAt: { 0: 3 },
          },
        },
      };

      const calculation = calculatePollRoster(poll);
      const onUpdatePoll = vi.fn().mockResolvedValue(undefined);

      render(
        <PublishPreviewSection
          poll={poll}
          calculation={calculation}
          settings={settings}
          hasBotToken={true}
          onUpdatePoll={onUpdatePoll}
          onPublish={vi.fn()}
        />,
      );

      const select = screen.getByLabelText('Collector (Organizer)') as HTMLSelectElement;
      const instructionsInput = screen.getByLabelText('Payment instructions') as HTMLInputElement;

      expect(select.value).toBe('tg_101');
      expect(instructionsInput.value).toBe('Zelle: 555-0101');

      // Typing custom instructions switches the dropdown to __custom__
      fireEvent.change(instructionsInput, {
        target: { value: 'Pay cash at the gym' },
      });
      expect(select.value).toBe('__custom__');

      // Re-selecting the default Collector (Alice) fires onChange and restores her instructions
      fireEvent.change(select, { target: { value: 'tg_101' } });
      expect(select.value).toBe('tg_101');
      expect(instructionsInput.value).toBe('Zelle: 555-0101');
      expect(onUpdatePoll).toHaveBeenCalled();
    });

    it('initializes Collector dropdown to __custom__ when poll already has non-matching draftPaymentInstructions', () => {
      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        paymentInstructionsTemplate: 'Zelle: {zelle}',
        organizers: [
          { playerId: 'tg_101', telegramUserId: 101, name: 'Alice', zelle: '555-0101' },
        ],
        defaultCollectorPlayerId: 'tg_101',
      };
      const poll: V2Poll = {
        id: 'poll_pub_2',
        messageId: 11,
        chatId: '-1001234567890',
        question: 'Custom draft',
        options: [{ text: 'Thu 7pm VB1', courtPrice: 120, isFallback: false }],
        createdAt: 1000,
        stage: 'stopped',
        archived: false,
        draftPaymentInstructions: 'Custom persisted note',
      };

      render(
        <PublishPreviewSection
          poll={poll}
          calculation={calculatePollRoster(poll)}
          settings={settings}
          hasBotToken={true}
          onUpdatePoll={vi.fn().mockResolvedValue(undefined)}
          onPublish={vi.fn()}
        />,
      );

      const select = screen.getByLabelText('Collector (Organizer)') as HTMLSelectElement;
      expect(select.value).toBe('__custom__');
    });
  });

  describe('ImportLegacyModal defaultChatId sync & error clearing', () => {
    const legacyPoll: LegacyPoll = {
      id: 'legacy_1',
      messageId: 50,
      question: 'Legacy Poll',
      options: [{ text: 'Tue 7pm VB1', price2h: 120 }],
      createdAt: 1000,
      isStopped: false,
    };

    it('syncs late-loaded defaultChatId unless user edited it, and clears importError when targetChatId changes', async () => {
      const onImportPoll = vi.fn().mockRejectedValue(new Error('Import failed'));

      const { rerender } = render(
        <ImportLegacyModal
          legacyPolls={[legacyPoll]}
          defaultChatId=""
          savedChats={[{ id: '-1002222222222', label: 'Backup Group' }]}
          onImportPoll={onImportPoll}
          onClose={vi.fn()}
        />,
      );

      const input = screen.getByLabelText('Target Chat ID') as HTMLInputElement;
      expect(input.value).toBe('');

      // Late-loaded Telegram settings arrive before user edits
      rerender(
        <ImportLegacyModal
          legacyPolls={[legacyPoll]}
          defaultChatId="-1001234567890"
          savedChats={[{ id: '-1002222222222', label: 'Backup Group' }]}
          onImportPoll={onImportPoll}
          onClose={vi.fn()}
        />,
      );
      expect(input.value).toBe('-1001234567890');

      // Trigger an import error
      fireEvent.click(screen.getByRole('button', { name: 'Import' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Import failed');
      });

      // Changing targetChatId clears importError and prevents subsequent defaultChatId overwrites
      fireEvent.change(input, { target: { value: '-1001111111111' } });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      rerender(
        <ImportLegacyModal
          legacyPolls={[legacyPoll]}
          defaultChatId="-1002222222222"
          savedChats={[{ id: '-1002222222222', label: 'Backup Group' }]}
          onImportPoll={onImportPoll}
          onClose={vi.fn()}
        />,
      );
      expect(input.value).toBe('-1001111111111');
    });
  });

  describe('V2App integration (#27)', () => {
    const authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };

    it('retries transient Firestore failures during automatic voter reconciliation without dropping updates', async () => {
      vi.useFakeTimers();
      try {
        const livePoll: V2Poll = {
          id: 'poll_retry_1',
          messageId: 100,
          chatId: '-1001234567890',
          question: 'Retry Sync Poll',
          options: [
            { text: 'Thu 7pm VB1', courtPrice: 120, isFallback: false },
            { text: "Can't make it ❌", isFallback: true },
          ],
          createdAt: 1000,
          stage: 'live',
          archived: false,
        };

        const adapters = createInMemoryAdapters({
          user: authUser,
          v2Settings: DEFAULT_V2_SETTINGS,
          telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
          v2Polls: [livePoll],
          v2Players: [],
        });

        let failOnce = true;
        const origSaveV2Player = adapters.store.saveV2Player.bind(adapters.store);
        const savePlayerSpy = vi
          .spyOn(adapters.store, 'saveV2Player')
          .mockImplementation(async (player) => {
            if (failOnce) {
              failOnce = false;
              throw new Error('Transient Firestore error');
            }
            return origSaveV2Player(player);
          });

        adapters.controls.enqueueTelegramUpdate({
          update_id: 50,
          poll_answer: {
            poll_id: 'poll_retry_1',
            user: { id: 901, first_name: 'RetryPlayer', username: 'retry_user' },
            option_ids: [0],
          },
        });

        render(<V2App adapters={adapters} />);

        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(savePlayerSpy).toHaveBeenCalledTimes(1);

        // Advance retry timer so queued update retries and succeeds
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2500);
        });

        expect(savePlayerSpy).toHaveBeenCalledTimes(2);
        expect(savePlayerSpy).toHaveBeenLastCalledWith(
          expect.objectContaining({
            id: 'tg_901',
            name: 'RetryPlayer',
            username: 'retry_user',
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('preserves customName and cleared handles in Live poll projection and Stop Poll snapshot, and reconciles promoted Organizer settings only when changed', async () => {
      const livePoll: V2Poll = {
        id: 'poll_v2_custom',
        messageId: 200,
        chatId: '-1001234567890',
        question: 'Thursday Court',
        options: [
          { text: 'Thu 7pm VB1', courtPrice: 120, isFallback: false },
          { text: "Can't make it ❌", isFallback: true },
        ],
        createdAt: 1000,
        stage: 'live',
        archived: false,
      };

      const settings: V2AppSettings = {
        ...DEFAULT_V2_SETTINGS,
        savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
        activeChatId: '-1001234567890',
        organizers: [
          {
            playerId: 'manual_alice',
            name: 'Alice Custom',
            username: 'alice_vb',
            zelle: '555-0199',
          },
        ],
        defaultCollectorPlayerId: 'manual_alice',
      };

      const adapters = createInMemoryAdapters({
        user: authUser,
        v2Settings: settings,
        telegramSettings: { tgBotToken: 'bot-token', lastUpdateId: 0 },
        v2Polls: [livePoll],
        v2Players: [
          {
            id: 'manual_alice',
            name: 'Alice Custom',
            username: 'alice_vb',
            customName: true,
            createdAt: 500,
            updatedAt: 500,
          },
          {
            id: 'tg_303',
            telegramUserId: 303,
            name: 'Coach Carol',
            customName: true,
            username: undefined,
            createdAt: 600,
            updatedAt: 600,
          },
        ],
        rawUpdates: [
          {
            update_id: 1,
            poll_answer: {
              poll_id: 'poll_v2_custom',
              user: { id: 303, first_name: 'Carol TG', username: 'carol_stale' },
              option_ids: [0],
            },
          },
        ],
      });

      const saveSettingsSpy = vi.spyOn(adapters.store, 'saveV2Settings');

      render(<V2App adapters={adapters} />);

      // Open the live poll modal and confirm customName + cleared handle are displayed
      fireEvent.click(await screen.findByText('Thursday Court'));
      expect((await screen.findAllByText('Coach Carol')).length).toBeGreaterThan(0);
      expect(screen.queryByText('@carol_stale')).not.toBeInTheDocument();

      // Stop Poll snapshot also preserves customName + cleared handle
      fireEvent.click(screen.getByRole('button', { name: 'Stop Poll' }));
      const stopConfirmDialog = await screen.findByRole('dialog', { name: 'Stop Poll?' });
      fireEvent.click(within(stopConfirmDialog).getByRole('button', { name: 'Stop Poll' }));
      await waitFor(async () => {
        const stopped = await adapters.store.getV2Poll('poll_v2_custom');
        expect(stopped?.stage).toBe('stopped');
        expect(stopped?.rosterPlayers?.tg_303.name).toBe('Coach Carol');
        expect(stopped?.rosterPlayers?.tg_303.username).toBeUndefined();
      });

      // Close poll modal, open Players modal, promote manual_alice -> tg_555
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      fireEvent.click(screen.getByRole('button', { name: /Players/i }));

      // Add an unrelated player first -> saveV2Settings should NOT be called
      fireEvent.change(screen.getByLabelText('New Player name'), {
        target: { value: 'Unrelated Dan' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add Player' }));
      await waitFor(() => {
        expect(screen.getByText('Unrelated Dan')).toBeInTheDocument();
      });
      expect(saveSettingsSpy).not.toHaveBeenCalled();

      // Now edit Alice Custom to add Telegram User ID 555 -> reconciles Organizer & defaultCollectorPlayerId
      fireEvent.click(screen.getByRole('button', { name: 'Edit Alice Custom' }));
      fireEvent.change(screen.getByLabelText('Edit Player Telegram User ID'), {
        target: { value: '555' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(saveSettingsSpy).toHaveBeenCalledTimes(1);
      });
      expect(saveSettingsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultCollectorPlayerId: 'tg_555',
          organizers: [
            expect.objectContaining({
              playerId: 'tg_555',
              telegramUserId: 555,
              name: 'Alice Custom',
              username: 'alice_vb',
              zelle: '555-0199',
            }),
          ],
        }),
      );
    });
  });
});
