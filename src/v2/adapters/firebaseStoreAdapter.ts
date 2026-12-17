import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, logOut, signIn } from '../../firebase';
import type {
  AuthUser,
  LegacyPoll,
  Player,
  SharedTelegramSettings,
  StoredRawUpdate,
  TelegramUpdate,
  V2AppSettings,
  V2Poll,
} from '../types';
import type { StoreAuthAdapter, Unsubscribe } from './types';

const FIRESTORE_BATCH_LIMIT = 450;

function mapFirebaseUser(user: FirebaseUser | null): AuthUser | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.displayName,
  };
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeSharedTelegramSettings(
  data: Record<string, unknown> | undefined,
): SharedTelegramSettings {
  return {
    tgBotToken: typeof data?.tgBotToken === 'string' ? data.tgBotToken : '',
    tgChatId: typeof data?.tgChatId === 'string' ? data.tgChatId : undefined,
    defaultHourlyPrice:
      typeof data?.defaultHourlyPrice === 'number' ? data.defaultHourlyPrice : undefined,
    lastUpdateId: typeof data?.lastUpdateId === 'number' ? data.lastUpdateId : 0,
  };
}

function extractPollId(update: TelegramUpdate): string | null {
  return update.poll?.id ?? update.poll_answer?.poll_id ?? null;
}

function forwardSubscriptionError(
  onError: ((error: Error) => void) | undefined,
): ((error: Error) => void) | undefined {
  if (!onError) return undefined;
  return (error) => {
    onError(error instanceof Error ? error : new Error(String(error)));
  };
}

