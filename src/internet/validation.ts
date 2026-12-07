import { base64UrlToBytes, bytesToBase64Url } from './bytes';
import { isCanonicalId } from './ids';
import { MAX_RELAY_HOPS } from './relay-receipt-constants';
import type {
  EnvelopePayload,
  RelayReceipt,
  SignalKind,
  SignalPayload,
} from './types';

/**
 * Strict wire-format validation. Every field that reaches signature
 * verification, signature validation, storage, or rendering must be built from
 * these helpers so unknown properties cannot ride along unsigned or unfiltered.
 */

export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_ICE_CANDIDATE_BYTES = 4 * 1024;
export const MAX_ICE_MID_BYTES = 256;
export const MAX_DECLINE_REASON_LENGTH = 200;
export const MAX_TRANSFER_ID_LENGTH = 64;
export const MAX_MESSAGE_BYTES = 200_000;

const RAW_P256_PUBLIC_KEY_BYTES = 65;
const RAW_P256_SIGNATURE_BYTES = 64;
const MESH_NONCE_BYTES = 16;

const SIGNAL_KINDS = [
  'mesh-offer',
  'mesh-answer',
  'mesh-ice',
  'offer',
  'answer',
  'ice',
  'image-offer',
  'image-accept',
  'image-decline',
  'audio-request',
  'audio-accepting',
  'audio-accept',
  'audio-decline',
  'audio-end',
  'audio-mute',
] as const satisfies readonly SignalKind[];

const SIGNAL_KIND_SET = new Set<string>(SIGNAL_KINDS);
const MESH_SIGNAL_SET = new Set<SignalKind>(['mesh-offer', 'mesh-answer', 'mesh-ice']);

export type JsonRecord = Record<string, unknown>;

export interface SdpDescription {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface IceCandidateData {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface ImageOfferData {
  sizeMb: number;
  direct?: true;
}

export interface SignalValidation {
  ok: boolean;
  data?: unknown;
}

export function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** True when every own enumerable key is in the allowlist. */
export function hasOnlyKeys(record: JsonRecord, allowed: readonly string[]): boolean {
  const allow = new Set(allowed);
  return Object.keys(record).every((key) => allow.has(key));
}

function isCanonicalBase64UrlBytes(value: unknown, byteLength: number): value is string {
  if (typeof value !== 'string') return false;
  const expectedLength = Math.ceil((byteLength * 8) / 6);
  if (value.length !== expectedLength) return false;
  try {
    const bytes = base64UrlToBytes(value);
    return bytes.length === byteLength && bytesToBase64Url(bytes) === value;
  } catch {
    return false;
  }
}

/** A raw uncompressed P-256 public key as produced by Web Crypto's raw export. */
export function isRawP256PublicKey(value: unknown): value is string {
  if (!isCanonicalBase64UrlBytes(value, RAW_P256_PUBLIC_KEY_BYTES)) return false;
  return base64UrlToBytes(value)[0] === 0x04;
}

/** A raw P-256 ECDSA signature (r || s), as produced by Web Crypto. */
export function isRawP256Signature(value: unknown): value is string {
  return isCanonicalBase64UrlBytes(value, RAW_P256_SIGNATURE_BYTES);
}

/** A SHA-256 digest encoded as 32 canonical base64url bytes. */
export function isCanonicalHash(value: unknown): value is string {
  return isCanonicalBase64UrlBytes(value, 32);
}

/** A seed challenge nonce: exactly 16 random bytes. */
export function isMeshNonce(value: unknown): value is string {
  return isCanonicalBase64UrlBytes(value, MESH_NONCE_BYTES);
}

export function isSignalKind(value: unknown): value is SignalKind {
  return typeof value === 'string' && SIGNAL_KIND_SET.has(value);
}

export function isMeshSignal(signal: SignalKind): boolean {
  return MESH_SIGNAL_SET.has(signal);
}

export function isTransferId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_TRANSFER_ID_LENGTH &&
    /^[A-Za-z0-9_-]+$/u.test(value)
  );
}

export function parseSdp(
  value: unknown,
  expectedType: 'offer' | 'answer',
): SdpDescription | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['type', 'sdp'])) return null;
  if (value.type !== expectedType) return null;
  if (typeof value.sdp !== 'string') return null;
  if (value.sdp.length === 0 || value.sdp.length > MAX_SDP_BYTES) return null;
  return { type: expectedType, sdp: value.sdp };
}

