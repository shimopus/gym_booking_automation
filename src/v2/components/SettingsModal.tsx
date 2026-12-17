import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE, normalizeHandle } from '../constants';
import { stripLeadingAt } from '../domain/formatters';
import type { CreateManualPlayerInput } from '../domain/playerDirectory';
import {
  normalizeHandles,
  normalizeOrganizers,
  reorderList,
} from '../domain/settings';
import { isRealTelegramUserId } from '../domain/telegramFormatter';
import { useEscapeKey, useModalDialog } from '../hooks/useEscapeKey';
import type { OrganizerConfig, Player, SavedChat, V2AppSettings } from '../types';
import { ConfirmModal } from './ConfirmModal';
import { PlayerPicker, type PlayerPickerOption } from './PlayerPicker';

export interface SettingsModalProps {
  initialSettings: V2AppSettings;
  initialBotToken: string;
  directoryPlayers: readonly Player[];
  onCreateManualPlayer: (input: CreateManualPlayerInput) => Promise<Player>;
  onSave: (nextSettings: V2AppSettings, nextBotToken: string) => Promise<void>;
  onClose: () => void;
}

function playerToOrganizerConfig(player: PlayerPickerOption): OrganizerConfig {
  const cleanUsername = stripLeadingAt(player.username);
  return {
    playerId: player.id,
    name: player.name.trim(),
    ...(cleanUsername ? { username: cleanUsername } : {}),
    ...(isRealTelegramUserId(player.telegramUserId)
      ? { telegramUserId: player.telegramUserId }
      : {}),
  };
}

