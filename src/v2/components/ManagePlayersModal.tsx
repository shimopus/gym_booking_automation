import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  planPlayerAdd,
  planPlayerEdit,
  searchPlayers,
  type CreateManualPlayerInput,
  type CreateManualPlayerResult,
  type EditPlayerInput,
  type PlayerDirectoryMutationPlan,
  type PlayerEditCollision,
} from '../domain/playerDirectory';
import {
  isRealTelegramUserId,
  parseTelegramUserIdInput,
} from '../domain/telegramFormatter';
import { useEscapeKey, useModalDialog } from '../hooks/useEscapeKey';
import type { Player } from '../types';
import { ConfirmModal } from './ConfirmModal';

export interface ManagePlayersModalProps {
  players: readonly Player[];
  onCreatePlayer: (input: CreateManualPlayerInput) => Promise<CreateManualPlayerResult>;
  onApplyMutation: (plan: PlayerDirectoryMutationPlan) => Promise<void>;
  onDeletePlayer: (playerId: string) => Promise<void>;
  onClose: () => void;
}

type PendingMergeState =
  | {
      mode: 'edit';
      target: Player;
      input: EditPlayerInput;
      collisions: PlayerEditCollision[];
      mergePlan: PlayerDirectoryMutationPlan;
    }
  | {
      mode: 'add';
      input: CreateManualPlayerInput;
      collisions: PlayerEditCollision[];
      mergePlan: PlayerDirectoryMutationPlan;
    };

function formatCollisionReasons(reasons: PlayerEditCollision['reasons']): string {
  const labels = reasons.map((reason) =>
    reason === 'telegramUserId' ? 'Telegram User ID' : '@handle',
  );
  return labels.join(' and ');
}

