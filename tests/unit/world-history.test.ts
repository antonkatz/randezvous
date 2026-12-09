import { describe, expect, it } from 'vitest';
import {
  roundReceiptFromRound,
  type GameRecord,
  type RoundReceipt,
  type RoundRecord,
} from '../../src/mmmm/record';
import { buildWorldHistory, pairKey } from '../../src/mmmm/world-history';

function round(
  number: number,
  players: string[],
  words: Record<string, string>,
  scores: Record<string, { matches: number; points: number }>,
): RoundRecord {
  return {
    round: number,
    startedAt: number * 1_000,
    players,
    seals: players.map((author) => ({
      author,
      commitment: `${author}-seal`,
      createdAt: number * 1_000,
    })),
    reveals: players.map((author) => ({
      author,
      word: words[author] ?? '',
      nonce: `${author}-nonce`,
      createdAt: number * 1_000,
    })),
    scores: players.map((beingId) => ({
      beingId,
      word: words[beingId] ?? '',
      matches: scores[beingId]?.matches ?? 0,
      characters: (words[beingId] ?? '').length,
      points: scores[beingId]?.points ?? 0,
    })),
  };
}

function receipt(gameId: string, value: RoundRecord, endedAt: number): RoundReceipt {
  return roundReceiptFromRound('room-a', gameId, value, endedAt);
}

function record(
  gameId: string,
  players: string[],
  rounds: RoundRecord[],
  totals: Record<string, number>,
  endedAt = 10_000,
): GameRecord {
  return {
    digest: `digest-${gameId}`,
    roomId: 'room-a',
    gameId,
    config: { roomId: 'room-a', maxPlayers: 5, pointsTarget: 25 },
    startedAt: 1_000,
    endedAt,
    players,
    rounds,
    scores: players.map((beingId) => ({ beingId, total: totals[beingId] ?? 0 })),
    winner: null,
    reason: 'target',
    envelopes: [],
    signatures: [],
  };
}

