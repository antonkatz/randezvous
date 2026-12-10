import { describe, expect, it } from 'vitest';
import type { Envelope } from '../../src/internet/types';
import { GameTrafficBuffer } from '../../src/mmmm/game-buffer';

function envelope(createdAt: number, signature = `sig-${createdAt}`): Envelope {
  return {
    v: 1,
    type: 'MMMM',
    author: 'author',
    publicKey: 'key',
    createdAt,
    payload: { type: 'MMMM', game: { kind: 'seal', gameId: 'game' } },
    signature,
  } as Envelope;
}

describe('GameTrafficBuffer', () => {
  it('deduplicates envelopes and takes only the named game', () => {
    const buffer = new GameTrafficBuffer();
    const first = envelope(1);
    const second = envelope(2);
    const stale = envelope(3);

    expect(buffer.add('room', 'game-a', first, 10)).toBe(true);
    expect(buffer.add('room', 'game-a', first, 10)).toBe(false);
    expect(buffer.add('room', 'game-a', second, 11)).toBe(true);
    expect(buffer.add('room', 'game-b', stale, 12)).toBe(true);
    expect(buffer.entryCount).toBe(3);

    expect(buffer.take('room', new Set(['game-a']), 13)).toEqual([first, second]);
    expect(buffer.roomCount).toBe(0);
    expect(buffer.byteCount).toBe(0);
  });

  it('peeks without consuming so an unconfirmed signer can retry later', () => {
    const buffer = new GameTrafficBuffer();
    const first = envelope(1);
    buffer.add('room', 'game', first, 10);

    expect(buffer.peek('room', new Set(['game']), 11)).toEqual([first]);
    expect(buffer.roomCount).toBe(1);
    expect(buffer.take('room', new Set(['game']), 11)).toEqual([first]);
    expect(buffer.roomCount).toBe(0);
  });

  it('discards a room buffer when no live game matches it', () => {
    const buffer = new GameTrafficBuffer();
    buffer.add('room', 'old-game', envelope(1), 10);

    expect(buffer.take('room', new Set(['new-game']), 11)).toEqual([]);
    expect(buffer.roomCount).toBe(0);
  });

  it('expires traffic after its ttl', () => {
    const buffer = new GameTrafficBuffer({ ttlMs: 100 });
    buffer.add('room', 'game', envelope(1), 10);

    buffer.prune(109);
    expect(buffer.entryCount).toBe(1);
    buffer.prune(110);
    expect(buffer.entryCount).toBe(0);
    expect(buffer.byteCount).toBe(0);
  });

  it('keeps the newest entries when a room reaches its entry cap', () => {
    const buffer = new GameTrafficBuffer({ maxEntriesPerRoom: 3 });
    for (let index = 0; index < 5; index += 1) {
      buffer.add('room', 'game', envelope(index + 1), index);
    }

    const taken = buffer.take('room', new Set(['game']), 10);
    expect(taken.map((entry) => entry.createdAt)).toEqual([3, 4, 5]);
  });

  it('evicts the least recently used room when the room cap is reached', () => {
    const buffer = new GameTrafficBuffer({ maxRooms: 2 });
    buffer.add('a', 'game', envelope(1), 10);
    buffer.add('b', 'game', envelope(2), 20);
    buffer.add('a', 'game', envelope(3), 30);
    buffer.add('c', 'game', envelope(4), 40);

    expect(buffer.roomCount).toBe(2);
    expect(buffer.take('b', new Set(['game']), 50)).toEqual([]);
    expect(buffer.take('a', new Set(['game']), 50)).toHaveLength(2);
    expect(buffer.take('c', new Set(['game']), 50)).toHaveLength(1);
  });

  it('stays inside the byte budget', () => {
    const buffer = new GameTrafficBuffer({ maxBytes: 400 });
    for (let index = 0; index < 20; index += 1) {
      buffer.add('room', 'game', envelope(index + 1), index);
    }

    expect(buffer.byteCount).toBeLessThanOrEqual(400);
    expect(buffer.entryCount).toBeLessThan(20);
  });

  it('ignores empty room or game identifiers and oversized envelopes', () => {
    const buffer = new GameTrafficBuffer({ maxBytes: 10 });
    expect(buffer.add('', 'game', envelope(1), 0)).toBe(false);
    expect(buffer.add('room', '', envelope(1), 0)).toBe(false);
    expect(buffer.add('room', 'game', envelope(1), 0)).toBe(false);
    expect(buffer.entryCount).toBe(0);
  });

  it('clears one room without touching another', () => {
    const buffer = new GameTrafficBuffer();
    buffer.add('a', 'game', envelope(1), 0);
    buffer.add('b', 'game', envelope(2), 0);

    buffer.clear('a');
    expect(buffer.roomCount).toBe(1);
    expect(buffer.take('a', new Set(['game']), 0)).toEqual([]);
    expect(buffer.take('b', new Set(['game']), 0)).toHaveLength(1);
  });
});
