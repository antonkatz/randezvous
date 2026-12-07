import { base64UrlToBytes, bytesToBase64Url, canonicalJson } from '../internet/bytes';
import { createEnvelope, sha256Base64Url } from '../internet/crypto';
import { isCanonicalId, randomRendezvousId } from '../internet/ids';
import {
  hasOnlyKeys,
  isRecord,
  isTransferId,
  parseCandidate,
  parseSdp,
  type IceCandidateData,
  type JsonRecord,
  type SdpDescription,
} from '../internet/validation';
import type { Envelope, MaskRecord } from '../internet/types';

export const DEFAULT_MAX_PLAYERS = 5;
export const MIN_MAX_PLAYERS = 2;
export const MAX_MAX_PLAYERS = 16;
export const DEFAULT_POINTS_TARGET = 25;
export const MIN_POINTS_TARGET = 1;
export const MAX_POINTS_TARGET = 1000;
export const DEFAULT_ROOM_AUDIO = false;

export const AUDIO_STATE_HEARTBEAT_MS = 5_000;
export const AUDIO_STATE_STALE_MS = 15_000;
export const AUDIO_CONNECT_TIMEOUT_MS = 20_000;

export const THINK_BASE_MS = 20_000;
export const SEAL_EXTENSION_MS = 10_000;
export const THINK_MAX_MS = 60_000;
/** Reveals and the round result share one window after the think phase. */
export const REVEAL_WINDOW_MS = 5_000;
/** A round with fewer than two seals for this long ends the game. */
export const ROUND_TIMEOUT_MS = 5 * 60_000;
export const MIN_ROUND_SEALS = 2;
export const FINAL_PAUSE_MS = 10_000;
export const ROSTER_SETTLE_MS = 2_000;
export const ROSTER_INTERVAL_MS = 2_000;
/** A received roster claim keeps its author in the room for this long. */
export const ROSTER_LIVE_MS = 8_000;
export const ROOM_ANNOUNCEMENT_TTL_MS = 15 * 60_000;
export const ROOM_REFRESH_MS = 3 * 60_000;

export const MAX_WORD_CODE_POINTS = 32;
/**
 * Cheap pre-normalization bound. NFKC can compose decomposed scripts, so this
 * is deliberately generous: 32 Hangul syllables need 96 UTF-16 units in jamo
 * form. It exists to stop a 200 KB reveal reaching normalize() at all.
 */
const MAX_WORD_INPUT_UNITS = 256;
export const MAX_RECORD_BYTES = 512 * 1024;
export const MAX_RECORD_CHUNKS = 64;
export const MAX_RECORD_SIGNATURES = 16;
export const MAX_DECLINE_REASON = 200;

const MAX_GAME_ID = 64;
const MAX_RECORD_CHUNK_DATA = 90_000;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export interface RoomConfig {
  roomId: string;
  maxPlayers: number;
  pointsTarget: number;
  /** Absent only in records written before audio-enabled rooms existed. */
  audio?: boolean;
}

export interface RoomAnnouncement extends RoomConfig {
  audio: boolean;
  author: string;
  publicKey: string;
  createdAt: number;
  envelopeId: string;
}

export interface RosterClaim {
  kind: 'roster';
  roomId: string;
  gameId: string | null;
  round: number | null;
  players: string[];
  observedAt: number;
}

export interface RoomPayload extends RoomConfig {
  kind: 'room';
  audio: boolean;
}

export interface GameStartPayload {
  kind: 'game-start';
  roomId: string;
  gameId: string;
  players: string[];
  startedAt: number;
}

export interface RoundStartPayload {
  kind: 'round-start';
  roomId: string;
  gameId: string;
  round: number;
  players: string[];
}

export interface SealPayload {
  kind: 'seal';
  roomId: string;
  gameId: string;
  round: number;
  commitment: string;
}

export interface RevealPayload {
  kind: 'reveal';
  roomId: string;
  gameId: string;
  round: number;
  word: string;
  nonce: string;
}

export interface GameEndPayload {
  kind: 'game-end';
  roomId: string;
  gameId: string;
  reason: 'target' | 'abandoned';
  scores: Array<{ beingId: string; total: number }>;
  winner: string | null;
}