export function ManagePlayersModal({
  players,
  onCreatePlayer,
  onApplyMutation,
  onDeletePlayer,
  onClose,
}: ManagePlayersModalProps) {
  const [searchQuery, setSearchQuery] = useState('');

  // Add Player form state
  const [newName, setNewName] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [newTelegramId, setNewTelegramId] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  // Inline Edit state
  const [editingPlayerId, setEditingPlayerId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editHandle, setEditHandle] = useState('');
  const [editTelegramId, setEditTelegramId] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Nested confirmation modals
  const [pendingMerge, setPendingMerge] = useState<PendingMergeState | null>(null);
  const [isConfirmingMerge, setIsConfirmingMerge] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  const [pendingDelete, setPendingDelete] = useState<Player | null>(null);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const isBusy = isAdding || isSavingEdit || isConfirmingMerge || isConfirmingDelete;
  const hasNestedConfirm = pendingMerge !== null || pendingDelete !== null;

  useEscapeKey(onClose, !isBusy && !hasNestedConfirm);
  useModalDialog(dialogRef);

  const filteredPlayers = useMemo(
    () => searchPlayers(players, searchQuery),
    [players, searchQuery],
  );

  const handleAddPlayer = async () => {
    if (isAdding) return;
    const trimmedName = newName.trim();
    if (!trimmedName) {
      setAddError('Enter a Player name.');
      return;
    }

    const parsedId = parseTelegramUserIdInput(newTelegramId);
    if (!parsedId.ok) {
      setAddError(parsedId.error);
      return;
    }

    const trimmedHandle = newHandle.trim();
    const addInput: CreateManualPlayerInput = {
      name: trimmedName,
      ...(trimmedHandle ? { username: trimmedHandle } : {}),
      ...(parsedId.value !== undefined ? { telegramUserId: parsedId.value } : {}),
    };

    setAddError(null);
    let addPlan;
    try {
      addPlan = planPlayerAdd(addInput, players);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Invalid Player details.');
      return;
    }

    if (addPlan.status === 'existing') {
      setAddError(
        `A matching Player already exists in the directory: ${addPlan.player.name}.`,
      );
      return;
    }

    if (addPlan.status === 'collision') {
      setMergeError(null);
      setPendingMerge({
        mode: 'add',
        input: addInput,
        collisions: addPlan.collisions,
        mergePlan: addPlan.mergePlan,
      });
      return;
    }

    setIsAdding(true);
    try {
      const result = await onCreatePlayer(addInput);
      if (!result.isNew) {
        setAddError(
          `A matching Player already exists in the directory: ${result.player.name}.`,
        );
        return;
      }
      setNewName('');
      setNewHandle('');
      setNewTelegramId('');
    } catch (err) {
      setAddError(err instanceof Error ? err.message : 'Failed to add Player.');
    } finally {
      setIsAdding(false);
    }
  };

  const handleAddKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleAddPlayer();
    }
  };

  const startEditing = (player: Player) => {
    setEditingPlayerId(player.id);
    setEditName(player.name);
    setEditHandle(player.username ? `@${player.username}` : '');
    setEditTelegramId(
      isRealTelegramUserId(player.telegramUserId) ? String(player.telegramUserId) : '',
    );
    setEditError(null);
  };

  const cancelEditing = () => {
    setEditingPlayerId(null);
    setEditError(null);
  };

  const handleSaveEdit = async (target: Player) => {
    if (isSavingEdit) return;
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditError('Player name is required.');
      return;
    }

    const targetIsTelegram = isRealTelegramUserId(target.telegramUserId);
    let nextTelegramUserId: number | undefined;
    if (targetIsTelegram) {
      nextTelegramUserId = target.telegramUserId;
    } else {
      const parsedId = parseTelegramUserIdInput(editTelegramId);
      if (!parsedId.ok) {
        setEditError(parsedId.error);
        return;
      }
      nextTelegramUserId = parsedId.value;
    }

    setEditError(null);
    const editInput: EditPlayerInput = {
      name: trimmedName,
      username: editHandle,
      ...(nextTelegramUserId !== undefined ? { telegramUserId: nextTelegramUserId } : {}),
    };
    let editResult;
    try {
      editResult = planPlayerEdit(target, editInput, players);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Invalid Player details.');
      return;
    }

    if (editResult.status === 'unchanged') {
      setEditingPlayerId(null);
      return;
    }

    if (editResult.status === 'collision') {
      setMergeError(null);
      setPendingMerge({
        mode: 'edit',
        target,
        input: editInput,
        collisions: editResult.collisions,
        mergePlan: editResult.mergePlan,
      });
      return;
    }

    setIsSavingEdit(true);
    try {
      await onApplyMutation(editResult.plan);
      setEditingPlayerId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to save Player.');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleEditKeyDown =
    (target: Player) => (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void handleSaveEdit(target);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
        cancelEditing();
      }
    };

  const handleConfirmMerge = async () => {
    if (!pendingMerge || isConfirmingMerge) return;
    setMergeError(null);
    setIsConfirmingMerge(true);
    try {
      if (pendingMerge.mode === 'edit') {
        const latestTarget = players.find((p) => p.id === pendingMerge.target.id);
        if (!latestTarget) {
          throw new Error(
            'This Player was removed or updated while confirming. Cancel and review the directory.',
          );
        }
        const recomputed = planPlayerEdit(latestTarget, pendingMerge.input, players);
        if (recomputed.status === 'unchanged') {
          setPendingMerge(null);
          setEditingPlayerId(null);
          return;
        }
        const latestPlan =
          recomputed.status === 'collision' ? recomputed.mergePlan : recomputed.plan;
        await onApplyMutation(latestPlan);
        setPendingMerge(null);
        setEditingPlayerId(null);
      } else {
        const recomputed = planPlayerAdd(pendingMerge.input, players);
        if (recomputed.status === 'existing') {
          throw new Error(
            `A matching Player already exists in the directory: ${recomputed.player.name}.`,
          );
        }
        const latestPlan =
          recomputed.status === 'collision' ? recomputed.mergePlan : recomputed.plan;
        await onApplyMutation(latestPlan);
        setPendingMerge(null);
        setNewName('');
        setNewHandle('');
        setNewTelegramId('');
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : 'Failed to merge Players.');
    } finally {
      setIsConfirmingMerge(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || isConfirmingDelete) return;
    setDeleteError(null);
    setIsConfirmingDelete(true);
    try {
      await onDeletePlayer(pendingDelete.id);
      if (editingPlayerId === pendingDelete.id) {
        setEditingPlayerId(null);
      }
      setPendingDelete(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete Player.');
    } finally {
      setIsConfirmingDelete(false);
    }
  };

  return (
    <>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="v2-players-title"
        tabIndex={-1}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !isBusy && !hasNestedConfirm) {
            onClose();
          }
        }}
        className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      >
        <div className="bg-white rounded-2xl shadow-2xl border border-neutral-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-200 bg-white">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shrink-0">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h2 id="v2-players-title" className="text-lg font-bold text-neutral-900">
                  Players
                </h2>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Manage the Central Player Directory, handles, and Telegram User IDs.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              aria-label="Close players"
              className="p-2 rounded-xl text-neutral-500 hover:bg-neutral-100 disabled:opacity-50 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-neutral-50/50">
            {/* Add Player Section */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-3 shadow-xs">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-indigo-600" />
                <h3 className="text-xs font-bold text-neutral-900 uppercase tracking-wider">
                  Add Player
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(event) => {
                    setNewName(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  onKeyDown={handleAddKeyDown}
                  aria-label="New Player name"
                  placeholder="Player name"
                  className="min-w-0 w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
                <input
                  type="text"
                  value={newHandle}
                  onChange={(event) => {
                    setNewHandle(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  onKeyDown={handleAddKeyDown}
                  aria-label="New Player handle"
                  placeholder="@handle (optional)"
                  className="min-w-0 w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={newTelegramId}
                  onChange={(event) => {
                    setNewTelegramId(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  onKeyDown={handleAddKeyDown}
                  aria-label="New Player Telegram User ID"
                  placeholder="Telegram ID (optional)"
                  className="min-w-0 w-full px-3 py-2 text-sm border border-neutral-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                {addError ? (
                  <p role="alert" className="text-xs font-medium text-red-600">
                    {addError}
                  </p>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  disabled={isAdding}
                  onClick={() => {
                    void handleAddPlayer();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 disabled:opacity-60 transition-colors shadow-xs shrink-0"
                >
                  {isAdding ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  Add Player
                </button>
              </div>
            </section>

            {/* Directory Search & List */}
            <section className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-3 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    aria-label="Search Players"
                    placeholder="Search Players by name, @handle, or Telegram ID..."
                    className="w-full pl-9 pr-3 py-2 text-sm bg-neutral-50 border border-neutral-200 rounded-xl text-neutral-900 placeholder:text-neutral-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
                  />
                </div>
                <span className="text-xs font-medium text-neutral-500 shrink-0 px-1">
                  {searchQuery.trim()
                    ? `${filteredPlayers.length} of ${players.length} Players`
                    : `${players.length} ${players.length === 1 ? 'Player' : 'Players'}`}
                </span>
              </div>

              {filteredPlayers.length === 0 ? (
                <p className="text-sm text-neutral-500 bg-neutral-50 border border-dashed border-neutral-200 rounded-xl p-6 text-center">
                  {searchQuery.trim()
                    ? 'No Players match your search.'
                    : 'No Players in the Central Player Directory yet. Add one above or sync a Telegram poll.'}
                </p>
              ) : (
                <ul aria-label="Central Player Directory" className="space-y-2">
                  {filteredPlayers.map((player) => {
                    const isTelegram = isRealTelegramUserId(player.telegramUserId);
                    const isEditing = editingPlayerId === player.id;
                    const editNameId = `edit-player-name-${player.id}`;
                    const editHandleId = `edit-player-handle-${player.id}`;
                    const editTgId = `edit-player-tgid-${player.id}`;

                    return (
                      <li
                        key={player.id}
                        data-testid={`directory-player-${player.id}`}
                        className={`rounded-xl border p-3 transition-colors ${
                          isEditing
                            ? 'bg-indigo-50/40 border-indigo-200'
                            : 'bg-neutral-50/60 border-neutral-200 hover:bg-white'
                        }`}
                      >
                        {isEditing ? (
                          <div className="space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label
                                  htmlFor={editNameId}
                                  className="block text-[11px] font-semibold text-neutral-600 mb-1"
                                >
                                  Name
                                </label>
                                <input
                                  id={editNameId}
                                  type="text"
                                  value={editName}
                                  onChange={(event) => {
                                    setEditName(event.target.value);
                                    if (editError) setEditError(null);
                                  }}
                                  onKeyDown={handleEditKeyDown(player)}
                                  aria-label="Edit Player name"
                                  className="w-full px-2.5 py-1.5 text-sm bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={editHandleId}
                                  className="block text-[11px] font-semibold text-neutral-600 mb-1"
                                >
                                  @handle
                                </label>
                                <input
                                  id={editHandleId}
                                  type="text"
                                  value={editHandle}
                                  onChange={(event) => {
                                    setEditHandle(event.target.value);
                                    if (editError) setEditError(null);
                                  }}
                                  onKeyDown={handleEditKeyDown(player)}
                                  aria-label="Edit Player handle"
                                  placeholder="@handle (optional)"
                                  className="w-full px-2.5 py-1.5 text-sm bg-white border border-neutral-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={editTgId}
                                  className="flex items-center justify-between text-[11px] font-semibold text-neutral-600 mb-1"
                                >
                                  <span>Telegram User ID</span>
                                  {isTelegram && (
                                    <span className="text-[10px] font-medium text-neutral-400">
                                      Read-only
                                    </span>
                                  )}
                                </label>
                                <input
                                  id={editTgId}
                                  type="text"
                                  inputMode="numeric"
                                  readOnly={isTelegram}
                                  value={editTelegramId}
                                  onChange={(event) => {
                                    if (isTelegram) return;
                                    setEditTelegramId(event.target.value);
                                    if (editError) setEditError(null);
                                  }}
                                  onKeyDown={handleEditKeyDown(player)}
                                  aria-label="Edit Player Telegram User ID"
                                  placeholder={isTelegram ? undefined : 'Telegram ID (optional)'}
                                  className={`w-full px-2.5 py-1.5 text-sm font-mono rounded-lg border outline-none ${
                                    isTelegram
                                      ? 'bg-neutral-100 border-neutral-200 text-neutral-500 cursor-not-allowed'
                                      : 'bg-white border-neutral-300 text-neutral-900 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
                                  }`}
                                />
                              </div>
                            </div>

                            {editError && (
                              <p role="alert" className="text-xs font-medium text-red-600">
                                {editError}
                              </p>
                            )}

                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={isSavingEdit}
                                onClick={cancelEditing}
                                className="px-3 py-1.5 text-xs font-semibold text-neutral-700 bg-white border border-neutral-200 rounded-lg hover:bg-neutral-50 disabled:opacity-50 transition-colors"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isSavingEdit}
                                onClick={() => {
                                  void handleSaveEdit(player);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60 transition-colors"
                              >
                                {isSavingEdit ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-neutral-900 truncate">
                                  {player.name}
                                </span>
                                {isTelegram ? (
                                  <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full">
                                    Telegram
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full">
                                    Manual
                                  </span>
                                )}
                                {player.customName && (
                                  <span className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-full">
                                    Custom name
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                                {player.username && (
                                  <span className="font-medium text-neutral-700">
                                    @{player.username}
                                  </span>
                                )}
                                {isTelegram && (
                                  <span className="font-mono text-[11px] bg-white border border-neutral-200 px-1.5 py-0.5 rounded-md text-neutral-600">
                                    ID: {player.telegramUserId}
                                  </span>
                                )}
                                {!player.username && !isTelegram && (
                                  <span className="italic text-neutral-400">
                                    No @handle or Telegram ID
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => startEditing(player)}
                                aria-label={`Edit ${player.name}`}
                                title={`Edit ${player.name}`}
                                className="p-1.5 rounded-lg text-neutral-500 hover:text-indigo-600 hover:bg-indigo-50 border border-transparent hover:border-indigo-100 transition-colors disabled:opacity-50"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setDeleteError(null);
                                  setPendingDelete(player);
                                }}
                                aria-label={`Delete ${player.name}`}
                                title={`Delete ${player.name}`}
                                className="p-1.5 rounded-lg text-neutral-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-100 transition-colors disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          <div className="px-6 py-3.5 border-t border-neutral-200 bg-white flex items-center justify-end">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-neutral-700 bg-white border border-neutral-200 rounded-xl hover:bg-neutral-50 disabled:opacity-50 transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      </div>

      {pendingMerge && (
        <ConfirmModal
          title="Merge Duplicate Players?"
          description={
            <>
              <p>
                Saving <strong className="text-neutral-900">{pendingMerge.mergePlan.upsert.name}</strong>{' '}
                matches{' '}
                {pendingMerge.collisions.length === 1
                  ? 'an existing Player'
                  : `${pendingMerge.collisions.length} existing Players`}{' '}
                in the Central Player Directory:
              </p>
              <ul className="space-y-1.5 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 text-xs text-amber-950">
                {pendingMerge.collisions.map(({ player, reasons }) => (
                  <li key={player.id}>
                    <strong>{player.name}</strong>
                    {player.username ? ` (@${player.username})` : ''}
                    {isRealTelegramUserId(player.telegramUserId)
                      ? ` · ID: ${player.telegramUserId}`
                      : ''}{' '}
                    — matched by {formatCollisionReasons(reasons)}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-neutral-500">
                Merging consolidates them into a single canonical record (keeping the Telegram ID
                and earliest creation date) and deletes the redundant entry.
              </p>
            </>
          }
          confirmLabel="Merge Players"
          tone="amber"
          isConfirming={isConfirmingMerge}
          error={mergeError}
          onConfirm={handleConfirmMerge}
          onClose={() => {
            setMergeError(null);
            setPendingMerge(null);
          }}
        />
      )}

      {pendingDelete && (
        <ConfirmModal
          title="Delete Player?"
          description={
            <>
              <p>
                Remove <strong className="text-neutral-900">{pendingDelete.name}</strong>
                {pendingDelete.username ? ` (@${pendingDelete.username})` : ''} from the Central
                Player Directory?
              </p>
              <p className="text-xs text-neutral-500">
                Existing and historical polls will not be modified.
              </p>
            </>
          }
          confirmLabel="Delete Player"
          tone="danger"
          isConfirming={isConfirmingDelete}
          error={deleteError}
          onConfirm={handleConfirmDelete}
          onClose={() => {
            setDeleteError(null);
            setPendingDelete(null);
          }}
        />
      )}
    </>
  );
}
