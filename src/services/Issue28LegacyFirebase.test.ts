import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockDoc,
  mockCollection,
  mockQuery,
  mockWhere,
  mockSetDoc,
  mockDeleteDoc,
  mockGetDoc,
  mockGetDocs,
  mockWriteBatch,
  mockRunTransaction,
  firestoreState,
  mockAuth,
} = vi.hoisted(() => {
  const state = {
    docs: new Map<string, Record<string, any>>(),
    failNextBatchCommit: null as Error | null,
    batchCommits: [] as Array<{ op: 'set' | 'delete'; path: string; data?: any }[]>,
  };

  const mockAuth = {
    currentUser: { uid: 'uid-1', email: 'organizer@example.com', emailVerified: true } as any,
  };

  const makePath = (colOrPath: string, id?: string) => (id ? `${colOrPath}/${id}` : colOrPath);

  const mockDoc = vi.fn((parent: any, ...rest: string[]) => {
    if (parent && parent.__type === 'collection') {
      const id = rest[0] ?? `auto_${Math.random().toString(36).slice(2)}`;
      return { __type: 'doc', path: `${parent.path}/${id}`, id };
    }
    const path = makePath(rest[0], rest[1]);
    return { __type: 'doc', path, id: rest[1] ?? rest[0] };
  });

  const mockCollection = vi.fn((_db: any, name: string) => ({
    __type: 'collection',
    path: name,
  }));

  const mockQuery = vi.fn((colRef: any, ...clauses: any[]) => ({
    __type: 'query',
    collectionPath: colRef.path,
    clauses,
  }));

  const mockWhere = vi.fn((field: string, op: string, value: any) => ({
    field,
    op,
    value,
  }));

  const mockSetDoc = vi.fn(async (docRef: any, data: any, options?: { merge?: boolean }) => {
    const existing = options?.merge ? state.docs.get(docRef.path) ?? {} : {};
    state.docs.set(docRef.path, { ...existing, ...structuredClone(data) });
  });

  const mockDeleteDoc = vi.fn(async (docRef: any) => {
    state.docs.delete(docRef.path);
  });

  const mockGetDoc = vi.fn(async (docRef: any) => {
    const data = state.docs.get(docRef.path);
    return {
      exists: () => data !== undefined,
      data: () => (data !== undefined ? structuredClone(data) : undefined),
    };
  });

  const mockGetDocs = vi.fn(async (q: any) => {
    const matching: Array<{ ref: { __type: 'doc'; path: string }; data: () => any }> = [];
    for (const [path, data] of state.docs.entries()) {
      if (!path.startsWith(`${q.collectionPath}/`)) continue;
      const matchesAll = (q.clauses ?? []).every((clause: any) =>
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
  });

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
        state.batchCommits.push(ops);
        if (state.failNextBatchCommit) {
          const err = state.failNextBatchCommit;
          state.failNextBatchCommit = null;
          throw err;
        }
        for (const item of ops) {
          if (item.op === 'set') {
            state.docs.set(item.path, item.data);
          } else {
            state.docs.delete(item.path);
          }
        }
      },
    };
  });

  const mockRunTransaction = vi.fn(async (_db: any, fn: (tx: any) => Promise<any>) => {
    const tx = {
      get: async (docRef: any) => mockGetDoc(docRef),
      set: (docRef: any, data: any, options?: { merge?: boolean }) => {
        const existing = options?.merge ? state.docs.get(docRef.path) ?? {} : {};
        state.docs.set(docRef.path, { ...existing, ...structuredClone(data) });
      },
    };
    return fn(tx);
  });

  return {
    mockDoc,
    mockCollection,
    mockQuery,
    mockWhere,
    mockSetDoc,
    mockDeleteDoc,
    mockGetDoc,
    mockGetDocs,
    mockWriteBatch,
    mockRunTransaction,
    firestoreState: state,
    mockAuth,
  };
});

vi.mock('../firebase', () => ({
  db: { __type: 'db' },
  auth: mockAuth,
}));

