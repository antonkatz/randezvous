import { describe, expect, it } from 'vitest';
import { randomRendezvousId } from '../../src/internet/ids';
import {
  canonicalRank,
  commitmentFor,
  computeThinkTiming,
  createRoomConfig,
  DEFAULT_MAX_PLAYERS,
  DEFAULT_POINTS_TARGET,
  gameWinner,
  normalizeWord,
  parseGamePayload,
  roundHasMinimumSeals,
  roundTimedOut,
  roundTimeoutAt,
  ROUND_TIMEOUT_MS,
  scoreReveals,
  THINK_BASE_MS,
  type RosterClaim,
} from '../../src/mmmm/protocol';
import {
  confirmedRoster,
  gameRosterWithGrace,
  mutualRoster,
  relayLivePeers,
  rosterKey,
} from '../../src/mmmm/roster';
import { parseEventSnapshot } from '../../src/mmmm/events';

describe('MMMM word normalization', () => {
  it('normalizes case, spacing, and curly apostrophes', () => {
    expect(normalizeWord('  Hello ')).toBe('hello');
    expect(normalizeWord('Don’t')).toBe("don't");
    expect(normalizeWord('ice-cream')).toBe('ice-cream');
    expect(normalizeWord('ÉTÉ')).toBe('été');
  });

  it('rejects multiple words, emoji, punctuation, and oversized words', () => {
    expect(normalizeWord('two words')).toBeNull();
    expect(normalizeWord('hello!')).toBeNull();
    expect(normalizeWord('😀')).toBeNull();
    expect(normalizeWord("'")).toBeNull();
    expect(normalizeWord('a'.repeat(33))).toBeNull();
  });

  it('rejects bidi controls, zero-width characters, and emoji-like marks', () => {
    expect(normalizeWord('abc\u202Edef')).toBeNull();
    expect(normalizeWord('\u2066abc\u2069')).toBeNull();
    expect(normalizeWord('a\u200Bb')).toBeNull();
    expect(normalizeWord('a\u200Db')).toBeNull();
    expect(normalizeWord('a\uFE0F')).toBeNull();
    expect(normalizeWord('1\uFE0F\u20E3')).toBeNull();
    expect(normalizeWord('a\u20DD')).toBeNull();
    expect(normalizeWord('a\u034Fb')).toBeNull();
  });

  it('rejects markup-shaped input before it can reach a renderer', () => {
    expect(normalizeWord('<img src=x>')).toBeNull();
    expect(normalizeWord('"><script>')).toBeNull();
    expect(normalizeWord('a&b')).toBeNull();
  });

  it('keeps right-to-left words intact for isolated display', () => {
    expect(normalizeWord('سلام')).toBe('سلام');
    expect(normalizeWord('שלום')).toBe('שלום');
  });

  it('accepts decomposed scripts within the cheap input bound', () => {
    const jamo = '\u1112\u1161\u11ab';
    expect(normalizeWord(jamo.repeat(32))).toBe('한'.repeat(32));
  });

  it('bounds combining-mark spam at the code-point cap', () => {
    expect(normalizeWord('a' + '\u0301'.repeat(32))).not.toBeNull();
    expect(normalizeWord('a' + '\u0301'.repeat(33))).toBeNull();
  });

  it('rejects a huge reveal before normalization work', () => {
    expect(normalizeWord('a'.repeat(200_000))).toBeNull();
  });

  it('accepts exactly 32 characters', () => {
    expect(normalizeWord('a'.repeat(32))).toBe('a'.repeat(32));
  });
});

describe('MMMM round scoring', () => {
  it('scores each pairwise match times the character count', () => {
    const result = scoreReveals(
      new Map([
        ['a', 'mind'],
        ['b', 'mind'],
        ['c', 'cat'],
      ]),
    );
    expect(result.scores.get('a')).toMatchObject({ matches: 1, characters: 4, points: 4 });
    expect(result.scores.get('b')).toMatchObject({ matches: 1, characters: 4, points: 4 });
    expect(result.scores.get('c')).toMatchObject({ matches: 0, characters: 3, points: 0 });
    expect(result.groups[0]?.word).toBe('mind');
  });

  it('scores a 3-way match as two matches each', () => {
    const result = scoreReveals(
      new Map([
        ['a', 'hello'],
        ['b', 'hello'],
        ['c', 'hello'],
      ]),
    );
    for (const player of ['a', 'b', 'c']) {
      expect(result.scores.get(player)?.points).toBe(10);
    }
  });
});

