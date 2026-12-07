import { describe, expect, it } from 'vitest';
import {
  createEnvelope,
  createIdentity,
  envelopeId,
  verifyEnvelope,
} from '../../src/internet/crypto';
import {
  createRelayReceipt,
  relayChainKey,
  relayChainRelays,
  sortRelayChains,
  stripRelayReceipts,
  verifyRelayReceiptChain,
} from '../../src/internet/relay-receipts';
import type { Envelope, RelayReceipt } from '../../src/internet/types';

async function pingFrom(): Promise<Envelope> {
  const identity = await createIdentity();
  return createEnvelope(identity, { type: 'PING' });
}

function copyReceipt(receipt: RelayReceipt): RelayReceipt {
  return { ...receipt };
}

describe('signed relay receipts', () => {
  it('builds an append-only chain that preserves the author signature', async () => {
    const first = await createIdentity();
    const second = await createIdentity();
    const envelope = await pingFrom();
    const id = await envelopeId(envelope);
    const firstReceipt = await createRelayReceipt(first, envelope, []);
    const secondReceipt = await createRelayReceipt(second, envelope, [firstReceipt]);
    const chain = [firstReceipt, secondReceipt];

    expect(await verifyRelayReceiptChain(envelope, chain)).toBe(true);
    expect(relayChainRelays(chain)).toEqual([first.humanId, second.humanId]);
    expect(await envelopeId({ ...envelope, receipts: chain })).toBe(id);
    expect(await verifyEnvelope({ ...envelope, receipts: chain })).not.toBeNull();
    expect(stripRelayReceipts({ ...envelope, receipts: chain })).toEqual(envelope);
  });

  it('rejects a changed receipt, a reordered chain, and a broken previous hash', async () => {
    const first = await createIdentity();
    const second = await createIdentity();
    const envelope = await pingFrom();
    const firstReceipt = await createRelayReceipt(first, envelope, []);
    const secondReceipt = await createRelayReceipt(second, envelope, [firstReceipt]);

    const tampered = copyReceipt(firstReceipt);
    tampered.publicKey = second.publicKey;
    expect(await verifyRelayReceiptChain(envelope, [tampered])).toBe(false);
    expect(await verifyRelayReceiptChain(envelope, [secondReceipt, firstReceipt])).toBe(false);

    const broken = copyReceipt(secondReceipt);
    broken.previous = firstReceipt.previous;
    expect(await verifyRelayReceiptChain(envelope, [firstReceipt, broken])).toBe(false);
  });

  it('rejects a chain that exceeds the receipt hop limit', async () => {
    const envelope = await pingFrom();
    const receipts: RelayReceipt[] = [];
    for (let index = 0; index < 8; index += 1) {
      receipts.push(
        await createRelayReceipt(await createIdentity(), envelope, receipts),
      );
    }
    expect(await verifyRelayReceiptChain(envelope, receipts)).toBe(true);
    await expect(
      createRelayReceipt(await createIdentity(), envelope, receipts),
    ).rejects.toThrow();
  });

  it('sorts observed chains shortest first with deterministic ties', async () => {
    const a = await createIdentity();
    const b = await createIdentity();
    const envelope = await pingFrom();
    const aReceipt = await createRelayReceipt(a, envelope, []);
    const bReceipt = await createRelayReceipt(b, envelope, []);
    const abReceipt = await createRelayReceipt(b, envelope, [aReceipt]);
    const sorted = sortRelayChains([
      { receipts: [aReceipt, abReceipt] },
      { receipts: [bReceipt] },
      { receipts: [] },
    ]);
    expect(sorted.map((chain) => chain.receipts.length)).toEqual([0, 1, 2]);
    expect(await relayChainKey(envelope, [aReceipt])).toBe(
      await relayChainKey(envelope, [copyReceipt(aReceipt)]),
    );
  });

  it('rejects receipts on SIGNAL and malformed receipt chains', async () => {
    const author = await createIdentity();
    const relay = await createIdentity();
    const target = await createIdentity();
    const ping = await pingFrom();
    const receipt = await createRelayReceipt(relay, ping, []);
    const signal = await createEnvelope(author, {
      type: 'SIGNAL',
      target: target.humanId,
      channelId: '',
      signal: 'mesh-offer',
      transferId: 'transfer-1',
      data: { sdp: { type: 'offer', sdp: 'v=0' } },
    });

    expect(await verifyEnvelope({ ...ping, receipts: [receipt] })).not.toBeNull();
    expect(await verifyEnvelope({ ...signal, receipts: [receipt] })).toBeNull();
    expect(
      await verifyEnvelope({ ...ping, receipts: [{ ...receipt, previous: 'not-a-hash' }] }),
    ).toBeNull();
  });
});
