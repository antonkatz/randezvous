import { isCanonicalId } from '../internet/ids';
import { ROOM_REFRESH_MS, normalizeWord } from './protocol';

/** Browser-local memory of the room this being joined. */
export const SAVED_ROOM_KEY = 'mmmm-active-room-v1';
/** Tab-local memory of the current round's seal, so a reload can still reveal. */
export const SAVED_SEAL_KEY = 'mmmm-active-seal-v1';
/** How long a load waits for the remembered room announcement before auto-entry. */
export const ROOM_RESUME_WAIT_MS = 6_000;
/**
 * A room with no fresh roster claim is resumed only when its announcement is
 * recent. Live rooms re-announce every three minutes; a longer silence means
 * the room is gone rather than briefly between heartbeats.
 */
export const EMPTY_ROOM_RESUME_MS = ROOM_REFRESH_MS * 2;

export interface SavedRoom {
  maskId: string;
  roomId: string;
  savedAt: number;
}

export interface SavedSeal {
  humanId: string;
  roomId: string;
  gameId: string;
  round: number;
  word: string;
  nonce: string;
  commitment: string;
}

export interface ResumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const MAX_MASK_ID_LENGTH = 256;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const COMMITMENT_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

function browserStorage(kind: 'localStorage' | 'sessionStorage'): ResumeStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window[kind];
  } catch {
    return null;
  }
}

function readJson(storage: ResumeStorage | null, key: string): unknown {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: ResumeStorage | null, key: string, value: unknown): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be full or blocked. Resume memory is best effort.
  }
}

function remove(storage: ResumeStorage | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Best effort.
  }
}

export function readSavedRoom(
  storage: ResumeStorage | null = browserStorage('localStorage'),
): SavedRoom | null {
  const value = readJson(storage, SAVED_ROOM_KEY);
  if (!value || typeof value !== 'object') return null;
  const record = value as Partial<SavedRoom>;
  if (
    typeof record.maskId !== 'string' ||
    record.maskId.length === 0 ||
    record.maskId.length > MAX_MASK_ID_LENGTH
  ) {
    return null;
  }
  if (typeof record.roomId !== 'string' || !isCanonicalId(record.roomId)) return null;
  if (
    typeof record.savedAt !== 'number' ||
    !Number.isSafeInteger(record.savedAt) ||
    record.savedAt <= 0
  ) {
    return null;
  }
  return { maskId: record.maskId, roomId: record.roomId, savedAt: record.savedAt };
}

export function writeSavedRoom(
  record: SavedRoom,
  storage: ResumeStorage | null = browserStorage('localStorage'),
): void {
  writeJson(storage, SAVED_ROOM_KEY, record);
}

export function clearSavedRoom(
  storage: ResumeStorage | null = browserStorage('localStorage'),
): void {
  remove(storage, SAVED_ROOM_KEY);
}

export function readSavedSeal(
  storage: ResumeStorage | null = browserStorage('sessionStorage'),
): SavedSeal | null {
  const value = readJson(storage, SAVED_SEAL_KEY);
  if (!value || typeof value !== 'object') return null;
  const record = value as Partial<SavedSeal>;
  if (typeof record.humanId !== 'string' || !isCanonicalId(record.humanId)) return null;
  if (typeof record.roomId !== 'string' || !isCanonicalId(record.roomId)) return null;
  if (typeof record.gameId !== 'string' || !isCanonicalId(record.gameId)) return null;
  if (
    typeof record.round !== 'number' ||
    !Number.isSafeInteger(record.round) ||
    record.round < 1
  ) {
    return null;
  }
  if (typeof record.word !== 'string' || normalizeWord(record.word) !== record.word) {
    return null;
  }
  if (typeof record.nonce !== 'string' || !NONCE_PATTERN.test(record.nonce)) return null;
  if (typeof record.commitment !== 'string' || !COMMITMENT_PATTERN.test(record.commitment)) {
    return null;
  }
  return {
    humanId: record.humanId,
    roomId: record.roomId,
    gameId: record.gameId,
    round: record.round,
    word: record.word,
    nonce: record.nonce,
    commitment: record.commitment,
  };
}

export function writeSavedSeal(
  seal: SavedSeal,
  storage: ResumeStorage | null = browserStorage('sessionStorage'),
): void {
  writeJson(storage, SAVED_SEAL_KEY, seal);
}

export function clearSavedSeal(
  storage: ResumeStorage | null = browserStorage('sessionStorage'),
): void {
  remove(storage, SAVED_SEAL_KEY);
}
