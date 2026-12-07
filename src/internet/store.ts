import { createIdentity } from './crypto';
import { isCanonicalId, randomTransferId } from './ids';
import { NICKNAME_MAX_LENGTH, normalizeNickname } from './nickname';
import {
  MAX_STORED_RELAY_SEEN,
  selectRelaySeenEntries,
  type RelayCounterState,
  type RelaySeenEntry,
} from './relay-stats';
import type {
  BanRecord,
  Envelope,
  MaskRecord,
  MaskState,
  MaskVerificationRecord,
  PeerRecord,
  PinRecord,
  StoredIdentity,
  VerificationRecord,
} from './types';

const DB_NAME = 'rdz';
const DB_VERSION = 5;
const LEGACY_IDENTITY_STORE = 'identity';
const MASK_STORE = 'masks';
const META_STORE = 'meta';
const VERIFICATION_STORE = 'verification';
const MASK_VERIFICATION_STORE = 'maskVerification';
const PIN_STORE = 'pins';
const MESSAGE_STORE = 'messages';
const PEER_STORE = 'peerRegistry';
const RELAY_COUNTER_STORE = 'relayCounter';
const RELAY_SEEN_STORE = 'relaySeen';
const BAN_STORE = 'bans';
export const MAX_BANS = 1024;
const RELAY_COUNTER_ID = 'browser';
const PEER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PEER_RECORDS = 512;
// GOING is the only persisted application message. A week-long horizon plus a
// small, strict payload keeps each row tiny; this cap bounds the number of
// throwaway identities that can fill the profile's storage.
const MAX_STORED_ENVELOPES = 512;
const MAX_STORED_ENVELOPE_BYTES = 32 * 1024;

interface MetaRecord {
  key: string;
  value: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let persistenceRequested = false;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LEGACY_IDENTITY_STORE)) {
        db.createObjectStore(LEGACY_IDENTITY_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(MASK_STORE)) {
        db.createObjectStore(MASK_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(VERIFICATION_STORE)) {
        db.createObjectStore(VERIFICATION_STORE, { keyPath: 'humanId' });
      }
      if (!db.objectStoreNames.contains(MASK_VERIFICATION_STORE)) {
        db.createObjectStore(MASK_VERIFICATION_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PIN_STORE)) {
        db.createObjectStore(PIN_STORE, { keyPath: 'channelId' });
      }
      if (!db.objectStoreNames.contains(MESSAGE_STORE)) {
        db.createObjectStore(MESSAGE_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PEER_STORE)) {
        db.createObjectStore(PEER_STORE, { keyPath: 'humanId' });
      }
      if (!db.objectStoreNames.contains(RELAY_COUNTER_STORE)) {
        db.createObjectStore(RELAY_COUNTER_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(RELAY_SEEN_STORE)) {
        db.createObjectStore(RELAY_SEEN_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BAN_STORE)) {
        db.createObjectStore(BAN_STORE, { keyPath: 'humanId' });
      }
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open local storage.'));
    request.onsuccess = () => resolve(request.result);
  });
  return dbPromise;
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error ?? new Error('Local storage request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Local storage write failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Local storage write was aborted.'));
  });
}

async function readMeta(key: string): Promise<string | null> {
  const db = await openDb();
  const record = (await request(
    db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get(key),
  )) as MetaRecord | undefined;
  return record?.value ?? null;
}

async function writeMeta(key: string, value: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(META_STORE, 'readwrite');
  tx.objectStore(META_STORE).put({ key, value } satisfies MetaRecord);
  await transactionDone(tx);
}

export async function createMaskRecord(): Promise<MaskRecord> {
  const identity: StoredIdentity = await createIdentity();
  return {
    ...identity,
    id: `mask-${randomTransferId()}`,
    createdAt: Date.now(),
    verifiedOnlySignalling: false,
  };
}

