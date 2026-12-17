import type { RuntimeAdapters, TelegramErrorCode } from '../adapters/types';
import { mirrorPublishedPollToLegacy } from '../legacyBridge';
import type {
  PaymentSummaryRow,
  PaymentSummaryState,
  SharedTelegramSettings,
  V2Poll,
} from '../types';
import { normalizeHandle, stripLeadingAt } from './formatters';
import {
  formatPaymentSummaryHtml,
  INVALID_TELEGRAM_USER_ID_MESSAGE,
  isRealTelegramUserId,
  TELEGRAM_MESSAGE_MAX_LENGTH,
} from './telegramFormatter';

export type PaymentTrackerSyncStatus =
  | 'synced'
  | 'unchanged'
  | 'message_not_found'
  | 'telegram_error'
  | 'missing_bot_token'
  | 'store_error';

export interface PaymentTrackerResult {
  ok: boolean;
  status: PaymentTrackerSyncStatus;
  poll: V2Poll | null;
  error?: string;
  telegramErrorCode?: TelegramErrorCode;
  canResend?: boolean;
  canRetrySync?: boolean;
}

export interface PaymentTrackerMutationOptions {
  now?: () => number;
}

export interface UpdatePaymentSummaryHeaderInput {
  title?: string;
  instructions?: string;
}

export interface UpdatePaymentSummaryRowPatch {
  name?: string;
  username?: string;
  telegramUserId?: number | null;
  amount?: number;
}

export interface AddPaymentSummaryRowInput {
  playerId?: string;
  telegramUserId?: number;
  name: string;
  username?: string;
  amount?: number;
  paid?: boolean;
}

const MAX_TELEGRAM_RECONCILE_PASSES = 5;

let paymentRowCounter = 0;

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function normalizeAmount(amount: number): number {
  return Number(Math.max(0, amount).toFixed(2));
}

function createUniquePaymentRowId(
  existingRows: readonly PaymentSummaryRow[],
  preferredPlayerId: string | undefined,
  now: number,
): string {
  const usedIds = new Set(existingRows.map((row) => row.id));
  if (preferredPlayerId && !usedIds.has(preferredPlayerId)) {
    return preferredPlayerId;
  }
  paymentRowCounter += 1;
  let candidate = `row_${now}_${paymentRowCounter}`;
  while (usedIds.has(candidate)) {
    paymentRowCounter += 1;
    candidate = `row_${now}_${paymentRowCounter}`;
  }
  return candidate;
}

type PaymentSummaryTransform = (
  current: PaymentSummaryState,
  reject: (reason: string) => null,
) => PaymentSummaryState | null;

/**
 * Sends the committed Payment Summary HTML to Telegram and reconciles against the
 * latest committed `v2Polls` state after each `editMessageText` response so an earlier,
 * slower concurrent edit can never leave Telegram overwritten with stale text.
 */
async function syncPaymentSummaryToTelegram(
  adapters: RuntimeAdapters,
  botToken: string,
  initialPoll: V2Poll,
): Promise<PaymentTrackerResult> {
  let currentPoll = initialPoll;

  for (let attempt = 0; attempt < MAX_TELEGRAM_RECONCILE_PASSES; attempt += 1) {
    const summary = currentPoll.paymentSummary;
    if (!summary) {
      return {
        ok: false,
        status: 'store_error',
        poll: currentPoll,
        error: 'This poll does not have an active Payment Summary.',
      };
    }

    const chatId = summary.chatId.trim() || currentPoll.chatId.trim();
    const sentMessageId = summary.messageId;
    const sentText = summary.renderedText;

    const editResult = await adapters.telegram.editMessageText({
      botToken,
      chatId,
      messageId: sentMessageId,
      text: sentText,
      parseMode: 'HTML',
    });

    const latestPoll = await adapters.store.getV2Poll(currentPoll.id);
    const latestSummary = latestPoll?.paymentSummary;

    if (editResult.ok || editResult.error.code === 'message_not_modified') {
      if (
        latestPoll &&
        latestSummary &&
        !latestPoll.archived &&
        (latestSummary.renderedText !== sentText || latestSummary.messageId !== sentMessageId)
      ) {
        currentPoll = latestPoll;
        continue;
      }

      return {
        ok: true,
        status: 'synced',
        poll: latestPoll ?? currentPoll,
      };
    }

    if (editResult.error.code === 'message_not_found') {
      if (
        latestPoll &&
        latestSummary &&
        !latestPoll.archived &&
        latestSummary.messageId !== sentMessageId
      ) {
        currentPoll = latestPoll;
        continue;
      }

      return {
        ok: false,
        status: 'message_not_found',
        poll: latestPoll ?? currentPoll,
        error:
          'The original Payment Summary message was deleted or could not be found in Telegram.',
        telegramErrorCode: 'message_not_found',
        canResend: true,
      };
    }

    return {
      ok: false,
      status: 'telegram_error',
      poll: latestPoll ?? currentPoll,
      error: `Telegram update failed: ${editResult.error.message}`,
      telegramErrorCode: editResult.error.code,
      canRetrySync: true,
    };
  }

  return {
    ok: false,
    status: 'telegram_error',
    poll: currentPoll,
    error:
      'Payment Summary kept changing during Telegram sync; the latest saved update has not synced to Telegram yet.',
    canRetrySync: true,
  };
}

