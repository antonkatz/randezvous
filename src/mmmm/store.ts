import { MAX_RECORD_BYTES, type RoomConfig } from './protocol';
import {
  isGameRecord,
  isRoundReceipt,
  recordSize,
  roundReceiptSize,
  type GameRecord,
  type RoundReceipt,
} from './record';

const DB_NAME = 'mmmm';
const DB_VERSION = 3;
const RECORD_STORE = 'records';
const ROUND_RECEIPT_STORE = 'roundReceipts';
const DEAD_ROOM_STORE = 'deadRooms';
const REGISTRATION_STORE = 'registrations';
const MAX_STORED_RECORDS = 65_536;
export const MAX_STORED_RECORD_BYTES = 128 * 1024 * 1024;
export const MAX_STORED_ROUND_RECEIPTS = 65_536;
export const MAX_STORED_ROUND_RECEIPT_BYTES = 128 * 1024 * 1024;
const MAX_STORED_DEAD_ROOMS = 512;
let recordBytes = 0;
let recordCount = 0;
let roundReceiptBytes = 0;

export interface DeadRoomRecord {
  roomId: string;
  config: RoomConfig;
  deadAt: number;
}

interface RegistrationRecord {
  eventId: string;
  registeredAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RECORD_STORE)) {
        db.createObjectStore(RECORD_STORE, { keyPath: 'digest' });
      }
      if (!db.objectStoreNames.contains(ROUND_RECEIPT_STORE)) {
        const receipts = db.createObjectStore(ROUND_RECEIPT_STORE, { keyPath: 'id' });
        receipts.createIndex('endedAt', 'endedAt');
      }
      if (!db.objectStoreNames.contains(DEAD_ROOM_STORE)) {
        db.createObjectStore(DEAD_ROOM_STORE, { keyPath: 'roomId' });
      }
      if (!db.objectStoreNames.contains(REGISTRATION_STORE)) {
        db.createObjectStore(REGISTRATION_STORE, { keyPath: 'eventId' });
      }
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open MMMM storage.'));
    request.onsuccess = () => resolve(request.result);
  });
  return dbPromise;
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error ?? new Error('MMMM storage request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('MMMM storage write failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('MMMM storage write was aborted.'));
  });
}

function recordStorageSize(record: GameRecord): number {
  return new TextEncoder().encode(JSON.stringify(record)).length;
}

export async function loadRecords(): Promise<GameRecord[]> {
  const db = await openDb();
  const rows = (await request(
    db.transaction(RECORD_STORE, 'readonly').objectStore(RECORD_STORE).getAll(),
  )) as unknown[];
  const records = rows.filter(isGameRecord).sort((left, right) => right.endedAt - left.endedAt);
  const kept: GameRecord[] = [];
  const removed: string[] = [];
  let bytes = 0;
  for (const record of records) {
    const size = recordStorageSize(record);
    if (kept.length >= MAX_STORED_RECORDS || bytes + size > MAX_STORED_RECORD_BYTES) {
      removed.push(record.digest);
      continue;
    }
    kept.push(record);
    bytes += size;
  }
  if (removed.length > 0) {
    const tx = db.transaction(RECORD_STORE, 'readwrite');
    const store = tx.objectStore(RECORD_STORE);
    for (const digest of removed) store.delete(digest);
    await transactionDone(tx);
  }
  recordBytes = bytes;
  recordCount = kept.length;
  return kept;
}

export async function saveRecord(record: GameRecord): Promise<void> {
  if (recordSize(record) > MAX_RECORD_BYTES) {
    throw new Error('Game record is too large to store.');
  }
  const db = await openDb();
  const tx = db.transaction(RECORD_STORE, 'readwrite');
  const store = tx.objectStore(RECORD_STORE);
  const old = (await request(store.get(record.digest))) as GameRecord | undefined;
  store.put(record);
  await transactionDone(tx);
  const oldSize = old && isGameRecord(old) ? recordStorageSize(old) : 0;
  if (!old) recordCount += 1;
  recordBytes = Math.max(0, recordBytes - oldSize + recordStorageSize(record));
  await trimRecords();
}

