import { useEffect } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { saveLastUpdateId, savePollToFirebase } from '../services/firebaseService';
import { isAllowlistedUser } from '../v2/constants';
import type { AuthUser } from '../v2/types';

function toAuthUser(user: any): AuthUser | null {
  if (!user) return null;
  return {
    uid: String(user.uid ?? ''),
    email: typeof user.email === 'string' ? user.email : null,
    emailVerified: Boolean(user.emailVerified),
    displayName: typeof user.displayName === 'string' ? user.displayName : null,
  };
}

export function useMigration(user: any, isAuthReady: boolean) {
  useEffect(() => {
    const migrateData = async () => {
      if (!isAuthReady || !isAllowlistedUser(toAuthUser(user))) return;
      if (localStorage.getItem('hasMigratedToFirebase') === 'true') return;

      console.log('Migrating local data to Firebase...');
      let migratedSomething = false;

      // Migrate Polls
      const localPolls = localStorage.getItem('activePolls');
      if (localPolls) {
        try {
          const parsedPolls = JSON.parse(localPolls);
          if (Array.isArray(parsedPolls) && parsedPolls.length > 0) {
            for (const poll of parsedPolls) {
              await savePollToFirebase(poll);
            }
            migratedSomething = true;
          }
        } catch (err) {
          console.error('Failed to parse local polls for migration', err);
        }
      }

      // Migrate Telegram Settings
      const localToken = localStorage.getItem('tgBotToken');
      const localChatId = localStorage.getItem('tgChatId');
      const localLastUpdateId = localStorage.getItem('lastUpdateId');
      
      if (localToken || localChatId || localLastUpdateId) {
        try {
          const settingsObj: any = {};
          if (localToken) settingsObj.tgBotToken = localToken;
          if (localChatId) settingsObj.tgChatId = localChatId;

          if (Object.keys(settingsObj).length > 0) {
            await setDoc(doc(db, 'settings', 'telegram'), settingsObj, { merge: true });
            migratedSomething = true;
          }

          if (localLastUpdateId) {
            const parsedLastUpdateId = Number(localLastUpdateId);
            if (Number.isFinite(parsedLastUpdateId) && parsedLastUpdateId > 0) {
              await saveLastUpdateId(parsedLastUpdateId);
              migratedSomething = true;
            }
          }
        } catch (err) {
          console.error('Failed to migrate settings', err);
        }
      }

      localStorage.setItem('hasMigratedToFirebase', 'true');
      if (migratedSomething) {
        console.log('Migration complete!');
      }
    };

    migrateData();
  }, [user, isAuthReady]);
}
