import { normalizeWord } from './protocol';
import { recordParticipants, type GameRecord } from './record';

/**
 * A being's local, record-backed history. The world map is a memory of this
 * browser's records, never a global truth shared by peers.
 */
export interface BeingHistory {
  /** Distinct local records that include this being. */
  games: number;
  /** Sum of this being's final totals across those records. */
  points: number;
  rooms: Set<string>;
  lastPlayed: number;
}

export interface PairHistory {
  /** Distinct records in which both beings appeared. */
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
}

export interface WorldHistory {
  beings: Map<string, BeingHistory>;
  pairs: Map<string, PairHistory>;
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
    stats = { games: 0, rounds: 0, points: 0, lastPlayed: 0 };
    pairs.set(key, stats);
  }
  return stats;
}

/**
 * Aggregate every locally held record into being and pair histories. Records
 * with the same room and game ID are counted once, so re-witnessed copies do
 * not inflate the world map.
 */
export function buildWorldHistory(records: readonly GameRecord[]): WorldHistory {
  const beings = new Map<string, BeingHistory>();
  const pairs = new Map<string, PairHistory>();
  const seenGames = new Set<string>();

  for (const record of records) {
    const gameKey = `${record.roomId}\u0000${record.gameId}`;
    if (seenGames.has(gameKey)) continue;
    seenGames.add(gameKey);

    const participants = recordParticipants(record);
    const finalScores = new Map(record.scores.map((entry) => [entry.beingId, entry.total]));
    const roundTotals = new Map<string, number>();
    for (const round of record.rounds) {
      for (const entry of round.scores) {
        roundTotals.set(entry.beingId, (roundTotals.get(entry.beingId) ?? 0) + entry.points);
      }
    }

    for (const id of participants) {
      const stats = ensureBeing(beings, id);
      stats.games += 1;
      stats.points += finalScores.get(id) ?? roundTotals.get(id) ?? 0;
      stats.rooms.add(record.roomId);
      stats.lastPlayed = Math.max(stats.lastPlayed, record.endedAt);
    }

    for (let leftIndex = 0; leftIndex < participants.length; leftIndex += 1) {
      const left = participants[leftIndex]!;
      for (let rightIndex = leftIndex + 1; rightIndex < participants.length; rightIndex += 1) {
        const pair = ensurePair(pairs, left, participants[rightIndex]!);
        pair.games += 1;
        pair.lastPlayed = Math.max(pair.lastPlayed, record.endedAt);
      }
    }

    for (const round of record.rounds) {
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
            pair.lastPlayed = Math.max(pair.lastPlayed, record.endedAt);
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
