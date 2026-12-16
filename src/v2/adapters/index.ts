import { createFirebaseStoreAdapter } from './firebaseStoreAdapter';
import { createTelegramHttpAdapter } from './telegramHttpAdapter';
import type { RuntimeAdapters } from './types';

export * from './types';
export { createTelegramHttpAdapter, classifyTelegramError } from './telegramHttpAdapter';
export { createFirebaseStoreAdapter } from './firebaseStoreAdapter';
export {
  createInMemoryAdapters,
  type InMemoryAdapterControls,
  type InMemoryAdaptersSeed,
  type InMemoryRuntimeAdapters,
  type SentTelegramMessageRecord,
  type SentTelegramPollRecord,
} from './inMemoryAdapters';

let cachedProductionAdapters: RuntimeAdapters | null = null;

export function getProductionRuntimeAdapters(): RuntimeAdapters {
  if (!cachedProductionAdapters) {
    cachedProductionAdapters = {
      telegram: createTelegramHttpAdapter(),
      store: createFirebaseStoreAdapter(),
    };
  }
  return cachedProductionAdapters;
}
