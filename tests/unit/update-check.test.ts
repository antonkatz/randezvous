import { describe, expect, it } from 'vitest';
import { CURRENT_BUILD, parseBuild } from '../../src/update-check';

describe('deploy update check', () => {
  it('reads the build ID from version.json', () => {
    expect(parseBuild({ version: '2.21.0', build: '2.21.0+abc' })).toBe('2.21.0+abc');
  });

  it('rejects anything that is not a usable build ID', () => {
    expect(parseBuild(null)).toBeNull();
    expect(parseBuild('2.21.0')).toBeNull();
    expect(parseBuild({ version: '2.21.0' })).toBeNull();
    expect(parseBuild({ build: '' })).toBeNull();
    expect(parseBuild({ build: 42 })).toBeNull();
    expect(parseBuild({ build: 'x'.repeat(129) })).toBeNull();
  });

  it('has no build ID outside a production bundle, so tests and dev never reload', () => {
    expect(CURRENT_BUILD).toBeNull();
  });
});