describe('MMMM world history', () => {
  it('weights a pair by the points each being earned from the other', () => {
    const history = buildWorldHistory([
      record(
        'g1',
        ['a', 'b'],
        [
          round(1, ['a', 'b'], { a: 'meld', b: 'meld' }, {
            a: { matches: 1, points: 4 },
            b: { matches: 1, points: 4 },
          }),
        ],
        { a: 4, b: 4 },
      ),
    ]);

    const pair = history.pairs.get(pairKey('a', 'b'));
    expect(pair).toMatchObject({ games: 1, rounds: 1, points: 8 });
    expect(history.beings.get('a')).toMatchObject({ games: 1, points: 4 });
    expect(history.beings.get('a')?.rooms).toEqual(new Set(['room-a']));
  });

  it('counts every pair in a three-way match', () => {
    const history = buildWorldHistory([
      record(
        'g2',
        ['a', 'b', 'c'],
        [
          round(
            1,
            ['a', 'b', 'c'],
            { a: 'mind', b: 'mind', c: 'mind' },
            {
              a: { matches: 2, points: 8 },
              b: { matches: 2, points: 8 },
              c: { matches: 2, points: 8 },
            },
          ),
        ],
        { a: 8, b: 8, c: 8 },
      ),
    ]);

    for (const [left, right] of [
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]) {
      expect(history.pairs.get(pairKey(left!, right!))).toMatchObject({
        rounds: 1,
        points: 8,
      });
    }
  });

  it('normalizes revealed words before pairing them', () => {
    const history = buildWorldHistory([
      record(
        'g3',
        ['a', 'b'],
        [
          round(1, ['a', 'b'], { a: 'Meld', b: 'meld' }, {
            a: { matches: 1, points: 4 },
            b: { matches: 1, points: 4 },
          }),
        ],
        { a: 4, b: 4 },
      ),
    ]);

    expect(history.pairs.get(pairKey('a', 'b'))).toMatchObject({
      rounds: 1,
      points: 8,
    });
  });

  it('counts co-players without a match as a game but not a match', () => {
    const history = buildWorldHistory([
      record(
        'g4',
        ['a', 'b'],
        [
          round(1, ['a', 'b'], { a: 'meld', b: 'cat' }, {
            a: { matches: 0, points: 0 },
            b: { matches: 0, points: 0 },
          }),
        ],
        { a: 0, b: 0 },
      ),
    ]);

    const pair = history.pairs.get(pairKey('a', 'b'));
    expect(pair).toMatchObject({
      games: 1,
      rounds: 0,
      points: 0,
    });
    expect(pair?.words.size).toBe(0);
  });

  it('lists the normalized words a pair shared and counts repeated rounds', () => {
    const history = buildWorldHistory([
      record(
        'g9',
        ['a', 'b', 'c'],
        [
          round(1, ['a', 'b', 'c'], { a: 'Meld', b: 'meld', c: 'cat' }, {
            a: { matches: 1, points: 4 },
            b: { matches: 1, points: 4 },
            c: { matches: 0, points: 0 },
          }),
          round(2, ['a', 'b', 'c'], { a: 'meld', b: 'meld', c: 'meld' }, {
            a: { matches: 2, points: 8 },
            b: { matches: 2, points: 8 },
            c: { matches: 2, points: 8 },
          }),
        ],
        { a: 12, b: 12, c: 8 },
        12_000,
      ),
    ]);

    const ab = history.pairs.get(pairKey('a', 'b'));
    expect([...(ab?.words.keys() ?? [])]).toEqual(['meld']);
    expect(ab?.words.get('meld')).toMatchObject({ rounds: 2, lastPlayed: 12_000 });

    const ac = history.pairs.get(pairKey('a', 'c'));
    expect([...(ac?.words.keys() ?? [])]).toEqual(['meld']);
    expect(ac?.words.get('meld')).toMatchObject({ rounds: 1, lastPlayed: 12_000 });
  });

  it('counts a re-stored game once and keeps the latest play time', () => {
    const first = record(
      'g5',
      ['a', 'b'],
      [round(1, ['a', 'b'], { a: 'meld', b: 'meld' }, {
        a: { matches: 1, points: 4 },
        b: { matches: 1, points: 4 },
      })],
      { a: 4, b: 4 },
      10_000,
    );
    const second = { ...first, digest: 'another-copy', endedAt: 20_000 };
    const history = buildWorldHistory([first, second]);

    expect(history.beings.get('a')).toMatchObject({ games: 1, points: 4, lastPlayed: 10_000 });
    expect(history.pairs.get(pairKey('a', 'b'))).toMatchObject({
      games: 1,
      rounds: 1,
      points: 8,
    });
  });

  it('counts completed round receipts before a game record exists', () => {
    const history = buildWorldHistory(
      [],
      [
        receipt(
          'g6',
          round(1, ['a', 'b'], { a: 'meld', b: 'meld' }, {
            a: { matches: 1, points: 4 },
            b: { matches: 1, points: 4 },
          }),
          2_000,
        ),
      ],
    );

    expect(history.beings.get('a')).toMatchObject({
      games: 1,
      points: 4,
      lastPlayed: 2_000,
    });
    expect(history.pairs.get(pairKey('a', 'b'))).toMatchObject({
      games: 1,
      rounds: 1,
      points: 8,
      lastPlayed: 2_000,
    });
  });

  it('keeps every completed round when the game never reaches a record', () => {
    const first = receipt(
      'g7',
      round(1, ['a', 'b'], { a: 'meld', b: 'meld' }, {
        a: { matches: 1, points: 4 },
        b: { matches: 1, points: 4 },
      }),
      2_000,
    );
    const second = receipt(
      'g7',
      round(2, ['a', 'b'], { a: 'meld', b: 'meld' }, {
        a: { matches: 1, points: 4 },
        b: { matches: 1, points: 4 },
      }),
      3_000,
    );
    const history = buildWorldHistory([], [first, second]);

    expect(history.beings.get('a')).toMatchObject({ games: 1, points: 8 });
    expect(history.pairs.get(pairKey('a', 'b'))).toMatchObject({
      games: 1,
      rounds: 2,
      points: 16,
    });
  });

  it('deduplicates receipt rounds once the final record arrives', () => {
    const roundRecord = round(1, ['a', 'b'], { a: 'meld', b: 'meld' }, {
      a: { matches: 1, points: 4 },
      b: { matches: 1, points: 4 },
    });
    const final = record('g8', ['a', 'b'], [roundRecord], { a: 4, b: 4 }, 10_000);
    const history = buildWorldHistory([final], [receipt('g8', roundRecord, 2_000)]);

    expect(history.beings.get('a')).toMatchObject({
      games: 1,
      points: 4,
      lastPlayed: 10_000,
    });
    expect(history.pairs.get(pairKey('a', 'b'))).toMatchObject({
      games: 1,
      rounds: 1,
      points: 8,
    });
  });
});
