import { asBufferSource, base64UrlToBytes, bytesToBase64Url, canonicalJson, utf8 } from './bytes';
import { beingIdFromPublicKey, isCanonicalId } from './ids';
import {
  hasOnlyKeys,
  isRawP256PublicKey,
  isRawP256Signature,
  isRecord,
  parseEnvelopePayload,
  parseRelayReceipts,
} from './validation';
import type { Envelope, EnvelopePayload, StoredIdentity } from './types';

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN_ALGORITHM = { name: 'ECDSA', hash: 'SHA-256' } as const;
const ENVELOPE_KEYS = [
  'v',
  'type',
  'author',
  'publicKey',
  'createdAt',
  'payload',
  'signature',
] as const;

export async function createIdentity(): Promise<StoredIdentity> {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  const publicKey = bytesToBase64Url(
    new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
  );
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const privateKey = await crypto.subtle.importKey('jwk', privateJwk, ECDSA, false, ['sign']);
  const beingId = await beingIdFromPublicKey(publicKey);
  return { privateKey, publicKey, humanId: beingId };
}

export async function sha256Base64Url(value: Uint8Array | string): Promise<string> {
  const bytes = typeof value === 'string' ? utf8(value) : value;
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', asBufferSource(bytes))));
}

export async function signText(privateKey: CryptoKey, value: string): Promise<string> {
  const signature = await crypto.subtle.sign(SIGN_ALGORITHM, privateKey, asBufferSource(utf8(value)));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function verifyText(
  publicKeyBase64Url: string,
  signatureBase64Url: string,
  value: string,
): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey(
      'raw',
      asBufferSource(base64UrlToBytes(publicKeyBase64Url)),
      ECDSA,
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      SIGN_ALGORITHM,
      publicKey,
      asBufferSource(base64UrlToBytes(signatureBase64Url)),
      asBufferSource(utf8(value)),
    );
  } catch {
    return false;
  }
}

type EnvelopeBody<T extends EnvelopePayload> = Omit<Envelope<T>, 'signature'>;

export async function createEnvelope<T extends EnvelopePayload>(
  identity: StoredIdentity,
  payload: T,
): Promise<Envelope<T>> {
  const body: EnvelopeBody<T> = {
    v: 1,
    type: payload.type,
    author: identity.humanId,
    publicKey: identity.publicKey,
    createdAt: Date.now(),
    payload,
  };
  const signature = await signText(identity.privateKey, canonicalJson(body));
  return { ...body, signature };
}

export async function verifyEnvelope(value: unknown): Promise<Envelope | null> {
  if (!isRecord(value)) return null;
  if (typeof value.type !== 'string') return null;
  const receiptable = value.type !== 'SIGNAL';
  if (
    !hasOnlyKeys(
      value,
      receiptable ? [...ENVELOPE_KEYS, 'receipts'] : ENVELOPE_KEYS,
    )
  ) {
    return null;
  }
  if (value.v !== 1) return null;
  if (typeof value.author !== 'string' || !isCanonicalId(value.author)) return null;
  if (!isRawP256PublicKey(value.publicKey)) return null;
  if (typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt)) return null;
  if (value.createdAt <= 0) return null;
  if (!isRawP256Signature(value.signature)) return null;
  if (!receiptable && value.receipts !== undefined) return null;
  const receipts = receiptable ? parseRelayReceipts(value.receipts ?? []) : undefined;
  if (receiptable && !receipts) return null;
  const payload = parseEnvelopePayload(value.payload);
  if (!payload || payload.type !== value.type) return null;

  let derived: string;
  try {
    derived = await beingIdFromPublicKey(value.publicKey);
  } catch {
    return null;
  }
  if (derived !== value.author) return null;
  const body: EnvelopeBody<EnvelopePayload> = {
    v: 1,
    type: value.type as EnvelopePayload['type'],
    author: value.author,
    publicKey: value.publicKey,
    createdAt: value.createdAt,
    payload,
  };
  const valid = await verifyText(
    value.publicKey,
    value.signature,
    canonicalJson(body),
  );
  if (!valid) return null;
  const envelope = { ...body, signature: value.signature } as Envelope;
  if (receipts && receipts.length > 0) envelope.receipts = receipts;
  return envelope;
}

export async function envelopeId(envelope: Envelope): Promise<string> {
  const { receipts: _receipts, ...body } = envelope;
  return sha256Base64Url(canonicalJson(body));
}

export const PRESENCE_MS = 5 * 60 * 1000;
export const PING_INTERVAL_MS = 3 * 60 * 1000;
export const ANNOUNCEMENT_GRACE_MS = 3 * 60 * 1000;
export const SIGNAL_TTL_MS = 2 * 60 * 1000;
/** Opaque MMMM game envelopes share one bounded relay lifetime. */
export const MMMM_TTL_MS = 15 * 60 * 1000;

/**
 * Signed messages dated slightly in the future are still accepted. Two devices
 * in the same rendezvous can drift apart without either clock being wrong on
 * purpose; rejecting a phone's accept or answer because it is a minute ahead
 * strands the call. The allowance is bounded so a bad clock cannot keep a
 * message alive indefinitely.
 */
export const MAX_CLOCK_SKEW_MS = 60 * 1000;

/**
 * A GOING may schedule at most one week past its own creation. Without a
 * horizon, a single signed announcement for the far future stays valid,
 * cached, and replayed forever, growing every peer's cache without bound.
 * The bound is relative to the signed createdAt, not the receiver's clock.
 */
export const MAX_SCHEDULE_HORIZON_MS = 7 * 24 * 60 * 60 * 1000;

export function isNotFromFuture(envelope: Envelope, now = Date.now()): boolean {
  return envelope.createdAt <= now + MAX_CLOCK_SKEW_MS;
}

export function isValidPing(envelope: Envelope, now = Date.now()): boolean {
  return (
    envelope.type === 'PING' &&
    isNotFromFuture(envelope, now) &&
    now - envelope.createdAt <= PRESENCE_MS
  );
}

export function isValidGoing(envelope: Envelope, now = Date.now()): boolean {
  if (envelope.type !== 'GOING' || !isNotFromFuture(envelope, now)) return false;
  const payload = envelope.payload;
  if (payload.type !== 'GOING') return false;
  if (!isCanonicalId(payload.rendezvousId)) return false;
  if (payload.scheduledAt > envelope.createdAt + MAX_SCHEDULE_HORIZON_MS) return false;
  return now <= payload.scheduledAt + ANNOUNCEMENT_GRACE_MS;
}

export function isValidSignal(envelope: Envelope, now = Date.now()): boolean {
  return (
    envelope.type === 'SIGNAL' &&
    isNotFromFuture(envelope, now) &&
    now - envelope.createdAt <= SIGNAL_TTL_MS
  );
}