export async function loadMaskState(): Promise<MaskState> {
  if (!persistenceRequested) {
    persistenceRequested = true;
    // Persistence is best effort. Firefox can leave this request pending until
    // the user answers a permission prompt, so never gate startup on it.
    try {
      void Promise.resolve(navigator.storage?.persist?.()).catch(() => undefined);
    } catch {
      // A synchronous storage failure is also non-fatal.
    }
  }
  const db = await openDb();
  let masks = (await request(
    db.transaction(MASK_STORE, 'readonly').objectStore(MASK_STORE).getAll(),
  )) as MaskRecord[];
  masks.sort((left, right) => left.createdAt - right.createdAt);

  // The preference lives on the mask, so each identity keeps its own privacy
  // policy. Older mask records predate the switch and default to the existing
  // permissionless mesh behaviour without a schema migration.
  if (masks.some((mask) => typeof mask.verifiedOnlySignalling !== 'boolean')) {
    masks = masks.map((mask) => ({
      ...mask,
      verifiedOnlySignalling: mask.verifiedOnlySignalling ?? false,
    }));
    for (const mask of masks) await saveMask(mask);
  }

  if (masks.length === 0) {
    masks = [await migrateLegacyIdentity()];
    await saveMask(masks[0]!);
  }

  let activeMaskId = await readMeta('activeMaskId');
  if (!activeMaskId || !masks.some((mask) => mask.id === activeMaskId)) {
    activeMaskId = masks[0]!.id;
    await writeMeta('activeMaskId', activeMaskId);
  }

  const migrated = await readMeta('activeMaskMigrated');
  if (!migrated) {
    await migrateLegacyVerifications(activeMaskId);
    await writeMeta('activeMaskMigrated', '1');
  }

  return { masks, activeMaskId };
}

async function migrateLegacyIdentity(): Promise<MaskRecord> {
  const db = await openDb();
  const legacy = (await request(
    db.transaction(LEGACY_IDENTITY_STORE, 'readonly').objectStore(LEGACY_IDENTITY_STORE).get('self'),
  )) as (StoredIdentity & { key?: string }) | undefined;
  if (legacy) {
    const mask: MaskRecord = {
      id: `mask-${legacy.humanId}`,
      privateKey: legacy.privateKey,
      publicKey: legacy.publicKey,
      humanId: legacy.humanId,
      createdAt: Date.now(),
      verifiedOnlySignalling: false,
    };
    await saveMask(mask);
    await writeMeta('activeMaskId', mask.id);
    await migrateLegacyVerifications(mask.id);
    await writeMeta('activeMaskMigrated', '1');
    const tx = db.transaction(LEGACY_IDENTITY_STORE, 'readwrite');
    tx.objectStore(LEGACY_IDENTITY_STORE).delete('self');
    await transactionDone(tx);
    return mask;
  }
  const mask = await createMaskRecord();
  await saveMask(mask);
  await writeMeta('activeMaskId', mask.id);
  await writeMeta('activeMaskMigrated', '1');
  return mask;
}

async function migrateLegacyVerifications(maskId: string): Promise<void> {
  const db = await openDb();
  const records = (await request(
    db.transaction(VERIFICATION_STORE, 'readonly').objectStore(VERIFICATION_STORE).getAll(),
  )) as VerificationRecord[];
  if (records.length === 0) return;
  const tx = db.transaction(MASK_VERIFICATION_STORE, 'readwrite');
  const store = tx.objectStore(MASK_VERIFICATION_STORE);
  for (const record of records) {
    store.put({
      ...record,
      id: `${maskId}:${record.humanId}`,
      maskId,
    } satisfies MaskVerificationRecord);
  }
  await transactionDone(tx);
}

export async function saveMask(mask: MaskRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(MASK_STORE, 'readwrite');
  tx.objectStore(MASK_STORE).put(mask);
  await transactionDone(tx);
}

export async function setActiveMask(maskId: string): Promise<void> {
  await writeMeta('activeMaskId', maskId);
}

export async function removeMaskRecord(maskId: string): Promise<void> {
  const db = await openDb();
  const records = (await request(
    db.transaction(MASK_VERIFICATION_STORE, 'readonly').objectStore(MASK_VERIFICATION_STORE).getAll(),
  )) as MaskVerificationRecord[];
  const tx = db.transaction([MASK_STORE, MASK_VERIFICATION_STORE], 'readwrite');
  tx.objectStore(MASK_STORE).delete(maskId);
  const verifications = tx.objectStore(MASK_VERIFICATION_STORE);
  for (const record of records) {
    if (record.maskId === maskId) verifications.delete(record.id);
  }
  await transactionDone(tx);
}

