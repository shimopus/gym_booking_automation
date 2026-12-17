import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOWLISTED_EMAILS, FALLBACK_OPTION_TEXT } from './v2/constants';
import { useTelegram } from './hooks/useTelegram';

const {
  harness,
  mockAuth,
  mockSignIn,
  mockLogOut,
  mockOnAuthStateChanged,
  mockCollection,
  mockDoc,
  mockQuery,
  mockWhere,
  mockOnSnapshot,
  mockSetDoc,
  mockDeleteDoc,
  mockGetDoc,
  mockGetDocs,
  mockWriteBatch,
  mockRunTransaction,
} = vi.hoisted(() => {
  const docs = new Map<string, Record<string, any>>();
  const authListeners = new Set<(user: any) => void>();
  const snapshotListeners = new Map<
    string,
    Set<{ target: any; cb: (snap: any) => void }>
  >();

  const state = {
    authUser: null as any,
    deferSettingsSnapshot: false,
    failNextBatchCommit: null as Error | null,
    totalSnapshotSubscriptions: 0,
    activeSnapshotSubscriptions: 0,
  };

  const mockAuth = {
    get currentUser() {
      return state.authUser;
    },
  };

  const mockSignIn = vi.fn(async () => ({ user: state.authUser }));
  const mockLogOut = vi.fn(async () => {
    state.authUser = null;
    for (const cb of authListeners) cb(null);
  });

  const mockOnAuthStateChanged = vi.fn((_auth: any, cb: (user: any) => void) => {
    authListeners.add(cb);
    cb(state.authUser);
    return () => {
      authListeners.delete(cb);
    };
  });

  const mockCollection = vi.fn((_db: any, name: string) => ({
    __type: 'collection',
    path: name,
  }));

  const mockDoc = vi.fn((parent: any, ...rest: string[]) => {
    if (parent && parent.__type === 'collection') {
      const id = rest[0] ?? `auto_${Math.random().toString(36).slice(2)}`;
      return { __type: 'doc', path: `${parent.path}/${id}`, id };
    }
    const path = rest[1] ? `${rest[0]}/${rest[1]}` : rest[0];
    return { __type: 'doc', path, id: rest[1] ?? rest[0] };
  });

  const mockQuery = vi.fn((colRef: any, ...clauses: any[]) => ({
    __type: 'query',
    path: colRef.path,
    clauses,
  }));

  const mockWhere = vi.fn((field: string, op: string, value: any) => ({
    field,
    op,
    value,
  }));

  const buildSnapshot = (target: any) => {
    if (target.__type === 'doc') {
      const data = docs.get(target.path);
      return {
        exists: () => data !== undefined,
        data: () => (data !== undefined ? structuredClone(data) : undefined),
      };
    }

    const prefix = `${target.path}/`;
    const matching: Array<{ ref: { __type: 'doc'; path: string }; data: () => any }> = [];
    for (const [path, data] of docs.entries()) {
      if (!path.startsWith(prefix)) continue;
      const clauses = target.clauses ?? [];
      const matchesAll = clauses.every((clause: any) =>
        clause.op === '==' ? data[clause.field] === clause.value : true,
      );
      if (matchesAll) {
        matching.push({
          ref: { __type: 'doc', path },
          data: () => structuredClone(data),
        });
      }
    }
    return {
      empty: matching.length === 0,
      docs: matching,
    };
  };

  const emitForPaths = (changedPaths: Iterable<string>) => {
    const pathList = Array.from(changedPaths);
    for (const [key, listeners] of snapshotListeners.entries()) {
      const colPrefix = `${key.split('|')[0]}/`;
      for (const entry of listeners) {
        const t = entry.target;
        const shouldEmit = pathList.some((changedPath) =>
          t.__type === 'doc' ? t.path === changedPath : changedPath.startsWith(colPrefix),
        );
        if (shouldEmit) {
          entry.cb(buildSnapshot(t));
        }
      }
    }
  };

  const emitForPath = (changedPath: string) => {
    emitForPaths([changedPath]);
  };

  const getKey = (target: any) => {
    if (target.__type === 'query') {
      const clauseKey = (target.clauses ?? [])
        .map((c: any) => `${c.field}${c.op}${c.value}`)
        .join(',');
      return `${target.path}|${clauseKey}`;
    }
    return target.path;
  };

  const mockOnSnapshot = vi.fn((target: any, cb: (snap: any) => void) => {
    state.totalSnapshotSubscriptions += 1;
    state.activeSnapshotSubscriptions += 1;
    const key = getKey(target);
    let set = snapshotListeners.get(key);
    if (!set) {
      set = new Set();
      snapshotListeners.set(key, set);
    }
    const entry = { target, cb };
    set.add(entry);

    if (!(target.path === 'settings/telegram' && state.deferSettingsSnapshot)) {
      cb(buildSnapshot(target));
    }

    return () => {
      state.activeSnapshotSubscriptions -= 1;
      set?.delete(entry);
    };
  });

  const mockSetDoc = vi.fn(async (docRef: any, data: any, options?: { merge?: boolean }) => {
    const existing = options?.merge ? docs.get(docRef.path) ?? {} : {};
    docs.set(docRef.path, { ...existing, ...structuredClone(data) });
    emitForPath(docRef.path);
  });

  const mockDeleteDoc = vi.fn(async (docRef: any) => {
    docs.delete(docRef.path);
    emitForPath(docRef.path);
  });

  const mockGetDoc = vi.fn(async (docRef: any) => buildSnapshot(docRef));
  const mockGetDocs = vi.fn(async (q: any) => buildSnapshot(q));

  const mockWriteBatch = vi.fn(() => {
    const ops: Array<{ op: 'set' | 'delete'; path: string; data?: any }> = [];
    return {
      set: (docRef: any, data: any) => {
        ops.push({ op: 'set', path: docRef.path, data: structuredClone(data) });
      },
      delete: (docRef: any) => {
        ops.push({ op: 'delete', path: docRef.path });
      },
      commit: async () => {
        if (state.failNextBatchCommit) {
          const err = state.failNextBatchCommit;
          state.failNextBatchCommit = null;
          throw err;
        }
        const touched = new Set<string>();
        for (const item of ops) {
          if (item.op === 'set') {
            docs.set(item.path, item.data);
          } else {
            docs.delete(item.path);
          }
          touched.add(item.path);
        }
        emitForPaths(touched);
      },
    };
  });

  const mockRunTransaction = vi.fn(async (_db: any, fn: (tx: any) => Promise<any>) => {
    const tx = {
      get: async (docRef: any) => buildSnapshot(docRef),
      set: (docRef: any, data: any, options?: { merge?: boolean }) => {
        const existing = options?.merge ? docs.get(docRef.path) ?? {} : {};
        docs.set(docRef.path, { ...existing, ...structuredClone(data) });
        emitForPath(docRef.path);
      },
    };
    return fn(tx);
  });

  const harness = {
    docs,
    state,
    setAuthUser(user: any) {
      state.authUser = user;
      for (const cb of authListeners) {
        cb(user);
      }
    },
    emitDoc(path: string, data: Record<string, any> | undefined) {
      if (data === undefined) {
        docs.delete(path);
      } else {
        docs.set(path, structuredClone(data));
      }
      emitForPath(path);
    },
    reset() {
      docs.clear();
      authListeners.clear();
      snapshotListeners.clear();
      state.authUser = null;
      state.deferSettingsSnapshot = false;
      state.failNextBatchCommit = null;
      state.totalSnapshotSubscriptions = 0;
      state.activeSnapshotSubscriptions = 0;
    },
  };

  return {
    harness,
    mockAuth,
    mockSignIn,
    mockLogOut,
    mockOnAuthStateChanged,
    mockCollection,
    mockDoc,
    mockQuery,
    mockWhere,
    mockOnSnapshot,
    mockSetDoc,
    mockDeleteDoc,
    mockGetDoc,
    mockGetDocs,
    mockWriteBatch,
    mockRunTransaction,
  };
});