export function parseCandidate(value: unknown): IceCandidateData | null {
  if (!isRecord(value)) return null;
  if (
    !hasOnlyKeys(value, ['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment'])
  ) {
    return null;
  }
  if (typeof value.candidate !== 'string') return null;
  if (value.candidate.length > MAX_ICE_CANDIDATE_BYTES) return null;

  const clean: IceCandidateData = { candidate: value.candidate };
  if ('sdpMid' in value && value.sdpMid !== undefined) {
    if (value.sdpMid === null) clean.sdpMid = null;
    else if (typeof value.sdpMid === 'string' && value.sdpMid.length <= MAX_ICE_MID_BYTES) {
      clean.sdpMid = value.sdpMid;
    } else return null;
  }
  if ('sdpMLineIndex' in value && value.sdpMLineIndex !== undefined) {
    if (value.sdpMLineIndex === null) clean.sdpMLineIndex = null;
    else if (
      typeof value.sdpMLineIndex === 'number' &&
      Number.isInteger(value.sdpMLineIndex) &&
      value.sdpMLineIndex >= 0 &&
      value.sdpMLineIndex <= 65_535
    ) {
      clean.sdpMLineIndex = value.sdpMLineIndex;
    } else return null;
  }
  if ('usernameFragment' in value && value.usernameFragment !== undefined) {
    if (value.usernameFragment === null) clean.usernameFragment = null;
    else if (
      typeof value.usernameFragment === 'string' &&
      value.usernameFragment.length <= MAX_ICE_MID_BYTES
    ) {
      clean.usernameFragment = value.usernameFragment;
    } else return null;
  }
  return clean;
}

function parseSignalData(
  signal: SignalKind,
  data: unknown,
  channelId: string,
): SignalValidation {
  const hasData = data !== undefined;

  if (signal === 'image-offer') {
    if (!isRecord(data) || !hasOnlyKeys(data, ['sizeMb', 'direct'])) return { ok: false };
    if (
      typeof data.sizeMb !== 'number' ||
      !Number.isFinite(data.sizeMb) ||
      data.sizeMb <= 0 ||
      data.sizeMb > 25
    ) {
      return { ok: false };
    }
    if (data.direct !== undefined && data.direct !== true) return { ok: false };
    if (channelId === '' && data.direct !== true) return { ok: false };
    if (channelId !== '' && data.direct !== undefined) return { ok: false };
    return {
      ok: true,
      data: {
        sizeMb: data.sizeMb,
        ...(data.direct === true ? { direct: true } : {}),
      } satisfies ImageOfferData,
    };
  }

  if (signal === 'audio-request') {
    if (!hasData) {
      if (channelId === '') return { ok: false };
      return { ok: true };
    }
    if (!isRecord(data) || !hasOnlyKeys(data, ['direct'])) return { ok: false };
    if (data.direct !== true || channelId !== '') return { ok: false };
    return { ok: true, data: { direct: true } };
  }

  if (signal === 'image-decline') {
    if (!hasData) return { ok: true };
    if (!isRecord(data) || !hasOnlyKeys(data, ['reason'])) return { ok: false };
    if (
      typeof data.reason !== 'string' ||
      data.reason.length === 0 ||
      data.reason.length > MAX_DECLINE_REASON_LENGTH
    ) {
      return { ok: false };
    }
    return { ok: true, data: { reason: data.reason } };
  }

  if (signal === 'audio-mute') {
    if (!isRecord(data) || !hasOnlyKeys(data, ['muted'])) return { ok: false };
    if (typeof data.muted !== 'boolean') return { ok: false };
    return { ok: true, data: { muted: data.muted } };
  }

  if (signal === 'offer' || signal === 'mesh-offer') {
    if (!isRecord(data) || !hasOnlyKeys(data, ['sdp'])) return { ok: false };
    const sdp = parseSdp(data.sdp, 'offer');
    return sdp ? { ok: true, data: { sdp } } : { ok: false };
  }

  if (signal === 'answer' || signal === 'mesh-answer') {
    if (!isRecord(data) || !hasOnlyKeys(data, ['sdp'])) return { ok: false };
    const sdp = parseSdp(data.sdp, 'answer');
    return sdp ? { ok: true, data: { sdp } } : { ok: false };
  }

  if (signal === 'ice' || signal === 'mesh-ice') {
    if (!isRecord(data) || !hasOnlyKeys(data, ['candidate'])) return { ok: false };
    const candidate = parseCandidate(data.candidate);
    return candidate ? { ok: true, data: { candidate } } : { ok: false };
  }

  // The remaining signals are state changes with no payload at all.
  if (signal === 'image-accept' || signal === 'audio-accepting' || signal === 'audio-accept') {
    return hasData ? { ok: false } : { ok: true };
  }
  if (signal === 'audio-decline' || signal === 'audio-end') {
    return hasData ? { ok: false } : { ok: true };
  }

  return { ok: false };
}

