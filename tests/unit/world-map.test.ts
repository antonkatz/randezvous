import { describe, expect, it } from 'vitest';
import { linkAtPoint, type WorldLink } from '../../src/mmmm/world-map';

const positions = new Map([
  ['a', { x: 0, y: 0 }],
  ['b', { x: 100, y: 0 }],
  ['c', { x: 0, y: 100 }],
]);

function link(a: string, b: string, points = 4): WorldLink {
  return { a, b, points };
}

describe('world map link hit testing', () => {
  it('finds the link under its line', () => {
    const target = link('a', 'b');
    expect(linkAtPoint([target], positions, 50, 2, 1)).toBe(target);
  });

  it('misses a point outside the screen-space halo', () => {
    expect(linkAtPoint([link('a', 'b')], positions, 50, 12, 1)).toBeNull();
  });

  it('keeps the halo constant in screen pixels across zoom levels', () => {
    const target = link('a', 'b');
    // At zoom 2 the halo is 3 world units, so 9 world units is far outside.
    expect(linkAtPoint([target], positions, 50, 9, 2)).toBeNull();
    // At zoom 0.5 the same 9 world units is only 4.5 screen pixels.
    expect(linkAtPoint([target], positions, 50, 9, 0.5)).toBe(target);
  });

  it('prefers the closer of two nearby links', () => {
    const horizontal = link('a', 'b');
    const vertical = link('a', 'c');
    // (20, 5) is 5 from a→b and 20 from a→c.
    expect(linkAtPoint([vertical, horizontal], positions, 20, 5, 1)).toBe(horizontal);
    // (5, 20) is 20 from a→b and 5 from a→c.
    expect(linkAtPoint([horizontal, vertical], positions, 5, 20, 1)).toBe(vertical);
  });

  it('gives a heavy recorded link a wider target than a new one', () => {
    // 6.5 world units clears the light halo (6 + 0.47) but not the heavy one
    // (6 + 1.5).
    expect(linkAtPoint([link('a', 'b', 1)], positions, 50, 6.5, 1)).toBeNull();
    expect(linkAtPoint([link('a', 'b', 10_000)], positions, 50, 6.5, 1)).not.toBeNull();
  });

  it('ignores links whose beings are not placed', () => {
    expect(linkAtPoint([link('a', 'missing')], positions, 0, 0, 1)).toBeNull();
  });
});
