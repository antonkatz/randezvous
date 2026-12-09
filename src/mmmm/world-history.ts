import { normalizeWord } from './protocol';
import {
  recordParticipants,
  type GameRecord,
  type RoundReceipt,
  type RoundRecord,
} from './record';

/**
 * A being's local, record-backed history. The world map is a memory of this
 * browser's records, never a global truth shared by peers.
 */
export interface BeingHistory {
  /** Distinct local games that include this being. */
  games: number;
  /** Sum of this being's final totals across those games. */
  points: number;
  rooms: Set<string>;
  lastPlayed: number;
}

export interface SharedWordHistory {
  /** Rounds in which both beings revealed this normalized word. */
  rounds: number;
  /** End time of the most recent local game that contained such a round. */
  lastPlayed: number;
}

export interface PairHistory {
  /** Distinct local games in which both beings appeared. */
  games: number;
  /** Rounds in which both beings revealed the same normalized word. */
  rounds: number;
  /**
   * Sum of the points each being earned from matching the other. The current
   * scoring formula makes both sides equal, but the weight is derived from the
   * stored per-round score rows so a future formula can change it.
   */
  points: number;
  lastPlayed: number;
  /** Normalized words both beings revealed together, keyed by the word. */
  words: Map<string, SharedWordHistory>;
}

export interface WorldHistory {
  beings: Map<string, BeingHistory>;
  pairs: Map<string, PairHistory>;
}

interface HistoryGame {
  roomId: string;
  gameId: string;
  startedAt: number;
  endedAt: number;
  hasRecord: boolean;
  participants: Set<string>;
  rounds: Map<number, RoundRecord>;
  finalScores: Map<string, number> | null;
}

/** Stable, order-independent key for two being IDs. */
export function pairKey(left: string, right: string): string {
  return left < right ? `${left}\u0000${right}` : `${right}\u0000${left}`;
}

function ensureBeing(beings: Map<string, BeingHistory>, id: string): BeingHistory {
  let stats = beings.get(id);
  if (!stats) {
    stats = { games: 0, points: 0, rooms: new Set(), lastPlayed: 0 };
    beings.set(id, stats);
  }
  return stats;
}

function ensurePair(pairs: Map<string, PairHistory>, left: string, right: string): PairHistory {
  const key = pairKey(left, right);
  let stats = pairs.get(key);
  if (!stats) {
    stats = { games: 0, rounds: 0, points: 0, lastPlayed: 0, words: new Map() };
    pairs.set(key, stats);
  }
  return stats;
}

function ensureGame(
  games: Map<string, HistoryGame>,
  roomId: string,
  gameId: string,
): HistoryGame {
  const key = `${roomId}\u0000${gameId}`;
  let game = games.get(key);
  if (!game) {
    game = {
      roomId,
      gameId,
      startedAt: Number.POSITIVE_INFINITY,
      endedAt: 0,
      hasRecord: false,
      participants: new Set(),
      rounds: new Map(),
      finalScores: null,
    };
    games.set(key, game);
  }
  return game;
}

function roundParticipants(round: RoundRecord): string[] {
  const players = new Set(round.players);
  for (const seal of round.seals) players.add(seal.author);
  for (const reveal of round.reveals) players.add(reveal.author);
  return [...players];
}

function addReceipt(game: HistoryGame, receipt: RoundReceipt): void {
  for (const player of roundParticipants(receipt)) game.participants.add(player);
  if (!game.rounds.has(receipt.round)) {
    game.rounds.set(receipt.round, {
      round: receipt.round,
      startedAt: receipt.startedAt,
      players: [...receipt.players],
      seals: receipt.seals.map((seal) => ({ ...seal })),
      reveals: receipt.reveals.map((reveal) => ({ ...reveal })),
      scores: receipt.scores.map((score) => ({ ...score })),
    });
  }
  if (!game.hasRecord) {
    game.startedAt = Math.min(game.startedAt, receipt.startedAt);
    game.endedAt = Math.max(game.endedAt, receipt.endedAt);
  }
}

