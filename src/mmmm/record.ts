import { canonicalJson } from '../internet/bytes';
import { sha256Base64Url, verifyEnvelope } from '../internet/crypto';
import { stripRelayReceipts } from '../internet/relay-receipts';
import type { Envelope } from '../internet/types';
import {
  commitmentFor,
  gameFromEnvelope,
  gameWinner,
  scoreReveals,
  type RoomConfig,
  type WitnessSignature,
} from './protocol';

export interface RoundSealRecord {
  author: string;
  commitment: string;
  createdAt: number;
}

export interface RoundRevealRecord {
  author: string;
  word: string;
  nonce: string;
  createdAt: number;
}

export interface RoundScoreRecord {
  beingId: string;
  word: string;
  matches: number;
  characters: number;
  points: number;
}

export interface RoundRecord {
  round: number;
  startedAt: number;
  players: string[];
  seals: RoundSealRecord[];
  reveals: RoundRevealRecord[];
  scores: RoundScoreRecord[];
}

export interface GameRecord {
  digest: string;
  roomId: string;
  gameId: string;
  config: RoomConfig;
  startedAt: number;
  endedAt: number;
  players: string[];
  rounds: RoundRecord[];
  scores: Array<{ beingId: string; total: number }>;
  winner: string | null;
  reason: 'target' | 'abandoned';
  envelopes: Envelope[];
  signatures: WitnessSignature[];
}

export interface RecordBody {
  version: 1;
  roomId: string;
  gameId: string;
  config: RoomConfig;
  startedAt: number;
  endedAt: number;
  players: string[];
  rounds: RoundRecord[];
  scores: Array<{ beingId: string; total: number }>;
  winner: string | null;
  reason: 'target' | 'abandoned';
  envelopes: Envelope[];
}

export function recordBody(record: Omit<GameRecord, 'digest' | 'signatures'>): RecordBody {
  return {
    version: 1,
    roomId: record.roomId,
    gameId: record.gameId,
    config: record.config,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    players: [...record.players].sort(),
    rounds: record.rounds.map((round) => ({
      round: round.round,
      startedAt: round.startedAt,
      players: [...round.players].sort(),
      seals: [...round.seals]
        .sort((left, right) => left.createdAt - right.createdAt || left.author.localeCompare(right.author))
        .map((seal) => ({ ...seal })),
      reveals: [...round.reveals]
        .sort((left, right) => left.author.localeCompare(right.author))
        .map((reveal) => ({ ...reveal })),
      scores: [...round.scores]
        .sort((left, right) => left.beingId.localeCompare(right.beingId))
        .map((score) => ({ ...score })),
    })),
    scores: [...record.scores]
      .sort((left, right) => left.beingId.localeCompare(right.beingId))
      .map((score) => ({ ...score })),
    winner: record.winner,
    reason: record.reason,
    envelopes: [...record.envelopes]
      .sort(
        (left, right) =>
          left.createdAt - right.createdAt ||
          left.author.localeCompare(right.author) ||
          left.signature.localeCompare(right.signature),
      )
      .map((envelope) => stripRelayReceipts(envelope)),
  };
}

export async function recordDigest(
  record: Omit<GameRecord, 'digest' | 'signatures'>,
): Promise<string> {
  return sha256Base64Url(canonicalJson(recordBody(record)));
}

export function recordSize(record: GameRecord): number {
  return new TextEncoder().encode(canonicalJson(recordBody(record))).length;
}

export function isGameRecord(value: unknown): value is GameRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<GameRecord>;
  return (
    typeof record.digest === 'string' &&
    typeof record.roomId === 'string' &&
    typeof record.gameId === 'string' &&
    typeof record.startedAt === 'number' &&
    typeof record.endedAt === 'number' &&
    Array.isArray(record.players) &&
    Array.isArray(record.rounds) &&
    Array.isArray(record.scores) &&
    Array.isArray(record.envelopes) &&
    Array.isArray(record.signatures) &&
    (record.winner === null || typeof record.winner === 'string') &&
    (record.reason === 'target' || record.reason === 'abandoned') &&
    Boolean(record.config) &&
    typeof record.config?.roomId === 'string'
  );
}

export function recordParticipants(record: GameRecord): string[] {
  const players = new Set(record.players);
  for (const round of record.rounds) {
    for (const player of round.players) players.add(player);
    for (const seal of round.seals) players.add(seal.author);
    for (const reveal of round.reveals) players.add(reveal.author);
  }
  return [...players];
}

