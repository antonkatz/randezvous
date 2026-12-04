import { describe, expect, it } from 'vitest';
import { NICKNAME_MAX_LENGTH, normalizeNickname } from '../../src/internet/nickname';

describe('nicknames', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeNickname('  Sunny  ')).toBe('Sunny');
    expect(normalizeNickname('Sunday market')).toBe('Sunday market');
  });

  it('treats empty and whitespace-only values as cleared', () => {
    expect(normalizeNickname('')).toBeNull();
    expect(normalizeNickname('   ')).toBeNull();
    expect(normalizeNickname(null)).toBeNull();
    expect(normalizeNickname(undefined)).toBeNull();
  });

  it('keeps the documented limit', () => {
    expect(NICKNAME_MAX_LENGTH).toBe(40);
    const atLimit = 'n'.repeat(NICKNAME_MAX_LENGTH);
    expect(normalizeNickname(atLimit)).toBe(atLimit);
  });
});