async function trimRecords(): Promise<void> {
  if (recordCount <= MAX_STORED_RECORDS && recordBytes <= MAX_STORED_RECORD_BYTES) return;
  const db = await openDb();
  const rows = (await request(
    db.transaction(RECORD_STORE, 'readonly').objectStore(RECORD_STORE).getAll(),
  )) as unknown[];
  const records = rows.filter(isGameRecord).sort((left, right) => right.endedAt - left.endedAt);
  const kept: GameRecord[] = [];
  const removed: string[] = [];
  let bytes = 0;
  for (const record of records) {
    const size = recordStorageSize(record);
    if (kept.length >= MAX_STORED_RECORDS || bytes + size > MAX_STORED_RECORD_BYTES) {
      removed.push(record.digest);
      continue;
    }
    kept.push(record);
    bytes += size;
  }
  if (removed.length > 0) {
    const tx = db.transaction(RECORD_STORE, 'readwrite');
    const store = tx.objectStore(RECORD_STORE);
    for (const digest of removed) store.delete(digest);
    await transactionDone(tx);
  }
  recordBytes = bytes;
  recordCount = kept.length;
}

export async function loadRoundReceipts(): Promise<RoundReceipt[]> {
  const db = await openDb();
  const rows = (await request(
    db.transaction(ROUND_RECEIPT_STORE, 'readonly').objectStore(ROUND_RECEIPT_STORE).getAll(),
  )) as unknown[];
  const receipts = rows
    .filter(isRoundReceipt)
    .sort((left, right) => right.endedAt - left.endedAt);
  const kept: RoundReceipt[] = [];
  const removed: string[] = [];
  let bytes = 0;
  for (const receipt of receipts) {
    const size = roundReceiptSize(receipt);
    if (
      kept.length >= MAX_STORED_ROUND_RECEIPTS ||
      bytes + size > MAX_STORED_ROUND_RECEIPT_BYTES
    ) {
      removed.push(receipt.id);
      continue;
    }
    kept.push(receipt);
    bytes += size;
  }
  if (removed.length > 0) {
    const tx = db.transaction(ROUND_RECEIPT_STORE, 'readwrite');
    const store = tx.objectStore(ROUND_RECEIPT_STORE);
    for (const id of removed) store.delete(id);
    await transactionDone(tx);
  }
  roundReceiptBytes = bytes;
  return kept;
}

async function readRoundReceiptBytes(db: IDBDatabase): Promise<number> {
  const rows = (await request(
    db.transaction(ROUND_RECEIPT_STORE, 'readonly').objectStore(ROUND_RECEIPT_STORE).getAll(),
  )) as unknown[];
  return rows
    .filter(isRoundReceipt)
    .reduce((sum, receipt) => sum + roundReceiptSize(receipt), 0);
}

export async function saveRoundReceipts(receipts: readonly RoundReceipt[]): Promise<void> {
  if (receipts.length === 0) return;
  const db = await openDb();
  if (receipts.length <= 16) {
    const tx = db.transaction(ROUND_RECEIPT_STORE, 'readwrite');
    const store = tx.objectStore(ROUND_RECEIPT_STORE);
    const previous = await Promise.all(
      receipts.map((receipt) => request(store.get(receipt.id))),
    );
    let delta = 0;
    for (let index = 0; index < receipts.length; index += 1) {
      const receipt = receipts[index]!;
      const old = previous[index];
      delta += roundReceiptSize(receipt);
      if (isRoundReceipt(old)) delta -= roundReceiptSize(old);
      store.put(receipt);
    }
    await transactionDone(tx);
    roundReceiptBytes = Math.max(0, roundReceiptBytes + delta);
  } else {
    const tx = db.transaction(ROUND_RECEIPT_STORE, 'readwrite');
    const store = tx.objectStore(ROUND_RECEIPT_STORE);
    for (const receipt of receipts) store.put(receipt);
    await transactionDone(tx);
    roundReceiptBytes = await readRoundReceiptBytes(db);
  }
  await trimRoundReceipts();
}