vi.mock('./firebase', () => ({
  db: { __type: 'db' },
  auth: mockAuth,
  signIn: mockSignIn,
  logOut: mockLogOut,
}));

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: mockOnAuthStateChanged,
}));

vi.mock('firebase/firestore', () => ({
  collection: mockCollection,
  doc: mockDoc,
  query: mockQuery,
  where: mockWhere,
  onSnapshot: mockOnSnapshot,
  setDoc: mockSetDoc,
  deleteDoc: mockDeleteDoc,
  addDoc: vi.fn(),
  getDoc: mockGetDoc,
  getDocs: mockGetDocs,
  writeBatch: mockWriteBatch,
  runTransaction: mockRunTransaction,
}));

import App from './App';

describe('Issue #28 Legacy App, useTelegram, & SettingsModal', () => {
  beforeEach(() => {
    harness.reset();
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal('alert', vi.fn());
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gates Firestore subscriptions and polling behind allowlisted verified Google auth', async () => {
    // 1. Signed out -> Sign-In screen, zero Firestore subscriptions
    harness.state.authUser = null;
    localStorage.setItem('tgBotToken', 'legacy-local-token');

    render(<App />);

    expect(await screen.findByRole('button', { name: /Sign In with Google/i })).toBeInTheDocument();
    expect(harness.state.totalSnapshotSubscriptions).toBe(0);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 2. Non-allowlisted email -> Access Restricted, zero Firestore subscriptions
    act(() => {
      harness.setAuthUser({
        uid: 'uid-outsider',
        email: 'outsider@example.com',
        emailVerified: true,
        displayName: 'Outsider',
      });
    });

    expect(await screen.findByRole('heading', { name: 'Access Restricted' })).toBeInTheDocument();
    expect(harness.state.totalSnapshotSubscriptions).toBe(0);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // 3. Unverified allowlisted email -> Access Restricted, zero Firestore subscriptions
    act(() => {
      harness.setAuthUser({
        uid: 'uid-unverified',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: false,
        displayName: 'Organizer',
      });
    });

    expect(await screen.findByText(/A verified Google email address is required/i)).toBeInTheDocument();
    expect(harness.state.totalSnapshotSubscriptions).toBe(0);

    // 4. Verified allowlisted email -> mounts Legacy workspace and subscribes
    act(() => {
      harness.setAuthUser({
        uid: 'uid-org',
        email: ALLOWLISTED_EMAILS[0],
        emailVerified: true,
        displayName: 'Organizer',
      });
    });

    expect(await screen.findByRole('button', { name: /Active Polls/i })).toBeInTheDocument();
    expect(harness.state.activeSnapshotSubscriptions).toBeGreaterThan(0);
  });

  it('signing out clears local state, aborts in-flight getUpdates, and halts polling intervals', async () => {
    vi.useFakeTimers();

    harness.state.authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };
    harness.docs.set('settings/telegram', {
      tgBotToken: 'bot-token',
      tgChatId: '-1001234567890',
      lastUpdateId: 50,
    });
    harness.docs.set('polls/poll_1', {
      id: 'poll_1',
      messageId: 10,
      chatId: '-1001234567890',
      question: 'Thursday Court?',
      options: [{ text: 'Thu 8PM | VB1', price2h: 220 }],
      createdAt: 1_700_000_000_000,
      isStopped: false,
      voterAnswers: {},
    });

    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (value: any) => void;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // Initial tab effect triggers refreshPolls -> getUpdates in flight
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    // Sign out while getUpdates is still in flight
    act(() => {
      harness.setAuthUser(null);
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(harness.state.activeSnapshotSubscriptions).toBe(0);

    // Even if the fetch promise resolves late, rawUpdates and lastUpdateId must NOT be updated
    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({
          ok: true,
          result: [
            {
              update_id: 51,
              poll_answer: {
                poll_id: 'poll_1',
                user: { id: 901, first_name: 'Bob' },
                option_ids: [0],
              },
            },
          ],
        }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(harness.docs.has('rawUpdates/51')).toBe(false);
    expect(harness.docs.get('settings/telegram')?.lastUpdateId).toBe(50);

    // Advancing 30s interval after sign-out must NOT trigger another fetch
    await act(async () => {
      vi.advanceTimersByTime(65_000);
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never advances lastUpdateId when rawUpdates write fails, enforces MAX_PAGES_PER_SYNC = 50, skips deleted-poll resurrection, and handles anonymous poll_answer safely', async () => {
    const authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };
    harness.state.authUser = authUser;
    harness.docs.set('settings/telegram', {
      tgBotToken: 'bot-token',
      tgChatId: '-1001234567890',
      lastUpdateId: 50,
    });
    harness.docs.set('polls/poll_1', {
      id: 'poll_1',
      messageId: 10,
      chatId: '-1001234567890',
      question: 'Thursday Court?',
      options: [{ text: 'Thu 8PM | VB1', price2h: 220 }],
      createdAt: 1_700_000_000_000,
      isStopped: false,
      voterAnswers: {},
    });

    // 1. Failed rawUpdates write must prevent advancing lastUpdateId
    harness.state.failNextBatchCommit = new Error('Firestore offline');
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        result: [
          {
            update_id: 51,
            poll_answer: {
              poll_id: 'poll_1',
              user: { id: 101, first_name: 'Alice' },
              option_ids: [0],
            },
          },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useTelegram(authUser, true));
    await waitFor(() => expect(result.current.isSettingsLoaded).toBe(true));

    await act(async () => {
      await result.current.refreshPolls();
    });

    expect(harness.docs.get('settings/telegram')?.lastUpdateId).toBe(50);
    expect(mockRunTransaction).not.toHaveBeenCalled();

    // 2. Unknown/deleted poll updates are never resurrected, and anonymous/malformed poll_answers do not crash
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        result: [
          {
            update_id: 52,
            poll: {
              id: 'deleted_poll_99',
              question: 'Ghost Poll',
              options: [{ text: 'Opt 1', voter_count: 1 }],
              total_voter_count: 1,
              is_closed: false,
            },
          },
          {
            update_id: 53,
            poll_answer: {
              poll_id: 'poll_1',
              voter_chat: { id: -1001111111111, title: 'Channel Voter' },
              option_ids: [0],
            },
          },
          {
            update_id: 54,
            poll_answer: {
              poll_id: 'poll_1',
              option_ids: [0],
            },
          },
        ],
      }),
    }));

    await act(async () => {
      await result.current.refreshPolls();
    });

    expect(harness.docs.has('polls/deleted_poll_99')).toBe(false);
    expect(harness.docs.get('settings/telegram')?.lastUpdateId).toBe(54);
    expect(result.current.activePolls[0].voterAnswers?.[-1001111111111]?.name).toBe('Channel Voter');

    // 3. MAX_PAGES_PER_SYNC = 50 caps runaway pagination
    let nextId = 100;
    fetchMock.mockImplementation(async () => {
      const batch = Array.from({ length: 100 }, () => ({
        update_id: nextId++,
        poll_answer: {
          poll_id: 'poll_1',
          user: { id: 202, first_name: 'Bob' },
          option_ids: [0],
        },
      }));
      return {
        ok: true,
        json: async () => ({ ok: true, result: batch }),
      };
    });

    fetchMock.mockClear();
    await act(async () => {
      await result.current.refreshPolls();
    });

    expect(fetchMock).toHaveBeenCalledTimes(50);
  });

  it('serializes overlapping syncs, waits for in-flight on stopPoll using poll.chatId, and aborts on unmount', async () => {
    const authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };
    harness.state.authUser = authUser;
    harness.docs.set('settings/telegram', {
      tgBotToken: 'bot-token',
      tgChatId: '-1001111111111',
      lastUpdateId: 10,
    });
    harness.docs.set('polls/poll_mirrored', {
      id: 'poll_mirrored',
      messageId: 42,
      chatId: '-1002222222222',
      question: 'Friday Court?',
      options: [{ text: 'Fri 8PM | VB2', price2h: 220 }],
      createdAt: 1_700_000_000_000,
      isStopped: false,
      voterAnswers: {},
    });

    let resolveFirstGetUpdates!: (val: any) => void;
    let firstSignal: AbortSignal | undefined;
    let getUpdatesCount = 0;
    const stopPollBodies: any[] = [];

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/getUpdates')) {
        getUpdatesCount += 1;
        if (getUpdatesCount === 1) {
          firstSignal = init?.signal ?? undefined;
          return new Promise((resolve) => {
            resolveFirstGetUpdates = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            result: [
              {
                update_id: 12,
                poll_answer: {
                  poll_id: 'poll_mirrored',
                  user: { id: 303, first_name: 'Cara' },
                  option_ids: [0],
                },
              },
            ],
          }),
        });
      }
      if (url.includes('/stopPoll')) {
        stopPollBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return Promise.resolve({
          ok: true,
          json: async () => ({ ok: true, result: { is_closed: true } }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, result: [] }) });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result, unmount } = renderHook(() => useTelegram(authUser, true));
    await waitFor(() => expect(result.current.isSettingsLoaded).toBe(true));

    // Start first refresh (stays in flight)
    let firstRefreshPromise!: Promise<void>;
    act(() => {
      firstRefreshPromise = result.current.refreshPolls();
    });
    await waitFor(() => expect(getUpdatesCount).toBe(1));

    // Non-waiting concurrent refresh must skip without calling getUpdates
    await act(async () => {
      await result.current.refreshPolls();
    });
    expect(getUpdatesCount).toBe(1);

    // stopPoll must wait for in-flight refreshPolls before starting its final sync, and target poll.chatId
    let stopPromise!: Promise<void>;
    act(() => {
      stopPromise = result.current.stopPoll('poll_mirrored');
    });

    await waitFor(() => expect(stopPollBodies).toHaveLength(1));
    expect(stopPollBodies[0]).toEqual({
      chat_id: '-1002222222222',
      message_id: 42,
    });
    expect(getUpdatesCount).toBe(1);

    // Complete first getUpdates -> stopPoll's waitForInFlight sync runs next (getUpdates #2)
    await act(async () => {
      resolveFirstGetUpdates({
        ok: true,
        json: async () => ({
          ok: true,
          result: [
            {
              update_id: 11,
              poll_answer: {
                poll_id: 'poll_mirrored',
                user: { id: 301, first_name: 'Alice' },
                option_ids: [0],
              },
            },
          ],
        }),
      });
      await firstRefreshPromise;
      await stopPromise;
    });

    expect(getUpdatesCount).toBe(2);
    expect(harness.docs.get('polls/poll_mirrored')?.isStopped).toBe(true);
    expect(Object.keys(harness.docs.get('polls/poll_mirrored')?.voterAnswers ?? {})).toEqual([
      '301',
      '303',
    ]);

    // Unmount while a new getUpdates is in flight -> signal aborts cleanly
    let unmountSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
      unmountSignal = init?.signal ?? undefined;
      return new Promise(() => {});
    });
    // Re-open poll for refreshPolls
    harness.emitDoc('polls/poll_mirrored', {
      ...harness.docs.get('polls/poll_mirrored'),
      isStopped: false,
    });
    act(() => {
      void result.current.refreshPolls();
    });
    await waitFor(() => expect(unmountSignal).toBeDefined());
    expect(unmountSignal?.aborted).toBe(false);
    unmount();
    expect(unmountSignal?.aborted).toBe(true);
    expect(firstSignal?.aborted).toBe(false);
  });

  it('guards Legacy Settings against saving before Firestore loads, handles missing docSnap, and reflects remote clears', async () => {
    harness.state.authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };
    harness.state.deferSettingsSnapshot = true;

    render(<App />);

    // Open Settings before settings/telegram has loaded
    fireEvent.click(await screen.findByTitle('Settings'));
    const saveButton = screen.getByRole('button', { name: /Save & Close/i });
    expect(saveButton).toBeDisabled();
    fireEvent.click(saveButton);
    expect(mockSetDoc).not.toHaveBeenCalled();

    // Emit non-existent settings/telegram doc -> isSettingsLoaded becomes true
    act(() => {
      harness.emitDoc('settings/telegram', undefined);
    });
    expect(screen.getByRole('button', { name: /Save & Close/i })).not.toBeDisabled();

    // Emit remote token + chatId, then clear them remotely
    act(() => {
      harness.emitDoc('settings/telegram', {
        tgBotToken: 'remote-token',
        tgChatId: '-1001234567890',
        lastUpdateId: 5,
      });
    });
    expect((screen.getByLabelText('Bot Token') as HTMLInputElement).value).toBe('remote-token');
    expect((screen.getByLabelText('Chat ID') as HTMLInputElement).value).toBe('-1001234567890');

    act(() => {
      harness.emitDoc('settings/telegram', {
        tgBotToken: '',
        tgChatId: '',
        lastUpdateId: 5,
      });
    });
    expect((screen.getByLabelText('Bot Token') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Chat ID') as HTMLInputElement).value).toBe('');
  });

  it('falls back to v2Settings.activeChatId and excludes FALLBACK_OPTION_TEXT from Legacy prepareLineups', async () => {
    const authUser = {
      uid: 'uid-org',
      email: ALLOWLISTED_EMAILS[0],
      emailVerified: true,
      displayName: 'Organizer',
    };
    harness.state.authUser = authUser;
    harness.docs.set('settings/telegram', {
      tgBotToken: 'bot-token',
      tgChatId: '',
      lastUpdateId: 10,
    });
    harness.docs.set('v2Settings/app', {
      activeChatId: '-1001234567890',
      savedChats: [{ id: '-1001234567890', label: 'Main Group' }],
      defaultHourlyRate: 110,
    });
    harness.docs.set('polls/poll_fallback', {
      id: 'poll_fallback',
      messageId: 88,
      question: 'Single Session Poll?',
      options: [
        { text: 'Thu 8PM | VB1', price2h: 220 },
        { text: FALLBACK_OPTION_TEXT },
      ],
      createdAt: 1_700_000_000_000,
      isStopped: true,
      voterAnswers: {
        101: { userId: 101, name: 'Alice', optionIds: [0], votedAt: 1 },
        102: { userId: 102, name: 'Bob', optionIds: [1], votedAt: 2 },
      },
    });

    const { result } = renderHook(() => useTelegram(authUser, true));
    await waitFor(() => expect(result.current.isSettingsLoaded).toBe(true));
    expect(result.current.effectiveTgChatId).toBe('-1001234567890');

    act(() => {
      result.current.prepareLineups(result.current.activePolls[0], { 0: 12, 1: 12 }, true);
    });

    await waitFor(() => expect(result.current.lineupPreviews).not.toBeNull());
    const previews = result.current.lineupPreviews!;
    expect(previews.some((p) => p.optionIndex === 1)).toBe(false);
    expect(previews.find((p) => p.optionIndex === 0)?.text).toContain('Alice');

    const summaryPreview = previews.find((p) => p.optionIndex === -1);
    expect(summaryPreview?.users?.map((u: any) => u.name)).toEqual(['Alice']);
    expect(summaryPreview?.text).not.toContain('missing price data');

    // Sending final lineups falls back to effectiveTgChatId when poll.chatId is absent
    const sentBodies: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          ok: true,
          json: async () => ({
            ok: true,
            result: { message_id: 900 + sentBodies.length, chat: { id: '-1001234567890' } },
          }),
        };
      }),
    );

    await act(async () => {
      await result.current.handleSendFinalLineups(result.current.activePolls[0], previews);
    });
    expect(sentBodies.every((body) => body.chat_id === '-1001234567890')).toBe(true);
  });
});