describe('MMMM think timing', () => {
  const players = ['a', 'b', 'c', 'd'];
  const start = 1_000_000;

  it('starts with a 20 second clock', () => {
    const timing = computeThinkTiming(start, players, []);
    expect(timing.deadline).toBe(start + THINK_BASE_MS);
    expect(timing.thinkEnd).toBe(start + THINK_BASE_MS);
    expect(timing.allSubmitted).toBe(false);
  });

  it('adds 10 seconds per signed seal and ends immediately when all submit', () => {
    const timing = computeThinkTiming(start, players, [
      { author: 'a', createdAt: start + 1_000 },
      { author: 'b', createdAt: start + 2_000 },
    ]);
    expect(timing.deadline).toBe(start + 40_000);
    expect(timing.allSubmitted).toBe(false);
    expect(timing.thinkEnd).toBe(start + 40_000);

    const all = computeThinkTiming(start, players, [
      { author: 'a', createdAt: start + 1_000 },
      { author: 'b', createdAt: start + 2_000 },
      { author: 'c', createdAt: start + 3_000 },
      { author: 'd', createdAt: start + 4_000 },
    ]);
    expect(all.deadline).toBe(start + 60_000);
    expect(all.allSubmitted).toBe(true);
    expect(all.thinkEnd).toBe(start + 4_000);
  });

  it('ignores a seal signed after the deadline it would extend', () => {
    const timing = computeThinkTiming(start, players, [
      { author: 'a', createdAt: start + 1_000 },
      { author: 'b', createdAt: start + 31_000 },
    ]);
    expect(timing.deadline).toBe(start + 30_000);
    expect(timing.allSubmitted).toBe(false);
  });

  it('requires two seals before the think phase may end', () => {
    expect(roundHasMinimumSeals(0)).toBe(false);
    expect(roundHasMinimumSeals(1)).toBe(false);
    expect(roundHasMinimumSeals(2)).toBe(true);
  });

  it('times out only while fewer than two seals exist', () => {
    expect(roundTimeoutAt(start)).toBe(start + ROUND_TIMEOUT_MS);
    expect(roundTimedOut(start, 0, start + ROUND_TIMEOUT_MS - 1)).toBe(false);
    expect(roundTimedOut(start, 1, start + ROUND_TIMEOUT_MS - 1)).toBe(false);
    expect(roundTimedOut(start, 0, start + ROUND_TIMEOUT_MS)).toBe(true);
    expect(roundTimedOut(start, 1, start + ROUND_TIMEOUT_MS)).toBe(true);
    expect(roundTimedOut(start, 2, start + ROUND_TIMEOUT_MS)).toBe(false);
  });
});

describe('MMMM game end', () => {
  it('ends when a player reaches the target and picks the highest total', () => {
    const result = gameWinner(
      new Map([
        ['a', 25],
        ['b', 12],
      ]),
      25,
    );
    expect(result.ended).toBe(true);
    expect(result.winner).toBe('a');
  });

  it('draws an exact tie at the target', () => {
    const result = gameWinner(
      new Map([
        ['a', 25],
        ['b', 25],
      ]),
      25,
    );
    expect(result.ended).toBe(true);
    expect(result.winner).toBeNull();
  });
});

