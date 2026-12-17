import type { RuntimeAdapters } from '../adapters/types';
import { mirrorPublishedPollToLegacy } from '../legacyBridge';
import type {
  PaymentSummaryState,
  PublishedLineup,
  V2AppSettings,
  V2Poll,
} from '../types';
import {
  calculatePollRoster,
  MIN_SELECTED_PLAYERS_PER_SESSION,
} from './rosterCalculator';
import {
  buildInitialPaymentSummaryState,
  formatLineupHtml,
  formatPaymentSummaryHtml,
  TELEGRAM_MESSAGE_MAX_LENGTH,
} from './telegramFormatter';

export interface PublishPollOptions {
  settings: V2AppSettings;
  draftTitle?: string;
  draftInstructions?: string;
  now?: () => number;
}

export type PublishPollResult =
  | {
      ok: true;
      poll: V2Poll;
      sentLineupCount: number;
      skippedLineupCount: number;
      sentSummary: boolean;
      legacyMirrorError?: string;
    }
  | {
      ok: false;
      error: string;
      poll: V2Poll;
      sentLineupCount: number;
      skippedLineupCount: number;
      sentSummary: boolean;
    };

const CONCURRENT_MUTATION_ABORT_MESSAGE =
  'Publishing was aborted because the poll was concurrently finalized, archived, or deleted.';

async function reloadStoppedPoll(
  adapters: RuntimeAdapters,
  pollId: string,
  fallbackPoll: V2Poll,
): Promise<{ ok: true; poll: V2Poll } | { ok: false; error: string; poll: V2Poll }> {
  let latest: V2Poll | null = null;
  try {
    latest = await adapters.store.getV2Poll(pollId);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to reload poll from store.',
      poll: fallbackPoll,
    };
  }

  if (!latest) {
    return {
      ok: false,
      error: 'This poll no longer exists.',
      poll: fallbackPoll,
    };
  }
  if (latest.archived) {
    return {
      ok: false,
      error: 'Archived polls cannot be published. Return the poll to Active Polls first.',
      poll: latest,
    };
  }
  if (latest.stage === 'finalized') {
    return {
      ok: false,
      error: 'This poll is already finalized.',
      poll: latest,
    };
  }
  if (latest.stage !== 'stopped') {
    return {
      ok: false,
      error: 'Stop the poll before publishing Lineups and Payment Summary.',
      poll: latest,
    };
  }
  return { ok: true, poll: latest };
}

/**
 * Idempotent sequential publishing workflow for a `Stopped` poll:
 * 1. Reloads latest poll state from store and validates guardrails (`>= 1` included Session,
 *    every included Session has `>= 3` selected Players), bound `chatId`, Bot Token, and
 *    Telegram's 4096-character limit across all unsent Lineups and Payment Summary before sending.
 * 2. Re-reads latest poll state before each send, sequentially sends each unsent Session's
 *    Lineup, and immediately persists each `messageId` transactionally onto `v2Polls.publishedLineups`.
 * 3. Re-reads latest poll state, sends the consolidated Payment Summary (skipping if
 *    `paymentSummary.messageId` is already persisted), persists `paymentSummary`, and transitions
 *    `stage` to `'finalized'`.
 * 4. Mirrors `sentLineups` and `sentSummaries` to legacy `polls` via `legacyBridge`.
 */
