import type { Envelope } from '../internet/types';

/** Game traffic is useful for at most as long as the relay itself keeps it. */
export const GAME_TRAFFIC_TTL_MS = 15 * 60_000;
/** A client browses a bounded number of rooms before joining one of them. */
export const GAME_TRAFFIC_MAX_ROOMS = 8;
/** Keep enough of a game to rebuild its latest round, not an unbounded history. */
export const GAME_TRAFFIC_MAX_ENTRIES_PER_ROOM = 256;
/** Total retained envelope bytes across every buffered room. */
export const GAME_TRAFFIC_MAX_BYTES = 1024 * 1024;

export interface GameTrafficBufferOptions {
  ttlMs?: number;
  maxRooms?: number;
  maxEntriesPerRoom?: number;
  maxBytes?: number;
}

interface BufferedEnvelope {
  gameId: string;
  envelope: Envelope;
  receivedAt: number;
  bytes: number;
}

interface RoomBuffer {
  entries: BufferedEnvelope[];
  bytes: number;
  lastAt: number;
}

const TEXT_ENCODER = new TextEncoder();

/**
 * Holds recent game traffic seen while the client is outside its room. A fresh
 * join can otherwise miss the seed's one-shot replay: room announcements keep
 * the map populated, but `game-start` and `round-start` are dropped until the
 * room is active. The buffer is deliberately small and disposable; callers
 * replay it only when a live confirmed claim names one of its games.
 */
export class GameTrafficBuffer {
  private readonly ttlMs: number;
  private readonly maxRooms: number;
  private readonly maxEntriesPerRoom: number;
  private readonly maxBytes: number;
  private readonly rooms = new Map<string, RoomBuffer>();
  private bytes = 0;

  constructor(options: GameTrafficBufferOptions = {}) {
    this.ttlMs = positiveOption(options.ttlMs, GAME_TRAFFIC_TTL_MS);
    this.maxRooms = positiveOption(options.maxRooms, GAME_TRAFFIC_MAX_ROOMS);
    this.maxEntriesPerRoom = positiveOption(
      options.maxEntriesPerRoom,
      GAME_TRAFFIC_MAX_ENTRIES_PER_ROOM,
    );
    this.maxBytes = positiveOption(options.maxBytes, GAME_TRAFFIC_MAX_BYTES);
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get entryCount(): number {
    let count = 0;
    for (const room of this.rooms.values()) count += room.entries.length;
    return count;
  }

  get byteCount(): number {
    return this.bytes;
  }

  /** Retain one verified envelope. Returns false when it was dropped or repeated. */
  add(roomId: string, gameId: string, envelope: Envelope, now: number): boolean {
    if (!roomId || !gameId) return false;
    this.prune(now);
    const bytes = envelopeBytes(envelope);
    if (bytes > this.maxBytes) return false;
    let room = this.rooms.get(roomId);
    if (!room) {
      if (this.rooms.size >= this.maxRooms) this.evictOldestRoom();
      room = { entries: [], bytes: 0, lastAt: now };
      this.rooms.set(roomId, room);
    }
    if (
      room.entries.some(
        (entry) => entry.gameId === gameId && sameEnvelope(entry.envelope, envelope),
      )
    ) {
      return false;
    }
    room.entries.push({ gameId, envelope, receivedAt: now, bytes });
    room.bytes += bytes;
    room.lastAt = now;
    this.bytes += bytes;
    this.trimRoom(room);
    this.trimGlobal();
    return true;
  }

  /**
   * Look at the envelopes for the named games in arrival order without
   * removing them. A caller keeps the buffer while it waits for the roster to
   * confirm the envelope authors.
   */
  peek(roomId: string, gameIds: ReadonlySet<string>, now: number): Envelope[] {
    this.prune(now);
    if (gameIds.size === 0) return [];
    const room = this.rooms.get(roomId);
    if (!room) return [];
    return room.entries
      .filter((entry) => gameIds.has(entry.gameId))
      .map((entry) => entry.envelope);
  }

  /** Remove the room's buffer and return the envelopes for the named games. */
  take(roomId: string, gameIds: ReadonlySet<string>, now: number): Envelope[] {
    if (gameIds.size === 0) return [];
    const envelopes = this.peek(roomId, gameIds, now);
    this.deleteRoom(roomId);
    return envelopes;
  }

  clear(roomId: string): void {
    this.deleteRoom(roomId);
  }

  prune(now: number): void {
    for (const [roomId, room] of [...this.rooms]) {
      const kept: BufferedEnvelope[] = [];
      let bytes = 0;
      for (const entry of room.entries) {
        if (now - entry.receivedAt >= this.ttlMs) continue;
        kept.push(entry);
        bytes += entry.bytes;
      }
      this.bytes -= room.bytes - bytes;
      room.entries = kept;
      room.bytes = bytes;
      if (kept.length === 0) this.deleteRoom(roomId);
    }
  }

  private trimRoom(room: RoomBuffer): void {
    while (room.entries.length > this.maxEntriesPerRoom) {
      const removed = room.entries.shift();
      if (!removed) break;
      room.bytes -= removed.bytes;
      this.bytes -= removed.bytes;
    }
    if (room.entries.length === 0) {
      this.bytes -= room.bytes;
      room.bytes = 0;
    }
  }

  private trimGlobal(): void {
    while (this.bytes > this.maxBytes && this.rooms.size > 0) {
      if (this.rooms.size > 1) {
        this.evictOldestRoom();
        continue;
      }
      const [roomId, room] = this.rooms.entries().next().value as [string, RoomBuffer];
      const removed = room.entries.shift();
      if (!removed) {
        this.deleteRoom(roomId);
        continue;
      }
      room.bytes -= removed.bytes;
      this.bytes -= removed.bytes;
    }
  }

  private evictOldestRoom(): void {
    let oldestId: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [roomId, room] of this.rooms) {
      if (room.lastAt < oldestAt) {
        oldestId = roomId;
        oldestAt = room.lastAt;
      }
    }
    if (oldestId) this.deleteRoom(oldestId);
  }

  private deleteRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.rooms.delete(roomId);
    this.bytes -= room.bytes;
  }
}

function positiveOption(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}

function envelopeBytes(envelope: Envelope): number {
  return TEXT_ENCODER.encode(JSON.stringify(envelope)).length;
}

function sameEnvelope(left: Envelope, right: Envelope): boolean {
  return (
    left.author === right.author &&
    left.createdAt === right.createdAt &&
    left.signature === right.signature
  );
}
