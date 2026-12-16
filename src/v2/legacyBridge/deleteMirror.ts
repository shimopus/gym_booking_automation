import type { StoreAuthAdapter } from '../adapters/types';

/**
 * Removes any mirrored or imported legacy `polls/{pollId}` document when permanently
 * deleting an archived v2 poll so it cannot resurface in "Import from Legacy".
 */
export async function deleteLegacyPollMirror(
  store: Pick<StoreAuthAdapter, 'deleteLegacyPoll'>,
  pollId: string,
): Promise<void> {
  await store.deleteLegacyPoll(pollId);
}
