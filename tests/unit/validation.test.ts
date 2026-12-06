import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../../src/internet/bytes';
import {
  createEnvelope,
  createIdentity,
  signText,
  verifyEnvelope,
} from '../../src/internet/crypto';
import { randomRendezvousId } from '../../src/internet/ids';
import {
  isRawP256PublicKey,
  isRawP256Signature,
  MAX_SDP_BYTES,
  parseCandidate,
  parseSdp,
} from '../../src/internet/validation';

describe('strict envelope validation', () => {
  it('rejects extra top-level and payload fields even when correctly signed', async () => {
    const identity = await createIdentity();
    const body = {
      v: 1 as const,
      type: 'PING' as const,
      author: identity.humanId,
      publicKey: identity.publicKey,
      createdAt: Date.now(),
      payload: { type: 'PING' as const },
      extra: 'top-level',
    };
    const signature = await signText(identity.privateKey, canonicalJson(body));
    expect(await verifyEnvelope({ ...body, signature })).toBeNull();

    const payloadExtra = await createEnvelope(identity, {
      type: 'PING',
      extra: 'inside',
    } as never);
    expect(await verifyEnvelope(payloadExtra)).toBeNull();
  });

  it('rejects the legacy payload.kind discriminant', async () => {
    const identity = await createIdentity();
    const body = {
      v: 1 as const,
      type: 'PING' as const,
      author: identity.humanId,
      publicKey: identity.publicKey,
      createdAt: Date.now(),
      payload: { kind: 'PING' },
    };
    const signature = await signText(identity.privateKey, canonicalJson(body));
    expect(await verifyEnvelope({ ...body, signature })).toBeNull();

    expect(await verifyEnvelope(await createEnvelope(identity, { type: 'PING' }))).not.toBeNull();
  });

  it('accepts untrustable PING only as literal true', async () => {
    const identity = await createIdentity();
    const untrustable = await createEnvelope(identity, {
      type: 'PING',
      untrustable: true,
    });
    expect(await verifyEnvelope(untrustable)).toMatchObject({
      payload: { type: 'PING', untrustable: true },
    });

    const falseValue = await createEnvelope(identity, {
      type: 'PING',
      untrustable: false,
    } as never);
    expect(await verifyEnvelope(falseValue)).toBeNull();

    const extraValue = await createEnvelope(identity, {
      type: 'PING',
      untrustable: 'yes',
    } as never);
    expect(await verifyEnvelope(extraValue)).toBeNull();
  });

  it('rejects unknown signals and unexpected signal data', async () => {
    const identity = await createIdentity();
    const base = {
      type: 'SIGNAL' as const,
      target: identity.humanId,
      channelId: randomRendezvousId(),
      transferId: 'transfer-1',
    };
    expect(
      await verifyEnvelope(await createEnvelope(identity, { ...base, signal: 'unknown' } as never)),
    ).toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          signal: 'image-offer',
          data: { sizeMb: 0.1, extra: true },
        } as never),
      ),
    ).toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, { ...base, signal: 'image-accept', data: {} } as never),
      ),
    ).toBeNull();
  });

  it('requires the direct flag to match an empty channel', async () => {
    const identity = await createIdentity();
    const base = {
      type: 'SIGNAL' as const,
      target: identity.humanId,
      signal: 'image-offer' as const,
      transferId: 'transfer-1',
      data: { sizeMb: 0.1 },
    };
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, { ...base, channelId: randomRendezvousId() }),
      ),
    ).not.toBeNull();
    expect(
      await verifyEnvelope(await createEnvelope(identity, { ...base, channelId: '' })),
    ).toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          channelId: '',
          data: { sizeMb: 0.1, direct: true },
        }),
      ),
    ).not.toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          channelId: randomRendezvousId(),
          data: { sizeMb: 0.1, direct: true },
        }),
      ),
    ).toBeNull();
  });

  it('requires exact SDP and candidate objects', async () => {
    const identity = await createIdentity();
    const base = {
      type: 'SIGNAL' as const,
      target: identity.humanId,
      channelId: randomRendezvousId(),
      transferId: 'transfer-1',
    };
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          signal: 'offer',
          data: { sdp: { type: 'offer', sdp: 'v=0' } },
        }),
      ),
    ).not.toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          signal: 'offer',
          data: { sdp: { type: 'answer', sdp: 'v=0' } },
        }),
      ),
    ).toBeNull();
    expect(
      await verifyEnvelope(
        await createEnvelope(identity, {
          ...base,
          signal: 'ice',
          data: { candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 1 typ host', extra: 1 } },
        }),
      ),
    ).toBeNull();
  });

  it('validates key and signature encodings', async () => {
    const identity = await createIdentity();
    const ping = await createEnvelope(identity, { type: 'PING' });
    expect(isRawP256PublicKey(identity.publicKey)).toBe(true);
    expect(isRawP256Signature(ping.signature)).toBe(true);
    expect(isRawP256PublicKey(identity.publicKey.slice(0, -1))).toBe(false);
    expect(isRawP256Signature(ping.signature.slice(0, -1))).toBe(false);
    const last = identity.publicKey.at(-1);
    const changedKey = `${identity.publicKey.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
    expect(changedKey).not.toBe(identity.publicKey);
    expect(await verifyEnvelope({ ...ping, publicKey: changedKey })).toBeNull();
  });
});

describe('strict SDP and candidate helpers', () => {
  it('rejects oversized SDP and unknown candidate keys', () => {
    expect(parseSdp({ type: 'offer', sdp: 'v=0' }, 'offer')).toEqual({ type: 'offer', sdp: 'v=0' });
    expect(parseSdp({ type: 'offer', sdp: 'v=0', extra: true }, 'offer')).toBeNull();
    expect(
      parseSdp({ type: 'offer', sdp: 'x'.repeat(MAX_SDP_BYTES + 1) }, 'offer'),
    ).toBeNull();
    expect(
      parseCandidate({ candidate: 'candidate:1', sdpMLineIndex: -1 }),
    ).toBeNull();
    expect(
      parseCandidate({ candidate: 'candidate:1', usernameFragment: 7 }),
    ).toBeNull();
  });
});
