import { canonicalJson } from '../internet/bytes';
import { sha256Base64Url, verifyEnvelope } from '../internet/crypto';
import { stripRelayReceipts } from '../internet/relay-receipts';
import type { Envelope } from '../internet/types';
import {
  commitmentFor,
  gameFromEnvelope,
  gameWinner,
  normalizeWord,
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

/**
 * A completed round saved as soon as it scores, before the game ends. The
 * receipt is local evidence for world-map closeness; the final game record
 * remains the full-game transcript.
 */
export interface RoundReceipt extends RoundRecord {
  id: string;
  roomId: string;
  gameId: string;
  endedAt: number;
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

interface SignedSealEvidence {
  author: string;
  commitment: string;
  createdAt: number;
}

interface SignedRevealEvidence {
  author: string;
  word: string;
  nonce: string;
  createdAt: number;
}

interface RoundEvidence {
  seals: SignedSealEvidence[];
  reveals: SignedRevealEvidence[];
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

export function roundReceiptId(roomId: string, gameId: string, round: number): string {
  return `${roomId}\u0000${gameId}\u0000${round}`;
}

export function roundReceiptFromRound(
  roomId: string,
  gameId: string,
  round: RoundRecord,
  endedAt: number,
): RoundReceipt {
  return {
    id: roundReceiptId(roomId, gameId, round.round),
    roomId,
    gameId,
    endedAt,
    round: round.round,
    startedAt: round.startedAt,
    players: [...round.players],
    seals: round.seals.map((seal) => ({ ...seal })),
    reveals: round.reveals.map((reveal) => ({ ...reveal })),
    scores: round.scores.map((score) => ({ ...score })),
  };
}

export function roundReceiptsFromRecord(record: GameRecord): RoundReceipt[] {
  return record.rounds.map((round) =>
    roundReceiptFromRound(record.roomId, record.gameId, round, record.endedAt),
  );
}

export function roundReceiptSize(receipt: RoundReceipt): number {
  return new TextEncoder().encode(JSON.stringify(receipt)).length;
}

export function isRoundReceipt(value: unknown): value is RoundReceipt {
  if (!value || typeof value !== 'object') return false;
  const receipt = value as Partial<RoundReceipt>;
  if (typeof receipt.roomId !== 'string' || typeof receipt.gameId !== 'string') return false;
  if (!Number.isSafeInteger(receipt.round) || (receipt.round ?? 0) < 1) return false;
  if (!Number.isSafeInteger(receipt.startedAt) || (receipt.startedAt ?? 0) <= 0) return false;
  if (!Number.isSafeInteger(receipt.endedAt) || (receipt.endedAt ?? 0) <= 0) return false;
  if (receipt.id !== roundReceiptId(receipt.roomId, receipt.gameId, receipt.round!)) return false;
  return (
    Array.isArray(receipt.players) &&
    Array.isArray(receipt.seals) &&
    Array.isArray(receipt.reveals) &&
    Array.isArray(receipt.scores)
  );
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
  const evidence = new Map<number, RoundEvidence>();
  const seenRounds = new Set<number>();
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
      continue;
    }
    if (game.kind === 'game-end') {
      hasGameEnd = true;
      continue;
    }
    if (game.kind !== 'seal' && game.kind !== 'reveal') continue;
    let round = evidence.get(game.round);
    if (!round) {
      round = { seals: [], reveals: [] };
      evidence.set(game.round, round);
    }
    if (game.kind === 'seal') {
      round.seals.push({
        author: verified.author,
        commitment: game.commitment,
        createdAt: verified.createdAt,
      });
    } else {
      round.reveals.push({
        author: verified.author,
        word: game.word,
        nonce: game.nonce,
        createdAt: verified.createdAt,
      });
    }
  }

  for (const [roundNumber, round] of evidence) {
    if (round.reveals.length > 0 && round.seals.length === 0) {
      return { ok: false, reason: `Round ${roundNumber} has a reveal without a signed seal.` };
    }
  }

  for (const round of body.rounds) {
    if (round.players.length < 2) {
      return { ok: false, reason: 'A round needs two players.' };
    }
    if (!Number.isSafeInteger(round.round) || round.round < 1) {
      return { ok: false, reason: 'Invalid round number.' };
    }
    if (seenRounds.has(round.round)) {
      return { ok: false, reason: 'A record has more than one round with the same number.' };
    }
    seenRounds.add(round.round);
    if (!Number.isSafeInteger(round.startedAt) || round.startedAt <= 0) {
      return { ok: false, reason: 'Invalid round time.' };
    }
    for (const reveal of round.reveals) {
      if (normalizeWord(reveal.word) !== reveal.word) {
        return { ok: false, reason: 'A reveal word is not normalized.' };
      }
    }
    for (const player of round.players) {
      if (!players.has(player)) return { ok: false, reason: 'Round player is not in the game.' };
      if (!totals.has(player)) totals.set(player, 0);
    }
    const signedRound = evidence.get(round.round);
    const seals = new Map<string, RoundSealRecord>();
    for (const seal of round.seals) {
      if (!round.players.includes(seal.author)) {
        return { ok: false, reason: 'Seal author is not in the round.' };
      }
      if (seals.has(seal.author)) {
        return { ok: false, reason: 'A round has more than one seal for an author.' };
      }
      seals.set(seal.author, seal);
      if (
        signedRound &&
        !signedRound.seals.some(
          (signed) =>
            signed.author === seal.author &&
            signed.commitment === seal.commitment &&
            signed.createdAt === seal.createdAt,
        )
      ) {
        return { ok: false, reason: 'A seal does not match its signed envelope.' };
      }
    }
    const reveals = new Map<string, string>();
    for (const reveal of round.reveals) {
      if (!round.players.includes(reveal.author)) {
        return { ok: false, reason: 'Reveal author is not in the round.' };
      }
      if (reveals.has(reveal.author)) {
        return { ok: false, reason: 'A round has more than one reveal for an author.' };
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
      if (
        signedRound &&
        !signedRound.reveals.some(
          (signed) =>
            signed.author === reveal.author &&
            signed.word === reveal.word &&
            signed.nonce === reveal.nonce &&
            signed.createdAt === reveal.createdAt,
        )
      ) {
        return { ok: false, reason: 'A reveal does not match its signed envelope.' };
      }
      reveals.set(reveal.author, reveal.word);
    }
    if (signedRound) {
      for (const signed of signedRound.seals) {
        if (
          !round.seals.some(
            (seal) =>
              seal.author === signed.author &&
              seal.commitment === signed.commitment &&
              seal.createdAt === signed.createdAt,
          )
        ) {
          return { ok: false, reason: 'A signed seal is missing from the record.' };
        }
      }
      for (const signed of signedRound.reveals) {
        if (
          !round.reveals.some(
            (reveal) =>
              reveal.author === signed.author &&
              reveal.word === signed.word &&
              reveal.nonce === signed.nonce &&
              reveal.createdAt === signed.createdAt,
          )
        ) {
          return { ok: false, reason: 'A signed reveal is missing from the record.' };
        }
      }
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

  for (const roundNumber of evidence.keys()) {
    if (!seenRounds.has(roundNumber)) {
      return { ok: false, reason: 'A signed round is missing from the record.' };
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

  if (!hasGameStart) return { ok: false, reason: 'The record has no game start.' };
  if (body.reason === 'target' && !hasGameEnd) {
    return { ok: false, reason: 'The record has no game end.' };
  }
  return { ok: true };
}