/** Verify that a record body is internally consistent and fully signed. */
export async function verifyRecordBody(
  body: RecordBody,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (body.version !== 1) return { ok: false, reason: 'Unknown record version.' };
  if (body.config.roomId !== body.roomId) return { ok: false, reason: 'Room mismatch.' };
  if (
    body.config.maxPlayers < 2 ||
    body.config.maxPlayers > 16 ||
    body.config.pointsTarget < 1 ||
    body.config.pointsTarget > 1000
  ) {
    return { ok: false, reason: 'Invalid room configuration.' };
  }
  if (body.config.audio !== undefined && typeof body.config.audio !== 'boolean') {
    return { ok: false, reason: 'Invalid room audio setting.' };
  }
  if (body.endedAt < body.startedAt) return { ok: false, reason: 'Invalid record time.' };
  if (body.players.length < 2) return { ok: false, reason: 'A game needs two players.' };
  const players = new Set(body.players);
  const totals = new Map<string, number>();

  for (const round of body.rounds) {
    if (round.players.length < 2) {
      return { ok: false, reason: 'A round needs two players.' };
    }
    if (!Number.isSafeInteger(round.round) || round.round < 1) {
      return { ok: false, reason: 'Invalid round number.' };
    }
    if (!Number.isSafeInteger(round.startedAt) || round.startedAt <= 0) {
      return { ok: false, reason: 'Invalid round time.' };
    }
    for (const player of round.players) {
      if (!players.has(player)) return { ok: false, reason: 'Round player is not in the game.' };
      if (!totals.has(player)) totals.set(player, 0);
    }
    const seals = new Map(round.seals.map((seal) => [seal.author, seal]));
    for (const seal of round.seals) {
      if (!round.players.includes(seal.author)) {
        return { ok: false, reason: 'Seal author is not in the round.' };
      }
    }
    const reveals = new Map<string, string>();
    for (const reveal of round.reveals) {
      if (!round.players.includes(reveal.author)) {
        return { ok: false, reason: 'Reveal author is not in the round.' };
      }
      const seal = seals.get(reveal.author);
      if (!seal) return { ok: false, reason: 'Reveal has no seal.' };
      const expected = await commitmentFor(
        body.roomId,
        body.gameId,
        round.round,
        reveal.word,
        reveal.nonce,
      );
      if (expected !== seal.commitment) {
        return { ok: false, reason: 'Reveal does not match its seal.' };
      }
      reveals.set(reveal.author, reveal.word);
    }
    const result = scoreReveals(reveals);
    for (const player of round.players) {
      const stored = round.scores.find((entry) => entry.beingId === player);
      const computed = result.scores.get(player);
      if (!stored) return { ok: false, reason: 'Round score is missing a player.' };
      if (
        stored.word !== (computed?.word ?? '') ||
        stored.matches !== (computed?.matches ?? 0) ||
        stored.characters !== (computed?.characters ?? 0) ||
        stored.points !== (computed?.points ?? 0)
      ) {
        return { ok: false, reason: 'Round score does not match the reveals.' };
      }
      totals.set(player, (totals.get(player) ?? 0) + stored.points);
    }
  }

  const expectedScores = [...totals]
    .map(([beingId, total]) => ({ beingId, total }))
    .sort((left, right) => left.beingId.localeCompare(right.beingId));
  const storedScores = [...body.scores]
    .map((entry) => ({ beingId: entry.beingId, total: entry.total }))
    .sort((left, right) => left.beingId.localeCompare(right.beingId));
  if (canonicalJson(expectedScores) !== canonicalJson(storedScores)) {
    return { ok: false, reason: 'Final scores do not match the rounds.' };
  }

  const end = gameWinner(totals, body.config.pointsTarget);
  if (body.reason === 'target') {
    if (!end.ended) return { ok: false, reason: 'The game did not reach its target.' };
    if (body.winner !== end.winner) return { ok: false, reason: 'Winner does not match the scores.' };
  } else {
    if (body.winner !== null) return { ok: false, reason: 'Abandoned game has a winner.' };
  }

  let hasGameStart = false;
  let hasGameEnd = false;
  for (const envelope of body.envelopes) {
    const verified = await verifyEnvelope(envelope);
    if (!verified) return { ok: false, reason: 'A record envelope is not signed correctly.' };
    const game = gameFromEnvelope(verified);
    if (!game || game.roomId !== body.roomId) {
      return { ok: false, reason: 'A record envelope belongs to another room.' };
    }
    if ('gameId' in game && game.gameId !== body.gameId) {
      return { ok: false, reason: 'A record envelope belongs to another game.' };
    }
    if (game.kind === 'game-start') {
      hasGameStart = true;
      for (const player of game.players) {
        if (!players.has(player)) {
          return { ok: false, reason: 'Game start roster does not match the record.' };
        }
      }
    }
    if (game.kind === 'game-end') hasGameEnd = true;
  }
  if (!hasGameStart) return { ok: false, reason: 'The record has no game start.' };
  if (body.reason === 'target' && !hasGameEnd) {
    return { ok: false, reason: 'The record has no game end.' };
  }
  return { ok: true };
}