vi.mock('firebase/firestore', () => ({
  collection: mockCollection,
  doc: mockDoc,
  setDoc: mockSetDoc,
  deleteDoc: mockDeleteDoc,
  addDoc: vi.fn(),
  query: mockQuery,
  where: mockWhere,
  getDoc: mockGetDoc,
  getDocs: mockGetDocs,
  writeBatch: mockWriteBatch,
  runTransaction: mockRunTransaction,
}));

import {
  permanentlyDeletePollFromFirebase,
  saveLastUpdateId,
  saveRawUpdatesToFirebase,
} from './firebaseService';

describe('Issue #28 Legacy firebaseService', () => {
  beforeEach(() => {
    firestoreState.docs.clear();
    firestoreState.failNextBatchCommit = null;
    firestoreState.batchCommits = [];
    mockAuth.currentUser = {
      uid: 'uid-1',
      email: 'organizer@example.com',
      emailVerified: true,
    };
    vi.clearAllMocks();
  });

  it('saveLastUpdateId uses runTransaction and enforces monotonic Math.max(existing, id)', async () => {
    firestoreState.docs.set('settings/telegram', {
      tgBotToken: 'bot-token',
      lastUpdateId: 500,
    });

    await saveLastUpdateId(450);

    expect(mockRunTransaction).toHaveBeenCalledTimes(1);
    expect(firestoreState.docs.get('settings/telegram')?.lastUpdateId).toBe(500);

    await saveLastUpdateId(600);
    expect(mockRunTransaction).toHaveBeenCalledTimes(2);
    expect(firestoreState.docs.get('settings/telegram')?.lastUpdateId).toBe(600);
  });

  it('saveRawUpdatesToFirebase chunks batches and rethrows Firestore write errors instead of swallowing them', async () => {
    const manyUpdates = Array.from({ length: 460 }, (_, idx) => ({
      update_id: 1000 + idx,
      poll_answer: {
        poll_id: 'poll_1',
        user: { id: 100 + idx, first_name: 'Player' },
        option_ids: [0],
      },
    }));

    await saveRawUpdatesToFirebase(manyUpdates);
    expect(firestoreState.batchCommits).toHaveLength(2);
    expect(firestoreState.batchCommits[0]).toHaveLength(450);
    expect(firestoreState.batchCommits[1]).toHaveLength(10);
    expect(firestoreState.docs.get('rawUpdates/1000')?.pollId).toBe('poll_1');

    firestoreState.failNextBatchCommit = new Error('Firestore permission denied');
    await expect(
      saveRawUpdatesToFirebase([{ update_id: 2000, poll_answer: { poll_id: 'poll_1', option_ids: [0] } }]),
    ).rejects.toThrow('Firestore permission denied');
  });

  it('permanentlyDeletePollFromFirebase deletes legacy polls/deletedPolls but preserves rawUpdates when v2Polls/{pollId} exists', async () => {
    firestoreState.docs.set('polls/poll_v2', { id: 'poll_v2', question: 'V2 Poll' });
    firestoreState.docs.set('deletedPolls/poll_v2', { id: 'poll_v2', question: 'V2 Poll' });
    firestoreState.docs.set('v2Polls/poll_v2', { id: 'poll_v2', stage: 'live', archived: false });
    firestoreState.docs.set('rawUpdates/101', { update_id: 101, pollId: 'poll_v2' });

    firestoreState.docs.set('deletedPolls/poll_legacy_only', { id: 'poll_legacy_only' });
    firestoreState.docs.set('rawUpdates/102', { update_id: 102, pollId: 'poll_legacy_only' });

    await permanentlyDeletePollFromFirebase('poll_v2');

    expect(firestoreState.docs.has('polls/poll_v2')).toBe(false);
    expect(firestoreState.docs.has('deletedPolls/poll_v2')).toBe(false);
    expect(firestoreState.docs.has('v2Polls/poll_v2')).toBe(true);
    expect(firestoreState.docs.has('rawUpdates/101')).toBe(true);

    await permanentlyDeletePollFromFirebase('poll_legacy_only');

    expect(firestoreState.docs.has('deletedPolls/poll_legacy_only')).toBe(false);
    expect(firestoreState.docs.has('rawUpdates/102')).toBe(false);
  });
});