function parseSignalPayload(value: JsonRecord): SignalPayload | null {
  if (
    !hasOnlyKeys(value, ['type', 'target', 'channelId', 'signal', 'transferId', 'data'])
  ) {
    return null;
  }
  if (typeof value.target !== 'string' || !isCanonicalId(value.target)) return null;
  if (typeof value.channelId !== 'string') return null;
  if (value.channelId !== '' && !isCanonicalId(value.channelId)) return null;
  if (!isSignalKind(value.signal)) return null;
  if (!isTransferId(value.transferId)) return null;
  if (isMeshSignal(value.signal) && value.channelId !== '') return null;

  const data = parseSignalData(value.signal, value.data, value.channelId);
  if (!data.ok) return null;
  return {
    type: 'SIGNAL',
    target: value.target,
    channelId: value.channelId,
    signal: value.signal,
    transferId: value.transferId,
    ...(data.data === undefined ? {} : { data: data.data }),
  };
}

/** Parse one signed relay receipt and reject malformed or oversized fields. */
export function parseRelayReceipt(value: unknown): RelayReceipt | null {
  if (!isRecord(value)) return null;
  if (!hasOnlyKeys(value, ['relay', 'publicKey', 'previous', 'signature'])) return null;
  if (typeof value.relay !== 'string' || !isCanonicalId(value.relay)) return null;
  if (!isRawP256PublicKey(value.publicKey)) return null;
  if (value.previous !== '' && !isCanonicalHash(value.previous)) return null;
  if (!isRawP256Signature(value.signature)) return null;
  return {
    relay: value.relay,
    publicKey: value.publicKey,
    previous: value.previous,
    signature: value.signature,
  };
}

/** Parse an append-only receipt chain with no repeated relay. */
export function parseRelayReceipts(value: unknown): RelayReceipt[] | null {
  if (!Array.isArray(value) || value.length > MAX_RELAY_HOPS) return null;
  const receipts: RelayReceipt[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const receipt = parseRelayReceipt(entry);
    if (!receipt || seen.has(receipt.relay)) return null;
    seen.add(receipt.relay);
    receipts.push(receipt);
  }
  return receipts;
}

/** Parse a signed envelope payload, rejecting unknown fields and invalid shapes. */
export function parseEnvelopePayload(value: unknown): EnvelopePayload | null {
  if (!isRecord(value)) return null;
  if (value.type === 'PING') {
    if (!hasOnlyKeys(value, ['type', 'untrustable'])) return null;
    if (value.untrustable !== undefined && value.untrustable !== true) return null;
    return value.untrustable === true
      ? { type: 'PING', untrustable: true }
      : { type: 'PING' };
  }
  if (value.type === 'GOING') {
    if (!hasOnlyKeys(value, ['type', 'rendezvousId', 'scheduledAt'])) return null;
    if (typeof value.rendezvousId !== 'string' || !isCanonicalId(value.rendezvousId)) {
      return null;
    }
    if (typeof value.scheduledAt !== 'number' || !Number.isSafeInteger(value.scheduledAt)) {
      return null;
    }
    if (value.scheduledAt <= 0) return null;
    return { type: 'GOING', rendezvousId: value.rendezvousId, scheduledAt: value.scheduledAt };
  }
  if (value.type === 'SIGNAL') return parseSignalPayload(value);
  if (value.type === 'MMMM') {
    if (!hasOnlyKeys(value, ['type', 'game'])) return null;
    if (!isRecord(value.game)) return null;
    if (
      typeof value.game.kind !== 'string' ||
      value.game.kind.length === 0 ||
      value.game.kind.length > 64
    ) {
      return null;
    }
    return { type: 'MMMM', game: value.game };
  }
  return null;
}