export interface RecordSummary {
  startedAt: number;
  endedAt: number;
  players: string[];
  scores: Array<{ beingId: string; total: number }>;
  winner: string | null;
}

export interface WitnessSignature {
  author: string;
  signature: string;
}

export interface RecordOfferPayload {
  kind: 'record-offer';
  roomId: string;
  gameId: string;
  digest: string;
  summary: RecordSummary;
  signatures: WitnessSignature[];
  bodySize: number;
  chunkCount: number;
  target: string;
}

export interface RecordRequestPayload {
  kind: 'record-request';
  roomId: string;
  gameId: string;
  digest: string;
  target: string;
}

export interface RecordChunkPayload {
  kind: 'record-chunk';
  roomId: string;
  gameId: string;
  digest: string;
  index: number;
  count: number;
  data: string;
  target: string;
}

export interface RecordSignPayload {
  kind: 'record-sign';
  roomId: string;
  gameId: string;
  digest: string;
  signature: string;
  target: string;
}

export interface RecordDeclinePayload {
  kind: 'record-decline';
  roomId: string;
  gameId: string;
  digest: string;
  reason: string;
  target: string;
}

export interface AudioStatePayload {
  kind: 'audio-state';
  roomId: string;
  enabled: boolean;
  muted: boolean;
}

export type AudioSignalKind = 'offer' | 'answer' | 'ice';

export interface AudioSignalPayload {
  kind: 'audio-signal';
  roomId: string;
  target: string;
  transferId: string;
  signal: AudioSignalKind;
  sdp?: SdpDescription;
  candidate?: IceCandidateData;
}

export type MmmmGamePayload =
  | RoomPayload
  | RosterClaim
  | GameStartPayload
  | RoundStartPayload
  | SealPayload
  | RevealPayload
  | GameEndPayload
  | RecordOfferPayload
  | RecordRequestPayload
  | RecordChunkPayload
  | RecordSignPayload
  | RecordDeclinePayload
  | AudioStatePayload
  | AudioSignalPayload;

export interface WordScore {
  word: string;
  matches: number;
  characters: number;
  points: number;
}

export interface RoundResult {
  groups: Array<{ word: string; players: string[]; characters: number; pointsEach: number }>;
  scores: Map<string, WordScore>;
}

export interface ThinkTiming {
  deadline: number;
  thinkEnd: number;
  allSubmitted: boolean;
}

export function createRoomConfig(
  maxPlayers = DEFAULT_MAX_PLAYERS,
  pointsTarget = DEFAULT_POINTS_TARGET,
  audio = DEFAULT_ROOM_AUDIO,
): RoomConfig {
  return {
    roomId: randomRendezvousId(),
    maxPlayers,
    pointsTarget,
    audio,
  };
}

export function createGameId(): string {
  return randomRendezvousId();
}

