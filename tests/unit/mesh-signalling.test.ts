import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEnvelope, createIdentity } from '../../src/internet/crypto';
import { randomRendezvousId } from '../../src/internet/ids';
import { MeshManager } from '../../src/internet/mesh';
import { ConnectionBudget } from '../../src/internet/connection-budget';
import type { MaskRecord } from '../../src/internet/types';

class FakePeerConnection {
  static instances = 0;
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;

  constructor() {
    FakePeerConnection.instances += 1;
  }

  createDataChannel() {
    return {
      readyState: 'connecting',
      addEventListener: vi.fn(),
      send: vi.fn(),
    };
  }

  addEventListener = vi.fn();

  async createOffer() {
    return { type: 'offer', sdp: 'v=0' };
  }

  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
  }

  close = vi.fn();
}

describe('verified-only mesh signalling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakePeerConnection.instances = 0;
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    vi.stubGlobal('WebSocket', class {
      static CONNECTING = 0;
      static OPEN = 1;
    });
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function setup(options: { acceptGameTraffic?: boolean } = {}) {
    const identity = await createIdentity();
    const mask: MaskRecord = {
      ...identity,
      id: 'mask-test',
      createdAt: Date.now(),
      verifiedOnlySignalling: false,
    };
    const peerId = randomRendezvousId();
    const verified = new Set<string>();
    const banned = new Set<string>();
    let verifiedOnly = false;
    const budget = new ConnectionBudget();
    const onEnvelope = vi.fn();
    const onTraffic = vi.fn();
    const onPeers = vi.fn();
    const onSeedStats = vi.fn();
    const onRelay = vi.fn();
    const mesh = new MeshManager(mask, {
      budget,
      bootstrapUrl: '',
      isVerified: (beingId) => verified.has(beingId),
      isBanned: (beingId) => banned.has(beingId),
      verifiedOnlySignalling: () => verifiedOnly,
      isBusy: () => false,
      onEnvelope,
      onStatus: vi.fn(),
      onPeers,
      onTraffic,
      onRelay,
      onSeedStats,
      acceptGameTraffic: options.acceptGameTraffic ?? false,
    });
    mesh.start();
    return {
      mesh,
      budget,
      peerId,
      verified,
      banned,
      onEnvelope,
      onTraffic,
      onPeers,
      onSeedStats,
      onRelay,
      setVerifiedOnly(value: boolean) {
        verifiedOnly = value;
      },
    };
  }

  it('does not open an unverified direct link while the preference is on', async () => {
    const { mesh, peerId, verified, setVerifiedOnly } = await setup();
    setVerifiedOnly(true);

    mesh.considerPeer(peerId);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(FakePeerConnection.instances).toBe(0);

    verified.add(peerId);
    mesh.refreshSignallingPolicy();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(FakePeerConnection.instances).toBe(1);

    mesh.stop();
  });

  it('closes unverified links when enabled and allows them again when disabled', async () => {
    const { mesh, budget, peerId, setVerifiedOnly } = await setup();

    mesh.considerPeer(peerId);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(FakePeerConnection.instances).toBe(1);
    expect(mesh.liveConnectionCount).toBe(1);

    setVerifiedOnly(true);
    mesh.refreshSignallingPolicy();
    expect(mesh.liveConnectionCount).toBe(0);
    expect(budget.size).toBe(0);

    setVerifiedOnly(false);
    mesh.refreshSignallingPolicy();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(FakePeerConnection.instances).toBe(2);
    expect(mesh.liveConnectionCount).toBe(1);

    mesh.stop();
  });

  it('accepts mesh-peers only from the seed', async () => {
    const { mesh, onPeers } = await setup();
    const announced = await createIdentity();
    const message = JSON.stringify({
      type: 'mesh-peers',
      peers: [{ humanId: announced.humanId, publicKey: announced.publicKey }],
    });
    const handle = (
      mesh as unknown as {
        handlePeerMessage(
          peer: { isSeed: boolean; humanId: string | null },
          data: string,
        ): Promise<void>;
      }
    ).handlePeerMessage.bind(mesh);

    await handle({ isSeed: false, humanId: randomRendezvousId() }, message);
    expect(onPeers).not.toHaveBeenCalled();

    await handle({ isSeed: true, humanId: null }, message);
    expect(onPeers).toHaveBeenCalledTimes(1);
    expect(onPeers).toHaveBeenCalledWith([
      { humanId: announced.humanId, publicKey: announced.publicKey },
    ]);

    mesh.stop();
  });

  it('accepts mesh-stats only from the seed', async () => {
    const { mesh, onSeedStats } = await setup();
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const message = JSON.stringify({
      type: 'mesh-stats',
      stats: {
        total: 2,
        today: 1,
        days: [{ day, count: 2 }],
        startedAt: now - 1_000,
        observedAt: now,
      },
    });
    const handle = (
      mesh as unknown as {
        handlePeerMessage(
          peer: { isSeed: boolean; humanId: string | null },
          data: string,
        ): Promise<void>;
      }
    ).handlePeerMessage.bind(mesh);

    await handle({ isSeed: false, humanId: randomRendezvousId() }, message);
    expect(onSeedStats).not.toHaveBeenCalled();

    await handle({ isSeed: true, humanId: null }, message);
    expect(onSeedStats).toHaveBeenCalledWith({
      total: 2,
      today: 1,
      days: [{ day, count: 2 }],
      startedAt: now - 1_000,
      observedAt: now,
    });

    mesh.stop();
  });

  it('reports a distinct relay only after a successful peer send', async () => {
    const { mesh, onRelay } = await setup();
    const author = await createIdentity();
    const envelope = await createEnvelope(author, { type: 'PING' });
    const send = vi.fn();
    const peer = {
      key: 'test-peer',
      humanId: author.humanId,
      isSeed: false,
      outbound: true,
      attemptId: 'attempt',
      pc: {},
      channel: { readyState: 'open', send },
      state: 'open',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: Date.now(),
    };
    (
      mesh as unknown as {
        peers: Map<string, typeof peer>;
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).peers.set(peer.key, peer);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onRelay).toHaveBeenCalledTimes(1);
    expect(onRelay.mock.calls[0]?.[0]).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(onRelay.mock.calls[0]?.[1]).toBeGreaterThan(Date.now());

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onRelay).toHaveBeenCalledTimes(1);

    mesh.stop();
  });

  it('drops envelopes from a banned being and never relays them', async () => {
    const { mesh, banned, onEnvelope, onRelay, onTraffic } = await setup();
    const author = await createIdentity();
    banned.add(author.humanId);
    const envelope = await createEnvelope(author, { type: 'PING' });
    const send = vi.fn();
    const peer = {
      key: 'banned-peer',
      humanId: author.humanId,
      isSeed: false,
      outbound: true,
      attemptId: 'attempt',
      pc: {},
      channel: { readyState: 'open', send },
      state: 'open',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: Date.now(),
    };
    (
      mesh as unknown as {
        peers: Map<string, typeof peer>;
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).peers.set(peer.key, peer);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);

    expect(send).not.toHaveBeenCalled();
    expect(onEnvelope).not.toHaveBeenCalled();
    expect(onRelay).not.toHaveBeenCalled();
    expect(onTraffic).not.toHaveBeenCalled();
    mesh.stop();
  });

  it('drops traffic addressed to a banned being', async () => {
    const { mesh, banned, onEnvelope, onRelay } = await setup();
    const author = await createIdentity();
    const target = await createIdentity();
    banned.add(target.humanId);
    const envelope = await createEnvelope(author, {
      type: 'SIGNAL',
      target: target.humanId,
      channelId: '',
      signal: 'audio-mute',
      transferId: 'transfer',
      data: { muted: true },
    });
    const send = vi.fn();
    const peer = {
      key: 'target-peer',
      humanId: author.humanId,
      isSeed: false,
      outbound: true,
      attemptId: 'attempt',
      pc: {},
      channel: { readyState: 'open', send },
      state: 'open',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: Date.now(),
    };
    (
      mesh as unknown as {
        peers: Map<string, typeof peer>;
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).peers.set(peer.key, peer);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);

    expect(send).not.toHaveBeenCalled();
    expect(onEnvelope).not.toHaveBeenCalled();
    expect(onRelay).not.toHaveBeenCalled();
    mesh.stop();
  });

  it('relays opaque MMMM through a base peer without exposing it to the base UI', async () => {
    const { mesh, onEnvelope, onTraffic, onRelay } = await setup();
    const author = await createIdentity();
    const envelope = await createEnvelope(author, {
      type: 'MMMM',
      game: { kind: 'record-offer' },
    });
    const send = vi.fn();
    const peer = {
      key: 'test-peer',
      humanId: author.humanId,
      isSeed: false,
      outbound: true,
      attemptId: 'attempt',
      pc: {},
      channel: { readyState: 'open', send },
      state: 'open',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: Date.now(),
    };
    (
      mesh as unknown as {
        peers: Map<string, typeof peer>;
      }
    ).peers.set(peer.key, peer);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);

    expect(send).toHaveBeenCalledTimes(1);
    expect(onRelay).toHaveBeenCalledTimes(1);
    expect(onEnvelope).not.toHaveBeenCalled();
    expect(onTraffic).not.toHaveBeenCalled();

    mesh.stop();
  });

  it('counts relayed MMMM game envelopes', async () => {
    const { mesh, onRelay } = await setup({ acceptGameTraffic: true });
    const author = await createIdentity();
    const envelope = await createEnvelope(author, {
      type: 'MMMM',
      game: { kind: 'record-offer' },
    });
    const send = vi.fn();
    const peer = {
      key: 'test-peer',
      humanId: author.humanId,
      isSeed: false,
      outbound: true,
      attemptId: 'attempt',
      pc: {},
      channel: { readyState: 'open', send },
      state: 'open',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: Date.now(),
    };
    (
      mesh as unknown as {
        peers: Map<string, typeof peer>;
      }
    ).peers.set(peer.key, peer);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onRelay).toHaveBeenCalledTimes(1);

    await (
      mesh as unknown as {
        handleEnvelope(value: unknown, source: null): Promise<void>;
      }
    ).handleEnvelope(envelope, null);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onRelay).toHaveBeenCalledTimes(1);

    mesh.stop();
  });
});
