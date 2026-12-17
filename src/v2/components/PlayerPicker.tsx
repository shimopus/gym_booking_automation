import { useMemo, useState, type KeyboardEvent } from 'react';
import { Plus, Search, UserPlus, Users, X } from 'lucide-react';
import { searchPlayers, type CreateManualPlayerInput } from '../domain/playerDirectory';
import {
  isRealTelegramUserId,
  parseTelegramUserIdInput,
} from '../domain/telegramFormatter';
import { useEscapeKey } from '../hooks/useEscapeKey';
import type { Player } from '../types';

function PickerEscapeGuard({ onClose }: { onClose: () => void }) {
  useEscapeKey(onClose, true);
  return null;
}

export interface PlayerPickerOption {
  id: string;
  telegramUserId?: number;
  name: string;
  username?: string;
}

export interface PlayerPickerProps {
  /** All Players in the Central Player Directory (`v2Players`). */
  directoryPlayers: readonly Player[];
  /** Optional Players who voted for another Session on the current poll (shown first for 1-click add). */
  otherSessionVoters?: readonly PlayerPickerOption[];
  /** Player IDs already present in the target Session or Payment Summary. */
  excludePlayerIds?: ReadonlySet<string>;
  /** Invoked when selecting an existing Player from Other Sessions or Central Player Directory. */
  onSelectPlayer: (player: PlayerPickerOption) => void | Promise<void>;
  /** Invoked when creating a new manual Player inline (saved immediately to `v2Players`). */
  onCreateManualPlayer: (input: CreateManualPlayerInput) => void | Promise<void>;
  searchPlaceholder?: string;
  submitLabel?: string;
  onClose?: () => void;
}