export function createFirebaseStoreAdapter(): StoreAuthAdapter {
  return {
    subscribeAuth(
      callback: (user: AuthUser | null) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onAuthStateChanged(
        auth,
        (firebaseUser) => {
          callback(mapFirebaseUser(firebaseUser));
        },
        forwardSubscriptionError(onError),
      );
    },

    async signInWithGoogle(): Promise<AuthUser> {
      const credential = await signIn();
      const mapped = mapFirebaseUser(credential.user);
      if (!mapped) {
        throw new Error('Google Sign-In did not return a user');
      }
      return mapped;
    },

    async signOut(): Promise<void> {
      await logOut();
    },

    subscribeV2Settings(
      callback: (settings: V2AppSettings | null) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onSnapshot(
        doc(db, 'v2Settings', 'app'),
        (snapshot) => {
          if (!snapshot.exists()) {
            callback(null);
            return;
          }
          callback(snapshot.data() as V2AppSettings);
        },
        forwardSubscriptionError(onError),
      );
    },

    async saveV2Settings(settings: V2AppSettings): Promise<void> {
      await setDoc(doc(db, 'v2Settings', 'app'), stripUndefined(settings));
    },

    subscribeTelegramSettings(
      callback: (settings: SharedTelegramSettings) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onSnapshot(
        doc(db, 'settings', 'telegram'),
        (snapshot) => {
          callback(
            normalizeSharedTelegramSettings(
              snapshot.exists() ? (snapshot.data() as Record<string, unknown>) : undefined,
            ),
          );
        },
        forwardSubscriptionError(onError),
      );
    },

    async getTelegramSettings(): Promise<SharedTelegramSettings> {
      const snapshot = await getDoc(doc(db, 'settings', 'telegram'));
      return normalizeSharedTelegramSettings(
        snapshot.exists() ? (snapshot.data() as Record<string, unknown>) : undefined,
      );
    },

    async saveTelegramSettings(patch: Partial<SharedTelegramSettings>): Promise<void> {
      await setDoc(doc(db, 'settings', 'telegram'), stripUndefined(patch), { merge: true });
    },

    async advanceLastUpdateId(candidateLastUpdateId: number): Promise<number> {
      const settingsRef = doc(db, 'settings', 'telegram');
      return runTransaction(db, async (tx) => {
        const snapshot = await tx.get(settingsRef);
        const existing =
          snapshot.exists() && typeof snapshot.data().lastUpdateId === 'number'
            ? (snapshot.data().lastUpdateId as number)
            : 0;
        const nextLastUpdateId = Math.max(existing, candidateLastUpdateId);
        tx.set(settingsRef, { lastUpdateId: nextLastUpdateId }, { merge: true });
        return nextLastUpdateId;
      });
    },

    subscribeV2Polls(
      callback: (polls: V2Poll[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onSnapshot(
        collection(db, 'v2Polls'),
        (snapshot) => {
          const polls = snapshot.docs
            .map((item) => item.data() as V2Poll)
            .sort((a, b) => b.createdAt - a.createdAt);
          callback(polls);
        },
        forwardSubscriptionError(onError),
      );
    },

    async getV2Poll(pollId: string): Promise<V2Poll | null> {
      const snapshot = await getDoc(doc(db, 'v2Polls', pollId));
      return snapshot.exists() ? (snapshot.data() as V2Poll) : null;
    },

    async saveV2Poll(poll: V2Poll): Promise<void> {
      await setDoc(doc(db, 'v2Polls', poll.id), stripUndefined(poll));
    },

    async updateV2PollTransaction(
      pollId: string,
      updater: (current: V2Poll | null) => V2Poll | null,
    ): Promise<V2Poll | null> {
      const pollRef = doc(db, 'v2Polls', pollId);
      return runTransaction(db, async (tx) => {
        const snapshot = await tx.get(pollRef);
        const current = snapshot.exists() ? (snapshot.data() as V2Poll) : null;
        const next = updater(current);
        if (!next) {
          return null;
        }
        tx.set(pollRef, stripUndefined(next));
        return next;
      });
    },

    async deleteV2Poll(pollId: string): Promise<void> {
      await deleteDoc(doc(db, 'v2Polls', pollId));
    },

    subscribeV2Players(
      callback: (players: Player[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onSnapshot(
        collection(db, 'v2Players'),
        (snapshot) => {
          const players = snapshot.docs
            .map((item) => item.data() as Player)
            .sort((a, b) => a.name.localeCompare(b.name));
          callback(players);
        },
        forwardSubscriptionError(onError),
      );
    },

    async saveV2Player(player: Player): Promise<void> {
      await setDoc(doc(db, 'v2Players', player.id), stripUndefined(player));
    },

    async deleteV2Player(playerId: string): Promise<void> {
      await deleteDoc(doc(db, 'v2Players', playerId));
    },

    subscribeRawUpdatesForPoll(
      pollId: string,
      callback: (updates: StoredRawUpdate[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
      return onSnapshot(
        q,
        (snapshot) => {
          const updates = snapshot.docs
            .map((item) => item.data() as StoredRawUpdate)
            .sort((a, b) => a.update_id - b.update_id);
          callback(updates);
        },
        forwardSubscriptionError(onError),
      );
    },

    async getRawUpdatesForPoll(pollId: string): Promise<StoredRawUpdate[]> {
      const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
      const snapshot = await getDocs(q);
      return snapshot.docs
        .map((item) => item.data() as StoredRawUpdate)
        .sort((a, b) => a.update_id - b.update_id);
    },

    async saveRawUpdates(updates: TelegramUpdate[]): Promise<void> {
      if (updates.length === 0) return;

      for (let i = 0; i < updates.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = updates.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = writeBatch(db);
        for (const update of chunk) {
          const docData: StoredRawUpdate = {
            ...update,
            pollId: extractPollId(update),
            processed: false,
          };
          batch.set(
            doc(db, 'rawUpdates', String(update.update_id)),
            stripUndefined(docData),
          );
        }
        await batch.commit();
      }
    },

    async deleteRawUpdatesForPoll(pollId: string): Promise<number> {
      const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
      const snapshot = await getDocs(q);
      if (snapshot.empty) return 0;

      for (let i = 0; i < snapshot.docs.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = snapshot.docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = writeBatch(db);
        for (const docSnap of chunk) {
          batch.delete(docSnap.ref);
        }
        await batch.commit();
      }

      return snapshot.docs.length;
    },

    subscribeLegacyPolls(
      callback: (polls: LegacyPoll[]) => void,
      onError?: (error: Error) => void,
    ): Unsubscribe {
      return onSnapshot(
        collection(db, 'polls'),
        (snapshot) => {
          const polls = snapshot.docs
            .map((item) => item.data() as LegacyPoll)
            .sort((a, b) => b.createdAt - a.createdAt);
          callback(polls);
        },
        forwardSubscriptionError(onError),
      );
    },

    async saveLegacyPoll(poll: LegacyPoll): Promise<void> {
      await setDoc(doc(db, 'polls', poll.id), stripUndefined(poll));
    },

    async deleteLegacyPoll(pollId: string): Promise<void> {
      await deleteDoc(doc(db, 'polls', pollId));
    },
  };
}
