import { describe, expect, it } from 'vitest';
import { bytesToBase64Url } from '../../src/internet/bytes';
import { createIdentity } from '../../src/internet/crypto';
import { beingIdFromPublicKey } from '../../src/internet/ids';
import {
  parsePeerAnnouncement,
  parsePeerAnnouncements,
} from '../../src/internet/peer-announcements';

describe('seed peer announcements', () => {
  it('accepts a canonical identifier bound to a valid P-256 key', async () => {
    const identity = await createIdentity();
    await expect(
      parsePeerAnnouncement({ humanId: identity.humanId, publicKey: identity.publicKey }),
    ).resolves.toEqual({ humanId: identity.humanId, publicKey: identity.publicKey });
  });

  it('rejects malformed identifiers, keys, and mismatched pairs', async () => {
    const first = await createIdentity();
    const second = await createIdentity();

    await expect(
      parsePeerAnnouncement({ humanId: 'not-a-valid-id', publicKey: first.publicKey }),
    ).resolves.toBeNull();
    await expect(
      parsePeerAnnouncement({ humanId: first.humanId, publicKey: 'not-a-key' }),
    ).resolves.toBeNull();
    await expect(
      parsePeerAnnouncement({ humanId: first.humanId, publicKey: second.publicKey }),
    ).resolves.toBeNull();
    await expect(parsePeerAnnouncement({ humanId: first.humanId })).resolves.toBeNull();
    await expect(parsePeerAnnouncement(null)).resolves.toBeNull();
  });

  it('rejects a correctly hashed key that is not a usable P-256 point', async () => {
    const invalid = new Uint8Array(65);
    invalid[0] = 0x04;
    const publicKey = bytesToBase64Url(invalid);
    const humanId = await beingIdFromPublicKey(publicKey);
    await expect(parsePeerAnnouncement({ humanId, publicKey })).resolves.toBeNull();
  });

  it('deduplicates entries and caps the scanned list', async () => {
    const first = await createIdentity();
    const second = await createIdentity();
    const third = await createIdentity();
    const list = [
      { humanId: first.humanId, publicKey: first.publicKey },
      { humanId: second.humanId, publicKey: second.publicKey },
      { humanId: first.humanId, publicKey: first.publicKey },
      { humanId: third.humanId, publicKey: third.publicKey },
    ];

    await expect(parsePeerAnnouncements(list)).resolves.toEqual([
      { humanId: first.humanId, publicKey: first.publicKey },
      { humanId: second.humanId, publicKey: second.publicKey },
      { humanId: third.humanId, publicKey: third.publicKey },
    ]);
    await expect(parsePeerAnnouncements(list, 2)).resolves.toEqual(list.slice(0, 2));
    await expect(parsePeerAnnouncements(list, 0)).resolves.toEqual([]);
    await expect(parsePeerAnnouncements({ peers: list })).resolves.toEqual([]);
  });

  it('normalizes accepted entries instead of preserving extra properties', async () => {
    const identity = await createIdentity();
    const parsed = await parsePeerAnnouncement({
      humanId: identity.humanId,
      publicKey: identity.publicKey,
      lastSeen: 123,
      extra: 'drop me',
    });
    expect(parsed).toEqual({ humanId: identity.humanId, publicKey: identity.publicKey });
  });
});