describe('MMMM game payload validation', () => {
  it('defaults a new room to five players and fifteen points', () => {
    const config = createRoomConfig();
    expect(config.maxPlayers).toBe(5);
    expect(config.pointsTarget).toBe(15);
    expect(DEFAULT_MAX_PLAYERS).toBe(5);
    expect(DEFAULT_POINTS_TARGET).toBe(15);
  });

  it('accepts a room payload and rejects bad bounds', () => {
    const roomId = randomRendezvousId();
    expect(
      parseGamePayload({
        kind: 'room',
        roomId,
        maxPlayers: DEFAULT_MAX_PLAYERS,
        pointsTarget: DEFAULT_POINTS_TARGET,
        audio: false,
      }),
    ).toMatchObject({ kind: 'room', roomId, audio: false });
    expect(
      parseGamePayload({
        kind: 'room',
        roomId,
        maxPlayers: DEFAULT_MAX_PLAYERS,
        pointsTarget: DEFAULT_POINTS_TARGET,
      }),
    ).toBeNull();
    expect(
      parseGamePayload({
        kind: 'room',
        roomId,
        maxPlayers: 1,
        pointsTarget: 25,
        audio: true,
      }),
    ).toBeNull();
    expect(
      parseGamePayload({
        kind: 'room',
        roomId,
        maxPlayers: 4,
        pointsTarget: 0,
        audio: false,
      }),
    ).toBeNull();
  });

  it('accepts bounded audio state and signalling payloads', () => {
    const roomId = randomRendezvousId();
    const target = randomRendezvousId();
    expect(
      parseGamePayload({ kind: 'audio-state', roomId, enabled: true, muted: false }),
    ).toMatchObject({ kind: 'audio-state', enabled: true, muted: false });
    expect(
      parseGamePayload({
        kind: 'audio-signal',
        roomId,
        target,
        transferId: 'audio_1',
        signal: 'offer',
        sdp: { type: 'offer', sdp: 'v=0' },
      }),
    ).toMatchObject({ kind: 'audio-signal', signal: 'offer', target });
    expect(
      parseGamePayload({
        kind: 'audio-signal',
        roomId,
        target,
        transferId: 'audio_1',
        signal: 'ice',
        candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host' },
      }),
    ).toMatchObject({ kind: 'audio-signal', signal: 'ice' });
    expect(
      parseGamePayload({
        kind: 'audio-signal',
        roomId,
        target,
        transferId: 'audio_1',
        signal: 'offer',
        sdp: { type: 'answer', sdp: 'v=0' },
      }),
    ).toBeNull();
    expect(
      parseGamePayload({
        kind: 'audio-signal',
        roomId,
        target,
        transferId: 'audio_1',
        signal: 'ice',
        candidate: { candidate: 'candidate:1' },
        sdp: { type: 'offer', sdp: 'v=0' },
      }),
    ).toBeNull();
  });

  it('requires a record target', () => {
    const roomId = randomRendezvousId();
    const gameId = randomRendezvousId();
    const base = {
      kind: 'record-sign',
      roomId,
      gameId,
      digest: 'A'.repeat(43),
      signature: 'A'.repeat(86),
    };
    expect(parseGamePayload(base)).toBeNull();
    expect(parseGamePayload({ ...base, target: gameId })).toMatchObject({
      kind: 'record-sign',
      target: gameId,
    });
  });
});

describe('MMMM starter order', () => {
  it('ranks confirmed players by canonical being ID, not locale order', () => {
    const players = ['_b', 'a-', 'Z9', 'a_'];
    expect(canonicalRank(players, 'Z9')).toBe(0);
    expect(canonicalRank(players, '_b')).toBe(1);
    expect(canonicalRank(players, 'a-')).toBe(2);
    expect(canonicalRank(players, 'a_')).toBe(3);
    expect(canonicalRank(players, 'zz')).toBe(4);
  });
});