async function commitAndSyncPaymentSummary(
  adapters: RuntimeAdapters,
  pollId: string,
  transform: PaymentSummaryTransform,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  const now = options?.now ?? (() => Date.now());
  let failureReason: string | null = null;
  let didChange = false;
  let observedPoll: V2Poll | null = null;

  let committed: V2Poll | null = null;
  try {
    committed = await adapters.store.updateV2PollTransaction(pollId, (current) => {
      failureReason = null;
      didChange = false;
      observedPoll = current;

      if (!current) {
        failureReason = 'Poll not found.';
        return null;
      }
      if (current.archived) {
        failureReason =
          'Archived polls are read-only. Return the poll to Active Polls to edit payments.';
        return null;
      }
      if (current.stage !== 'finalized' || !current.paymentSummary) {
        failureReason = 'This poll does not have an active Payment Summary.';
        return null;
      }

      const reject = (reason: string): null => {
        failureReason = reason;
        return null;
      };
      const nextSummary = transform(current.paymentSummary, reject);
      if (!nextSummary) {
        return null;
      }

      const renderedText = formatPaymentSummaryHtml(nextSummary);
      if (!renderedText.trim()) {
        failureReason = 'Payment Summary cannot be empty.';
        return null;
      }
      if (renderedText.length > TELEGRAM_MESSAGE_MAX_LENGTH) {
        failureReason = `Payment Summary exceeds Telegram's ${TELEGRAM_MESSAGE_MAX_LENGTH}-character limit (${renderedText.length} characters).`;
        return null;
      }

      didChange = true;
      return {
        ...current,
        paymentSummary: {
          ...nextSummary,
          renderedText,
          updatedAt: now(),
        },
      };
    });
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: observedPoll,
      error: err instanceof Error ? err.message : 'Failed to save payment update.',
    };
  }

  if (failureReason) {
    return {
      ok: false,
      status: 'store_error',
      poll: observedPoll,
      error: failureReason,
    };
  }

  if (!didChange || !committed?.paymentSummary) {
    return {
      ok: true,
      status: 'unchanged',
      poll: committed ?? observedPoll,
    };
  }

  try {
    await mirrorPublishedPollToLegacy(adapters.store, committed);
  } catch {
    // Isolated: Legacy mirror failure must never block or fail v2 Payment Summary mutations.
  }

  let telegramSettings: SharedTelegramSettings;
  try {
    telegramSettings = await adapters.store.getTelegramSettings();
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: committed,
      error: getErrorMessage(err, 'Failed to load Telegram settings.'),
      canRetrySync: true,
    };
  }
  const botToken = telegramSettings.tgBotToken.trim();
  if (!botToken) {
    return {
      ok: false,
      status: 'missing_bot_token',
      poll: committed,
      error:
        'Telegram Bot Token is missing in Settings. Changes were saved, but Telegram was not updated.',
      canRetrySync: true,
    };
  }

  return syncPaymentSummaryToTelegram(adapters, botToken, committed);
}

/**
 * Toggles a single row's Paid/Unpaid status inside a store transaction and immediately
 * regenerates & syncs the Telegram Payment Summary from the committed state.
 */