export async function loadVerifications(maskId: string): Promise<Map<string, VerificationRecord>> {
  const db = await openDb();
  const records = (await request(
    db.transaction(MASK_VERIFICATION_STORE, 'readonly').objectStore(MASK_VERIFICATION_STORE).getAll(),
  )) as MaskVerificationRecord[];
  return new Map(
    records
      .filter((record) => record.maskId === maskId)
      .map((record) => [record.humanId, record as VerificationRecord]),
  );
}

export async function setVerification(
  maskId: string,
  humanId: string,
  publicKey: string,
  verified: boolean,
): Promise<VerificationRecord> {
  const existing = await readMaskVerification(maskId, humanId);
  // A nickname belongs to the being's local verification record. Preserve it
  // when verification is toggled so an accidental unverify does not erase it.
  const nickname = existing?.publicKey === publicKey ? existing.nickname : undefined;
  const record: VerificationRecord = {
    humanId,
    publicKey,
    verifiedAt: verified ? Date.now() : null,
    ...(nickname ? { nickname } : {}),
  };
  const db = await openDb();
  const tx = db.transaction(MASK_VERIFICATION_STORE, 'readwrite');
  tx.objectStore(MASK_VERIFICATION_STORE).put({
    ...record,
    id: `${maskId}:${humanId}`,
    maskId,
  } satisfies MaskVerificationRecord);
  await transactionDone(tx);
  return record;
}

export async function setNickname(
  maskId: string,
  humanId: string,
  publicKey: string,
  value: string,
): Promise<VerificationRecord> {
  const existing = await readMaskVerification(maskId, humanId);
  if (!existing?.verifiedAt || existing.publicKey !== publicKey) {
    throw new Error('Verify this being before adding a nickname.');
  }
  const nickname = normalizeNickname(value);
  if (nickname && nickname.length > NICKNAME_MAX_LENGTH) {
    throw new Error(`Nicknames are limited to ${NICKNAME_MAX_LENGTH} characters.`);
  }
  const record: VerificationRecord = {
    humanId,
    publicKey,
    verifiedAt: existing.verifiedAt,
    ...(nickname ? { nickname } : {}),
  };
  const db = await openDb();
  const tx = db.transaction(MASK_VERIFICATION_STORE, 'readwrite');
  tx.objectStore(MASK_VERIFICATION_STORE).put({
    ...record,
    id: `${maskId}:${humanId}`,
    maskId,
  } satisfies MaskVerificationRecord);
  await transactionDone(tx);
  return record;
}

async function readMaskVerification(
  maskId: string,
  humanId: string,
): Promise<MaskVerificationRecord | undefined> {
  const db = await openDb();
  return (await request(
    db
      .transaction(MASK_VERIFICATION_STORE, 'readonly')
      .objectStore(MASK_VERIFICATION_STORE)
      .get(`${maskId}:${humanId}`),
  )) as MaskVerificationRecord | undefined;
}

export async function loadPins(): Promise<PinRecord[]> {
  const db = await openDb();
  return (await request(
    db.transaction(PIN_STORE, 'readonly').objectStore(PIN_STORE).getAll(),
  )) as PinRecord[];
}

export async function savePin(pin: PinRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(PIN_STORE, 'readwrite');
  tx.objectStore(PIN_STORE).put(pin);
  await transactionDone(tx);
}

export async function removePin(channelId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(PIN_STORE, 'readwrite');
  tx.objectStore(PIN_STORE).delete(channelId);
  await transactionDone(tx);
}

export async function loadBans(): Promise<BanRecord[]> {
  const db = await openDb();
  const records = (await request(
    db.transaction(BAN_STORE, 'readonly').objectStore(BAN_STORE).getAll(),
  )) as BanRecord[];
  return records.filter(
    (record) =>
      isCanonicalId(record.humanId) &&
      typeof record.publicKey === 'string' &&
      record.publicKey.length > 0 &&
      Number.isSafeInteger(record.bannedAt) &&
      record.bannedAt > 0,
  );
}

export async function saveBan(record: BanRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(BAN_STORE, 'readwrite');
  tx.objectStore(BAN_STORE).put(record);
  await transactionDone(tx);
}

export async function deleteBan(humanId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(BAN_STORE, 'readwrite');
  tx.objectStore(BAN_STORE).delete(humanId);
  await transactionDone(tx);
}