export async function publishPoll(
  adapters: RuntimeAdapters,
  poll: V2Poll,
  options: PublishPollOptions,
): Promise<PublishPollResult> {
  const now = options.now ?? (() => Date.now());
  let workingPoll: V2Poll = poll;
  let sentLineupCount = 0;
  let skippedLineupCount = 0;
  let sentSummary = false;

  const initialReload = await reloadStoppedPoll(adapters, poll.id, workingPoll);
  if (!initialReload.ok) {
    return {
      ok: false,
      error: initialReload.error,
      poll: initialReload.poll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }
  workingPoll = initialReload.poll;

  const chatId = workingPoll.chatId.trim();
  if (!chatId) {
    return {
      ok: false,
      error: 'This poll is missing a target Telegram chat ID.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  const calculation = calculatePollRoster(workingPoll);
  if (calculation.includedSessions.length === 0) {
    return {
      ok: false,
      error: 'Include at least one Session before publishing.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  if (calculation.sessionsBelowMinPlayers.length > 0) {
    const names = calculation.sessionsBelowMinPlayers.map((s) => s.text).join(', ');
    return {
      ok: false,
      error: `Every included Session needs at least ${MIN_SELECTED_PLAYERS_PER_SESSION} selected Players before publishing (or exclude: ${names}).`,
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  let botToken = '';
  try {
    const telegramSettings = await adapters.store.getTelegramSettings();
    botToken = telegramSettings.tgBotToken.trim();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load Telegram settings.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  if (!botToken) {
    return {
      ok: false,
      error: 'Telegram Bot Token is required in Settings before publishing.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  let persistedOptionIndices = new Set(
    (workingPoll.publishedLineups ?? []).map((lineup) => lineup.optionIndex),
  );

  // Pre-flight Telegram 4096-character validation for all unsent Lineups & Payment Summary
  for (const session of calculation.includedSessions) {
    if (persistedOptionIndices.has(session.optionIndex)) {
      continue;
    }
    const previewLineupText = formatLineupHtml(session.text, session.selectedPlayers);
    if (previewLineupText.length > TELEGRAM_MESSAGE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Lineup for "${session.text}" exceeds Telegram's ${TELEGRAM_MESSAGE_MAX_LENGTH}-character message limit (${previewLineupText.length} characters).`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
  }

  if (!workingPoll.paymentSummary?.messageId) {
    const resolvedTitle =
      options.draftTitle !== undefined
        ? options.draftTitle
        : workingPoll.draftPaymentTitle;
    const resolvedInstructions =
      options.draftInstructions !== undefined
        ? options.draftInstructions
        : workingPoll.draftPaymentInstructions;

    const previewDraft = buildInitialPaymentSummaryState(
      calculation,
      options.settings,
      resolvedTitle,
      resolvedInstructions,
    );
    const previewSummaryHtml = formatPaymentSummaryHtml(previewDraft);
    if (!previewSummaryHtml.trim()) {
      return {
        ok: false,
        error: 'Payment Summary message cannot be empty.',
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
    if (previewSummaryHtml.length > TELEGRAM_MESSAGE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Payment Summary exceeds Telegram's ${TELEGRAM_MESSAGE_MAX_LENGTH}-character message limit (${previewSummaryHtml.length} characters).`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
  }

  // 1. Sequentially send each included Session's Lineup and persist each messageId immediately
  for (const session of calculation.includedSessions) {
    if (persistedOptionIndices.has(session.optionIndex)) {
      skippedLineupCount += 1;
      continue;
    }

    const beforeSendReload = await reloadStoppedPoll(adapters, workingPoll.id, workingPoll);
    if (!beforeSendReload.ok) {
      return {
        ok: false,
        error: beforeSendReload.error,
        poll: beforeSendReload.poll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
    workingPoll = beforeSendReload.poll;
    persistedOptionIndices = new Set(
      (workingPoll.publishedLineups ?? []).map((lineup) => lineup.optionIndex),
    );
    if (persistedOptionIndices.has(session.optionIndex)) {
      skippedLineupCount += 1;
      continue;
    }

    const currentCalculation = calculatePollRoster(workingPoll);
    const currentSession = currentCalculation.includedSessions.find(
      (item) => item.optionIndex === session.optionIndex,
    );
    if (!currentSession) {
      continue;
    }
    if (currentSession.isBelowMinPlayers) {
      return {
        ok: false,
        error: `Every included Session needs at least ${MIN_SELECTED_PLAYERS_PER_SESSION} selected Players before publishing (or exclude: ${currentSession.text}).`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    const text = formatLineupHtml(currentSession.text, currentSession.selectedPlayers);
    if (text.length > TELEGRAM_MESSAGE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Lineup for "${currentSession.text}" exceeds Telegram's ${TELEGRAM_MESSAGE_MAX_LENGTH}-character message limit (${text.length} characters).`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    const sendResult = await adapters.telegram.sendMessage({
      botToken,
      chatId,
      text,
      parseMode: 'HTML',
    });

    if (!sendResult.ok) {
      return {
        ok: false,
        error: `Failed to send Lineup for "${currentSession.text}": ${sendResult.error.message}`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    const sentAt = now();
    const lineupRecord: PublishedLineup = {
      optionIndex: session.optionIndex,
      messageId: sendResult.data.messageId,
      chatId: sendResult.data.chatId,
      text,
      sentAt,
    };

    try {
      const updated = await adapters.store.updateV2PollTransaction(workingPoll.id, (current) => {
        if (!current || current.archived || current.stage === 'finalized' || current.stage !== 'stopped') {
          return null;
        }
        const existing = current.publishedLineups ?? [];
        if (existing.some((item) => item.optionIndex === session.optionIndex)) {
          return current;
        }
        return {
          ...current,
          publishedLineups: [...existing, lineupRecord],
        };
      });
      if (!updated) {
        return {
          ok: false,
          error: CONCURRENT_MUTATION_ABORT_MESSAGE,
          poll: workingPoll,
          sentLineupCount,
          skippedLineupCount,
          sentSummary,
        };
      }
      workingPoll = updated;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to persist published Lineup messageId.';
      return {
        ok: false,
        error: message,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    sentLineupCount += 1;
    persistedOptionIndices.add(session.optionIndex);
  }

  // 2. Re-read latest state, send Payment Summary (skipping if already persisted) & transition to Finalized
  const beforeSummaryReload = await reloadStoppedPoll(adapters, workingPoll.id, workingPoll);
  if (!beforeSummaryReload.ok) {
    return {
      ok: false,
      error: beforeSummaryReload.error,
      poll: beforeSummaryReload.poll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }
  workingPoll = beforeSummaryReload.poll;

  if (workingPoll.paymentSummary?.messageId) {
    try {
      const finalizedAt = workingPoll.finalizedAt ?? now();
      const updated = await adapters.store.updateV2PollTransaction(workingPoll.id, (current) => {
        if (!current || current.archived || current.stage === 'finalized' || current.stage !== 'stopped') {
          return null;
        }
        return {
          ...current,
          stage: 'finalized',
          finalizedAt: current.finalizedAt ?? finalizedAt,
        };
      });
      if (!updated) {
        return {
          ok: false,
          error: CONCURRENT_MUTATION_ABORT_MESSAGE,
          poll: workingPoll,
          sentLineupCount,
          skippedLineupCount,
          sentSummary,
        };
      }
      workingPoll = updated;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to mark poll Finalized.';
      return {
        ok: false,
        error: message,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
  } else {
    const resolvedTitle =
      options.draftTitle !== undefined
        ? options.draftTitle
        : workingPoll.draftPaymentTitle;
    const resolvedInstructions =
      options.draftInstructions !== undefined
        ? options.draftInstructions
        : workingPoll.draftPaymentInstructions;

    const latestCalculation = calculatePollRoster(workingPoll);
    const draft = buildInitialPaymentSummaryState(
      latestCalculation,
      options.settings,
      resolvedTitle,
      resolvedInstructions,
    );
    const renderedText = formatPaymentSummaryHtml(draft);
    if (!renderedText.trim()) {
      return {
        ok: false,
        error: 'Payment Summary message cannot be empty.',
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }
    if (renderedText.length > TELEGRAM_MESSAGE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Payment Summary exceeds Telegram's ${TELEGRAM_MESSAGE_MAX_LENGTH}-character message limit (${renderedText.length} characters).`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    const summarySendResult = await adapters.telegram.sendMessage({
      botToken,
      chatId,
      text: renderedText,
      parseMode: 'HTML',
    });

    if (!summarySendResult.ok) {
      return {
        ok: false,
        error: `Failed to send Payment Summary: ${summarySendResult.error.message}`,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    const sentAt = now();
    const paymentSummary: PaymentSummaryState = {
      messageId: summarySendResult.data.messageId,
      chatId: summarySendResult.data.chatId,
      title: draft.title,
      instructions: draft.instructions,
      rows: draft.rows,
      hasMissingPriceWarning: draft.hasMissingPriceWarning,
      renderedText,
      sentAt,
      updatedAt: sentAt,
    };

    try {
      const finalized = await adapters.store.updateV2PollTransaction(workingPoll.id, (current) => {
        if (!current || current.archived || current.stage === 'finalized' || current.stage !== 'stopped') {
          return null;
        }
        return {
          ...current,
          stage: 'finalized',
          finalizedAt: current.finalizedAt ?? sentAt,
          paymentSummary: current.paymentSummary ?? paymentSummary,
        };
      });
      if (!finalized) {
        return {
          ok: false,
          error: CONCURRENT_MUTATION_ABORT_MESSAGE,
          poll: workingPoll,
          sentLineupCount,
          skippedLineupCount,
          sentSummary,
        };
      }
      workingPoll = finalized;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to persist Payment Summary.';
      return {
        ok: false,
        error: message,
        poll: workingPoll,
        sentLineupCount,
        skippedLineupCount,
        sentSummary,
      };
    }

    sentSummary = true;
  }

  // 3. Mirror published Lineups & Payment Summary to Legacy `polls`
  let legacyMirrorError: string | undefined;
  try {
    await mirrorPublishedPollToLegacy(adapters.store, workingPoll);
  } catch (err) {
    legacyMirrorError =
      err instanceof Error ? err.message : 'Failed to mirror published poll to Legacy.';
  }

  return {
    ok: true,
    poll: workingPoll,
    sentLineupCount,
    skippedLineupCount,
    sentSummary,
    ...(legacyMirrorError ? { legacyMirrorError } : {}),
  };
}
