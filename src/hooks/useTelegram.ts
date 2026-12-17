import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { collection, doc, onSnapshot, query, where, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { ActivePoll, PollOption, VoterInfo, SentSummary, SentLineup } from '../types';
import { 
  savePollToFirebase, 
  softDeletePollToFirebase, 
  restorePollInFirebase, 
  permanentlyDeletePollFromFirebase, 
  saveLastUpdateId, 
  saveRawUpdatesToFirebase 
} from '../services/firebaseService';
import { 
  buildLegacySummaryHeader,
  extractSummaryHeaderAndFooter, 
  toggleUserPaidInSummaryText, 
  buildSummaryMessageText 
} from '../utils/summaryFormat';
import { FALLBACK_OPTION_TEXT, isAllowlistedUser } from '../v2/constants';
import { resolveV2Settings } from '../v2/domain/settings';
import { isOrganizerPlayer } from '../v2/domain/telegramFormatter';
import type { AuthUser, V2AppSettings } from '../v2/types';

const MAX_PAGES_PER_SYNC = 50;
const TELEGRAM_REQUEST_TIMEOUT_MS = 15_000;

function toAuthUser(user: any): AuthUser | null {
  if (!user) return null;
  return {
    uid: String(user.uid ?? ''),
    email: typeof user.email === 'string' ? user.email : null,
    emailVerified: Boolean(user.emailVerified),
    displayName: typeof user.displayName === 'string' ? user.displayName : null,
  };
}

function replayLegacyVoterAnswers(updates: any[]): { [userId: number]: VoterInfo } {
  const sortedUpdates = [...updates].sort((a, b) => (a.update_id || 0) - (b.update_id || 0));
  const voterAnswers: { [userId: number]: VoterInfo } = {};

  sortedUpdates.forEach(update => {
    const au = update?.poll_answer;
    if (!au) return;

    let userId: number;
    let name: string;
    let username: string | undefined;

    if (au.user && typeof au.user.id === 'number' && Number.isFinite(au.user.id)) {
      userId = au.user.id;
      username = typeof au.user.username === 'string' ? au.user.username.replace(/^@+/, '') : undefined;
      name =
        [au.user.first_name, au.user.last_name].filter(Boolean).join(' ') ||
        username ||
        `User ${userId}`;
    } else if (
      au.voter_chat &&
      typeof au.voter_chat.id === 'number' &&
      Number.isFinite(au.voter_chat.id)
    ) {
      userId = au.voter_chat.id;
      username =
        typeof au.voter_chat.username === 'string'
          ? au.voter_chat.username.replace(/^@+/, '')
          : undefined;
      name =
        (typeof au.voter_chat.title === 'string' && au.voter_chat.title.trim()) ||
        username ||
        `Channel ${userId}`;
    } else {
      return;
    }

    const optionIds = Array.isArray(au.option_ids) ? au.option_ids : [];
    if (optionIds.length === 0) {
      delete voterAnswers[userId];
    } else {
      voterAnswers[userId] = {
        userId,
        name,
        ...(username ? { username } : {}),
        optionIds,
        votedAt: update.update_id,
      };
    }
  });

  return voterAnswers;
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  parentSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, TELEGRAM_REQUEST_TIMEOUT_MS);

  const onParentAbort = () => {
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timeoutId);
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export function useTelegram(user: any, isAuthReady: boolean) {
  const isAuthorized = isAuthReady && isAllowlistedUser(toAuthUser(user));

  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [defaultHourlyPrice, setDefaultHourlyPrice] = useState(110);
  const [lastUpdateId, setLastUpdateId] = useState(0);
  const [isSettingsLoaded, setIsSettingsLoaded] = useState(false);
  const [v2Settings, setV2Settings] = useState<V2AppSettings>(() => resolveV2Settings(null));
  const [activePolls, setActivePolls] = useState<ActivePoll[]>([]);
  const [deletedPolls, setDeletedPolls] = useState<ActivePoll[]>([]);
  const [lastRemovedPoll, setLastRemovedPoll] = useState<ActivePoll | null>(null);
  const [isRestoringPoll, setIsRestoringPoll] = useState(false);
  const [isRefreshingPolls, setIsRefreshingPolls] = useState(false);
  const [isSendingPoll, setIsSendingPoll] = useState(false);
  const [sendPollError, setSendPollError] = useState<string | null>(null);
  const [isSendingLineup, setIsSendingLineup] = useState(false);
  const [isSavingLineup, setIsSavingLineup] = useState(false);
  const [isSavingSummary, setIsSavingSummary] = useState(false);
  const [lineupPreviews, setLineupPreviews] = useState<{ optionIndex: number; text: string; users?: any[] }[] | null>(null);
  const originalTgBotTokenRef = useRef('');

  const [rawUpdatesByPoll, setRawUpdatesByPoll] = useState<Record<string, any[]>>({});

  const isMountedRef = useRef(true);
  const isAuthorizedRef = useRef(isAuthorized);
  isAuthorizedRef.current = isAuthorized;
  const tgBotTokenRef = useRef(tgBotToken);
  tgBotTokenRef.current = tgBotToken;
  const tgChatIdRef = useRef(tgChatId);
  tgChatIdRef.current = tgChatId;
  const v2SettingsRef = useRef(v2Settings);
  v2SettingsRef.current = v2Settings;
  const lastUpdateIdRef = useRef(lastUpdateId);
  lastUpdateIdRef.current = lastUpdateId;
  const activePollsRef = useRef<ActivePoll[]>(activePolls);
  activePollsRef.current = activePolls;
  const refreshInFlightPromiseRef = useRef<Promise<void> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isAuthorized) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      refreshInFlightPromiseRef.current = null;

      setTgBotToken('');
      tgBotTokenRef.current = '';
      setTgChatId('');
      tgChatIdRef.current = '';
      setDefaultHourlyPrice(110);
      setLastUpdateId(0);
      lastUpdateIdRef.current = 0;
      setIsSettingsLoaded(false);
      setV2Settings(resolveV2Settings(null));
      setActivePolls([]);
      activePollsRef.current = [];
      setDeletedPolls([]);
      setLastRemovedPoll(null);
      setRawUpdatesByPoll({});
      setIsRefreshingPolls(false);
      setIsSendingPoll(false);
      setSendPollError(null);
      setIsSendingLineup(false);
      setIsSavingLineup(false);
      setIsSavingSummary(false);
      setIsRestoringPoll(false);
      setLineupPreviews(null);
      originalTgBotTokenRef.current = '';
      return;
    }
    
    const unsubscribePolls = onSnapshot(collection(db, 'polls'), (snapshot) => {
      const polls = snapshot.docs.map(doc => doc.data() as ActivePoll);
      polls.sort((a, b) => b.createdAt - a.createdAt);
      setActivePolls(polls);
      activePollsRef.current = polls;
    });

    const unsubscribeDeletedPolls = onSnapshot(collection(db, 'deletedPolls'), (snapshot) => {
      const dPolls = snapshot.docs.map(doc => doc.data() as ActivePoll);
      
      // Also inspect localStorage to see if there are any cached polls that were removed
      let localDeleted: ActivePoll[] = [];
      try {
        const raw = localStorage.getItem('deletedPolls');
        if (raw) localDeleted = JSON.parse(raw);
      } catch (e) {}

      let localActive: ActivePoll[] = [];
      try {
        const raw = localStorage.getItem('activePolls');
        if (raw) localActive = JSON.parse(raw);
      } catch (e) {}

      // Combine Firestore deleted polls with any cached polls
      const combined = [...dPolls];
      [...localDeleted, ...localActive].forEach(lp => {
        if (!combined.some(c => c.id === lp.id)) {
          combined.push(lp);
        }
      });

      combined.sort((a, b) => (b.deletedAt || b.createdAt) - (a.deletedAt || a.createdAt));
      setDeletedPolls(combined);
    });

    const unsubscribeSettings = onSnapshot(doc(db, 'settings', 'telegram'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        const nextToken = typeof data.tgBotToken === 'string' ? data.tgBotToken : '';
        setTgBotToken(nextToken);
        tgBotTokenRef.current = nextToken;
        originalTgBotTokenRef.current = nextToken;

        const nextChatId = typeof data.tgChatId === 'string' ? data.tgChatId : '';
        setTgChatId(nextChatId);
        tgChatIdRef.current = nextChatId;

        if (typeof data.defaultHourlyPrice === 'number') {
          setDefaultHourlyPrice(data.defaultHourlyPrice);
        }
        const nextLastUpdateId = typeof data.lastUpdateId === 'number' ? data.lastUpdateId : 0;
        setLastUpdateId(nextLastUpdateId);
        lastUpdateIdRef.current = nextLastUpdateId;
      } else {
        setTgBotToken('');
        tgBotTokenRef.current = '';
        originalTgBotTokenRef.current = '';
        setTgChatId('');
        tgChatIdRef.current = '';
        setDefaultHourlyPrice(110);
        setLastUpdateId(0);
        lastUpdateIdRef.current = 0;
      }
      setIsSettingsLoaded(true);
    });

    const unsubscribeV2Settings = onSnapshot(doc(db, 'v2Settings', 'app'), (docSnap) => {
      const resolved = resolveV2Settings(
        docSnap.exists() ? (docSnap.data() as Partial<V2AppSettings>) : null,
      );
      setV2Settings(resolved);
      v2SettingsRef.current = resolved;
    });

    return () => {
      unsubscribePolls();
      unsubscribeDeletedPolls();
      unsubscribeSettings();
      unsubscribeV2Settings();
    };
  }, [isAuthorized]);

  useEffect(() => {
    if (!isAuthorized) return;

    const activePollIds = activePolls.filter(p => !p.isStopped).map(p => p.id);
    const unsubscribes: (() => void)[] = [];

    activePollIds.forEach(pollId => {
      const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
      const unsubscribe = onSnapshot(q, (snapshot) => {
        const updates = snapshot.docs.map(doc => doc.data());
        setRawUpdatesByPoll(prev => ({
          ...prev,
          [pollId]: updates
        }));
      });
      unsubscribes.push(unsubscribe);
    });

    return () => {
      unsubscribes.forEach(unsub => unsub());
    };
  }, [activePolls.filter(p => !p.isStopped).map(p => p.id).join(','), isAuthorized]);

  const effectiveTgChatId = tgChatId.trim() || v2Settings.activeChatId.trim();

  const handleSendPoll = async (pollQuestion: string, pollOptions: Partial<PollOption>[], isBulkPoll: boolean) => {
    const targetChatId = tgChatIdRef.current.trim() || v2SettingsRef.current.activeChatId.trim();
    if (!isAuthorizedRef.current || !tgBotToken || !targetChatId) return false;
    
    setIsSendingPoll(true);
    setSendPollError(null);
    try {
      const validOptions = pollOptions.filter(opt => opt.text?.trim());
      if (validOptions.length === 0) {
        throw new Error('Please add at least one poll option');
      }

      const optionsToSend = validOptions.map(opt => opt.text || '');

      let response = await fetch(`https://api.telegram.org/bot${tgBotToken}/sendPoll`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: targetChatId,
          question: pollQuestion,
          options: optionsToSend,
          is_anonymous: false,
          allows_multiple_answers: isBulkPoll
        })
      });

      // If Telegram's API rejects a single option with "at least 2 options", gracefully fallback
      if (!response.ok) {
        const errorData = await response.json();
        if (optionsToSend.length === 1 && errorData.description?.toLowerCase().includes('at least 2 options')) {
          const fallbackOptions = [...optionsToSend, FALLBACK_OPTION_TEXT];
          response = await fetch(`https://api.telegram.org/bot${tgBotToken}/sendPoll`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              chat_id: targetChatId,
              question: pollQuestion,
              options: fallbackOptions,
              is_anonymous: false,
              allows_multiple_answers: isBulkPoll
            })
          });
        }

        if (!response.ok) {
          const secondError = await response.json().catch(() => ({}));
          throw new Error(secondError.description || errorData.description || 'Failed to send poll');
        }
      }

      const data = await response.json();

      const newPoll: ActivePoll = {
        id: data.result.poll.id,
        messageId: data.result.message_id,
        chatId: targetChatId,
        question: data.result.poll.question,
        options: data.result.poll.options.map((o: any, idx: number) => ({ 
          text: o.text, 
          price2h: validOptions[idx]?.price2h
        })),
        createdAt: Date.now(),
        isStopped: false,
        voterAnswers: {}
      };

      await savePollToFirebase(newPoll);
      return true;
    } catch (err: any) {
      console.error('Telegram API Error:', err);
      setSendPollError(err.message || 'Failed to send poll');
      return false;
    } finally {
      setIsSendingPoll(false);
    }
  };

  const refreshPolls = useCallback(async (options?: { waitForInFlight?: boolean }) => {
    const token = tgBotTokenRef.current.trim();
    if (!isAuthorizedRef.current || !token || activePollsRef.current.length === 0) return;

    const waitForInFlight = Boolean(
      options &&
        typeof options === 'object' &&
        'waitForInFlight' in options &&
        options.waitForInFlight === true,
    );

    if (refreshInFlightPromiseRef.current) {
      if (!waitForInFlight) {
        return;
      }
      while (refreshInFlightPromiseRef.current) {
        await refreshInFlightPromiseRef.current.catch(() => undefined);
      }
      if (
        !isAuthorizedRef.current ||
        !tgBotTokenRef.current.trim() ||
        activePollsRef.current.length === 0
      ) {
        return;
      }
    }

    const syncAbortController = new AbortController();
    abortControllerRef.current = syncAbortController;

    const run = (async () => {
      if (isMountedRef.current) {
        setIsRefreshingPolls(true);
      }
      try {
        const activeToken = tgBotTokenRef.current.trim();
        let currentLastUpdateId = lastUpdateIdRef.current;
        const allUpdates: any[] = [];
        let hasMore = true;

        for (let page = 0; page < MAX_PAGES_PER_SYNC && hasMore; page += 1) {
          if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
            return;
          }

          const offset = currentLastUpdateId > 0 ? currentLastUpdateId + 1 : 0;
          const response = await fetchWithTimeout(
            `https://api.telegram.org/bot${activeToken}/getUpdates?offset=${offset}&limit=100&allowed_updates=["poll","poll_answer"]`,
            undefined,
            syncAbortController.signal,
          );

          if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
            return;
          }

          if (!response.ok) throw new Error('Failed to fetch updates');

          const data = await response.json();
          const updates = data.result || [];

          if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
            return;
          }

          if (updates.length > 0) {
            // Persist rawUpdates BEFORE advancing lastUpdateId so failed writes never discard votes.
            await saveRawUpdatesToFirebase(updates);

            if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
              return;
            }

            const updateIds = updates
              .map((u: any) => u?.update_id)
              .filter((id: unknown): id is number => typeof id === 'number' && Number.isFinite(id));
            if (updateIds.length > 0) {
              const pageMaxUpdateId = Math.max(...updateIds);
              const persistedId = await saveLastUpdateId(pageMaxUpdateId);
              currentLastUpdateId =
                typeof persistedId === 'number'
                  ? persistedId
                  : Math.max(currentLastUpdateId, pageMaxUpdateId);
              lastUpdateIdRef.current = currentLastUpdateId;
              if (isMountedRef.current) {
                setLastUpdateId(currentLastUpdateId);
              }
            }

            allUpdates.push(...updates);
          } else {
            hasMore = false;
          }

          if (updates.length < 100) {
            hasMore = false;
          }
        }

        if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
          return;
        }

        const pollUpdates = allUpdates
          .filter((u: any) => u.poll)
          .map((u: any) => u.poll);

        // Calculate next polls based on current activePolls; never resurrect unknown/deleted polls.
        const nextPolls = [...activePollsRef.current];

        for (const pollUpdate of pollUpdates) {
          const existingPollIndex = nextPolls.findIndex(p => p.id === pollUpdate.id);
          if (existingPollIndex === -1) {
            continue;
          }

          const p = nextPolls[existingPollIndex];
          const isNewlyClosed = pollUpdate.is_closed && !p.isStopped;

          let finalVoterAnswers: { [userId: number]: VoterInfo } = p.voterAnswers || {};
          const finalOptions = pollUpdate.options.map((o: any) => {
            const existingOption = p.options.find((eo: any) => eo.text === o.text);
            return {
              text: o.text,
              price2h: existingOption?.price2h,
            };
          });

          if (isNewlyClosed) {
            const q = query(collection(db, 'rawUpdates'), where('pollId', '==', p.id));
            const snapshot = await getDocs(q);
            const updates = snapshot.docs.map(doc => doc.data());
            finalVoterAnswers = replayLegacyVoterAnswers(updates);
          } else if (!p.isStopped) {
            finalVoterAnswers = {};
          }

          nextPolls[existingPollIndex] = {
            ...p,
            options: finalOptions,
            isStopped: pollUpdate.is_closed || p.isStopped || false,
            voterAnswers: finalVoterAnswers,
          };

          delete nextPolls[existingPollIndex].totalVoterCount;
        }

        if (!isAuthorizedRef.current || !isMountedRef.current || syncAbortController.signal.aborted) {
          return;
        }

        for (const p of nextPolls) {
          const prev = activePollsRef.current.find(old => old.id === p.id);
          if (JSON.stringify(prev) !== JSON.stringify(p)) {
            await savePollToFirebase(p);
          }
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          console.error('Failed to refresh polls', err);
          if (err instanceof Error) {
            console.error('Error message:', err.message);
          }
        }
      } finally {
        if (abortControllerRef.current === syncAbortController) {
          abortControllerRef.current = null;
        }
      }
    })();

    refreshInFlightPromiseRef.current = run;
    try {
      await run;
    } finally {
      if (refreshInFlightPromiseRef.current === run) {
        refreshInFlightPromiseRef.current = null;
      }
      if (isMountedRef.current && !refreshInFlightPromiseRef.current) {
        setIsRefreshingPolls(false);
      }
    }
  }, []);

  // Auto-refresh logic
  useEffect(() => {
    if (!isAuthorized || !tgBotToken || activePolls.length === 0) return;

    const interval = setInterval(() => {
      void refreshPolls();
    }, 30000); // 30 seconds

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshPolls();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refreshPolls, isAuthorized, tgBotToken, activePolls.length]);

  const togglePaidStatus = async (pollId: string, summaryIndex: number, userIndex: number) => {
    if (!tgBotToken) return;
    
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll || !poll.sentSummaries) return;

    const summary = poll.sentSummaries[summaryIndex];
    const user = summary.users[userIndex];
    const newPaidStatus = !user.paid;

    // Update local state
    const nextPolls = activePolls.map(p => {
      if (p.id === pollId) {
        const nextSummaries = [...(p.sentSummaries || [])];
        const nextUsers = [...nextSummaries[summaryIndex].users];
        nextUsers[userIndex] = { ...nextUsers[userIndex], paid: newPaidStatus };
        
        // Rebuild or update the text preserving custom title and header
        let newText = toggleUserPaidInSummaryText(summary.text, user, newPaidStatus);
        if (!newText) {
          newText = buildSummaryMessageText(summary.text, nextUsers, summary.header);
        }

        const { header } = extractSummaryHeaderAndFooter(newText, nextUsers);
        
        nextSummaries[summaryIndex] = { 
          ...nextSummaries[summaryIndex], 
          users: nextUsers,
          text: newText,
          header: header || summary.header
        };
        
        return { ...p, sentSummaries: nextSummaries };
      }
      return p;
    });

    setActivePolls(nextPolls);
    const updatedPoll = nextPolls.find(p => p.id === pollId);
    if (updatedPoll) savePollToFirebase(updatedPoll);
    
    try {
      const updatedSummary = nextPolls.find(p => p.id === pollId)?.sentSummaries?.[summaryIndex];
      if (updatedSummary) {
        await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: updatedSummary.chatId,
            message_id: updatedSummary.messageId,
            text: updatedSummary.text,
            parse_mode: 'HTML'
          })
        });
      }
    } catch (err) {
      console.error('Failed to update Telegram message:', err);
    }
  };

  const updateUserPayment = async (pollId: string, summaryIndex: number, userIndex: number, updates: { total?: number; name?: string; username?: string }) => {
    if (!tgBotToken) return;
    
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll || !poll.sentSummaries) return;

    const summary = poll.sentSummaries[summaryIndex];
    const user = summary.users[userIndex];

    // Update local state
    const nextPolls = activePolls.map(p => {
      if (p.id === pollId) {
        const nextSummaries = [...(p.sentSummaries || [])];
        const nextUsers = [...nextSummaries[summaryIndex].users];
        
        // If name changes, we clear username and userId so it becomes just a manual name
        if (updates.name !== undefined && updates.name !== nextUsers[userIndex].name) {
          nextUsers[userIndex] = { 
            ...nextUsers[userIndex], 
            ...updates,
            username: undefined,
            userId: undefined
          };
        } else if (updates.username !== undefined) {
          nextUsers[userIndex] = { 
            ...nextUsers[userIndex], 
            ...updates,
            username: updates.username ? updates.username.replace('@', '') : undefined 
          };
        } else {
          nextUsers[userIndex] = { ...nextUsers[userIndex], ...updates };
        }
        
        // Rebuild preserving custom title and header
        const newText = buildSummaryMessageText(summary.text, nextUsers, summary.header);
        const { header } = extractSummaryHeaderAndFooter(newText, nextUsers);
        
        nextSummaries[summaryIndex] = { 
          ...nextSummaries[summaryIndex], 
          users: nextUsers,
          text: newText,
          header: header || summary.header
        };
        
        return { ...p, sentSummaries: nextSummaries };
      }
      return p;
    });

    setActivePolls(nextPolls);
    const updatedPoll = nextPolls.find(p => p.id === pollId);
    if (updatedPoll) savePollToFirebase(updatedPoll);
    
    try {
      const updatedSummary = nextPolls.find(p => p.id === pollId)?.sentSummaries?.[summaryIndex];
      if (updatedSummary) {
        await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: updatedSummary.chatId,
            message_id: updatedSummary.messageId,
            text: updatedSummary.text,
            parse_mode: 'HTML'
          })
        });
      }
    } catch (err) {
      console.error('Failed to update Telegram message:', err);
    }
  };

  const addSummaryUser = async (pollId: string, summaryIndex: number, name: string) => {
    if (!tgBotToken) return;
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll || !poll.sentSummaries) return;

    const summary = poll.sentSummaries[summaryIndex];
    const newUser = { name, total: 0, paid: false };

    const nextPolls = activePolls.map(p => {
      if (p.id === pollId) {
        const nextSummaries = [...(p.sentSummaries || [])];
        const nextUsers = [...nextSummaries[summaryIndex].users, newUser];
        
        const newText = buildSummaryMessageText(summary.text, nextUsers, summary.header);
        const { header } = extractSummaryHeaderAndFooter(newText, nextUsers);
        
        nextSummaries[summaryIndex] = { 
          ...nextSummaries[summaryIndex], 
          users: nextUsers, 
          text: newText,
          header: header || summary.header
        };
        return { ...p, sentSummaries: nextSummaries };
      }
      return p;
    });

    setActivePolls(nextPolls);
    const updatedPoll = nextPolls.find(p => p.id === pollId);
    if (updatedPoll) savePollToFirebase(updatedPoll);
    
    try {
      const updatedSummary = nextPolls.find(p => p.id === pollId)?.sentSummaries?.[summaryIndex];
      if (updatedSummary) {
        await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: updatedSummary.chatId, message_id: updatedSummary.messageId, text: updatedSummary.text, parse_mode: 'HTML' })
        });
      }
    } catch (err) { console.error('Failed to update Telegram message:', err); }
  };

  const removeSummaryUser = async (pollId: string, summaryIndex: number, userIndex: number) => {
    if (!tgBotToken) return;
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll || !poll.sentSummaries) return;

    const summary = poll.sentSummaries[summaryIndex];
    const nextPolls = activePolls.map(p => {
      if (p.id === pollId) {
        const nextSummaries = [...(p.sentSummaries || [])];
        const nextUsers = nextSummaries[summaryIndex].users.filter((_, idx) => idx !== userIndex);
        
        const newText = buildSummaryMessageText(summary.text, nextUsers, summary.header);
        const { header } = extractSummaryHeaderAndFooter(newText, nextUsers);
        
        nextSummaries[summaryIndex] = { 
          ...nextSummaries[summaryIndex], 
          users: nextUsers, 
          text: newText,
          header: header || summary.header
        };
        return { ...p, sentSummaries: nextSummaries };
      }
      return p;
    });

    setActivePolls(nextPolls);
    const updatedPoll = nextPolls.find(p => p.id === pollId);
    if (updatedPoll) savePollToFirebase(updatedPoll);
    
    try {
      const updatedSummary = nextPolls.find(p => p.id === pollId)?.sentSummaries?.[summaryIndex];
      if (updatedSummary) {
        await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: updatedSummary.chatId, message_id: updatedSummary.messageId, text: updatedSummary.text, parse_mode: 'HTML' })
        });
      }
    } catch (err) { console.error('Failed to update Telegram message:', err); }
  };

  const removePoll = async (id: string) => {
    const pollToRemove = activePolls.find(p => p.id === id);
    if (!pollToRemove) return;

    setLastRemovedPoll(pollToRemove);
    setActivePolls(prev => prev.filter(p => p.id !== id));
    
    // Save to deletedPolls in local storage as a safety fallback
    try {
      const existing = JSON.parse(localStorage.getItem('deletedPolls') || '[]');
      const updated = [pollToRemove, ...existing.filter((p: any) => p.id !== id)];
      localStorage.setItem('deletedPolls', JSON.stringify(updated));
    } catch (e) {}

    await softDeletePollToFirebase(pollToRemove);
  };

  const restorePoll = async (poll: ActivePoll) => {
    setIsRestoringPoll(true);
    try {
      await restorePollInFirebase(poll);
      
      // Update local storage deletedPolls
      try {
        const existing = JSON.parse(localStorage.getItem('deletedPolls') || '[]');
        const updated = existing.filter((p: any) => p.id !== poll.id);
        localStorage.setItem('deletedPolls', JSON.stringify(updated));
      } catch (e) {}

      // Add to active polls
      setActivePolls(prev => {
        if (prev.some(p => p.id === poll.id)) return prev;
        const next = [poll, ...prev];
        next.sort((a, b) => b.createdAt - a.createdAt);
        activePollsRef.current = next;
        return next;
      });

      setDeletedPolls(prev => prev.filter(p => p.id !== poll.id));
      if (lastRemovedPoll?.id === poll.id) {
        setLastRemovedPoll(null);
      }

      await refreshPolls({ waitForInFlight: true });
      return true;
    } catch (err: any) {
      console.error('Failed to restore poll:', err);
      alert(`Failed to restore poll: ${err.message}`);
      return false;
    } finally {
      setIsRestoringPoll(false);
    }
  };

  const permanentlyDeletePoll = async (id: string) => {
    try {
      await permanentlyDeletePollFromFirebase(id);
      setDeletedPolls(prev => prev.filter(p => p.id !== id));
      try {
        const existing = JSON.parse(localStorage.getItem('deletedPolls') || '[]');
        const updated = existing.filter((p: any) => p.id !== id);
        localStorage.setItem('deletedPolls', JSON.stringify(updated));
      } catch (e) {}
    } catch (err) {
      console.error('Failed to permanently delete poll', err);
    }
  };

  const restorePollFromTelegram = async (messageIdOrLink: string) => {
    const targetChatId = tgChatIdRef.current.trim() || v2SettingsRef.current.activeChatId.trim();
    if (!tgBotToken || !targetChatId) {
      alert('Telegram bot token or chat ID is missing. Please check your settings.');
      return false;
    }

    setIsRestoringPoll(true);
    try {
      // Parse message ID from link or input
      let targetMessageId: number;
      const cleanInput = messageIdOrLink.trim();
      if (cleanInput.includes('/')) {
        const segments = cleanInput.split('/').filter(Boolean);
        const lastSeg = segments[segments.length - 1];
        targetMessageId = parseInt(lastSeg, 10);
      } else {
        targetMessageId = parseInt(cleanInput, 10);
      }

      if (isNaN(targetMessageId) || targetMessageId <= 0) {
        throw new Error('Please enter a valid Telegram message ID (e.g. 123) or message link.');
      }

      // Forward message to inspect its poll data
      const forwardRes = await fetch(`https://api.telegram.org/bot${tgBotToken}/forwardMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: targetChatId,
          from_chat_id: targetChatId,
          message_id: targetMessageId,
          disable_notification: true
        })
      });

      if (!forwardRes.ok) {
        const errJson = await forwardRes.json();
        throw new Error(errJson.description || 'Could not find message in chat. Check if the message ID or link is correct.');
      }

      const forwardData = await forwardRes.json();
      const forwardedMsg = forwardData.result;

      // Delete the forwarded message copy immediately
      if (forwardedMsg?.message_id) {
        fetch(`https://api.telegram.org/bot${tgBotToken}/deleteMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: targetChatId,
            message_id: forwardedMsg.message_id
          })
        }).catch(() => {});
      }

      if (!forwardedMsg?.poll) {
        throw new Error(`The message at ID ${targetMessageId} is not a poll! Please make sure to link a poll message.`);
      }

      const tgPoll = forwardedMsg.poll;

      const restoredPoll: ActivePoll = {
        id: tgPoll.id,
        messageId: targetMessageId,
        chatId: targetChatId,
        question: tgPoll.question,
        options: tgPoll.options.map((opt: any) => ({
          text: opt.text,
          voter_count: opt.voter_count,
          price2h: defaultHourlyPrice * 2
        })),
        createdAt: forwardedMsg.forward_date ? forwardedMsg.forward_date * 1000 : Date.now(),
        isStopped: tgPoll.is_closed,
        totalVoterCount: tgPoll.total_voter_count,
        voterAnswers: {}
      };

      await savePollToFirebase(restoredPoll);
      
      // Update local state
      setActivePolls(prev => {
        const filtered = prev.filter(p => p.id !== restoredPoll.id);
        const next = [restoredPoll, ...filtered];
        next.sort((a, b) => b.createdAt - a.createdAt);
        activePollsRef.current = next;
        return next;
      });

      // Remove from deletedPolls if it was there
      setDeletedPolls(prev => prev.filter(p => p.id !== restoredPoll.id));

      await refreshPolls({ waitForInFlight: true });
      return true;
    } catch (err: any) {
      console.error('Failed to restore from Telegram:', err);
      alert(`Error restoring poll: ${err.message}`);
      return false;
    } finally {
      setIsRestoringPoll(false);
    }
  };

  const handleSaveEditedLineup = async (poll: ActivePoll, editingLineup: { index: number; text: string }) => {
    if (!tgBotToken || !poll.sentLineups) return false;
    
    setIsSavingLineup(true);
    try {
      const lineup = poll.sentLineups[editingLineup.index];
      
      const response = await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: lineup.chatId,
          message_id: lineup.messageId,
          text: editingLineup.text,
          parse_mode: 'HTML'
        })
      });
      
      if (!response.ok) throw new Error('Failed to edit message on Telegram');
      
      const pollId = poll.id;
      const nextPolls = activePolls.map(p => {
        if (p.id === pollId && p.sentLineups) {
          const nextLineups = [...p.sentLineups];
          nextLineups[editingLineup.index] = {
            ...nextLineups[editingLineup.index],
            text: editingLineup.text
          };
          return { ...p, sentLineups: nextLineups };
        }
        return p;
      });
      
      setActivePolls(nextPolls);
      const updatedPoll = nextPolls.find(p => p.id === pollId);
      if (updatedPoll) savePollToFirebase(updatedPoll);
      
      return true;
    } catch (err: any) {
      console.error('Failed to edit lineup:', err);
      return false;
    } finally {
      setIsSavingLineup(false);
    }
  };

  const handleSaveEditedSummary = async (poll: ActivePoll, editingSummary: { index: number; text: string }) => {
    if (!tgBotToken || !poll.sentSummaries || !poll.sentSummaries[editingSummary.index]) return false;
    
    setIsSavingSummary(true);
    try {
      const summary = poll.sentSummaries[editingSummary.index];
      
      const response = await fetch(`https://api.telegram.org/bot${tgBotToken}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: summary.chatId,
          message_id: summary.messageId,
          text: editingSummary.text,
          parse_mode: 'HTML'
        })
      });
      
      if (!response.ok) {
        const data = await response.json();
        if (!data.description?.includes('message is not modified')) {
          throw new Error(data.description || 'Failed to edit summary message on Telegram');
        }
      }
      
      const { header } = extractSummaryHeaderAndFooter(editingSummary.text, summary.users);
      const pollId = poll.id;
      const nextPolls = activePolls.map(p => {
        if (p.id === pollId && p.sentSummaries) {
          const nextSummaries = [...p.sentSummaries];
          nextSummaries[editingSummary.index] = {
            ...nextSummaries[editingSummary.index],
            text: editingSummary.text,
            header: header || nextSummaries[editingSummary.index].header
          };
          return { ...p, sentSummaries: nextSummaries };
        }
        return p;
      });
      
      setActivePolls(nextPolls);
      const updatedPoll = nextPolls.find(p => p.id === pollId);
      if (updatedPoll) savePollToFirebase(updatedPoll);
      
      return true;
    } catch (err: any) {
      console.error('Failed to edit summary:', err);
      return false;
    } finally {
      setIsSavingSummary(false);
    }
  };

  const handleTelegramMessageUpdated = (chatId: string, messageId: number, newText: string) => {
    let changed = false;
    const nextPolls = activePolls.map(p => {
      let pollChanged = false;
      let nextSummaries = p.sentSummaries;
      if (nextSummaries) {
        nextSummaries = nextSummaries.map(s => {
          if (String(s.chatId) === String(chatId) && Number(s.messageId) === Number(messageId)) {
            pollChanged = true;
            changed = true;
            const { header } = extractSummaryHeaderAndFooter(newText, s.users);
            return { ...s, text: newText, header: header || s.header };
          }
          return s;
        });
      }

      let nextLineups = p.sentLineups;
      if (nextLineups) {
        nextLineups = nextLineups.map(l => {
          if (String(l.chatId) === String(chatId) && Number(l.messageId) === Number(messageId)) {
            pollChanged = true;
            changed = true;
            return { ...l, text: newText };
          }
          return l;
        });
      }

      if (pollChanged) {
        return { ...p, sentSummaries: nextSummaries, sentLineups: nextLineups };
      }
      return p;
    });

    if (changed) {
      setActivePolls(nextPolls);
      nextPolls.forEach(p => {
        const original = activePolls.find(orig => orig.id === p.id);
        if (original && original !== p) {
          savePollToFirebase(p);
        }
      });
    }
  };

  const handleSendFinalLineups = async (poll: ActivePoll, previews: { optionIndex: number; text: string; users?: any[] }[]) => {
    const targetChatId =
      poll.chatId?.trim() || tgChatIdRef.current.trim() || v2SettingsRef.current.activeChatId.trim();
    if (!tgBotToken || !targetChatId) return;
    
    setIsSendingLineup(true);
    try {
      const newSummaries: SentSummary[] = [];
      const newLineups: SentLineup[] = [];
      
      for (const preview of previews) {
        const response = await fetch(`https://api.telegram.org/bot${tgBotToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: targetChatId,
            text: preview.text,
            parse_mode: 'HTML'
          })
        });
        
        if (!response.ok) throw new Error('Failed to send message to Telegram');
        const data = await response.json();
        
        if (preview.optionIndex === -1 && preview.users) {
          const { header } = extractSummaryHeaderAndFooter(preview.text, preview.users);
          newSummaries.push({
            messageId: data.result.message_id,
            chatId: data.result.chat.id,
            text: preview.text,
            header: header,
            users: preview.users,
            timestamp: Date.now()
          });
        } else {
          newLineups.push({
            optionIndex: preview.optionIndex,
            messageId: data.result.message_id,
            chatId: data.result.chat.id,
            text: preview.text,
            timestamp: Date.now()
          });
        }
      }

      const pollId = poll.id;
      const nextPolls = activePolls.map(p => {
        if (p.id === pollId) {
          return {
            ...p,
            sentSummaries: [...(p.sentSummaries || []), ...newSummaries],
            sentLineups: [...(p.sentLineups || []), ...newLineups]
          };
        }
        return p;
      });

      setActivePolls(nextPolls);
      const updatedPoll = nextPolls.find(p => p.id === pollId);
      if (updatedPoll) savePollToFirebase(updatedPoll);
      
      setLineupPreviews(null);
      return true;
    } catch (err: any) {
      console.error('Failed to send lineups:', err);
      return false;
    } finally {
      setIsSendingLineup(false);
    }
  };

  const prepareLineups = (poll: ActivePoll, targetVoterCounts: Record<number, number>, ignoreVoteLimit: boolean) => {
    if (!poll.voterAnswers) return;
    
    const allVoters = (Object.values(poll.voterAnswers) as VoterInfo[])
      .sort((a, b) => a.votedAt - b.votedAt);

    const previews: { optionIndex: number; text: string; users?: any[] }[] = [];
    const userCosts: { [userId: number]: { name: string; username?: string; total: number } } = {};
    let hasMissingPrices = false;

    for (let i = 0; i < poll.options.length; i++) {
      const option = poll.options[i];
      if (option.text.trim() === FALLBACK_OPTION_TEXT) {
        continue;
      }
      let optionVoters = allVoters.filter(v => v.optionIds.includes(i));

      // Respect manual reordering if it exists
      const order = poll.optionVoterOrder?.[i];
      if (order) {
        optionVoters.sort((a, b) => {
          const aIdx = order.indexOf(a.userId);
          const bIdx = order.indexOf(b.userId);
          if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
          if (aIdx !== -1) return -1;
          if (bIdx !== -1) return 1;
          return a.votedAt - b.votedAt;
        });
      }

      const targetCount = targetVoterCounts[i] || 12;

      // Only include the first targetVoterCount voters for each option
      const limitedVoters = optionVoters.slice(0, targetCount);

      if (limitedVoters.length >= targetCount || (ignoreVoteLimit && limitedVoters.length > 0)) {
        let message = `<b>${option.text}</b>\n\n`;
        
        const sessionPrice = option.price2h !== undefined 
          ? option.price2h
          : undefined;

        const pricePerVote = sessionPrice !== undefined 
          ? Math.ceil((sessionPrice / limitedVoters.length) / 0.5) * 0.5 
          : 0;

        limitedVoters.forEach((v, idx) => {
          const mention = v.username 
            ? `@${v.username}` 
            : `<a href="tg://user?id=${v.userId}">${v.name}</a>`;
          const displayName = v.username ? `${v.name} (${mention})` : mention;
          message += `${idx + 1}. ${displayName}\n`;

          if (!userCosts[v.userId]) {
            userCosts[v.userId] = { name: v.name, username: v.username, total: 0 };
          }
          if (sessionPrice !== undefined) {
            userCosts[v.userId].total += pricePerVote;
          } else {
            hasMissingPrices = true;
          }
        });
        previews.push({ optionIndex: i, text: message });
      }
    }

    if (Object.keys(userCosts).length > 0) {
      let summary = `${buildLegacySummaryHeader(v2Settings)}\n\n`;
      const sortedUsers = Object.entries(userCosts)
        .map(([userId, data]) => ({ userId: Number(userId), ...data }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const usersForSummary = sortedUsers.map(u => {
        const roundedTotal = u.total; // Already rounded per vote
        const mention = u.username 
          ? `@${u.username}` 
          : `<a href="tg://user?id=${u.userId}">${u.name}</a>`;
        
        const displayName = u.username ? `${u.name} (${mention})` : mention;
        const isOrganizer = isOrganizerPlayer(
          { telegramUserId: u.userId, username: u.username },
          v2Settings,
        );
        const statusEmoji = isOrganizer ? ' ✅' : ' ❌';
        summary += `${displayName}: <b>$${roundedTotal.toFixed(2)}</b>${statusEmoji}\n`;
        
        return {
          userId: u.userId,
          name: u.name,
          username: u.username,
          total: roundedTotal,
          paid: isOrganizer
        };
      });
      
      if (hasMissingPrices) {
        summary += `\n<i>⚠️ Note: Some sessions had missing price data. Totals might be incomplete.</i>`;
      }
      
      previews.push({ optionIndex: -1, text: summary, users: usersForSummary });
    }

    if (previews.length === 0) {
      alert(ignoreVoteLimit ? 'No sessions have any votes yet.' : 'No sessions have reached their required vote minimums yet.');
      return;
    }

    setLineupPreviews(previews);
  };

  const updateVoterAnswer = async (pollId: string, userId: number, newOptionIds: number[], newOptionVoterOrder?: { [optionId: number]: number[] }) => {
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll) return;
    
    if (!poll.isStopped) {
      console.warn("Manual updates can only happen on stopped polls.");
      return;
    }

    const updatedPoll = { ...poll };
    const currentVoterAnswers = { ...(updatedPoll.voterAnswers || {}) };
    
    if (currentVoterAnswers[userId]) {
      currentVoterAnswers[userId] = {
        ...currentVoterAnswers[userId],
        optionIds: newOptionIds
      };
    }
    
    updatedPoll.voterAnswers = currentVoterAnswers;
    if (newOptionVoterOrder) {
      updatedPoll.optionVoterOrder = newOptionVoterOrder;
    }
    await savePollToFirebase(updatedPoll);
  };

  const addVoterAnswer = async (pollId: string, voter: VoterInfo) => {
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll) return;

    if (!poll.isStopped) {
      console.warn("Manual updates can only happen on stopped polls.");
      return;
    }

    const updatedPoll = { ...poll };
    const currentVoterAnswers = { ...(updatedPoll.voterAnswers || {}) };
    
    currentVoterAnswers[voter.userId] = voter;
    
    updatedPoll.voterAnswers = currentVoterAnswers;
    await savePollToFirebase(updatedPoll);
  };

  const stopPoll = async (pollId: string) => {
    const poll = activePollsRef.current.find(p => p.id === pollId) ?? activePolls.find(p => p.id === pollId);
    if (!poll) return;

    const targetChatId =
      poll.chatId?.trim() || tgChatIdRef.current.trim() || v2SettingsRef.current.activeChatId.trim();

    try {
      const response = await fetch(`https://api.telegram.org/bot${tgBotToken}/stopPoll`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: targetChatId,
          message_id: poll.messageId
        })
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.description || 'Failed to stop poll on Telegram');
      }
    } catch (err: any) {
      console.error('Telegram API Error:', err);
      alert(`Failed to stop poll on Telegram: ${err.message}`);
      return;
    }

    // Wait for any in-flight sync and perform final refresh before snapshotting rawUpdates
    await refreshPolls({ waitForInFlight: true });

    // Build the poll from rawUpdates and store it in the polls collection
    const q = query(collection(db, 'rawUpdates'), where('pollId', '==', pollId));
    const snapshot = await getDocs(q);
    const updates = snapshot.docs.map(doc => doc.data());

    const finalVoterAnswers = replayLegacyVoterAnswers(updates);

    const updatedPoll = { 
      ...poll, 
      isStopped: true,
      voterAnswers: finalVoterAnswers
    };
    await savePollToFirebase(updatedPoll);
  };

  const updateVoterOrder = async (pollId: string, optionId: number, newVoterIds: number[]) => {
    const poll = activePolls.find(p => p.id === pollId);
    if (!poll) return;

    if (!poll.isStopped) {
      console.warn("Manual updates can only happen on stopped polls.");
      return;
    }

    const updatedPoll = { ...poll };
    updatedPoll.optionVoterOrder = {
      ...(updatedPoll.optionVoterOrder || {}),
      [optionId]: newVoterIds
    };
    await savePollToFirebase(updatedPoll);
  };

  const pollsWithAnswers = useMemo(() => activePolls.map(poll => {
    let voterAnswers = poll.voterAnswers || {};

    if (!poll.isStopped) {
      const updates = rawUpdatesByPoll[poll.id] || [];
      voterAnswers = replayLegacyVoterAnswers(updates);
    }

    const optionCounts: { [optionIndex: number]: number } = {};
    let totalVoterCount = 0;

    (Object.values(voterAnswers) as VoterInfo[]).forEach(voter => {
      totalVoterCount++;
      voter.optionIds.forEach(optId => {
        optionCounts[optId] = (optionCounts[optId] || 0) + 1;
      });
    });

    const updatedOptions = poll.options.map((opt, index) => ({
      ...opt,
      voter_count: optionCounts[index] || 0
    }));

    return {
      ...poll,
      options: updatedOptions,
      totalVoterCount,
      voterAnswers
    };
  }), [activePolls, rawUpdatesByPoll]);

  return {
    tgBotToken,
    setTgBotToken,
    tgChatId,
    setTgChatId,
    effectiveTgChatId,
    isSettingsLoaded,
    defaultHourlyPrice,
    setDefaultHourlyPrice,
    savedChats: v2Settings.savedChats,
    activePolls: pollsWithAnswers,
    isRefreshingPolls,
    isSendingPoll,
    sendPollError,
    setSendPollError,
    isSendingLineup,
    isSavingLineup,
    lineupPreviews,
    setLineupPreviews,
    handleSendPoll,
    refreshPolls,
    togglePaidStatus,
    updateUserPayment,
    addSummaryUser,
    removeSummaryUser,
    removePoll,
    deletedPolls,
    lastRemovedPoll,
    setLastRemovedPoll,
    isRestoringPoll,
    restorePoll,
    permanentlyDeletePoll,
    restorePollFromTelegram,
    handleSaveEditedLineup,
    handleSaveEditedSummary,
    isSavingSummary,
    handleTelegramMessageUpdated,
    handleSendFinalLineups,
    prepareLineups,
    updateVoterAnswer,
    addVoterAnswer,
    stopPoll,
    updateVoterOrder
  };
}
