import { base64UrlToBytes, bytesToBase64Url } from '../internet/bytes';
import { sha256Base64Url } from '../internet/crypto';
import { ID_BYTES } from '../internet/ids';
import { MAX_MAX_PLAYERS, type RoomConfig } from './protocol';

/** New rooms start at five players and grow by two after every split. */
export const MIN_NEW_ROOM_MAX_PLAYERS = 5;
export const MAX_NEW_ROOM_MAX_PLAYERS = 15;
export const SPLIT_CAPACITY_GROWTH = 2;
export const MIN_SPLIT_PLAYERS = 5;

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

export async function splitRoomConfig(
  parent: RoomConfig,
  index: 0 | 1,
): Promise<RoomConfig> {
  return {
    roomId: await splitRoomId(parent.roomId, index),
    maxPlayers: parent.maxPlayers + SPLIT_CAPACITY_GROWTH,
    pointsTarget: parent.pointsTarget,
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
