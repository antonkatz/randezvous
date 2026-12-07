import { base64UrlToBytes, bytesToBase64Url } from '../internet/bytes';
import { sha256Base64Url } from '../internet/crypto';
import { ID_BYTES } from '../internet/ids';
import {
  DEFAULT_POINTS_TARGET,
  MAX_MAX_PLAYERS,
  MAX_POINTS_TARGET,
  type RoomConfig,
} from './protocol';

/** New rooms start at five players and grow by two after every split. */
export const MIN_NEW_ROOM_MAX_PLAYERS = 5;
export const MAX_NEW_ROOM_MAX_PLAYERS = 15;
export const SPLIT_CAPACITY_GROWTH = 2;
export const SPLIT_POINTS_GROWTH = 2;
export const MIN_SPLIT_PLAYERS = 5;

/** A lone room waits this long before it looks for company. */
export const AUTO_MOVE_SETTLE_MS = 8_000;
/** A target roster is fresh when every claim arrived this recently. */
export const AUTO_MOVE_FRESH_MS = 4_000;
/** A failed automatic move waits this long before trying again. */
export const AUTO_MOVE_RETRY_MS = 5_000;

const SPLIT_ROOM_DOMAIN = 'mmmm-room-split:v1';

export interface AutoJoinCandidate {
  roomId: string;
  players: number;
}

/** New rooms use an odd limit so a full room always splits into unequal groups. */
export function isNewRoomMaxPlayers(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= MIN_NEW_ROOM_MAX_PLAYERS &&
    value <= MAX_NEW_ROOM_MAX_PLAYERS &&
    value % 2 === 1
  );
}

/**
 * The capacity ladder is 5, 7, 9, 11, 13, 15 with targets 15, 30, 60, 120,
 * 240, 480. The create form uses this as its suggested target while the
 * player has not typed a custom value.
 */
export function defaultPointsTargetForCapacity(maxPlayers: number): number {
  const steps = Math.max(
    0,
    Math.floor((maxPlayers - MIN_NEW_ROOM_MAX_PLAYERS) / SPLIT_CAPACITY_GROWTH),
  );
  return Math.min(MAX_POINTS_TARGET, DEFAULT_POINTS_TARGET * 2 ** steps);
}

/** A full room can split after a game while both child rooms stay inside the protocol cap. */
export function canSplitRoom(maxPlayers: number, players: number): boolean {
  return (
    maxPlayers >= MIN_SPLIT_PLAYERS &&
    maxPlayers % 2 === 1 &&
    players === maxPlayers &&
    maxPlayers + SPLIT_CAPACITY_GROWTH <= MAX_MAX_PLAYERS
  );
}

/**
 * Split a full roster into floor/ceil groups: 5 becomes 2+3 and 7 becomes 3+4.
 * The sort is by code unit rather than locale so every peer builds the same
 * rooms from the same confirmed roster.
 */
export function splitRoster(players: Iterable<string>): [string[], string[]] {
  const ordered = [...new Set(players)].sort();
  const first = Math.floor(ordered.length / 2);
  return [ordered.slice(0, first), ordered.slice(first)];
}

export async function splitRoomId(parentRoomId: string, index: 0 | 1): Promise<string> {
  const digest = await sha256Base64Url(
    `${SPLIT_ROOM_DOMAIN}\n${parentRoomId}\n${index}`,
  );
  return bytesToBase64Url(base64UrlToBytes(digest).slice(0, ID_BYTES));
}

/**
 * Each +2 capacity step doubles the target: 5 players at 15 points becomes
 * 7 at 30, then 9 at 60. The protocol's 1,000-point ceiling caps the ladder.
 */
export function nextPointsTarget(pointsTarget: number): number {
  return Math.min(MAX_POINTS_TARGET, pointsTarget * SPLIT_POINTS_GROWTH);
}

export async function splitRoomConfig(
  parent: RoomConfig,
  index: 0 | 1,
): Promise<RoomConfig> {
  return {
    roomId: await splitRoomId(parent.roomId, index),
    maxPlayers: parent.maxPlayers + SPLIT_CAPACITY_GROWTH,
    pointsTarget: nextPointsTarget(parent.pointsTarget),
    audio: parent.audio === true,
  };
}

/**
 * Pick the open room with the fewest players. Zero-player announcements are
 * ignored so a retired or cached room cannot capture an automatic join.
 */
export function chooseAutoJoinRoom(
  candidates: readonly AutoJoinCandidate[],
): string | null {
  let best: AutoJoinCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.players < 1) continue;
    if (
      best === null ||
      candidate.players < best.players ||
      (candidate.players === best.players && candidate.roomId < best.roomId)
    ) {
      best = candidate;
    }
  }
  return best?.roomId ?? null;
}

/**
 * Pick where a lone being should move. A room with 2+ players is the first
 * choice because its occupants are not lone and do not move back. When only
 * lone rooms remain, the lowest room ID is the anchor: it stays, and every
 * higher room ID moves toward it. This order is one-way, so two lone beings
 * cannot swap rooms even when they learn about each other at different times.
 */
export function chooseAutoMoveRoom(
  selfRoomId: string,
  candidates: readonly AutoJoinCandidate[],
): string | null {
  const others = candidates.filter((candidate) => candidate.roomId !== selfRoomId);
  const busy = others.filter((candidate) => candidate.players >= 2);
  if (busy.length > 0) return chooseAutoJoinRoom(busy);

  let lowestLone = selfRoomId;
  for (const candidate of others) {
    if (candidate.players === 1 && candidate.roomId < lowestLone) {
      lowestLone = candidate.roomId;
    }
  }
  return lowestLone === selfRoomId ? null : lowestLone;
}