/**
 * Aggregate locally held records and completed-round receipts into being and
 * pair histories. A game or round is counted once by room, game, and round ID,
 * so a final record supersedes the receipts that built the same history.
 */
export function buildWorldHistory(
  records: readonly GameRecord[],
  receipts: readonly RoundReceipt[] = [],
): WorldHistory {
  const beings = new Map<string, BeingHistory>();
  const pairs = new Map<string, PairHistory>();
  const games = new Map<string, HistoryGame>();

  for (const record of records) {
    const key = `${record.roomId}\u0000${record.gameId}`;
    if (games.has(key)) continue;
    const game = ensureGame(games, record.roomId, record.gameId);
    game.hasRecord = true;
    game.startedAt = record.startedAt;
    game.endedAt = record.endedAt;
    for (const participant of recordParticipants(record)) game.participants.add(participant);
    for (const round of record.rounds) game.rounds.set(round.round, round);
    game.finalScores = new Map(record.scores.map((entry) => [entry.beingId, entry.total]));
  }

  for (const receipt of receipts) {
    addReceipt(ensureGame(games, receipt.roomId, receipt.gameId), receipt);
  }

  for (const game of games.values()) {
    const participants = [...game.participants];
    const roundTotals = new Map<string, number>();
    for (const round of game.rounds.values()) {
      for (const entry of round.scores) {
        roundTotals.set(entry.beingId, (roundTotals.get(entry.beingId) ?? 0) + entry.points);
      }
    }

    for (const id of participants) {
      const stats = ensureBeing(beings, id);
      const final = game.finalScores?.get(id);
      const fromRounds = roundTotals.get(id) ?? 0;
      stats.games += 1;
      stats.points += final === undefined ? fromRounds : Math.max(final, fromRounds);
      stats.rooms.add(game.roomId);
      stats.lastPlayed = Math.max(stats.lastPlayed, game.endedAt);
    }

    for (let leftIndex = 0; leftIndex < participants.length; leftIndex += 1) {
      const left = participants[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < participants.length; rightIndex += 1) {
        const pair = ensurePair(pairs, left, participants[rightIndex]!);
        pair.games += 1;
        pair.lastPlayed = Math.max(pair.lastPlayed, game.endedAt);
      }
    }

    for (const round of game.rounds.values()) {
      const groups = new Map<string, Set<string>>();
      for (const reveal of round.reveals) {
        const word = normalizeWord(reveal.word) ?? reveal.word.trim().toLowerCase();
        if (!word) continue;
        let authors = groups.get(word);
        if (!authors) groups.set(word, (authors = new Set()));
        authors.add(reveal.author);
      }
      const scores = new Map(round.scores.map((entry) => [entry.beingId, entry]));
      for (const [word, authorSet] of groups) {
        const authors = [...authorSet];
        if (authors.length < 2) continue;
        for (let leftIndex = 0; leftIndex < authors.length; leftIndex += 1) {
          const left = authors[leftIndex]!;
          for (let rightIndex = leftIndex + 1; rightIndex < authors.length; rightIndex += 1) {
            const right = authors[rightIndex]!;
            const pair = ensurePair(pairs, left, right);
            pair.rounds += 1;
            pair.points +=
              matchContribution(scores.get(left), word) +
              matchContribution(scores.get(right), word);
            pair.lastPlayed = Math.max(pair.lastPlayed, game.endedAt);
            let sharedWord = pair.words.get(word);
            if (!sharedWord) {
              sharedWord = { rounds: 0, lastPlayed: 0 };
              pair.words.set(word, sharedWord);
            }
            sharedWord.rounds += 1;
            sharedWord.lastPlayed = Math.max(sharedWord.lastPlayed, game.endedAt);
          }
        }
      }
    }
  }

  return { beings, pairs };
}

/**
 * How many points one player earned from one matched partner. Stored score
 * rows split evenly across matched partners; the word length is a fallback for
 * legacy rows that predate the current score shape.
 */
function matchContribution(
  score: { matches: number; points: number } | undefined,
  word: string,
): number {
  if (score && score.matches > 0) return score.points / score.matches;
  return word.length;
}
