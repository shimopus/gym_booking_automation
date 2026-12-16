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

/**
 * Idempotent sequential publishing workflow for a `Stopped` poll:
 * 1. Validates publish guardrails (`>= 1` included Session, every included Session has
 *    `>= 3` selected Players), bound `chatId`, and configured Bot Token.
 * 2. Sends each included Session's Lineup sequentially, immediately persisting each
 *    returned `messageId` onto `v2Polls.publishedLineups` (skipping already-persisted
 *    `optionIndex` entries on retry).
 * 3. Sends the consolidated Payment Summary (skipping if `paymentSummary.messageId` is
 *    already persisted), persists `paymentSummary`, and transitions `stage` to `'finalized'`.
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

  if (workingPoll.archived) {
    return {
      ok: false,
      error: 'Archived polls cannot be published. Return the poll to Active Polls first.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  if (workingPoll.stage === 'finalized') {
    return {
      ok: false,
      error: 'This poll is already finalized.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

  if (workingPoll.stage !== 'stopped') {
    return {
      ok: false,
      error: 'Stop the poll before publishing Lineups and Payment Summary.',
      poll: workingPoll,
      sentLineupCount,
      skippedLineupCount,
      sentSummary,
    };
  }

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

  const telegramSettings = await adapters.store.getTelegramSettings();
  const botToken = telegramSettings.tgBotToken.trim();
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

  const persistedOptionIndices = new Set(
    (workingPoll.publishedLineups ?? []).map((lineup) => lineup.optionIndex),
  );

  // 1. Sequentially send each included Session's Lineup and persist each messageId immediately
  for (const session of calculation.includedSessions) {
    if (persistedOptionIndices.has(session.optionIndex)) {
      skippedLineupCount += 1;
      continue;
    }

    const text = formatLineupHtml(session.text, session.selectedPlayers);
    const sendResult = await adapters.telegram.sendMessage({
      botToken,
      chatId,
      text,
      parseMode: 'HTML',
    });

    if (!sendResult.ok) {
      return {
        ok: false,
        error: `Failed to send Lineup for "${session.text}": ${sendResult.error.message}`,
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
        if (!current || current.archived) return null;
        const existing = current.publishedLineups ?? [];
        if (existing.some((item) => item.optionIndex === session.optionIndex)) {
          return current;
        }
        return {
          ...current,
          publishedLineups: [...existing, lineupRecord],
        };
      });
      if (updated) {
        workingPoll = updated;
      } else {
        workingPoll = {
          ...workingPoll,
          publishedLineups: [...(workingPoll.publishedLineups ?? []), lineupRecord],
        };
      }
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

  // 2. Send Payment Summary (skipping if already persisted) & transition poll to Finalized
  if (workingPoll.paymentSummary?.messageId) {
    try {
      const finalizedAt = workingPoll.finalizedAt ?? now();
      const updated = await adapters.store.updateV2PollTransaction(workingPoll.id, (current) => {
        if (!current || current.archived) return null;
        return {
          ...current,
          stage: 'finalized',
          finalizedAt: current.finalizedAt ?? finalizedAt,
        };
      });
      if (updated) {
        workingPoll = updated;
      }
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

    const draft = buildInitialPaymentSummaryState(
      calculation,
      options.settings,
      resolvedTitle,
      resolvedInstructions,
    );
    const renderedText = formatPaymentSummaryHtml(draft);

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
        if (!current || current.archived) return null;
        return {
          ...current,
          stage: 'finalized',
          finalizedAt: current.finalizedAt ?? sentAt,
          paymentSummary: current.paymentSummary ?? paymentSummary,
        };
      });
      if (finalized) {
        workingPoll = finalized;
      } else {
        workingPoll = {
          ...workingPoll,
          stage: 'finalized',
          finalizedAt: sentAt,
          paymentSummary,
        };
      }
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