interface StoredEnvelope {
  id: string;
  envelope: Envelope;
}

export async function loadEnvelopes(): Promise<StoredEnvelope[]> {
  const db = await openDb();
  const records = (await request(
    db.transaction(MESSAGE_STORE, 'readonly').objectStore(MESSAGE_STORE).getAll(),
  )) as StoredEnvelope[];
  if (records.length <= MAX_STORED_ENVELOPES) return records;
  records.sort((left, right) => envelopeExpiry(left) - envelopeExpiry(right));
  const keep = records.slice(0, MAX_STORED_ENVELOPES);
  const keepIds = new Set(keep.map((record) => record.id));
  const remove = records.filter((record) => !keepIds.has(record.id));
  const tx = db.transaction(MESSAGE_STORE, 'readwrite');
  const store = tx.objectStore(MESSAGE_STORE);
  for (const record of remove) store.delete(record.id);
  await transactionDone(tx);
  return keep;
}

export async function saveEnvelope(id: string, envelope: Envelope): Promise<void> {
  if (JSON.stringify(envelope).length > MAX_STORED_ENVELOPE_BYTES) return;
  const db = await openDb();
  const tx = db.transaction(MESSAGE_STORE, 'readwrite');
  tx.objectStore(MESSAGE_STORE).put({ id, envelope });
  await transactionDone(tx);
  await pruneStoredEnvelopes(db);
}

async function pruneStoredEnvelopes(db: IDBDatabase): Promise<void> {
  const count = await request(
    db.transaction(MESSAGE_STORE, 'readonly').objectStore(MESSAGE_STORE).count(),
  );
  if (count <= MAX_STORED_ENVELOPES) return;
  const records = (await request(
    db.transaction(MESSAGE_STORE, 'readonly').objectStore(MESSAGE_STORE).getAll(),
  )) as StoredEnvelope[];
  records.sort((left, right) => envelopeExpiry(left) - envelopeExpiry(right));
  const remove = records.slice(0, records.length - MAX_STORED_ENVELOPES);
  if (remove.length === 0) return;
  const tx = db.transaction(MESSAGE_STORE, 'readwrite');
  const store = tx.objectStore(MESSAGE_STORE);
  for (const record of remove) store.delete(record.id);
  await transactionDone(tx);
}

function envelopeExpiry(record: StoredEnvelope): number {
  const envelope = record.envelope;
  if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
    return envelope.payload.scheduledAt;
  }
  return envelope.createdAt;
}

export async function deleteEnvelopes(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(MESSAGE_STORE, 'readwrite');
  const store = tx.objectStore(MESSAGE_STORE);
  for (const id of ids) store.delete(id);
  await transactionDone(tx);
}

export async function loadPeerRegistry(now = Date.now()): Promise<PeerRecord[]> {
  const db = await openDb();
  const records = (await request(
    db.transaction(PEER_STORE, 'readonly').objectStore(PEER_STORE).getAll(),
  )) as PeerRecord[];
  const fresh = records
    .filter((record) => now - record.lastSeen < PEER_TTL_MS)
    .sort((left, right) => right.lastSeen - left.lastSeen)
    .slice(0, MAX_PEER_RECORDS);
  const keep = new Set(fresh.map((record) => record.humanId));
  const remove = records.filter((record) => !keep.has(record.humanId));
  if (remove.length > 0) {
    const tx = db.transaction(PEER_STORE, 'readwrite');
    const store = tx.objectStore(PEER_STORE);
    for (const record of remove) store.delete(record.humanId);
    await transactionDone(tx);
  }
  return fresh;
}

