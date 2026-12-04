import { asBufferSource, base64UrlToBytes } from './bytes';
import { beingIdFromPublicKey, isCanonicalId } from './ids';
import type { MeshPeerInfo } from './types';

/** Bound both the announced list and the registry it feeds. */
export const MAX_PEER_ANNOUNCEMENTS = 512;

// Identities use an uncompressed raw P-256 public key: 65 bytes, no padding.
const RAW_P256_PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/u;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/**
 * Validate one peer entry from a seed announcement. The control message is
 * unsigned, so a structurally plausible `humanId`/`publicKey` pair is not
 * enough: the identifier must be canonical and derive from a usable P-256 key.
 * Returns a fresh record so extra properties cannot reach IndexedDB.
 */
export async function parsePeerAnnouncement(value: unknown): Promise<MeshPeerInfo | null> {
  if (!value || typeof value !== 'object') return null;
  const record = value as { humanId?: unknown; publicKey?: unknown };
  if (typeof record.humanId !== 'string' || typeof record.publicKey !== 'string') return null;
  if (!isCanonicalId(record.humanId) || !RAW_P256_PUBLIC_KEY.test(record.publicKey)) return null;
  try {
    const derived = await beingIdFromPublicKey(record.publicKey);
    if (derived !== record.humanId) return null;
    await crypto.subtle.importKey(
      'raw',
      asBufferSource(base64UrlToBytes(record.publicKey)),
      ECDSA,
      false,
      ['verify'],
    );
  } catch {
    return null;
  }
  return { humanId: record.humanId, publicKey: record.publicKey };
}

/**
 * Validate a seed announcement, dropping malformed, mismatched, and duplicate
 * entries. The scan is capped so a hostile seed cannot turn one control
 * message into unbounded Web Crypto work.
 */
export async function parsePeerAnnouncements(
  value: unknown,
  limit = MAX_PEER_ANNOUNCEMENTS,
): Promise<MeshPeerInfo[]> {
  if (!Array.isArray(value) || limit <= 0) return [];
  const peers: MeshPeerInfo[] = [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, limit)) {
    const peer = await parsePeerAnnouncement(entry);
    if (!peer || seen.has(peer.humanId)) continue;
    seen.add(peer.humanId);
    peers.push(peer);
  }
  return peers;
}