describe('MMMM roster convergence', () => {
  const claim = (players: string[]): RosterClaim => ({
    kind: 'roster',
    roomId: randomRendezvousId(),
    gameId: null,
    round: null,
    players,
    observedAt: Date.now(),
  });

  it('finds the largest mutually confirming set', () => {
    const claims = new Map([
      ['b', claim(['a', 'b'])],
      ['c', claim(['c'])],
    ]);
    const confirmed = confirmedRoster('a', ['a', 'b', 'c'], ['b', 'c'], claims);
    expect(confirmed).toEqual(['a', 'b']);
    expect(rosterKey(confirmed)).toBe('a,b');
  });

  it('breaks equal-size ties by canonical code-unit ID, not locale order', () => {
    const claims = new Map([
      ['B', claim(['m', 'B'])],
      ['a', claim(['m', 'a'])],
    ]);
    const confirmed = confirmedRoster('m', ['m', 'B', 'a'], ['B', 'a'], claims);
    expect(confirmed).toEqual(['B', 'm']);
  });

  it('returns self alone when no peer confirms it', () => {
    const claims = new Map([['b', claim(['b'])]]);
    expect(confirmedRoster('a', ['a', 'b'], ['b'], claims)).toEqual(['a']);
  });

  it('finds a mutual room roster without a local self', () => {
    const claims = new Map([
      ['a', claim(['a', 'b'])],
      ['b', claim(['a', 'b'])],
      ['c', claim(['c'])],
    ]);
    expect(mutualRoster(claims)).toEqual(['a', 'b']);
  });

  it('treats fresh relayed claims as live after one heartbeat', () => {
    const now = 100_000;
    const claims = new Map([
      ['a', { receivedAt: now, firstReceivedAt: now - 2_000 }],
      ['b', { receivedAt: now, firstReceivedAt: now }],
      ['c', { receivedAt: now - 9_000, firstReceivedAt: now - 20_000 }],
      ['d', { receivedAt: now - 5_000, firstReceivedAt: now - 7_000 }],
    ]);
    expect(relayLivePeers(claims, now, now - 1_000, 8_000, 2_000)).toEqual(['a']);
    expect(relayLivePeers(claims, now, 0, 8_000, 2_000)).toEqual(['a', 'd']);
  });

  it('rejects a replay burst from a departed peer', () => {
    const now = 100_000;
    const replay = new Map([
      ['gone', { receivedAt: now, firstReceivedAt: now }],
    ]);
    expect(relayLivePeers(replay, now, now - 1_000, 8_000, 2_000)).toEqual([]);
  });

  it('keeps a recently-lost game seat through the exit grace', () => {
    const now = 100_000;
    const absent = new Map([['c', now - 29_000]]);
    expect(
      gameRosterWithGrace(['a', 'b'], ['a', 'b', 'c'], absent, now, 30_000, 5),
    ).toEqual(['a', 'b', 'c']);
  });

  it('treats a claim timestamp just ahead of the clock as recent', () => {
    const now = 100_000;
    const absent = new Map([['c', now + 200]]);
    expect(
      gameRosterWithGrace(['a', 'b'], ['a', 'b', 'c'], absent, now, 30_000, 5),
    ).toEqual(['a', 'b', 'c']);
  });

  it('drops an expired exit grace and ignores non-participants', () => {
    const now = 100_000;
    const absent = new Map([
      ['c', now - 30_000],
      ['stranger', now - 1_000],
    ]);
    expect(
      gameRosterWithGrace(['a', 'b'], ['a', 'b', 'c'], absent, now, 30_000, 5),
    ).toEqual(['a', 'b']);
  });

  it('never lets exit grace exceed the room capacity', () => {
    const now = 100_000;
    const absent = new Map([
      ['c', now - 20_000],
      ['d', now - 10_000],
    ]);
    expect(
      gameRosterWithGrace(['a', 'b'], ['a', 'b', 'c', 'd'], absent, now, 30_000, 3),
    ).toEqual(['a', 'b', 'c']);
  });
});

describe('MMMM event snapshots', () => {
  it('accepts bounded events and rejects an inverted window', () => {
    const valid = {
      generatedAt: 1_000,
      events: [
        {
          id: 'meld-1',
          title: 'Meld',
          description: '',
          startsAt: 2_000,
          endsAt: 3_000,
        },
      ],
    };
    expect(parseEventSnapshot(valid)?.events[0]?.id).toBe('meld-1');
    expect(
      parseEventSnapshot({
        ...valid,
        events: [{ ...valid.events[0], startsAt: 3_000, endsAt: 2_000 }],
      }),
    ).toBeNull();
  });
});

describe('MMMM commitments', () => {
  it('is deterministic for the same word and nonce', async () => {
    const roomId = randomRendezvousId();
    const gameId = randomRendezvousId();
    const nonce = 'AAAAAAAAAAAAAAAAAAAAAA';
    const first = await commitmentFor(roomId, gameId, 1, 'mind', nonce);
    const second = await commitmentFor(roomId, gameId, 1, 'mind', nonce);
    const other = await commitmentFor(roomId, gameId, 1, 'mind', 'BBBBBBBBBBBBBBBBBBBBBB');
    expect(first).toBe(second);
    expect(first).not.toBe(other);
  });
});
