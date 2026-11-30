import type { CalibrationProfile, Player, Session } from '../types';

const DB_NAME = 'ReflexTestDB';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const PLAYERS = 'players';
const CALIBRATION_KEY = 'reflex.calibration.v2';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(PLAYERS)) db.createObjectStore(PLAYERS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const storage = {
  saveSession: (s: Session) => run(SESSIONS, 'readwrite', (st) => st.put(s)).then(() => undefined),
  getAllSessions: () =>
    run<Session[]>(SESSIONS, 'readonly', (st) => st.getAll()).then((xs) => xs.sort((a, b) => b.startedAt - a.startedAt)),
  deleteSession: (id: string) => run(SESSIONS, 'readwrite', (st) => st.delete(id)).then(() => undefined),
  getPlayers: () => run<Player[]>(PLAYERS, 'readonly', (st) => st.getAll()),
  savePlayers: (players: Player[]) =>
    run(PLAYERS, 'readwrite', (st) => {
      st.clear();
      players.forEach((p) => st.put(p));
    }).then(() => undefined),

  loadCalibration(): CalibrationProfile | null {
    try {
      const raw = localStorage.getItem(CALIBRATION_KEY);
      const c = raw ? (JSON.parse(raw) as CalibrationProfile) : null;
      return c?.version === 2 ? c : null;
    } catch {
      return null;
    }
  },
  saveCalibration(c: CalibrationProfile | null): void {
    if (c) localStorage.setItem(CALIBRATION_KEY, JSON.stringify(c));
    else localStorage.removeItem(CALIBRATION_KEY);
  }
};
