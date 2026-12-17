import type { StoreAuthAdapter } from '../adapters/types';
import type { LegacyPoll, LegacyPollOption, V2Poll } from '../types';

/**
 * Builds a Legacy-compatible live `polls/{pollId}` stub from a newly created `V2Poll`,
 * mapping Session `courtPrice` -> legacy `price2h` and omitting `price2h` on Fallback Options.
 */
export function buildLegacyCreateStub(poll: V2Poll): LegacyPoll {
  const options: LegacyPollOption[] = poll.options.map((option) => {
    const legacyOption: LegacyPollOption = {
      text: option.text,
    };
    if (!option.isFallback && option.courtPrice !== undefined) {
      legacyOption.price2h = option.courtPrice;
    }
    return legacyOption;
  });

  return {
    id: poll.id,
    messageId: poll.messageId,
    ...(poll.chatId ? { chatId: poll.chatId } : {}),
    question: poll.question,
    options,
    createdAt: poll.createdAt,
    isStopped: false,
    voterAnswers: {},
  };
}

/**
 * Automatically mirrors a newly created `V2Poll` into the legacy `polls` collection so
 * organizers can fall back to Legacy at any time without losing the poll or its votes.
 */
export async function mirrorCreatePollToLegacy(
  store: Pick<StoreAuthAdapter, 'saveLegacyPoll'>,
  poll: V2Poll,
): Promise<void> {
  await store.saveLegacyPoll(buildLegacyCreateStub(poll));
}