export function PlayerPicker({
  directoryPlayers,
  otherSessionVoters = [],
  excludePlayerIds,
  onSelectPlayer,
  onCreateManualPlayer,
  searchPlaceholder = 'Search Players by name, @handle, or Telegram ID...',
  submitLabel = 'Add Manual Player',
  onClose,
}: PlayerPickerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualHandle, setManualHandle] = useState('');
  const [manualTelegramId, setManualTelegramId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const filteredOtherSessionVoters = useMemo(() => {
    if (otherSessionVoters.length === 0) return [];
    const asPlayers: Player[] = otherSessionVoters.map((voter) => ({
      id: voter.id,
      telegramUserId: voter.telegramUserId,
      name: voter.name,
      username: voter.username,
      createdAt: 0,
      updatedAt: 0,
    }));
    return searchPlayers(asPlayers, searchQuery, { excludePlayerIds });
  }, [otherSessionVoters, searchQuery, excludePlayerIds]);

  const otherVoterIds = useMemo(
    () => new Set(filteredOtherSessionVoters.map((voter) => voter.id)),
    [filteredOtherSessionVoters],
  );

  const filteredDirectoryPlayers = useMemo(() => {
    const combinedExclude = new Set<string>(excludePlayerIds ?? []);
    for (const id of otherVoterIds) {
      combinedExclude.add(id);
    }
    return searchPlayers(directoryPlayers, searchQuery, {
      excludePlayerIds: combinedExclude,
    });
  }, [directoryPlayers, searchQuery, excludePlayerIds, otherVoterIds]);

  const handleSelect = async (player: PlayerPickerOption) => {
    setFormError(null);
    setIsSubmitting(true);
    try {
      await onSelectPlayer(player);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to add Player.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleManualSubmit = async () => {
    if (isSubmitting) return;
    const trimmedName = manualName.trim();
    if (!trimmedName) {
      setFormError('Enter a Player name.');
      return;
    }

    const parsedTelegramId = parseTelegramUserIdInput(manualTelegramId);
    if (!parsedTelegramId.ok) {
      setFormError(parsedTelegramId.error);
      return;
    }

    const trimmedHandle = manualHandle.trim();
    setFormError(null);
    setIsSubmitting(true);
    try {
      await onCreateManualPlayer({
        name: trimmedName,
        ...(trimmedHandle ? { username: trimmedHandle } : {}),
        ...(parsedTelegramId.value !== undefined
          ? { telegramUserId: parsedTelegramId.value }
          : {}),
      });
      setManualName('');
      setManualHandle('');
      setManualTelegramId('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create manual Player.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleManualInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      void handleManualSubmit();
    }
  };

  return (
    <div
      data-testid="player-picker"
      className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-3.5 space-y-3.5"
    >
      {onClose && <PickerEscapeGuard onClose={onClose} />}
      <div className="flex items-center justify-between gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
              }
            }}
            aria-label="Search Players"
            placeholder={searchPlaceholder}
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-neutral-200 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
          />
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Player picker"
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {filteredOtherSessionVoters.length > 0 && (
        <div data-testid="picker-other-sessions" className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-700">
            <Users className="w-3.5 h-3.5" />
            Voted for Another Session
          </div>
          <div className="flex flex-wrap gap-1.5">
            {filteredOtherSessionVoters.map((voter) => (
              <button
                key={voter.id}
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  void handleSelect({
                    id: voter.id,
                    telegramUserId: voter.telegramUserId,
                    name: voter.name,
                    username: voter.username,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg bg-white border border-indigo-200 text-indigo-800 hover:bg-indigo-50 hover:border-indigo-300 transition-colors disabled:opacity-50"
              >
                <Plus className="w-3 h-3 text-indigo-500" />
                <span className="font-medium">{voter.name}</span>
                {voter.username ? (
                  <span className="text-indigo-500/80">@{voter.username}</span>
                ) : isRealTelegramUserId(voter.telegramUserId) ? (
                  <span className="text-indigo-500/80">ID: {voter.telegramUserId}</span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      )}

      <div data-testid="picker-directory" className="space-y-1.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
          Central Player Directory
        </div>
        {filteredDirectoryPlayers.length === 0 ? (
          <p className="text-xs text-neutral-400 italic">
            {searchQuery.trim()
              ? 'No matching Players found — add a new manual Player below.'
              : 'No additional Players in the directory yet.'}
          </p>
        ) : (
          <div className="max-h-36 overflow-y-auto flex flex-wrap gap-1.5">
            {filteredDirectoryPlayers.map((player) => (
              <button
                key={player.id}
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  void handleSelect({
                    id: player.id,
                    telegramUserId: player.telegramUserId,
                    name: player.name,
                    username: player.username,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg bg-white border border-neutral-200 text-neutral-800 hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800 transition-colors disabled:opacity-50"
              >
                <Plus className="w-3 h-3 text-emerald-600" />
                <span className="font-medium">{player.name}</span>
                {player.username ? (
                  <span className="text-neutral-400">@{player.username}</span>
                ) : isRealTelegramUserId(player.telegramUserId) ? (
                  <span className="text-neutral-400">ID: {player.telegramUserId}</span>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="pt-2.5 border-t border-indigo-100 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-neutral-600">
          <UserPlus className="w-3.5 h-3.5 text-indigo-500" />
          New Manual Player
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            type="text"
            value={manualName}
            onChange={(event) => {
              setManualName(event.target.value);
              if (formError) setFormError(null);
            }}
            onKeyDown={handleManualInputKeyDown}
            aria-label="Manual Player name"
            placeholder="Player name"
            className="min-w-0 w-full px-3 py-1.5 text-xs bg-white border border-neutral-200 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
          />
          <input
            type="text"
            value={manualHandle}
            onChange={(event) => {
              setManualHandle(event.target.value);
              if (formError) setFormError(null);
            }}
            onKeyDown={handleManualInputKeyDown}
            aria-label="Manual Player handle"
            placeholder="@handle (optional)"
            className="min-w-0 w-full px-3 py-1.5 text-xs bg-white border border-neutral-200 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
          />
          <input
            type="text"
            inputMode="numeric"
            value={manualTelegramId}
            onChange={(event) => {
              setManualTelegramId(event.target.value);
              if (formError) setFormError(null);
            }}
            onKeyDown={handleManualInputKeyDown}
            aria-label="Manual Player Telegram User ID"
            placeholder="Telegram ID (optional)"
            className="min-w-0 w-full px-3 py-1.5 text-xs bg-white border border-neutral-200 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
          />
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          {formError ? (
            <p role="alert" className="text-xs text-red-600 font-medium">
              {formError}
            </p>
          ) : (
            <span />
          )}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              void handleManualSubmit();
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors disabled:opacity-50 shrink-0 sm:self-end"
          >
            <Plus className="w-3.5 h-3.5" />
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