async function trimRoundReceipts(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(ROUND_RECEIPT_STORE, 'readwrite');
  const done = transactionDone(tx);
  const store = tx.objectStore(ROUND_RECEIPT_STORE);
  const count = await request(store.count());
  if (count <= MAX_STORED_ROUND_RECEIPTS && roundReceiptBytes <= MAX_STORED_ROUND_RECEIPT_BYTES) {
    await done;
    return;
  }
  let remaining = count;
  let bytes = roundReceiptBytes;
  const cursorRequest = store.index('endedAt').openCursor();
  await new Promise<void>((resolve, reject) => {
    cursorRequest.onerror = () =>
      reject(cursorRequest.error ?? new Error('Could not trim round receipts.'));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (
        !cursor ||
        (remaining <= MAX_STORED_ROUND_RECEIPTS && bytes <= MAX_STORED_ROUND_RECEIPT_BYTES)
      ) {
        resolve();
        return;
      }
      bytes -= roundReceiptSize(cursor.value as RoundReceipt);
      remaining -= 1;
      cursor.delete();
      cursor.continue();
    };
  });
  roundReceiptBytes = Math.max(0, bytes);
  await done;
}

export async function deleteRecord(digest: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(RECORD_STORE, 'readwrite');
  const store = tx.objectStore(RECORD_STORE);
  const existing = (await request(store.get(digest))) as GameRecord | undefined;
  store.delete(digest);
  await transactionDone(tx);
  if (existing && isGameRecord(existing)) {
    recordBytes = Math.max(0, recordBytes - recordStorageSize(existing));
    recordCount = Math.max(0, recordCount - 1);
  }
}

export async function addRecordWitness(
  digest: string,
  author: string,
  signature: string,
): Promise<GameRecord | null> {
  const db = await openDb();
  const record = (await request(
    db.transaction(RECORD_STORE, 'readonly').objectStore(RECORD_STORE).get(digest),
  )) as GameRecord | undefined;
  if (!record || !isGameRecord(record)) return null;
  if (record.signatures.some((entry) => entry.author === author)) return record;
  const previousSize = recordStorageSize(record);
  record.signatures.push({ author, signature });
  const tx = db.transaction(RECORD_STORE, 'readwrite');
  tx.objectStore(RECORD_STORE).put(record);
  await transactionDone(tx);
  recordBytes = Math.max(0, recordBytes - previousSize + recordStorageSize(record));
  await trimRecords();
  return record;
}

export async function loadDeadRooms(): Promise<DeadRoomRecord[]> {
  const db = await openDb();
  const rows = (await request(
    db.transaction(DEAD_ROOM_STORE, 'readonly').objectStore(DEAD_ROOM_STORE).getAll(),
  )) as DeadRoomRecord[];
  return rows
    .filter(
      (row) =>
        Boolean(row) &&
        typeof row.roomId === 'string' &&
        typeof row.deadAt === 'number' &&
        Boolean(row.config) &&
        row.config.roomId === row.roomId,
    )
    .sort((left, right) => right.deadAt - left.deadAt);
}

export async function saveDeadRoom(record: DeadRoomRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(DEAD_ROOM_STORE, 'readwrite');
  tx.objectStore(DEAD_ROOM_STORE).put(record);
  await transactionDone(tx);
  const rows = (await request(
    db.transaction(DEAD_ROOM_STORE, 'readonly').objectStore(DEAD_ROOM_STORE).getAll(),
  )) as DeadRoomRecord[];
  if (rows.length <= MAX_STORED_DEAD_ROOMS) return;
  rows.sort((left, right) => left.deadAt - right.deadAt);
  const remove = rows.slice(0, rows.length - MAX_STORED_DEAD_ROOMS);
  const cleanup = db.transaction(DEAD_ROOM_STORE, 'readwrite');
  const store = cleanup.objectStore(DEAD_ROOM_STORE);
  for (const row of remove) store.delete(row.roomId);
  await transactionDone(cleanup);
}

export async function loadRegistrations(): Promise<Set<string>> {
  const db = await openDb();
  const rows = (await request(
    db.transaction(REGISTRATION_STORE, 'readonly').objectStore(REGISTRATION_STORE).getAll(),
  )) as RegistrationRecord[];
  return new Set(rows.map((row) => row.eventId));
}

export async function setRegistration(eventId: string, registered: boolean): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(REGISTRATION_STORE, 'readwrite');
  const store = tx.objectStore(REGISTRATION_STORE);
  if (registered) store.put({ eventId, registeredAt: Date.now() } satisfies RegistrationRecord);
  else store.delete(eventId);
  await transactionDone(tx);
}
