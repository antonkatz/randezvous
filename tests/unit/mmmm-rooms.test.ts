import { describe, expect, it } from 'vitest';
import { isCanonicalId, randomRendezvousId } from '../../src/internet/ids';
import {
  canSplitRoom,
  chooseAutoJoinRoom,
  isNewRoomMaxPlayers,
  splitRoomConfig,
  splitRoomId,
  splitRoster,
} from '../../src/mmmm/rooms';

describe('MMMM new room limits', () => {
  it('accepts only odd limits from five to fifteen', () => {
    for (const value of [5, 7, 9, 11, 13, 15]) {
      expect(isNewRoomMaxPlayers(value)).toBe(true);
    }
    for (const value of [2, 3, 4, 6, 14, 16, 17]) {
      expect(isNewRoomMaxPlayers(value)).toBe(false);
    }
  });

  it('splits only a full odd room that leaves child capacity inside the protocol cap', () => {
    expect(canSplitRoom(5, 5)).toBe(true);
    expect(canSplitRoom(7, 7)).toBe(true);
    expect(canSplitRoom(13, 13)).toBe(true);
    expect(canSplitRoom(4, 4)).toBe(false);
    expect(canSplitRoom(5, 4)).toBe(false);
    expect(canSplitRoom(15, 15)).toBe(false);
  });
});

describe('MMMM room split', () => {
  it('splits five players into two and three, and seven into three and four', () => {
    expect(splitRoster(['e', 'd', 'c', 'b', 'a'])).toEqual([
      ['a', 'b'],
      ['c', 'd', 'e'],
    ]);
    expect(splitRoster(['g', 'f', 'e', 'd', 'c', 'b', 'a'])).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e', 'f', 'g'],
    ]);
  });

  it('deduplicates players and always gives the second room the extra seat', () => {
    const [first, second] = splitRoster(['b', 'a', 'b', 'c', 'a']);
    expect(first).toEqual(['a']);
    expect(second).toEqual(['b', 'c']);
    expect(second.length).toBeGreaterThanOrEqual(first.length);
  });

  it('derives the same canonical child IDs on every peer', async () => {
    const parentRoomId = randomRendezvousId();
    const first = await splitRoomId(parentRoomId, 0);
    const again = await splitRoomId(parentRoomId, 0);
    const second = await splitRoomId(parentRoomId, 1);
    const otherParent = await splitRoomId(randomRendezvousId(), 0);
    expect(first).toBe(again);
    expect(first).not.toBe(second);
    expect(first).not.toBe(otherParent);
    expect(isCanonicalId(first)).toBe(true);
    expect(isCanonicalId(second)).toBe(true);
  });

  it('adds two capacity slots and keeps the parent rules', async () => {
    const parent = {
      roomId: randomRendezvousId(),
      maxPlayers: 5,
      pointsTarget: 25,
      audio: true,
    };
    const child = await splitRoomConfig(parent, 0);
    expect(child.maxPlayers).toBe(7);
    expect(child.pointsTarget).toBe(25);
    expect(child.audio).toBe(true);
    expect(child.roomId).toBe(await splitRoomId(parent.roomId, 0));
  });
});

describe('MMMM automatic room choice', () => {
  it('joins the open room with the fewest players', () => {
    expect(
      chooseAutoJoinRoom([
        { roomId: 'z', players: 3 },
        { roomId: 'a', players: 1 },
        { roomId: 'm', players: 2 },
      ]),
    ).toBe('a');
  });

  it('breaks ties by room ID and ignores empty announcements', () => {
    expect(
      chooseAutoJoinRoom([
        { roomId: 'b', players: 1 },
        { roomId: 'a', players: 1 },
        { roomId: 'empty', players: 0 },
      ]),
    ).toBe('a');
    expect(chooseAutoJoinRoom([{ roomId: 'empty', players: 0 }])).toBeNull();
    expect(chooseAutoJoinRoom([])).toBeNull();
  });
});
