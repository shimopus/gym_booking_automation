import type { StoreAuthAdapter } from '../adapters/types';
import { escapeTelegramHtml } from '../domain/telegramFormatter';
import type {
  LegacyPoll,
  LegacySentLineup,
  LegacySentSummary,
  LegacySentSummaryUser,
  V2Poll,
} from '../types';
import { buildLegacyStoppedPoll } from './stopMirror';

/**
 * Builds the Legacy `polls/{pollId}` payload when a v2 poll is finalized and published,
 * populating `sentLineups` and `sentSummaries` matching Legacy's exact persisted schema
 * (with `chatId` written cleanly as a `string`).
 */
export function buildLegacyPublishedPoll(poll: V2Poll): LegacyPoll {
  const base = buildLegacyStoppedPoll(poll);

  const sentLineups: LegacySentLineup[] = [...(poll.publishedLineups ?? [])]
    .sort((a, b) => a.optionIndex - b.optionIndex)
    .map((lineup) => ({
      optionIndex: lineup.optionIndex,
      messageId: lineup.messageId,
      chatId: String(lineup.chatId),
      text: lineup.text,
      timestamp: lineup.sentAt,
    }));

  const sentSummaries: LegacySentSummary[] = [];
  if (poll.paymentSummary) {
    const summary = poll.paymentSummary;
    const headerParts: string[] = [];
    if (summary.title.trim()) {
      headerParts.push(`<b>${escapeTelegramHtml(summary.title.trim())}</b>`);
    }
    if (summary.instructions.trim()) {
      headerParts.push(escapeTelegramHtml(summary.instructions.trim()));
    }
    const header = headerParts.length > 0 ? headerParts.join('\n') : undefined;

    const users: LegacySentSummaryUser[] = summary.rows.map((row) => ({
      ...(row.telegramUserId !== undefined ? { userId: row.telegramUserId } : {}),
      name: row.name,
      ...(row.username ? { username: row.username } : {}),
      total: row.amount,
      paid: row.paid,
    }));

    sentSummaries.push({
      messageId: summary.messageId,
      chatId: String(summary.chatId),
      text: summary.renderedText,
      ...(header !== undefined ? { header } : {}),
      users,
      timestamp: summary.sentAt,
    });
  }

  return {
    ...base,
    ...(sentLineups.length > 0 ? { sentLineups } : {}),
    ...(sentSummaries.length > 0 ? { sentSummaries } : {}),
  };
}

/**
 * Automatic New -> Legacy fallback mirror on Publish & Finalize.
 */
export async function mirrorPublishedPollToLegacy(
  store: StoreAuthAdapter,
  finalizedPoll: V2Poll,
): Promise<void> {
  const legacyPoll = buildLegacyPublishedPoll(finalizedPoll);
  await store.saveLegacyPoll(legacyPoll);
}
