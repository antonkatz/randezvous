import { describe, expect, it } from 'vitest';
import { randomRendezvousId } from '../../src/internet/ids';
import {
  EMPTY_ROOM_RESUME_MS,
  ROOM_RESUME_WAIT_MS,
  SAVED_ROOM_KEY,
  SAVED_SEAL_KEY,
  clearSavedRoom,
  clearSavedSeal,
  readSavedRoom,
  readSavedSeal,
  writeSavedRoom,
  writeSavedSeal,
  type ResumeStorage,
} from '../../src/mmmm/resume';

class MemoryStorage implements ResumeStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  raw(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  put(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('MMMM resume timing', () => {
  it('waits long enough for the room replay but keeps auto-entry bounded', () => {
    expect(ROOM_RESUME_WAIT_MS).toBeGreaterThanOrEqual(3_000);
    expect(ROOM_RESUME_WAIT_MS).toBeLessThanOrEqual(10_000);
    expect(EMPTY_ROOM_RESUME_MS).toBeGreaterThan(ROOM_RESUME_WAIT_MS);
  });
});

describe('MMMM saved room', () => {
  it('round-trips a room memory and clears it', () => {
    const storage = new MemoryStorage();
    const record = {
      maskId: 'mask-test',
      roomId: randomRendezvousId(),
      savedAt: 1_700_000_000_000,
    };
    writeSavedRoom(record, storage);
    expect(readSavedRoom(storage)).toEqual(record);
    clearSavedRoom(storage);
    expect(readSavedRoom(storage)).toBeNull();
  });

  it('rejects malformed saved rooms', () => {
    const roomId = randomRendezvousId();
    const storage = new MemoryStorage();

    storage.put(SAVED_ROOM_KEY, '{');
    expect(readSavedRoom(storage)).toBeNull();

    writeSavedRoom({ maskId: '', roomId, savedAt: 1 }, storage);
    expect(readSavedRoom(storage)).toBeNull();

    writeSavedRoom({ maskId: 'mask', roomId: 'not-a-room', savedAt: 1 }, storage);
    expect(readSavedRoom(storage)).toBeNull();

    writeSavedRoom({ maskId: 'mask', roomId, savedAt: Number.NaN }, storage);
    expect(readSavedRoom(storage)).toBeNull();

    writeSavedRoom({ maskId: 'mask', roomId, savedAt: -1 }, storage);
    expect(readSavedRoom(storage)).toBeNull();
  });
});

describe('MMMM saved seal', () => {
  function seal(overrides: Partial<Parameters<typeof writeSavedSeal>[0]> = {}) {
    return {
      humanId: randomRendezvousId(),
      roomId: randomRendezvousId(),
      gameId: randomRendezvousId(),
      round: 2,
      word: 'meld',
      nonce: 'A'.repeat(22),
      commitment: 'B'.repeat(43),
      ...overrides,
    };
  }

  it('round-trips a local seal and clears it', () => {
    const storage = new MemoryStorage();
    const record = seal();
    writeSavedSeal(record, storage);
    expect(readSavedSeal(storage)).toEqual(record);
    clearSavedSeal(storage);
    expect(readSavedSeal(storage)).toBeNull();
  });

  it('rejects seals that could not be revealed', () => {
    const storage = new MemoryStorage();
    for (const record of [
      seal({ humanId: 'not-a-being' }),
      seal({ roomId: 'not-a-room' }),
      seal({ gameId: 'not-a-game' }),
      seal({ round: 0 }),
      seal({ round: 1.5 }),
      seal({ word: 'Meld' }),
      seal({ word: 'two words' }),
      seal({ nonce: 'short' }),
      seal({ commitment: 'short' }),
    ]) {
      writeSavedSeal(record, storage);
      expect(readSavedSeal(storage)).toBeNull();
    }
  });

  it('keeps the stored raw value names stable', () => {
    const storage = new MemoryStorage();
    writeSavedRoom({ maskId: 'mask', roomId: randomRendezvousId(), savedAt: 1 }, storage);
    writeSavedSeal(seal(), storage);
    expect(storage.raw(SAVED_ROOM_KEY)).not.toBeNull();
    expect(storage.raw(SAVED_SEAL_KEY)).not.toBeNull();
  });
});