export async function togglePaymentRowPaid(
  adapters: RuntimeAdapters,
  pollId: string,
  rowId: string,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  return commitAndSyncPaymentSummary(
    adapters,
    pollId,
    (summary) => {
      const targetIndex = summary.rows.findIndex((row) => row.id === rowId);
      if (targetIndex === -1) {
        return null;
      }
      const nextRows: PaymentSummaryRow[] = summary.rows.map((row) =>
        row.id === rowId ? { ...row, paid: !row.paid } : row,
      );
      return {
        ...summary,
        rows: nextRows,
      };
    },
    options,
  );
}

/**
 * Updates the Payment Summary title and/or payment instructions transactionally.
 * Skips persistence and Telegram API calls when trimmed values are unchanged.
 */
export async function updatePaymentSummaryHeader(
  adapters: RuntimeAdapters,
  pollId: string,
  input: UpdatePaymentSummaryHeaderInput,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  return commitAndSyncPaymentSummary(
    adapters,
    pollId,
    (summary) => {
      const nextTitle =
        input.title !== undefined ? input.title.trim() : summary.title.trim();
      const nextInstructions =
        input.instructions !== undefined
          ? input.instructions.trim()
          : summary.instructions.trim();

      if (
        nextTitle === summary.title.trim() &&
        nextInstructions === summary.instructions.trim()
      ) {
        return null;
      }

      return {
        ...summary,
        title: nextTitle,
        instructions: nextInstructions,
      };
    },
    options,
  );
}

/**
 * Updates a single Payment Summary row's name, Telegram handle, optional Telegram User ID,
 * and/or dollar amount strictly isolated to `poll.paymentSummary` (never mutating `v2Players`
 * or other rows). Renaming preserves existing `username` and `telegramUserId`; skips Telegram
 * when unchanged.
 */
export async function updatePaymentSummaryRow(
  adapters: RuntimeAdapters,
  pollId: string,
  rowId: string,
  patch: UpdatePaymentSummaryRowPatch,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  const hasTelegramUserIdPatch = 'telegramUserId' in patch;
  let patchedTelegramUserId: number | undefined;
  if (
    hasTelegramUserIdPatch &&
    patch.telegramUserId !== undefined &&
    patch.telegramUserId !== null
  ) {
    if (!isRealTelegramUserId(patch.telegramUserId)) {
      return {
        ok: false,
        status: 'store_error',
        poll: null,
        error: INVALID_TELEGRAM_USER_ID_MESSAGE,
      };
    }
    patchedTelegramUserId = patch.telegramUserId;
  }

  return commitAndSyncPaymentSummary(
    adapters,
    pollId,
    (summary) => {
      const target = summary.rows.find((row) => row.id === rowId);
      if (!target) {
        return null;
      }

      let nextName = target.name;
      if (patch.name !== undefined) {
        const trimmedName = patch.name.trim();
        if (trimmedName.length > 0) {
          nextName = trimmedName;
        }
      }

      const nextUsername =
        'username' in patch ? stripLeadingAt(patch.username) : target.username;

      const currentTelegramUserId = isRealTelegramUserId(target.telegramUserId)
        ? target.telegramUserId
        : undefined;
      const nextTelegramUserId = hasTelegramUserIdPatch
        ? patchedTelegramUserId
        : currentTelegramUserId;

      let nextAmount = target.amount;
      if (
        patch.amount !== undefined &&
        Number.isFinite(patch.amount) &&
        patch.amount >= 0
      ) {
        nextAmount = normalizeAmount(patch.amount);
      }

      const currentNormalizedUsername = stripLeadingAt(target.username);
      if (
        nextName === target.name &&
        nextUsername === currentNormalizedUsername &&
        nextTelegramUserId === currentTelegramUserId &&
        nextAmount === target.amount
      ) {
        return null;
      }

      const updatedRow: PaymentSummaryRow = {
        id: target.id,
        ...(target.playerId ? { playerId: target.playerId } : {}),
        ...(nextTelegramUserId !== undefined
          ? { telegramUserId: nextTelegramUserId }
          : {}),
        name: nextName,
        ...(nextUsername ? { username: nextUsername } : {}),
        amount: nextAmount,
        paid: target.paid,
      };

      const nextRows = summary.rows
        .map((row) => (row.id === rowId ? updatedRow : row))
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        ...summary,
        rows: nextRows,
      };
    },
    options,
  );
}

/**
 * Adds a Player row to the Payment Summary transactionally (inserting alphabetically)
 * and syncs to Telegram immediately without altering other rows' dollar amounts.
 */
