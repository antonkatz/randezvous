import { describe, expect, it } from 'vitest';
import { isCanonicalId, randomRendezvousId } from '../../src/internet/ids';
import {
  canSplitRoom,
  chooseAutoJoinRoom,
  chooseAutoMoveRoom,
  defaultPointsTargetForCapacity,
  isNewRoomMaxPlayers,
  nextPointsTarget,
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

  it('suggests a doubling target for each capacity step', () => {
    expect(defaultPointsTargetForCapacity(5)).toBe(15);
    expect(defaultPointsTargetForCapacity(7)).toBe(30);
    expect(defaultPointsTargetForCapacity(9)).toBe(60);
    expect(defaultPointsTargetForCapacity(11)).toBe(120);
    expect(defaultPointsTargetForCapacity(13)).toBe(240);
    expect(defaultPointsTargetForCapacity(15)).toBe(480);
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

  it('adds two capacity slots and doubles the points target', async () => {
    const parent = {
      roomId: randomRendezvousId(),
      maxPlayers: 5,
      pointsTarget: 15,
      audio: true,
    };
    const child = await splitRoomConfig(parent, 0);
    expect(child.maxPlayers).toBe(7);
    expect(child.pointsTarget).toBe(30);
    expect(child.audio).toBe(true);
    expect(child.roomId).toBe(await splitRoomId(parent.roomId, 0));

    const grandchild = await splitRoomConfig(child, 1);
    expect(grandchild.maxPlayers).toBe(9);
    expect(grandchild.pointsTarget).toBe(60);
  });

  it('doubles the target at every capacity step and caps at the protocol ceiling', () => {
    expect(nextPointsTarget(15)).toBe(30);
    expect(nextPointsTarget(30)).toBe(60);
    expect(nextPointsTarget(60)).toBe(120);
    expect(nextPointsTarget(240)).toBe(480);
    expect(nextPointsTarget(600)).toBe(1000);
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

describe('MMMM lone-room moves', () => {
  it('prefers the least-populated busy room over another lone room', () => {
    expect(
      chooseAutoMoveRoom('solo', [
        { roomId: 'solo', players: 1 },
        { roomId: 'lone', players: 1 },
        { roomId: 'busy-three', players: 3 },
        { roomId: 'busy-two', players: 2 },
      ]),
    ).toBe('busy-two');
  });

  it('moves a higher-ID lone room to the lowest-ID lone anchor', () => {
    expect(
      chooseAutoMoveRoom('b', [
        { roomId: 'b', players: 1 },
        { roomId: 'a', players: 1 },
      ]),
    ).toBe('a');
  });

  it('keeps the lowest-ID lone room as the anchor', () => {
    expect(
      chooseAutoMoveRoom('a', [
        { roomId: 'a', players: 1 },
        { roomId: 'b', players: 1 },
        { roomId: 'c', players: 1 },
      ]),
    ).toBeNull();
  });

  it('does not swap when only one client has seen the other yet', () => {
    // B already sees A and moves down. A has not seen B, so it stays put.
    expect(
      chooseAutoMoveRoom('b', [
        { roomId: 'a', players: 1 },
        { roomId: 'b', players: 1 },
      ]),
    ).toBe('a');
    expect(chooseAutoMoveRoom('a', [{ roomId: 'a', players: 1 }])).toBeNull();
  });

  it('stays when there is no other room', () => {
    expect(chooseAutoMoveRoom('a', [{ roomId: 'a', players: 1 }])).toBeNull();
    expect(chooseAutoMoveRoom('a', [])).toBeNull();
  });
});
