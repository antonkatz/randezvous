import { describe, expect, it } from 'vitest';
import { confirmedGameIds } from '../../src/mmmm/roster';

describe('confirmedGameIds', () => {
  it('counts only confirmed room-mates and ignores the local being', () => {
    const games = confirmedGameIds(
      [
        { beingId: 'a', gameId: 'game-a' },
        { beingId: 'b', gameId: 'game-b' },
        { beingId: 'ghost', gameId: 'stale-game' },
        { beingId: 'self', gameId: 'self-game' },
        { beingId: 'c', gameId: null },
      ],
      ['self', 'a', 'b', 'c'],
      'self',
    );

    expect(games).toEqual(['game-a', 'game-b']);
  });

  it('deduplicates a game reported by several confirmed room-mates', () => {
    const games = confirmedGameIds(
      [
        { beingId: 'a', gameId: 'game' },
        { beingId: 'b', gameId: 'game' },
      ],
      ['self', 'a', 'b'],
      'self',
    );

    expect(games).toEqual(['game']);
  });

  it('returns nothing when the confirmed set is empty', () => {
    expect(
      confirmedGameIds([{ beingId: 'a', gameId: 'game' }], [], 'self'),
    ).toEqual([]);
  });
});