export async function addPaymentSummaryRow(
  adapters: RuntimeAdapters,
  pollId: string,
  input: AddPaymentSummaryRowInput,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  const cleanedName = input.name.trim();
  if (!cleanedName) {
    return {
      ok: false,
      status: 'store_error',
      poll: null,
      error: 'Player name is required.',
    };
  }

  const now = options?.now ?? (() => Date.now());
  const inputPlayerId = input.playerId?.trim() || undefined;
  const cleanedUsername = stripLeadingAt(input.username);
  const normalizedHandle = cleanedUsername ? normalizeHandle(cleanedUsername) : '';
  const realTelegramUserId = isRealTelegramUserId(input.telegramUserId)
    ? input.telegramUserId
    : undefined;
  const amount =
    input.amount !== undefined && Number.isFinite(input.amount) && input.amount >= 0
      ? normalizeAmount(input.amount)
      : 0;

  return commitAndSyncPaymentSummary(
    adapters,
    pollId,
    (summary, reject) => {
      for (const existing of summary.rows) {
        if (
          inputPlayerId &&
          (existing.playerId === inputPlayerId || existing.id === inputPlayerId)
        ) {
          return reject(`${existing.name} is already in this Payment Summary.`);
        }
        if (
          realTelegramUserId !== undefined &&
          isRealTelegramUserId(existing.telegramUserId) &&
          existing.telegramUserId === realTelegramUserId
        ) {
          return reject(
            `Telegram User ID ${realTelegramUserId} is already billed under ${existing.name} in this Payment Summary.`,
          );
        }
        if (
          normalizedHandle &&
          existing.username &&
          normalizeHandle(existing.username) === normalizedHandle
        ) {
          const displayHandle = stripLeadingAt(existing.username) ?? normalizedHandle;
          return reject(
            `@${displayHandle} is already billed under ${existing.name} in this Payment Summary.`,
          );
        }
      }

      const rowId = createUniquePaymentRowId(summary.rows, inputPlayerId, now());
      const newRow: PaymentSummaryRow = {
        id: rowId,
        ...(inputPlayerId ? { playerId: inputPlayerId } : {}),
        ...(realTelegramUserId !== undefined
          ? { telegramUserId: realTelegramUserId }
          : {}),
        name: cleanedName,
        ...(cleanedUsername ? { username: cleanedUsername } : {}),
        amount,
        paid: input.paid ?? false,
      };

      const nextRows = [...summary.rows, newRow].sort((a, b) =>
        a.name.localeCompare(b.name),
      );

      return {
        ...summary,
        rows: nextRows,
      };
    },
    options,
  );
}

/**
 * Removes a row from the Payment Summary transactionally and syncs to Telegram immediately
 * without altering remaining rows' dollar amounts.
 */
export async function removePaymentSummaryRow(
  adapters: RuntimeAdapters,
  pollId: string,
  rowId: string,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  return commitAndSyncPaymentSummary(
    adapters,
    pollId,
    (summary) => {
      const nextRows = summary.rows.filter((row) => row.id !== rowId);
      if (nextRows.length === summary.rows.length) {
        return null;
      }
      return {
        ...summary,
        rows: nextRows,
      };
    },
    options,
  );
}

/**
 * Recovery action when Telegram reports the original Payment Summary message was deleted:
 * posts a fresh Payment Summary message using the latest committed state, commits the new
 * `messageId` transactionally onto `v2Polls.paymentSummary`, and reconciles any concurrent
 * changes that landed while `sendMessage` was in flight.
 */