export function normalizeWord(input: string): string | null {
  if (typeof input !== 'string') return null;
  if (input.length > MAX_WORD_INPUT_UNITS) return null;
  const normalized = input
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\u2019/gu, "'");
  if (!normalized) return null;
  if (/\s/u.test(normalized)) return null;
  if (!/^[\p{L}\p{M}\p{N}'-]+$/u.test(normalized)) return null;
  if (!/[\p{L}\p{N}]/u.test(normalized)) return null;
  if (/\p{Default_Ignorable_Code_Point}/u.test(normalized)) return null;
  if (/\p{Me}/u.test(normalized)) return null;
  const codePoints = [...normalized];
  if (codePoints.length < 1 || codePoints.length > MAX_WORD_CODE_POINTS) return null;
  return normalized;
}

export function wordCharacters(word: string): number {
  return [...word].length;
}

export function randomNonce(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function commitmentFor(
  roomId: string,
  gameId: string,
  round: number,
  word: string,
  nonce: string,
): Promise<string> {
  return sha256Base64Url(
    canonicalJson({ kind: 'mmmm-seal', roomId, gameId, round, word, nonce }),
  );
}

export function scoreReveals(reveals: ReadonlyMap<string, string>): RoundResult {
  const groups = new Map<string, string[]>();
  for (const [author, word] of reveals) {
    const players = groups.get(word);
    if (players) players.push(author);
    else groups.set(word, [author]);
  }
  const scores = new Map<string, WordScore>();
  const resultGroups: RoundResult['groups'] = [];
  for (const [word, players] of groups) {
    const characters = wordCharacters(word);
    const pointsEach = (players.length - 1) * characters;
    resultGroups.push({ word, players: [...players].sort(), characters, pointsEach });
    for (const author of players) {
      scores.set(author, {
        word,
        matches: players.length - 1,
        characters,
        points: pointsEach,
      });
    }
  }
  resultGroups.sort(
    (left, right) =>
      right.players.length - left.players.length ||
      right.pointsEach - left.pointsEach ||
      left.word.localeCompare(right.word),
  );
  return { groups: resultGroups, scores };
}

export function computeThinkTiming(
  startedAt: number,
  players: readonly string[],
  seals: ReadonlyArray<{ author: string; createdAt: number }>,
): ThinkTiming {
  const roster = new Set(players);
  const ordered = [...seals]
    .filter((seal) => roster.has(seal.author))
    .sort((left, right) => left.createdAt - right.createdAt);
  const seen = new Set<string>();
  let deadline = startedAt + THINK_BASE_MS;
  for (const seal of ordered) {
    if (seen.has(seal.author)) continue;
    if (seal.createdAt > deadline) continue;
    seen.add(seal.author);
    deadline = Math.min(startedAt + THINK_MAX_MS, deadline + SEAL_EXTENSION_MS);
  }
  const allSubmitted = players.length > 0 && players.every((player) => seen.has(player));
  const latestSeal = ordered.reduce((latest, seal) => Math.max(latest, seal.createdAt), startedAt);
  return {
    deadline,
    allSubmitted,
    thinkEnd: allSubmitted ? latestSeal : deadline,
  };
}

export function roundHasMinimumSeals(sealCount: number): boolean {
  return sealCount >= MIN_ROUND_SEALS;
}

export function roundTimeoutAt(startedAt: number): number {
  return startedAt + ROUND_TIMEOUT_MS;
}

export function roundTimedOut(startedAt: number, sealCount: number, now: number): boolean {
  return !roundHasMinimumSeals(sealCount) && now >= roundTimeoutAt(startedAt);
}

export function totalScores(
  previous: ReadonlyMap<string, number>,
  round: RoundResult,
): Map<string, number> {
  const totals = new Map(previous);
  for (const [author, score] of round.scores) {
    totals.set(author, (totals.get(author) ?? 0) + score.points);
  }
  for (const player of previous.keys()) {
    if (!totals.has(player)) totals.set(player, previous.get(player) ?? 0);
  }
  return totals;
}

export function gameWinner(
  scores: ReadonlyMap<string, number>,
  target: number,
): { ended: boolean; winner: string | null; totals: Array<{ beingId: string; total: number }> } {
  const totals = [...scores]
    .map(([beingId, total]) => ({ beingId, total }))
    .sort((left, right) => right.total - left.total || left.beingId.localeCompare(right.beingId));
  const ended = totals.some((entry) => entry.total >= target);
  if (!ended) return { ended: false, winner: null, totals };
  const top = totals[0]?.total ?? 0;
  const leaders = totals.filter((entry) => entry.total === top);
  return {
    ended: true,
    winner: leaders.length === 1 ? (leaders[0]?.beingId ?? null) : null,
    totals,
  };
}

export async function createGameEnvelope(
  identity: MaskRecord,
  game: MmmmGamePayload,
): Promise<Envelope> {
  return createEnvelope(identity, { type: 'MMMM', game: game as unknown as Record<string, unknown> });
}

export function gameFromEnvelope(envelope: Envelope): MmmmGamePayload | null {
  if (envelope.type !== 'MMMM' || envelope.payload.type !== 'MMMM') return null;
  return parseGamePayload(envelope.payload.game);
}

export function isGameEnvelope(envelope: Envelope): boolean {
  return envelope.type === 'MMMM';
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRound(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isBase64UrlBytes(value: unknown, bytes: number): value is string {
  if (typeof value !== 'string') return false;
  try {
    const decoded = base64UrlToBytes(value);
    return decoded.length === bytes && bytesToBase64Url(decoded) === value;
  } catch {
    return false;
  }
}

function isDigest(value: unknown): value is string {
  return isBase64UrlBytes(value, 32);
}

function isSignature(value: unknown): value is string {
  return isBase64UrlBytes(value, 64);
}

function isPlayerList(value: unknown, max = MAX_MAX_PLAYERS): value is string[] {
  if (!Array.isArray(value) || value.length > max) return false;
  const seen = new Set<string>();
  for (const player of value) {
    if (typeof player !== 'string' || !isCanonicalId(player) || seen.has(player)) return false;
    seen.add(player);
  }
  return true;
}

function isScoreList(value: unknown): value is Array<{ beingId: string; total: number }> {
  if (!Array.isArray(value) || value.length > MAX_MAX_PLAYERS) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['beingId', 'total'])) return false;
    if (typeof entry.beingId !== 'string' || !isCanonicalId(entry.beingId)) return false;
    if (seen.has(entry.beingId)) return false;
    if (typeof entry.total !== 'number' || !Number.isSafeInteger(entry.total) || entry.total < 0) {
      return false;
    }
    seen.add(entry.beingId);
  }
  return true;
}

function parseRecordSummary(value: unknown): RecordSummary | null {
  if (!isRecord(value)) return null;
  if (!hasOnlyKeys(value, ['startedAt', 'endedAt', 'players', 'scores', 'winner'])) return null;
  if (!isTimestamp(value.startedAt) || !isTimestamp(value.endedAt)) return null;
  if (value.endedAt < value.startedAt) return null;
  if (!isPlayerList(value.players)) return null;
  if (!isScoreList(value.scores)) return null;
  if (value.winner !== null && (typeof value.winner !== 'string' || !isCanonicalId(value.winner))) {
    return null;
  }
  return {
    startedAt: value.startedAt,
    endedAt: value.endedAt,
    players: [...value.players],
    scores: value.scores.map((entry) => ({ beingId: entry.beingId, total: entry.total })),
    winner: value.winner,
  };
}

function parseSignatures(value: unknown): WitnessSignature[] | null {
  if (!Array.isArray(value) || value.length > MAX_RECORD_SIGNATURES) return null;
  const seen = new Set<string>();
  const signatures: WitnessSignature[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['author', 'signature'])) return null;
    if (typeof entry.author !== 'string' || !isCanonicalId(entry.author)) return null;
    if (!isSignature(entry.signature) || seen.has(entry.author)) return null;
    seen.add(entry.author);
    signatures.push({ author: entry.author, signature: entry.signature });
  }
  return signatures;
}

