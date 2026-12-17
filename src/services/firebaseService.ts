import { db, auth } from '../firebase';
import { collection, doc, setDoc, deleteDoc, query, where, getDoc, getDocs, writeBatch, runTransaction } from 'firebase/firestore';
import { ActivePoll, BotMessage } from '../types';

const FIRESTORE_BATCH_LIMIT = 450;

export const savePollToFirebase = async (poll: ActivePoll) => {
  if (!auth.currentUser) return;
  try {
    // Strip undefined values to prevent Firestore errors
    const cleanPoll = JSON.parse(JSON.stringify(poll));
    if (cleanPoll.isStopped === undefined) {
      cleanPoll.isStopped = false;
    }
    
    // We don't need to store computed counts in the database
    delete cleanPoll.totalVoterCount;
    if (cleanPoll.options) {
      cleanPoll.options.forEach((opt: any) => {
        delete opt.voter_count;
      });
    }

    await setDoc(doc(db, 'polls', poll.id), cleanPoll);
  } catch (err) {
    console.error('Failed to save poll to Firebase', err);
  }
};

export const saveRawUpdatesToFirebase = async (updates: any[]) => {
  if (!auth.currentUser || updates.length === 0) return;
  try {
    const rawUpdatesCollection = collection(db, 'rawUpdates');
    for (let i = 0; i < updates.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = updates.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);

      for (const update of chunk) {
        const pollId = update.poll?.id || update.poll_answer?.poll_id || update.pollId || null;
        const docData = JSON.parse(
          JSON.stringify({
            ...update,
            pollId,
            processed: false,
          }),
        );

        const docRef =
          update.update_id !== undefined && update.update_id !== null
            ? doc(rawUpdatesCollection, String(update.update_id))
            : doc(rawUpdatesCollection);
        batch.set(docRef, docData);
      }

      await batch.commit();
    }
  } catch (err) {
    console.error('Failed to save raw updates to Firebase', err);
    throw err;
  }
};

export const softDeletePollToFirebase = async (poll: ActivePoll) => {
  if (!auth.currentUser) return;
  try {
    const cleanPoll = JSON.parse(JSON.stringify(poll));
    cleanPoll.deletedAt = Date.now();
    await setDoc(doc(db, 'deletedPolls', poll.id), cleanPoll);
    await deleteDoc(doc(db, 'polls', poll.id));
  } catch (err) {
    console.error('Failed to soft delete poll in Firebase', err);
  }
};

export const restorePollInFirebase = async (poll: ActivePoll) => {
  if (!auth.currentUser) return;
  try {
    const cleanPoll = JSON.parse(JSON.stringify(poll));
    delete cleanPoll.deletedAt;
    delete cleanPoll.totalVoterCount;
    if (cleanPoll.options) {
      cleanPoll.options.forEach((opt: any) => {
        delete opt.voter_count;
      });
    }
    await setDoc(doc(db, 'polls', poll.id), cleanPoll);
    await deleteDoc(doc(db, 'deletedPolls', poll.id));
  } catch (err) {
    console.error('Failed to restore poll in Firebase', err);
  }
};

export const permanentlyDeletePollFromFirebase = async (pollId: string) => {
  if (!auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'polls', pollId));
    await deleteDoc(doc(db, 'deletedPolls', pollId));

    const v2Snap = await getDoc(doc(db, 'v2Polls', pollId));
    if (v2Snap.exists()) {
      return;
    }

    // Cleanup rawUpdates for this poll (chunked safely under Firestore batch limit)
    const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
    const snapshot = await getDocs(q);

    if (!snapshot.empty) {
      for (let i = 0; i < snapshot.docs.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = snapshot.docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = writeBatch(db);
        chunk.forEach((docSnap) => {
          batch.delete(docSnap.ref);
        });
        await batch.commit();
      }
    }
  } catch (err) {
    console.error('Failed to permanently delete poll from Firebase', err);
    throw err;
  }
};

export const deletePollFromFirebase = async (pollId: string, pollData?: ActivePoll) => {
  if (!auth.currentUser) return;
  if (pollData) {
    await softDeletePollToFirebase(pollData);
  } else {
    // If no full object passed, delete from polls
    await deleteDoc(doc(db, 'polls', pollId));
  }
};

export const saveLastUpdateId = async (id: number): Promise<number | undefined> => {
  if (!auth.currentUser) return undefined;
  try {
    const settingsRef = doc(db, 'settings', 'telegram');
    return await runTransaction(db, async (tx) => {
      const snapshot = await tx.get(settingsRef);
      const existing =
        snapshot.exists() && typeof snapshot.data()?.lastUpdateId === 'number'
          ? (snapshot.data()!.lastUpdateId as number)
          : 0;
      const nextLastUpdateId = Math.max(existing, id);
      tx.set(settingsRef, { lastUpdateId: nextLastUpdateId }, { merge: true });
      return nextLastUpdateId;
    });
  } catch (err) {
    console.error('Failed to save lastUpdateId', err);
    throw err;
  }
};

export const saveBotMessageToFirebase = async (msg: BotMessage) => {
  if (!auth.currentUser) return;
  try {
    const cleanMsg = JSON.parse(JSON.stringify(msg));
    await setDoc(doc(db, 'botMessages', msg.id || String(msg.messageId)), cleanMsg);
  } catch (err) {
    console.error('Failed to save bot message in Firebase', err);
  }
};

export const deleteBotMessageFromFirebase = async (messageId: string) => {
  if (!auth.currentUser) return;
  try {
    await deleteDoc(doc(db, 'botMessages', messageId));
  } catch (err) {
    console.error('Failed to delete bot message from Firebase', err);
  }
};