/** One transaction for a whole seed announcement, then trim the oldest. */
export async function savePeerRegistryEntries(records: readonly PeerRecord[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(PEER_STORE, 'readwrite');
  const store = tx.objectStore(PEER_STORE);
  for (const record of records) store.put(record);
  await transactionDone(tx);
  await prunePeerRegistry(db);
}

async function prunePeerRegistry(db: IDBDatabase): Promise<void> {
  const records = (await request(
    db.transaction(PEER_STORE, 'readonly').objectStore(PEER_STORE).getAll(),
  )) as PeerRecord[];
  if (records.length <= MAX_PEER_RECORDS) return;
  records.sort((left, right) => right.lastSeen - left.lastSeen);
  const keep = new Set(
    records.slice(0, MAX_PEER_RECORDS).map((record) => record.humanId),
  );
  const tx = db.transaction(PEER_STORE, 'readwrite');
  const store = tx.objectStore(PEER_STORE);
  for (const record of records) {
    if (!keep.has(record.humanId)) store.delete(record.humanId);
  }
  await transactionDone(tx);
}

export async function savePeerRegistryEntry(record: PeerRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(PEER_STORE, 'readwrite');
  tx.objectStore(PEER_STORE).put(record);
  await transactionDone(tx);
}

interface StoredRelayCounter {
  id: string;
  total: number;
  days: Record<string, number>;
}

interface StoredRelaySeen {
  id: string;
  expiresAt: number;
}

/**
 * Relay totals are browser-wide observability, not identity state. Only counts
 * and short-lived opaque digests are stored; no envelope content or peer data
 * survives the relay itself.
 */
export async function loadRelayCounterState(now = Date.now()): Promise<RelayCounterState> {
  const db = await openDb();
  const counter = (await request(
    db
      .transaction(RELAY_COUNTER_STORE, 'readonly')
      .objectStore(RELAY_COUNTER_STORE)
      .get(RELAY_COUNTER_ID),
  )) as StoredRelayCounter | undefined;
  const seen = (await request(
    db.transaction(RELAY_SEEN_STORE, 'readonly').objectStore(RELAY_SEEN_STORE).getAll(),
  )) as StoredRelaySeen[];
  const selected = selectRelaySeenEntries(seen, now);
  if (selected.remove.length > 0) {
    const tx = db.transaction(RELAY_SEEN_STORE, 'readwrite');
    const store = tx.objectStore(RELAY_SEEN_STORE);
    for (const entry of selected.remove) store.delete(entry.id);
    await transactionDone(tx);
  }
  return {
    total: typeof counter?.total === 'number' ? counter.total : 0,
    days: counter?.days && typeof counter.days === 'object' ? counter.days : {},
    seen: selected.keep,
  };
}

export async function saveRelayCounterTotals(
  total: number,
  days: Record<string, number>,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(RELAY_COUNTER_STORE, 'readwrite');
  tx.objectStore(RELAY_COUNTER_STORE).put({
    id: RELAY_COUNTER_ID,
    total,
    days,
  } satisfies StoredRelayCounter);
  await transactionDone(tx);
}

/**
 * Persist a relay batch in one transaction. The store is bounded by
 * MAX_STORED_RELAY_SEEN so a relay flood cannot grow IndexedDB indefinitely.
 */
export async function saveRelaySeenEntries(
  entries: readonly RelaySeenEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(RELAY_SEEN_STORE, 'readwrite');
  const store = tx.objectStore(RELAY_SEEN_STORE);
  for (const entry of entries) store.put({ id: entry.id, expiresAt: entry.expiresAt });
  await transactionDone(tx);
  const count = await request(
    db.transaction(RELAY_SEEN_STORE, 'readonly').objectStore(RELAY_SEEN_STORE).count(),
  );
  if (count > MAX_STORED_RELAY_SEEN) await pruneRelaySeenStore(db, Date.now());
}

export async function saveRelaySeen(id: string, expiresAt: number): Promise<void> {
  await saveRelaySeenEntries([{ id, expiresAt }]);
}

/** Expired and excess digests no longer prevent or belong to any relay. */
export async function pruneRelaySeen(now = Date.now()): Promise<void> {
  await pruneRelaySeenStore(await openDb(), now);
}

async function pruneRelaySeenStore(db: IDBDatabase, now: number): Promise<void> {
  const seen = (await request(
    db.transaction(RELAY_SEEN_STORE, 'readonly').objectStore(RELAY_SEEN_STORE).getAll(),
  )) as StoredRelaySeen[];
  const selected = selectRelaySeenEntries(seen, now);
  if (selected.remove.length === 0) return;
  const tx = db.transaction(RELAY_SEEN_STORE, 'readwrite');
  const store = tx.objectStore(RELAY_SEEN_STORE);
  for (const entry of selected.remove) store.delete(entry.id);
  await transactionDone(tx);
}