/** Strictly parse the opaque MMMM game body carried inside a signed envelope. */
export function parseGamePayload(value: unknown): MmmmGamePayload | null {
  if (!isRecord(value)) return null;
  const kind = value.kind;
  if (kind === 'room') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'maxPlayers', 'pointsTarget', 'audio'])) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (
      typeof value.maxPlayers !== 'number' ||
      !Number.isInteger(value.maxPlayers) ||
      value.maxPlayers < MIN_MAX_PLAYERS ||
      value.maxPlayers > MAX_MAX_PLAYERS
    ) {
      return null;
    }
    if (
      typeof value.pointsTarget !== 'number' ||
      !Number.isInteger(value.pointsTarget) ||
      value.pointsTarget < MIN_POINTS_TARGET ||
      value.pointsTarget > MAX_POINTS_TARGET
    ) {
      return null;
    }
    if (typeof value.audio !== 'boolean') return null;
    return {
      kind: 'room',
      roomId: value.roomId,
      maxPlayers: value.maxPlayers,
      pointsTarget: value.pointsTarget,
      audio: value.audio,
    };
  }
  if (kind === 'roster') {
    if (
      !hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'round', 'players', 'observedAt'])
    ) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (
      value.gameId !== null &&
      (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId))
    ) {
      return null;
    }
    if (value.round !== null && !isRound(value.round)) return null;
    if (!isPlayerList(value.players)) return null;
    if (!isTimestamp(value.observedAt)) return null;
    return {
      kind: 'roster',
      roomId: value.roomId,
      gameId: value.gameId,
      round: value.round,
      players: [...value.players],
      observedAt: value.observedAt,
    };
  }
  if (kind === 'game-start') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'players', 'startedAt'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isPlayerList(value.players)) return null;
    if (!isTimestamp(value.startedAt)) return null;
    return {
      kind: 'game-start',
      roomId: value.roomId,
      gameId: value.gameId,
      players: [...value.players],
      startedAt: value.startedAt,
    };
  }
  if (kind === 'round-start') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'round', 'players'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isRound(value.round)) return null;
    if (!isPlayerList(value.players)) return null;
    return {
      kind: 'round-start',
      roomId: value.roomId,
      gameId: value.gameId,
      round: value.round,
      players: [...value.players],
    };
  }
  if (kind === 'seal') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'round', 'commitment'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isRound(value.round)) return null;
    if (!isDigest(value.commitment)) return null;
    return {
      kind: 'seal',
      roomId: value.roomId,
      gameId: value.gameId,
      round: value.round,
      commitment: value.commitment,
    };
  }
  if (kind === 'reveal') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'round', 'word', 'nonce'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isRound(value.round)) return null;
    if (typeof value.word !== 'string' || normalizeWord(value.word) !== value.word) return null;
    if (!isBase64UrlBytes(value.nonce, 16)) return null;
    return {
      kind: 'reveal',
      roomId: value.roomId,
      gameId: value.gameId,
      round: value.round,
      word: value.word,
      nonce: value.nonce,
    };
  }
  if (kind === 'game-end') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'reason', 'scores', 'winner'])) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (value.reason !== 'target' && value.reason !== 'abandoned') return null;
    if (!isScoreList(value.scores)) return null;
    if (value.winner !== null && (typeof value.winner !== 'string' || !isCanonicalId(value.winner))) {
      return null;
    }
    return {
      kind: 'game-end',
      roomId: value.roomId,
      gameId: value.gameId,
      reason: value.reason,
      scores: value.scores.map((entry) => ({ beingId: entry.beingId, total: entry.total })),
      winner: value.winner,
    };
  }
  if (kind === 'record-offer') {
    if (
      !hasOnlyKeys(value, [
        'kind',
        'roomId',
        'gameId',
        'digest',
        'summary',
        'signatures',
        'bodySize',
        'chunkCount',
        'target',
      ])
    ) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isDigest(value.digest)) return null;
    const summary = parseRecordSummary(value.summary);
    if (!summary) return null;
    const signatures = parseSignatures(value.signatures);
    if (!signatures) return null;
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    if (
      typeof value.bodySize !== 'number' ||
      !Number.isSafeInteger(value.bodySize) ||
      value.bodySize <= 0 ||
      value.bodySize > MAX_RECORD_BYTES
    ) {
      return null;
    }
    if (
      typeof value.chunkCount !== 'number' ||
      !Number.isInteger(value.chunkCount) ||
      value.chunkCount < 1 ||
      value.chunkCount > MAX_RECORD_CHUNKS
    ) {
      return null;
    }
    return {
      kind: 'record-offer',
      roomId: value.roomId,
      gameId: value.gameId,
      digest: value.digest,
      summary,
      signatures,
      bodySize: value.bodySize,
      chunkCount: value.chunkCount,
      target: value.target,
    };
  }
  if (kind === 'record-request') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'digest', 'target'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isDigest(value.digest)) return null;
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    return {
      kind: 'record-request',
      roomId: value.roomId,
      gameId: value.gameId,
      digest: value.digest,
      target: value.target,
    };
  }
  if (kind === 'record-chunk') {
    if (
      !hasOnlyKeys(value, [
        'kind',
        'roomId',
        'gameId',
        'digest',
        'index',
        'count',
        'data',
        'target',
      ])
    ) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isDigest(value.digest)) return null;
    if (
      typeof value.index !== 'number' ||
      !Number.isInteger(value.index) ||
      value.index < 0 ||
      value.index >= MAX_RECORD_CHUNKS
    ) {
      return null;
    }
    if (
      typeof value.count !== 'number' ||
      !Number.isInteger(value.count) ||
      value.count < 1 ||
      value.count > MAX_RECORD_CHUNKS ||
      value.index >= value.count
    ) {
      return null;
    }
    if (typeof value.data !== 'string' || value.data.length > MAX_RECORD_CHUNK_DATA) return null;
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    return {
      kind: 'record-chunk',
      roomId: value.roomId,
      gameId: value.gameId,
      digest: value.digest,
      index: value.index,
      count: value.count,
      data: value.data,
      target: value.target,
    };
  }
  if (kind === 'record-sign') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'digest', 'signature', 'target'])) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isDigest(value.digest) || !isSignature(value.signature)) return null;
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    return {
      kind: 'record-sign',
      roomId: value.roomId,
      gameId: value.gameId,
      digest: value.digest,
      signature: value.signature,
      target: value.target,
    };
  }
  if (kind === 'record-decline') {
    if (
      !hasOnlyKeys(value, ['kind', 'roomId', 'gameId', 'digest', 'reason', 'target'])
    ) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.gameId !== 'string' || !isCanonicalId(value.gameId)) return null;
    if (!isDigest(value.digest)) return null;
    if (
      typeof value.reason !== 'string' ||
      value.reason.length === 0 ||
      value.reason.length > MAX_DECLINE_REASON
    ) {
      return null;
    }
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    return {
      kind: 'record-decline',
      roomId: value.roomId,
      gameId: value.gameId,
      digest: value.digest,
      reason: value.reason,
      target: value.target,
    };
  }
  if (kind === 'audio-state') {
    if (!hasOnlyKeys(value, ['kind', 'roomId', 'enabled', 'muted'])) return null;
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.enabled !== 'boolean' || typeof value.muted !== 'boolean') return null;
    return {
      kind: 'audio-state',
      roomId: value.roomId,
      enabled: value.enabled,
      muted: value.muted,
    };
  }
  if (kind === 'audio-signal') {
    if (
      !hasOnlyKeys(value, [
        'kind',
        'roomId',
        'target',
        'transferId',
        'signal',
        'sdp',
        'candidate',
      ])
    ) {
      return null;
    }
    if (typeof value.roomId !== 'string' || !isCanonicalId(value.roomId)) return null;
    if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
    if (!isTransferId(value.transferId)) return null;
    if (value.signal === 'offer' || value.signal === 'answer') {
      if ('candidate' in value) return null;
      const sdp = parseSdp(value.sdp, value.signal);
      if (!sdp) return null;
      return {
        kind: 'audio-signal',
        roomId: value.roomId,
        target: value.target,
        transferId: value.transferId,
        signal: value.signal,
        sdp,
      };
    }
    if (value.signal === 'ice') {
      if ('sdp' in value) return null;
      const candidate = parseCandidate(value.candidate);
      if (!candidate) return null;
      return {
        kind: 'audio-signal',
        roomId: value.roomId,
        target: value.target,
        transferId: value.transferId,
        signal: 'ice',
        candidate,
      };
    }
    return null;
  }
  return null;
}

export function playerLabel(id: string): string {
  return id.slice(0, 6);
}

export function sortedRoster(players: Iterable<string>): string[] {
  return [...new Set(players)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

export function lowestBeing(players: Iterable<string>): string | null {
  let lowest: string | null = null;
  for (const player of players) {
    if (lowest === null || player < lowest) lowest = player;
  }
  return lowest;
}

export function canonicalRank(players: Iterable<string>, being: string): number {
  let rank = 0;
  for (const player of players) {
    if (player < being) rank += 1;
  }
  return rank;
}

export function isCanonicalGameId(value: unknown): value is string {
  return typeof value === 'string' && isCanonicalId(value) && value.length <= MAX_GAME_ID;
}

export function isEventId(value: unknown): value is string {
  return typeof value === 'string' && EVENT_ID.test(value);
}