export async function resendPaymentSummary(
  adapters: RuntimeAdapters,
  pollId: string,
  options?: PaymentTrackerMutationOptions,
): Promise<PaymentTrackerResult> {
  const now = options?.now ?? (() => Date.now());

  let loadedPoll: V2Poll | null = null;
  try {
    loadedPoll = await adapters.store.getV2Poll(pollId);
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: null,
      error: err instanceof Error ? err.message : 'Failed to load Payment Summary.',
    };
  }
  if (!loadedPoll) {
    return {
      ok: false,
      status: 'store_error',
      poll: null,
      error: 'Poll not found.',
    };
  }
  if (loadedPoll.archived) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error:
        'Archived polls are read-only. Return the poll to Active Polls to re-send the Payment Summary.',
    };
  }
  if (loadedPoll.stage !== 'finalized' || !loadedPoll.paymentSummary) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error: 'This poll does not have an active Payment Summary.',
    };
  }

  let telegramSettings: SharedTelegramSettings;
  try {
    telegramSettings = await adapters.store.getTelegramSettings();
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error: getErrorMessage(err, 'Failed to load Telegram settings.'),
      canResend: true,
    };
  }
  const botToken = telegramSettings.tgBotToken.trim();
  if (!botToken) {
    return {
      ok: false,
      status: 'missing_bot_token',
      poll: loadedPoll,
      error: 'Telegram Bot Token is required in Settings to re-send the Payment Summary.',
      canResend: true,
    };
  }

  const chatId = loadedPoll.paymentSummary.chatId.trim() || loadedPoll.chatId.trim();
  const textToSend = formatPaymentSummaryHtml(loadedPoll.paymentSummary);

  const sendResult = await adapters.telegram.sendMessage({
    botToken,
    chatId,
    text: textToSend,
    parseMode: 'HTML',
  });

  if (!sendResult.ok) {
    return {
      ok: false,
      status: 'telegram_error',
      poll: loadedPoll,
      error: `Failed to re-send Payment Summary: ${sendResult.error.message}`,
      telegramErrorCode: sendResult.error.code,
      canResend: true,
    };
  }

  const timestamp = now();
  let committed: V2Poll | null = null;
  try {
    committed = await adapters.store.updateV2PollTransaction(pollId, (current) => {
      if (
        !current ||
        current.archived ||
        current.stage !== 'finalized' ||
        !current.paymentSummary
      ) {
        return null;
      }
      const renderedText = formatPaymentSummaryHtml(current.paymentSummary);
      return {
        ...current,
        paymentSummary: {
          ...current.paymentSummary,
          messageId: sendResult.data.messageId,
          chatId: sendResult.data.chatId,
          renderedText,
          sentAt: timestamp,
          updatedAt: timestamp,
        },
      };
    });
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error:
        err instanceof Error ? err.message : 'Failed to save new Payment Summary message ID.',
    };
  }

  if (!committed?.paymentSummary) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error: 'Failed to update Payment Summary after re-sending.',
    };
  }

  try {
    await mirrorPublishedPollToLegacy(adapters.store, committed);
  } catch {
    // Isolated: Legacy mirror failure must never block or fail v2 Payment Summary re-sends.
  }

  // If another organizer committed an edit while `sendMessage` was in flight, sync the fresh message.
  if (committed.paymentSummary.renderedText !== textToSend) {
    return syncPaymentSummaryToTelegram(adapters, botToken, committed);
  }

  return {
    ok: true,
    status: 'synced',
    poll: committed,
  };
}

/**
 * Reloads the latest committed `v2Polls` Payment Summary and pushes it to Telegram
 * without mutating store state. Used to recover from missing bot tokens or transient
 * Telegram API failures after a Firestore commit has already succeeded.
 */
export async function retryPaymentSummarySync(
  adapters: RuntimeAdapters,
  pollId: string,
): Promise<PaymentTrackerResult> {
  let loadedPoll: V2Poll | null = null;
  try {
    loadedPoll = await adapters.store.getV2Poll(pollId);
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: null,
      error: err instanceof Error ? err.message : 'Failed to load Payment Summary.',
    };
  }

  if (!loadedPoll) {
    return {
      ok: false,
      status: 'store_error',
      poll: null,
      error: 'Poll not found.',
    };
  }
  if (loadedPoll.archived) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error:
        'Archived polls are read-only. Return the poll to Active Polls to sync payments.',
    };
  }
  if (loadedPoll.stage !== 'finalized' || !loadedPoll.paymentSummary) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error: 'This poll does not have an active Payment Summary.',
    };
  }

  let telegramSettings: SharedTelegramSettings;
  try {
    telegramSettings = await adapters.store.getTelegramSettings();
  } catch (err) {
    return {
      ok: false,
      status: 'store_error',
      poll: loadedPoll,
      error: getErrorMessage(err, 'Failed to load Telegram settings.'),
      canRetrySync: true,
    };
  }
  const botToken = telegramSettings.tgBotToken.trim();
  if (!botToken) {
    return {
      ok: false,
      status: 'missing_bot_token',
      poll: loadedPoll,
      error:
        'Telegram Bot Token is missing in Settings. Changes were saved, but Telegram was not updated.',
      canRetrySync: true,
    };
  }

  return syncPaymentSummaryToTelegram(adapters, botToken, loadedPoll);
}
