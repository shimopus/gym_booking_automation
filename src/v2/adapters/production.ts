import { createFirebaseStoreAdapter } from './firebaseStoreAdapter';
import { createTelegramHttpAdapter } from './telegramHttpAdapter';
import type { RuntimeAdapters } from './types';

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