export function SettingsModal({
  initialSettings,
  initialBotToken,
  directoryPlayers,
  onCreateManualPlayer,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [botToken, setBotToken] = useState(initialBotToken);
  const [showBotToken, setShowBotToken] = useState(false);

  const [savedChats, setSavedChats] = useState<SavedChat[]>(() =>
    initialSettings.savedChats.map((chat) => ({ ...chat })),
  );
  const [activeChatId, setActiveChatId] = useState(initialSettings.activeChatId);
  const [newChatLabel, setNewChatLabel] = useState('');
  const [newChatId, setNewChatId] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  const [hourlyRateInput, setHourlyRateInput] = useState(
    String(initialSettings.defaultHourlyRate),
  );
  const [courts, setCourts] = useState<string[]>(() => [...initialSettings.courts]);
  const [newCourt, setNewCourt] = useState('');
  const [courtError, setCourtError] = useState<string | null>(null);

  const [paymentSummaryTitle, setPaymentSummaryTitle] = useState(
    initialSettings.paymentSummaryTitle,
  );
  const [paymentInstructions, setPaymentInstructions] = useState(
    initialSettings.paymentInstructions,
  );
  const [paymentInstructionsTemplate, setPaymentInstructionsTemplate] = useState(
    initialSettings.paymentInstructionsTemplate ?? DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE,
  );

  const [organizers, setOrganizers] = useState<OrganizerConfig[]>(() =>
    normalizeOrganizers(initialSettings.organizers ?? []),
  );
  const [defaultCollectorPlayerId, setDefaultCollectorPlayerId] = useState(
    initialSettings.defaultCollectorPlayerId ?? '',
  );
  const [legacyHandles, setLegacyHandles] = useState<string[]>(() => {
    const coveredHandles = new Set(
      normalizeOrganizers(initialSettings.organizers ?? [])
        .map((org) => (org.username ? normalizeHandle(org.username) : ''))
        .filter(Boolean),
    );
    return normalizeHandles(initialSettings.organizerHandles).filter(
      (handle) => !coveredHandles.has(handle),
    );
  });
  const [organizerError, setOrganizerError] = useState<string | null>(null);

  const selectedOrganizerIds = useMemo(() => {
    const excluded = new Set<string>(organizers.map((org) => org.playerId));
    const orgTelegramIds = new Set<number>(
      organizers
        .map((org) => org.telegramUserId)
        .filter((id): id is number => isRealTelegramUserId(id)),
    );
    const orgHandles = new Set<string>(
      organizers
        .map((org) => (org.username ? normalizeHandle(org.username) : ''))
        .filter(Boolean),
    );
    for (const player of directoryPlayers) {
      if (
        isRealTelegramUserId(player.telegramUserId) &&
        orgTelegramIds.has(player.telegramUserId)
      ) {
        excluded.add(player.id);
        continue;
      }
      const normalized = player.username ? normalizeHandle(player.username) : '';
      if (normalized && orgHandles.has(normalized)) {
        excluded.add(player.id);
      }
    }
    return excluded;
  }, [directoryPlayers, organizers]);

  const [defaultPollQuestion, setDefaultPollQuestion] = useState(
    initialSettings.defaultPollQuestion,
  );

  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const initialSnapshotRef = useRef({
    botToken: initialBotToken,
    savedChats: initialSettings.savedChats.map((chat) => ({ ...chat })),
    activeChatId: initialSettings.activeChatId,
    hourlyRateInput: String(initialSettings.defaultHourlyRate),
    courts: [...initialSettings.courts],
    paymentSummaryTitle: initialSettings.paymentSummaryTitle,
    paymentInstructions: initialSettings.paymentInstructions,
    paymentInstructionsTemplate:
      initialSettings.paymentInstructionsTemplate ?? DEFAULT_PAYMENT_INSTRUCTIONS_TEMPLATE,
    organizers: normalizeOrganizers(initialSettings.organizers ?? []),
    defaultCollectorPlayerId: initialSettings.defaultCollectorPlayerId ?? '',
    legacyHandles: (() => {
      const coveredHandles = new Set(
        normalizeOrganizers(initialSettings.organizers ?? [])
          .map((org) => (org.username ? normalizeHandle(org.username) : ''))
          .filter(Boolean),
      );
      return normalizeHandles(initialSettings.organizerHandles).filter(
        (handle) => !coveredHandles.has(handle),
      );
    })(),
    defaultPollQuestion: initialSettings.defaultPollQuestion,
  });

  const isDirty = useMemo(() => {
    const base = initialSnapshotRef.current;
    if (
      botToken !== base.botToken ||
      activeChatId !== base.activeChatId ||
      hourlyRateInput !== base.hourlyRateInput ||
      paymentSummaryTitle !== base.paymentSummaryTitle ||
      paymentInstructions !== base.paymentInstructions ||
      paymentInstructionsTemplate !== base.paymentInstructionsTemplate ||
      defaultCollectorPlayerId !== base.defaultCollectorPlayerId ||
      defaultPollQuestion !== base.defaultPollQuestion ||
      newChatLabel.trim() !== '' ||
      newChatId.trim() !== '' ||
      newCourt.trim() !== ''
    ) {
      return true;
    }
    if (
      savedChats.length !== base.savedChats.length ||
      savedChats.some(
        (chat, idx) =>
          chat.id !== base.savedChats[idx]?.id || chat.label !== base.savedChats[idx]?.label,
      )
    ) {
      return true;
    }
    if (
      courts.length !== base.courts.length ||
      courts.some((court, idx) => court !== base.courts[idx])
    ) {
      return true;
    }
    if (
      legacyHandles.length !== base.legacyHandles.length ||
      legacyHandles.some((handle, idx) => handle !== base.legacyHandles[idx])
    ) {
      return true;
    }
    if (
      organizers.length !== base.organizers.length ||
      organizers.some((org, idx) => {
        const b = base.organizers[idx];
        return (
          !b ||
          org.playerId !== b.playerId ||
          org.name !== b.name ||
          org.username !== b.username ||
          org.telegramUserId !== b.telegramUserId ||
          (org.zelle ?? '') !== (b.zelle ?? '')
        );
      })
    ) {
      return true;
    }
    return false;
  }, [
    activeChatId,
    botToken,
    courts,
    defaultCollectorPlayerId,
    defaultPollQuestion,
    hourlyRateInput,
    legacyHandles,
    newChatId,
    newChatLabel,
    newCourt,
    organizers,
    paymentInstructions,
    paymentInstructionsTemplate,
    paymentSummaryTitle,
    savedChats,
  ]);

  const requestClose = () => {
    if (isSaving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  useEscapeKey(requestClose, !isSaving && !confirmDiscardOpen);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalDialog(dialogRef);

  const handleAddChat = () => {
    setChatError(null);
    const trimmedId = newChatId.trim();
    const trimmedLabel = newChatLabel.trim();

    if (!trimmedId) {
      setChatError('Enter a Telegram chat ID (for example, -1001234567890).');
      return;
    }
    if (savedChats.some((chat) => chat.id === trimmedId)) {
      setChatError(`Chat ID ${trimmedId} is already in Saved Target Group Chats.`);
      return;
    }

    const nextChat: SavedChat = {
      id: trimmedId,
      label: trimmedLabel || trimmedId,
    };

    const nextChats = [...savedChats, nextChat];
    setSavedChats(nextChats);
    if (!activeChatId || !nextChats.some((chat) => chat.id === activeChatId)) {
      setActiveChatId(nextChat.id);
    }
    setNewChatLabel('');
    setNewChatId('');
  };

  const handleRenameChat = (chatId: string, nextLabel: string) => {
    setSavedChats((prev) =>
      prev.map((chat) => (chat.id === chatId ? { ...chat, label: nextLabel } : chat)),
    );
  };

  const handleRemoveChat = (chatId: string) => {
    setChatError(null);
    const remaining = savedChats.filter((chat) => chat.id !== chatId);
    setSavedChats(remaining);
    if (activeChatId === chatId) {
      setActiveChatId(remaining[0]?.id ?? '');
    }
  };

  const handleAddCourt = () => {
    setCourtError(null);
    const trimmed = newCourt.trim();
    if (!trimmed) {
      setCourtError('Enter a court name.');
      return;
    }
    if (courts.some((court) => court.toLowerCase() === trimmed.toLowerCase())) {
      setCourtError(`Court "${trimmed}" is already in the list.`);
      return;
    }
    setCourts((prev) => [...prev, trimmed]);
    setNewCourt('');
  };

  const handleMoveCourt = (index: number, direction: -1 | 1) => {
    setCourts((prev) => reorderList(prev, index, index + direction));
  };

  const handleRemoveCourt = (index: number) => {
    setCourtError(null);
    setCourts((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddOrganizerPlayer = (player: PlayerPickerOption): boolean => {
    setOrganizerError(null);
    const nextOrganizer = playerToOrganizerConfig(player);
    const nextNormalizedHandle = nextOrganizer.username
      ? normalizeHandle(nextOrganizer.username)
      : '';
    const duplicate = organizers.find((org) => {
      if (org.playerId === nextOrganizer.playerId) return true;
      if (
        isRealTelegramUserId(nextOrganizer.telegramUserId) &&
        isRealTelegramUserId(org.telegramUserId) &&
        org.telegramUserId === nextOrganizer.telegramUserId
      ) {
        return true;
      }
      if (
        nextNormalizedHandle &&
        org.username &&
        normalizeHandle(org.username) === nextNormalizedHandle
      ) {
        return true;
      }
      return false;
    });
    if (duplicate) {
      setOrganizerError(`${nextOrganizer.name} is already an Organizer.`);
      return false;
    }
    setOrganizers((prev) => [...prev, nextOrganizer]);
    if (nextNormalizedHandle) {
      setLegacyHandles((prev) => prev.filter((handle) => handle !== nextNormalizedHandle));
    }
    return true;
  };

  const handleCreateAndAddOrganizer = async (input: CreateManualPlayerInput) => {
    setOrganizerError(null);
    const createdPlayer = await onCreateManualPlayer(input);
    const added = handleAddOrganizerPlayer(createdPlayer);
    if (!added) {
      throw new Error(`${createdPlayer.name} is already an Organizer.`);
    }
  };

  const handleRemoveOrganizer = (playerId: string) => {
    setOrganizerError(null);
    setOrganizers((prev) => prev.filter((org) => org.playerId !== playerId));
    if (defaultCollectorPlayerId === playerId) {
      setDefaultCollectorPlayerId('');
    }
  };

  const handleUpdateOrganizerZelle = (playerId: string, nextZelle: string) => {
    setOrganizers((prev) =>
      prev.map((org) =>
        org.playerId === playerId ? { ...org, zelle: nextZelle } : org,
      ),
    );
  };

  const handleRemoveLegacyHandle = (handle: string) => {
    setOrganizerError(null);
    setLegacyHandles((prev) => prev.filter((item) => item !== handle));
  };

  const handleEnterKey =
    (action: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        action();
      }
    };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    setFormError(null);
    setChatError(null);
    setCourtError(null);

    const parsedRate = Number(hourlyRateInput);
    if (hourlyRateInput.trim() === '' || !Number.isFinite(parsedRate) || parsedRate < 0) {
      setFormError('Default Hourly Rate must be a non-negative number.');
      return;
    }

    const cleanedChats = savedChats.map((chat) => ({
      id: chat.id.trim(),
      label: chat.label.trim() || chat.id.trim(),
    }));
    let pendingActiveChatId = activeChatId;

    const trimmedNewChatId = newChatId.trim();
    const trimmedNewChatLabel = newChatLabel.trim();
    if (trimmedNewChatId) {
      if (cleanedChats.some((chat) => chat.id === trimmedNewChatId)) {
        const msg = `Chat ID ${trimmedNewChatId} is already in Saved Target Group Chats.`;
        setChatError(msg);
        setFormError(msg);
        return;
      }
      cleanedChats.push({
        id: trimmedNewChatId,
        label: trimmedNewChatLabel || trimmedNewChatId,
      });
      if (!pendingActiveChatId) {
        pendingActiveChatId = trimmedNewChatId;
      }
    } else if (trimmedNewChatLabel) {
      const msg =
        'Enter a Telegram chat ID for the typed chat label (or clear it) before saving.';
      setChatError(msg);
      setFormError(msg);
      return;
    }

    const cleanedCourts = courts
      .map((court) => court.trim())
      .filter((court) => court.length > 0);
    const trimmedNewCourt = newCourt.trim();
    if (trimmedNewCourt) {
      if (cleanedCourts.some((court) => court.toLowerCase() === trimmedNewCourt.toLowerCase())) {
        const msg = `Court "${trimmedNewCourt}" is already in the list.`;
        setCourtError(msg);
        setFormError(msg);
        return;
      }
      cleanedCourts.push(trimmedNewCourt);
    }

    const resolvedActiveChatId =
      cleanedChats.length === 0
        ? ''
        : cleanedChats.some((chat) => chat.id === pendingActiveChatId)
          ? pendingActiveChatId
          : cleanedChats[0].id;

    const normalizedOrganizers = normalizeOrganizers(organizers);
    const resolvedDefaultCollectorPlayerId =
      defaultCollectorPlayerId &&
      normalizedOrganizers.some((org) => org.playerId === defaultCollectorPlayerId)
        ? defaultCollectorPlayerId
        : undefined;

    const nextSettings: V2AppSettings = {
      savedChats: cleanedChats,
      activeChatId: resolvedActiveChatId,
      defaultHourlyRate: parsedRate,
      courts: cleanedCourts,
      paymentSummaryTitle: paymentSummaryTitle.trim(),
      paymentInstructions: paymentInstructions.trim(),
      paymentInstructionsTemplate: paymentInstructionsTemplate.trim(),
      organizerHandles: normalizeHandles(legacyHandles),
      organizers: normalizedOrganizers,
      ...(resolvedDefaultCollectorPlayerId
        ? { defaultCollectorPlayerId: resolvedDefaultCollectorPlayerId }
        : {}),
      defaultPollQuestion: defaultPollQuestion.trim(),
    };

    setIsSaving(true);
    try {
      await onSave(nextSettings, botToken.trim());
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="v2-settings-title"
        tabIndex={-1}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !isSaving && !confirmDiscardOpen) {
            requestClose();
          }
        }}
        className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      >
        <div className="bg-white rounded-2xl shadow-2xl border border-neutral-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-200 bg-white">
            <div>
              <h2 id="v2-settings-title" className="text-lg font-bold text-neutral-900">
                Settings
              </h2>
              <p className="text-xs text-neutral-500 mt-0.5">
                Manage Telegram connection, target chats, courts, pricing, and payment defaults.
              </p>
            </div>
            <button
              type="button"
              disabled={isSaving}
              onClick={requestClose}
              aria-label="Close settings"
              className="p-2 rounded-xl text-neutral-500 hover:bg-neutral-100 disabled:opacity-50 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form
            noValidate
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                event.target instanceof HTMLInputElement &&
                event.target.type !== 'submit'
              ) {
                event.preventDefault();
              }
            }}
            onSubmit={(event) => void handleSubmit(event)}
            className="flex flex-col flex-1 min-h-0"
          >
          <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-neutral-50/50">
            {/* Telegram Bot Token */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
                <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Telegram Connection
                </h3>
              </div>

              <div>
                <label
                  htmlFor="v2-bot-token"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Telegram Bot Token
                </label>
                <div className="flex gap-2">
                  <input
                    id="v2-bot-token"
                    type={showBotToken ? 'text' : 'password'}
                    value={botToken}
                    onChange={(event) => setBotToken(event.target.value)}
                    placeholder="123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
                    className="flex-1 px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowBotToken((prev) => !prev)}
                    aria-label={showBotToken ? 'Hide bot token' : 'Show bot token'}
                    className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50 transition-colors"
                  >
                    {showBotToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-xs text-neutral-500 mt-1.5">
                  Synced with the shared Telegram bot connection so both Legacy and New stay
                  connected to the same bot.
                </p>
              </div>
            </section>

            {/* Saved Target Group Chats */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-4 bg-emerald-500 rounded-full" />
                <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Saved Target Group Chats
                </h3>
              </div>

              {savedChats.length === 0 ? (
                <p className="text-sm text-neutral-500 bg-neutral-50 border border-dashed border-neutral-200 rounded-xl p-4 text-center">
                  No saved chats yet. Add a Telegram group chat below.
                </p>
              ) : (
                <ul aria-label="Saved target group chats" className="space-y-2.5">
                  {savedChats.map((chat) => {
                    const isActive = chat.id === activeChatId;
                    const displayLabel = chat.label || chat.id;
                    return (
                      <li
                        key={chat.id}
                        className={`flex flex-col sm:flex-row sm:items-center gap-2.5 p-3 rounded-xl border transition-colors ${
                          isActive
                            ? 'bg-emerald-50/40 border-emerald-200'
                            : 'bg-neutral-50/60 border-neutral-200'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 flex-1 min-w-0">
                          <input
                            type="radio"
                            name="v2-active-chat"
                            checked={isActive}
                            onChange={() => setActiveChatId(chat.id)}
                            aria-label={`Select ${displayLabel} as active chat`}
                            className="h-4 w-4 text-indigo-600 border-neutral-300 focus:ring-indigo-500 shrink-0"
                          />
                          <input
                            type="text"
                            value={chat.label}
                            onChange={(event) => handleRenameChat(chat.id, event.target.value)}
                            aria-label={`Chat label for ${chat.id}`}
                            placeholder="Chat name"
                            className="flex-1 min-w-0 px-2.5 py-1.5 text-sm font-medium text-neutral-900 bg-white border border-neutral-200 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                          />
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2 pl-6 sm:pl-0">
                          <span className="text-xs font-mono text-neutral-500 bg-white border border-neutral-200 px-2 py-0.5 rounded-md">
                            {chat.id}
                          </span>
                          {isActive && (
                            <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
                              Active
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveChat(chat.id)}
                            aria-label={`Remove chat ${displayLabel}`}
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="pt-2 border-t border-neutral-100 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                  <input
                    type="text"
                    value={newChatLabel}
                    onChange={(event) => setNewChatLabel(event.target.value)}
                    onKeyDown={handleEnterKey(handleAddChat)}
                    aria-label="New chat label"
                    placeholder="Chat label (e.g. Friday Group)"
                    className="min-w-0 w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  <input
                    type="text"
                    value={newChatId}
                    onChange={(event) => setNewChatId(event.target.value)}
                    onKeyDown={handleEnterKey(handleAddChat)}
                    aria-label="New chat ID"
                    placeholder="Chat ID (e.g. -1001234567890)"
                    className="min-w-0 w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddChat}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-xl hover:bg-indigo-100 transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Add Chat
                  </button>
                </div>
                {chatError && (
                  <p role="alert" className="text-xs text-red-600">
                    {chatError}
                  </p>
                )}
              </div>
            </section>

            {/* Poll & Pricing Defaults */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-5 space-y-5 shadow-xs">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
                <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Poll &amp; Court Defaults
                </h3>
              </div>

              <div>
                <label
                  htmlFor="v2-default-poll-question"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Default Poll Question
                </label>
                <input
                  id="v2-default-poll-question"
                  type="text"
                  value={defaultPollQuestion}
                  onChange={(event) => setDefaultPollQuestion(event.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="v2-default-hourly-rate"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Default Hourly Rate ($)
                </label>
                <input
                  id="v2-default-hourly-rate"
                  type="number"
                  min="0"
                  step="any"
                  value={hourlyRateInput}
                  onChange={(event) => setHourlyRateInput(event.target.value)}
                  className="w-full sm:w-48 px-3 py-2 text-sm font-semibold text-neutral-900 border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
                <p className="text-xs text-neutral-500 mt-1.5">
                  Used to auto-calculate initial Court Price (duration × hourly rate) for new
                  Sessions.
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-neutral-700">Court List</span>
                  <span className="text-xs text-neutral-400">{courts.length} courts</span>
                </div>

                {courts.length === 0 ? (
                  <p className="text-sm text-neutral-500 bg-neutral-50 border border-dashed border-neutral-200 rounded-xl p-3 text-center">
                    No courts configured. Add at least one court below.
                  </p>
                ) : (
                  <ul aria-label="Court list" className="space-y-1.5">
                    {courts.map((court, index) => (
                      <li
                        key={court}
                        data-court={court}
                        className="flex items-center justify-between px-3 py-2 rounded-xl bg-neutral-50/70 border border-neutral-200"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="text-[11px] font-bold text-neutral-400 w-5 text-right">
                            {index + 1}.
                          </span>
                          <span className="text-sm font-semibold text-neutral-800">{court}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => handleMoveCourt(index, -1)}
                            aria-label={`Move ${court} up`}
                            className="p-1.5 rounded-lg text-neutral-500 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-neutral-500 transition-colors"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={index === courts.length - 1}
                            onClick={() => handleMoveCourt(index, 1)}
                            aria-label={`Move ${court} down`}
                            className="p-1.5 rounded-lg text-neutral-500 hover:bg-white hover:text-indigo-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-neutral-500 transition-colors"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveCourt(index)}
                            aria-label={`Remove court ${court}`}
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <input
                    type="text"
                    value={newCourt}
                    onChange={(event) => setNewCourt(event.target.value)}
                    onKeyDown={handleEnterKey(handleAddCourt)}
                    aria-label="New court name"
                    placeholder="Add court (e.g. VB4)"
                    className="flex-1 px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddCourt}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-xl hover:bg-indigo-100 transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Add Court
                  </button>
                </div>
                {courtError && (
                  <p role="alert" className="text-xs text-red-600">
                    {courtError}
                  </p>
                )}
              </div>
            </section>

            {/* Payment Summary Defaults & Organizer Handles */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-4 bg-indigo-500 rounded-full" />
                <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Payment Summary Defaults
                </h3>
              </div>

              <div>
                <label
                  htmlFor="v2-payment-summary-title"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Payment Summary Title
                </label>
                <input
                  id="v2-payment-summary-title"
                  type="text"
                  value={paymentSummaryTitle}
                  onChange={(event) => setPaymentSummaryTitle(event.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="v2-payment-instructions-template"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Payment Instructions Template
                </label>
                <input
                  id="v2-payment-instructions-template"
                  type="text"
                  value={paymentInstructionsTemplate}
                  onChange={(event) => setPaymentInstructionsTemplate(event.target.value)}
                  placeholder="Деньги переводим по Zelle: {zelle}"
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
                <p className="text-xs text-neutral-500 mt-1.5">
                  Auto-fills Payment Summary instructions using the selected Collector&apos;s Zelle
                  in place of <code className="font-mono text-neutral-700">{'{zelle}'}</code>.
                </p>
              </div>

              <div>
                <label
                  htmlFor="v2-payment-instructions"
                  className="block text-sm font-medium text-neutral-700 mb-1.5"
                >
                  Fallback Payment Instructions
                </label>
                <textarea
                  id="v2-payment-instructions"
                  rows={2}
                  value={paymentInstructions}
                  onChange={(event) => setPaymentInstructions(event.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none resize-y"
                />
                <p className="text-xs text-neutral-500 mt-1.5">
                  Used when the selected Collector has no Zelle value configured (or no Organizers
                  have Zelle set).
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <div>
                  <span className="block text-sm font-medium text-neutral-700">
                    Organizers
                  </span>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Selected Players are automatically marked Paid (✅) when generating Payment
                    Summaries. Add a Zelle phone or email and pick a default Collector to automate
                    payment instructions.
                  </p>
                </div>

                {organizers.length === 0 && legacyHandles.length === 0 ? (
                  <p className="text-xs text-neutral-500 bg-neutral-50 border border-dashed border-neutral-200 rounded-xl p-3">
                    No Organizers configured yet. Pick a Player from the Central Player Directory or
                    create one below.
                  </p>
                ) : (
                  <ul aria-label="Organizers" className="space-y-2">
                    {organizers.map((organizer) => {
                      const isDefaultCollector =
                        defaultCollectorPlayerId === organizer.playerId;
                      return (
                        <li
                          key={organizer.playerId}
                          className={`space-y-2 px-3 py-2.5 rounded-xl border transition-colors ${
                            isDefaultCollector
                              ? 'bg-emerald-50/70 border-emerald-300'
                              : 'bg-emerald-50/40 border-emerald-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                              <input
                                type="radio"
                                name="v2-default-collector"
                                checked={isDefaultCollector}
                                onChange={() =>
                                  setDefaultCollectorPlayerId(organizer.playerId)
                                }
                                aria-label={`Select ${organizer.name} as default collector`}
                                className="h-4 w-4 text-indigo-600 border-neutral-300 focus:ring-indigo-500 shrink-0"
                              />
                              <span className="text-sm font-semibold text-neutral-900">
                                {organizer.name}
                              </span>
                              {organizer.username && (
                                <span className="text-xs font-medium text-emerald-700">
                                  @{organizer.username}
                                </span>
                              )}
                              {isRealTelegramUserId(organizer.telegramUserId) && (
                                <span className="text-xs font-mono text-neutral-500">
                                  ID: {organizer.telegramUserId}
                                </span>
                              )}
                              {isDefaultCollector && (
                                <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
                                  Default collector
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveOrganizer(organizer.playerId)}
                              aria-label={`Remove organizer ${organizer.name}`}
                              className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="pl-6">
                            <input
                              type="text"
                              value={organizer.zelle ?? ''}
                              onChange={(event) =>
                                handleUpdateOrganizerZelle(
                                  organizer.playerId,
                                  event.target.value,
                                )
                              }
                              aria-label={`Zelle for ${organizer.name}`}
                              placeholder="Zelle phone or email (optional)"
                              className="w-full px-2.5 py-1.5 text-xs text-neutral-900 bg-white border border-neutral-200 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                            />
                          </div>
                        </li>
                      );
                    })}
                    {legacyHandles.map((handle) => (
                      <li
                        key={`legacy-${handle}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50/50 border border-amber-200"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-sm font-semibold text-neutral-900">
                            @{handle}
                          </span>
                          <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">
                            Legacy handle
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveLegacyHandle(handle)}
                          aria-label={`Remove organizer @${handle}`}
                          className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {organizerError && (
                  <p role="alert" className="text-xs text-red-600">
                    {organizerError}
                  </p>
                )}

                <PlayerPicker
                  directoryPlayers={directoryPlayers}
                  excludePlayerIds={selectedOrganizerIds}
                  onSelectPlayer={(player) => {
                    handleAddOrganizerPlayer(player);
                  }}
                  onCreateManualPlayer={handleCreateAndAddOrganizer}
                  searchPlaceholder="Search Players by name, @handle, or Telegram ID..."
                  submitLabel="Add Organizer"
                />
              </div>
            </section>
          </div>

          <div className="px-6 py-4 border-t border-neutral-200 bg-white space-y-3">
            {formError && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700"
              >
                {formError}
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isSaving}
                onClick={requestClose}
                className="px-4 py-2 text-sm font-medium text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 disabled:opacity-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 disabled:opacity-60 transition-colors shadow-sm"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                Save Settings
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>

      {confirmDiscardOpen && (
        <ConfirmModal
          title="Discard Unsaved Changes?"
          description={
            <p>
              You have unsaved Settings changes. Closing now will discard those edits without
              saving.
            </p>
          }
          confirmLabel="Discard Changes"
          cancelLabel="Keep Editing"
          tone="amber"
          onConfirm={() => {
            setConfirmDiscardOpen(false);
            onClose();
          }}
          onClose={() => setConfirmDiscardOpen(false)}
        />
      )}
    </>
  );
}
