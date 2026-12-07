import { canonicalJson } from './bytes';
import { envelopeId, sha256Base64Url, signText, verifyText } from './crypto';
import { beingIdFromPublicKey } from './ids';
import { MAX_RELAY_HOPS } from './relay-receipt-constants';
import type { Envelope, RelayReceipt, StoredIdentity } from './types';

interface RelayReceiptBody {
  v: 1;
  purpose: 'rdz-relay-receipt';
  envelopeId: string;
  author: string;
  relay: string;
  previous: string;
}

/** Only these application envelopes carry relay receipts. */
export function isReceiptableEnvelope(envelope: Envelope): boolean {
  return envelope.type === 'PING' || envelope.type === 'GOING' || envelope.type === 'MMMM';
}

function receiptBody(
  envelopeIdValue: string,
  author: string,
  relay: string,
  previous: string,
): RelayReceiptBody {
  return {
    v: 1,
    purpose: 'rdz-relay-receipt',
    envelopeId: envelopeIdValue,
    author,
    relay,
    previous,
  };
}

/**
 * Sign one relay hop for an existing envelope. The original author signature
 * is never replaced. The receipt binds the stable envelope ID, this relay, and
 * the previous receipt hash.
 */
export async function createRelayReceipt(
  identity: StoredIdentity,
  envelope: Envelope,
  receipts: readonly RelayReceipt[],
): Promise<RelayReceipt> {
  if (!isReceiptableEnvelope(envelope)) {
    throw new TypeError('This envelope type does not carry relay receipts.');
  }
  if (receipts.length >= MAX_RELAY_HOPS) {
    throw new RangeError('Envelope is already at its receipt hop limit.');
  }
  if (receipts.some((receipt) => receipt.relay === identity.humanId)) {
    throw new TypeError('This relay is already in the receipt chain.');
  }
  const id = await envelopeId(envelope);
  const previous = receipts.length
    ? await relayReceiptHash(receipts[receipts.length - 1]!)
    : '';
  const body = receiptBody(id, envelope.author, identity.humanId, previous);
  const signature = await signText(identity.privateKey, canonicalJson(body));
  return {
    relay: identity.humanId,
    publicKey: identity.publicKey,
    previous,
    signature,
  };
}

/** Hash one complete receipt; the next hop signs over this value. */
export async function relayReceiptHash(receipt: RelayReceipt): Promise<string> {
  return sha256Base64Url(canonicalJson(receipt));
}

/** A stable key for one observed receipt chain of one envelope. */
export async function relayChainKey(
  envelope: Envelope,
  receipts: readonly RelayReceipt[],
): Promise<string> {
  return sha256Base64Url(
    canonicalJson({
      envelope: await envelopeId(envelope),
      receipts,
    }),
  );
}

/**
 * Verify every receipt in order against the original envelope. A valid chain
 * proves that each listed relay signed this exact envelope and the preceding
 * receipt, but it cannot prove that an unlisted relay did not also handle it.
 */
export async function verifyRelayReceiptChain(
  envelope: Envelope,
  receipts: readonly RelayReceipt[],
): Promise<boolean> {
  if (!isReceiptableEnvelope(envelope)) return receipts.length === 0;
  if (receipts.length > MAX_RELAY_HOPS) return false;
  const id = await envelopeId(envelope);
  const seen = new Set<string>();
  let previous = '';
  for (const receipt of receipts) {
    if (seen.has(receipt.relay)) return false;
    if (receipt.previous !== previous) return false;
    let derived: string;
    try {
      derived = await beingIdFromPublicKey(receipt.publicKey);
    } catch {
      return false;
    }
    if (derived !== receipt.relay) return false;
    const body = receiptBody(id, envelope.author, receipt.relay, previous);
    const valid = await verifyText(
      receipt.publicKey,
      receipt.signature,
      canonicalJson(body),
    );
    if (!valid) return false;
    seen.add(receipt.relay);
    previous = await relayReceiptHash(receipt);
  }
  return true;
}

/** Relay IDs in the observed order. */
export function relayChainRelays(receipts: readonly RelayReceipt[]): string[] {
  return receipts.map((receipt) => receipt.relay);
}

export function sortRelayChains<T extends { receipts: readonly RelayReceipt[] }>(
  chains: readonly T[],
): T[] {
  return [...chains].sort((left, right) => {
    const byLength = left.receipts.length - right.receipts.length;
    if (byLength !== 0) return byLength;
    return relayChainRelays(left.receipts)
      .join(':')
      .localeCompare(relayChainRelays(right.receipts).join(':'));
  });
}

/** Transport receipts are not part of a stored record or digest. */
export function stripRelayReceipts(envelope: Envelope): Envelope {
  if (!envelope.receipts) return envelope;
  const { receipts: _receipts, ...rest } = envelope;
  return rest as Envelope;
}
