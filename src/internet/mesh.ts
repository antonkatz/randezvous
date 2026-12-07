import { ConnectionBudget, MAX_LIVE_PEER_CONNECTIONS } from './connection-budget';
import {
  createEnvelope,
  envelopeId,
  isNotFromFuture,
  isValidGoing,
  isValidPing,
  MMMM_TTL_MS,
  SIGNAL_TTL_MS,
  signText,
  verifyEnvelope,
} from './crypto';
import { envelopeTransportKey, meshHelloBody } from './mesh-control';
import { beingIdFromPublicKey, isCanonicalId, randomTransferId } from './ids';
import {
  createRelayReceipt,
  isReceiptableEnvelope,
  verifyRelayReceiptChain,
} from './relay-receipts';
import {
  MAX_OBSERVED_RELAY_PATHS,
  MAX_RELAY_HOPS,
  RELAY_TRACE_TTL_MS,
} from './relay-receipt-constants';
import { MAX_PEER_ANNOUNCEMENTS, parsePeerAnnouncements } from './peer-announcements';
import { parseSeedRelayStats, type SeedRelayStats } from './relay-stats';
import {
  hasOnlyKeys,
  isMeshNonce,
  isRawP256PublicKey,
  isRecord,
  MAX_MESSAGE_BYTES,
  parseCandidate,
  parseSdp,
} from './validation';
import type { TrafficPeer, TrafficReport } from './traffic';
import type {
  Envelope,
  BeingId,
  MaskRecord,
  MeshPeerInfo,
  SignalKind,
  SignalPayload,
} from './types';

export type MeshStatus = 'connecting' | 'online' | 'offline';

export interface SeedIdentityInfo {
  humanId: BeingId;
  publicKey: string;
  origin: string;
  untrustable: boolean;
}

export type PeerAddressFamily = 'ipv4' | 'ipv6';

/** The selected WebRTC candidate pair, reduced to non-identifying metadata. */
export interface PeerRoute {
  family: PeerAddressFamily | null;
  hiddenByMdns: boolean;
}

/** A display-only observation of the relay hops on messages from a being. */
export interface PeerPathTrace {
  target: BeingId;
  paths: BeingId[][];
  updatedAt: number;
}

interface MeshOptions {
  budget: ConnectionBudget;
  bootstrapUrl: string;
  isVerified: (humanId: BeingId) => boolean;
  isBanned: (humanId: BeingId) => boolean;
  verifiedOnlySignalling: () => boolean;
  isBusy: (humanId: BeingId) => boolean;
  onEnvelope: (value: unknown) => void;
  onStatus: (status: MeshStatus) => void;
  onPeers: (peers: MeshPeerInfo[]) => void;
  onTraffic: (report: TrafficReport) => void;
  onRelay?: (id: string, expiresAt: number) => void;
  onSeedStats?: (stats: SeedRelayStats | null) => void;
  /** Called when a direct peer's selected address family changes. */
  onRoutes?: () => void;
  /** Called when the observed relay path for a being changes. */
  onPath?: () => void;
  /** The connected seed's current ephemeral being identity, or null when it disconnects. */
  onSeedIdentity?: (info: SeedIdentityInfo | null) => void;
  /** Raw seed event snapshot. The game validates the payload. */
  onSeedEvents?: (value: unknown) => void;
  /**
   * The game page opts in to MMMM app callbacks and traffic events. Every peer
   * still validates, caches, and relays opaque MMMM traffic.
   */
  acceptGameTraffic?: boolean;
}

type PeerState = 'connecting' | 'open' | 'closed';

interface MeshPeer {
  key: string;
  humanId: BeingId | null;
  isSeed: boolean;
  outbound: boolean;
  attemptId: string;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  state: PeerState;
  remoteDescriptionSet: boolean;
  signalReady: boolean;
  seedReady: boolean;
  pendingIce: RTCIceCandidateInit[];
  localCandidates: RTCIceCandidateInit[];
  connectTimer: number;
  openedAt: number;
}

interface CachedEnvelope {
  envelope: Envelope;
  expiresAt: number;
  /** Reused receipted copy for replays; receipts are not peer-specific. */
  relayed?: Envelope;
}

const MAX_OUTBOX = 100;
const MAX_CACHED_ENVELOPES = 512;
const MAX_SEEN_ENVELOPES = 4096;
const MAX_PENDING_ICE = 100;
const MAX_BOOTSTRAP_CANDIDATES = 100;
const CONNECT_TIMEOUT_MS = 20_000;
const RETRY_AFTER_MS = 90_000;
const BOOTSTRAP_RECONNECT_BASE_MS = 750;

/**
 * The WebRTC data-channel mesh. Application envelopes (PING, GOING, SIGNAL)
 * only ever move over these channels. The WebSocket to the seed is used
 * exclusively for the bootstrap SDP/ICE exchange that creates the first
 * channel.
 */
export class MeshManager {
  private socket: WebSocket | null = null;
  private bootstrapPeer: RTCPeerConnection | null = null;
  private bootstrapAttempt = 0;
  private bootstrapTimer: number | null = null;
  private bootstrapCandidates: RTCIceCandidateInit[] = [];
  private bootstrapRemoteReady = false;
  private readonly peers = new Map<string, MeshPeer>();
  private readonly routes = new Map<string, PeerRoute>();
  private readonly pathTraces = new Map<BeingId, PeerPathTrace>();
  private readonly registry = new Map<BeingId, MeshPeerInfo>();
  private readonly cache = new Map<string, CachedEnvelope>();
  private readonly seen = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private readonly failedAt = new Map<BeingId, number>();
  private seedHumanId: BeingId | null = null;
  private readonly outbox: Envelope[] = [];
  private readonly retryTimers = new Set<number>();
  private signalChain: Promise<void> = Promise.resolve();
  private lastSeedStatsRequestAt = 0;
  private lastSeedEventsRequestAt = 0;
  private status: MeshStatus = 'offline';
  private stopped = false;
  private pruneTimer: number | null = null;
  private routeTimer: number | null = null;
  private rotationTimer: number | null = null;
  private routesRefreshing = false;

  constructor(
    private readonly identity: MaskRecord,
    private readonly options: MeshOptions,
  ) {}

  start(): void {
    this.stopped = false;
    this.pruneTimer = window.setInterval(() => this.prune(), 30_000);
    this.routeTimer = window.setInterval(() => void this.refreshRoutes(), 5_000);
    this.scheduleRotation();
    if (!this.options.bootstrapUrl) {
      this.publishStatus();
      return;
    }
    this.connectBootstrap();
  }

  stop(): void {
    this.stopped = true;
    if (this.bootstrapTimer !== null) window.clearTimeout(this.bootstrapTimer);
    this.bootstrapTimer = null;
    for (const timer of this.retryTimers) window.clearTimeout(timer);
    this.retryTimers.clear();
    if (this.pruneTimer !== null) window.clearInterval(this.pruneTimer);
    this.pruneTimer = null;
    if (this.routeTimer !== null) window.clearInterval(this.routeTimer);
    this.routeTimer = null;
    this.routes.clear();
    if (this.rotationTimer !== null) window.clearTimeout(this.rotationTimer);
    this.rotationTimer = null;
    this.socket?.close();
    this.socket = null;
    this.closeBootstrapPeer();
    for (const peer of [...this.peers.values()]) this.closePeer(peer, true);
    this.peers.clear();
    this.inFlight.clear();
    this.clearPathState();
    this.setStatus('offline');
  }

  get liveConnectionCount(): number {
    return [...this.peers.values()].filter((peer) => peer.state !== 'closed').length;
  }

  /** Change the live connection budget without restarting the mesh. */
  setConnectionLimit(limit: number): void {
    this.options.budget.setLimit(limit);
  }

  /** Drop direct room peers while keeping the seed bootstrap link. */
  dropDirectPeers(): void {
    for (const peer of [...this.peers.values()]) {
      if (!peer.isSeed) this.closePeer(peer, true, false);
    }
  }

  /**
   * Reconcile live links after the active mask's privacy preference changes.
   * Enabling verified-only signalling closes unverified direct links; disabling
   * it makes the known registry eligible for connection again.
   */
  refreshSignallingPolicy(): void {
    for (const peer of [...this.peers.values()]) {
      if (!peer.isSeed && peer.humanId && !this.canSignalTo(peer.humanId)) {
        this.closePeer(peer, true, false);
      }
    }
    for (const beingId of this.registry.keys()) {
      if (this.canSignalTo(beingId)) this.considerPeer(beingId);
    }
  }

  private canSignalTo(beingId: BeingId): boolean {
    if (this.isBannedId(beingId)) return false;
    return !this.options.verifiedOnlySignalling() || this.options.isVerified(beingId);
  }

  private isBannedId(beingId: BeingId): boolean {
    return beingId !== this.seedHumanId && this.options.isBanned(beingId);
  }

  get openPeerCount(): number {
    return [...this.peers.values()].filter((peer) => peer.state === 'open').length;
  }

  get seedConnected(): boolean {
    return this.peers.get('seed')?.state === 'open';
  }

  /** Selected address family for a direct peer, keyed by being ID or `seed`. */
  routeFor(key: string): PeerRoute | null {
    return this.routes.get(key) ?? null;
  }

  /** The connected seed's current ephemeral being identity, if known. */
  get seedBeingId(): BeingId | null {
    return this.seedHumanId;
  }

  /** Latest display-only relay path observed on messages from a being. */
  pathTraceFor(target: BeingId): PeerPathTrace | null {
    const trace = this.pathTraces.get(target);
    if (!trace) return null;
    if (Date.now() - trace.updatedAt > RELAY_TRACE_TTL_MS) return null;
    return trace;
  }

  /** Publish a locally-created application envelope to the WebRTC mesh. */
  async publish(envelope: Envelope): Promise<void> {
    await this.rememberAndPublish(envelope);
  }

  /** Cache a persisted envelope so it can be replayed to new peers. */
  remember(envelope: Envelope): void {
    void this.rememberAsync(envelope);
  }

  /** Ask the connected seed for a display-only relay counter snapshot. */
  requestSeedStats(): void {
    const peer = this.peers.get('seed');
    if (!peer || peer.state !== 'open') return;
    const now = Date.now();
    if (now - this.lastSeedStatsRequestAt < 60_000) return;
    this.lastSeedStatsRequestAt = now;
    this.sendControl(peer, { type: 'mesh-stats-request' });
  }

  /** Ask the connected seed for a fresh display-only event snapshot. */
  requestSeedEvents(): void {
    const peer = this.peers.get('seed');
    if (!peer || peer.state !== 'open') return;
    const now = Date.now();
    if (now - this.lastSeedEventsRequestAt < 60_000) return;
    this.lastSeedEventsRequestAt = now;
    this.sendControl(peer, { type: 'mesh-events-request' });
  }

  /** Being IDs with a currently open WebRTC data channel. */
  livePeerIds(): BeingId[] {
    return [...this.peers.values()]
      .filter((peer) => !peer.isSeed && peer.state === 'open' && peer.humanId)
      .map((peer) => peer.humanId as BeingId);
  }

  /** Whether a being, or `seed`, has a currently open direct WebRTC link. */
  isDirectPeer(key: string): boolean {
    return this.peers.get(key)?.state === 'open';
  }

  /**
   * Ask the mesh to open a direct WebRTC link to a known being. A new peer
   * uses an existing peer as introducer; if no link exists the offer waits in
   * the outbox for the first WebRTC channel.
   */
  considerPeer(humanId: BeingId, publicKey = ''): void {
    if (this.stopped || humanId === this.identity.humanId || !isCanonicalId(humanId)) return;
    if (publicKey) this.rememberPeer({ humanId, publicKey });
    else if (!this.registry.has(humanId)) this.rememberPeer({ humanId, publicKey });
    if (!this.canSignalTo(humanId)) return;
    if (this.peers.has(humanId)) return;
    const failed = this.failedAt.get(humanId);
    if (failed && Date.now() - failed < RETRY_AFTER_MS) return;
    const timer = window.setTimeout(() => {
      this.retryTimers.delete(timer);
      if (this.stopped || this.peers.has(humanId) || !this.canSignalTo(humanId)) return;
      void this.connectTo(humanId);
    }, 350 + Math.floor(Math.random() * 900));
    this.retryTimers.add(timer);
  }

  /**
   * Keep the known-peer registry bounded. Announcements are the only way to
   * add many entries at once, so evict an unknown, non-live peer first; live
   * peers are already bounded by the connection budget.
   */
  private rememberPeer(peer: MeshPeerInfo): void {
    if (peer.humanId === this.identity.humanId) return;
    if (this.isBannedId(peer.humanId)) return;
    if (!this.registry.has(peer.humanId) && this.registry.size >= MAX_PEER_ANNOUNCEMENTS) {
      for (const humanId of this.registry.keys()) {
        if (this.peers.has(humanId)) continue;
        this.registry.delete(humanId);
        break;
      }
    }
    this.registry.set(peer.humanId, peer);
  }

  private rememberSeen(id: string, expiresAt: number): void {
    this.seen.set(id, expiresAt);
    if (this.seen.size <= MAX_SEEN_ENVELOPES) return;
    const excess = this.seen.size - MAX_SEEN_ENVELOPES;
    let removed = 0;
    for (const key of this.seen.keys()) {
      if (removed >= excess) break;
      this.seen.delete(key);
      removed += 1;
    }
  }

  private rememberCached(id: string, envelope: Envelope, expiresAt: number): void {
    this.cache.set(id, { envelope, expiresAt });
    if (this.cache.size <= MAX_CACHED_ENVELOPES) return;
    const excess = this.cache.size - MAX_CACHED_ENVELOPES;
    let removed = 0;
    for (const key of this.cache.keys()) {
      if (removed >= excess) break;
      this.cache.delete(key);
      removed += 1;
    }
  }

  private async rememberAsync(envelope: Envelope): Promise<void> {
    const expiresAt = expiryFor(envelope);
    if (expiresAt <= Date.now()) return;
    const id = await envelopeId(envelope);
    this.rememberSeen(id, expiresAt);
    if (envelope.type === 'PING' || envelope.type === 'GOING' || envelope.type === 'MMMM') {
      this.rememberCached(id, envelope, expiresAt);
    }
  }

  private async rememberAndPublish(envelope: Envelope): Promise<void> {
    if (envelope.payload.type === 'SIGNAL' && !this.canSignalTo(envelope.payload.target)) return;
    await this.rememberAsync(envelope);
    let destinations = 0;
    if (this.openPeers().length === 0) {
      if (envelope.type === 'SIGNAL') this.queueSignal(envelope);
    } else {
      destinations = this.broadcast(envelope, null);
    }
    this.reportTraffic({
      direction: 'going',
      envelope,
      destinations,
      bytes: envelopeBytes(envelope),
    });
  }

  private connectBootstrap(): void {
    if (this.stopped) return;
    this.setStatus(this.openPeers().length ? 'online' : 'connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.bootstrapUrl);
    } catch {
      this.scheduleBootstrap();
      return;
    }
    this.socket = socket;
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.bootstrapAttempt = 0;
      this.startBootstrapOffer(socket);
    });
    socket.addEventListener('message', (event) => {
      if (this.socket !== socket) return;
      const text = String(event.data);
      if (text.length > MAX_MESSAGE_BYTES) return;
      try {
        this.handleBootstrapMessage(JSON.parse(text));
      } catch {
        // Malformed bootstrap traffic is ignored.
      }
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.closeBootstrapPeer();
      this.setStatus(this.openPeers().length ? 'online' : 'offline');
      this.scheduleBootstrap();
    });
    socket.addEventListener('error', () => {
      if (this.socket === socket) socket.close();
    });
  }

  private scheduleBootstrap(): void {
    if (this.stopped || this.bootstrapTimer !== null) return;
    const base = Math.min(30_000, BOOTSTRAP_RECONNECT_BASE_MS * 2 ** this.bootstrapAttempt);
    this.bootstrapAttempt += 1;
    this.bootstrapTimer = window.setTimeout(() => {
      this.bootstrapTimer = null;
      this.connectBootstrap();
    }, base + Math.floor(Math.random() * 500));
  }

  private startBootstrapOffer(socket: WebSocket): void {
    this.closeBootstrapPeer();
    this.bootstrapCandidates = [];
    this.bootstrapRemoteReady = false;
    if (!this.options.budget.tryAcquire('mesh:seed')) {
      this.setStatus(this.openPeers().length ? 'online' : 'offline');
      return;
    }
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.bootstrapPeer = pc;
    const channel = pc.createDataChannel('rdz', { ordered: true });
    this.attachSeedPeer(pc, channel);
    pc.addEventListener('icecandidate', (event) => {
      if (this.bootstrapPeer !== pc || !event.candidate || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      socket.send(JSON.stringify({ type: 'bootstrap-ice', candidate: event.candidate.toJSON() }));
    });
    pc.addEventListener('connectionstatechange', () => {
      if (this.bootstrapPeer !== pc) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closeBootstrapPeer();
        this.setStatus(
          this.openPeers().length
            ? 'online'
            : socket.readyState <= WebSocket.OPEN
              ? 'connecting'
              : 'offline',
        );
      }
    });
    void (async () => {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.bootstrapPeer !== pc || socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({
          type: 'bootstrap-offer',
          sdp: plainDescription(pc.localDescription),
        }),
      );
    })().catch(() => {
      if (this.bootstrapPeer === pc) this.closeBootstrapPeer();
    });
  }

  private handleBootstrapMessage(message: unknown): void {
    if (!isRecord(message)) return;
    if (message.type === 'bootstrap-answer' && hasOnlyKeys(message, ['type', 'sdp'])) {
      const sdp = parseSdp(message.sdp, 'answer');
      if (!sdp) return;
      const pc = this.bootstrapPeer;
      if (!pc) return;
      void (async () => {
        await pc.setRemoteDescription(sdp);
        if (this.bootstrapPeer !== pc) return;
        this.bootstrapRemoteReady = true;
        for (const candidate of this.bootstrapCandidates) {
          await pc.addIceCandidate(candidate).catch(() => undefined);
        }
        this.bootstrapCandidates = [];
      })().catch(() => undefined);
      return;
    }
    if (message.type === 'bootstrap-ice' && hasOnlyKeys(message, ['type', 'candidate'])) {
      const candidate = parseCandidate(message.candidate);
      const pc = this.bootstrapPeer;
      if (!candidate || !pc) return;
      if (!this.bootstrapRemoteReady) {
        if (this.bootstrapCandidates.length < MAX_BOOTSTRAP_CANDIDATES) {
          this.bootstrapCandidates.push(candidate);
        }
      } else {
        void pc.addIceCandidate(candidate).catch(() => undefined);
      }
    }
  }

  private attachSeedPeer(pc: RTCPeerConnection, channel: RTCDataChannel): void {
    const peer: MeshPeer = {
      key: 'seed',
      humanId: null,
      isSeed: true,
      outbound: true,
      attemptId: 'seed',
      pc,
      channel,
      state: 'connecting',
      remoteDescriptionSet: true,
      signalReady: true,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: 0,
    };
    this.peers.set('seed', peer);
    this.wireChannel(peer, channel);
  }

  private closeBootstrapPeer(): void {
    const seed = this.peers.get('seed');
    if (seed) this.closePeer(seed, true);
    if (!this.bootstrapPeer) return;
    try {
      this.bootstrapPeer.close();
    } catch {
      // Ignore.
    }
    this.bootstrapPeer = null;
    this.bootstrapRemoteReady = false;
    this.bootstrapCandidates = [];
  }

  private async connectTo(humanId: BeingId): Promise<void> {
    if (!this.canSignalTo(humanId) || this.peers.has(humanId)) return;
    if (!this.options.budget.tryAcquire(`mesh:${humanId}`)) return;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const attemptId = randomTransferId();
    const peer: MeshPeer = {
      key: humanId,
      humanId,
      isSeed: false,
      outbound: true,
      attemptId,
      pc,
      channel: null,
      state: 'connecting',
      remoteDescriptionSet: false,
      signalReady: false,
      seedReady: false,
      pendingIce: [],
      localCandidates: [],
      connectTimer: 0,
      openedAt: 0,
    };
    this.peers.set(humanId, peer);
    const channel = pc.createDataChannel('rdz', { ordered: true });
    this.wireChannel(peer, channel);
    this.wirePeerConnection(peer, humanId);
    peer.connectTimer = window.setTimeout(() => {
      if (peer.state === 'connecting') this.failPeer(peer);
    }, CONNECT_TIMEOUT_MS);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (peer.state === 'closed') return;
      this.sendMeshSignal(humanId, 'mesh-offer', attemptId, {
        sdp: plainDescription(pc.localDescription),
      });
      peer.signalReady = true;
      this.flushLocalCandidates(peer, humanId);
    } catch {
      this.failPeer(peer);
    }
  }

  private wirePeerConnection(peer: MeshPeer, target: BeingId): void {
    peer.pc.addEventListener('icecandidate', (event) => {
      if (!event.candidate || peer.state === 'closed') return;
      const candidate = event.candidate.toJSON();
      if (!peer.signalReady) {
        peer.localCandidates.push(candidate);
        return;
      }
      this.sendMeshSignal(target, 'mesh-ice', peer.attemptId, { candidate });
    });
    peer.pc.addEventListener('datachannel', (event) => {
      this.wireChannel(peer, event.channel);
    });
    peer.pc.addEventListener('connectionstatechange', () => {
      if (peer.pc.connectionState === 'failed' || peer.pc.connectionState === 'closed') {
        this.failPeer(peer);
      }
    });
  }

  private wireChannel(peer: MeshPeer, channel: RTCDataChannel): void {
    peer.channel = channel;
    channel.addEventListener('open', () => this.openPeer(peer));
    channel.addEventListener('close', () => this.failPeer(peer));
    channel.addEventListener('message', (event) => {
      void this.handlePeerMessage(peer, event.data).catch(() => undefined);
    });
  }

  private openPeer(peer: MeshPeer): void {
    if (peer.state === 'closed') return;
    if (peer.isSeed && !peer.seedReady) return;
    const existing = this.peers.get(peer.key);
    if (existing && existing !== peer && existing.state === 'open') {
      this.closePeer(peer, true);
      return;
    }
    if (peer.connectTimer) window.clearTimeout(peer.connectTimer);
    peer.connectTimer = 0;
    peer.state = 'open';
    peer.openedAt = Date.now();
    this.peers.set(peer.key, peer);
    this.failedAt.delete(peer.key);
    this.setStatus('online');
    void this.replayTo(peer);
    this.flushOutbox(peer);
    void this.refreshRoutes();
  }

  private async handlePeerMessage(peer: MeshPeer, data: unknown): Promise<void> {
    if (!peer.isSeed && peer.humanId && !this.canSignalTo(peer.humanId)) return;
    if (typeof data !== 'string') return;
    if (data.length > MAX_MESSAGE_BYTES) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (isMeshControl(parsed)) {
      if (
        parsed.type === 'mesh-challenge' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type', 'nonce']) &&
        isMeshNonce(parsed.nonce)
      ) {
        void this.answerChallenge(peer, parsed.nonce);
      } else if (
        parsed.type === 'mesh-welcome' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type'])
      ) {
        peer.seedReady = true;
        this.openPeer(peer);
      } else if (
        parsed.type === 'mesh-seed' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type', 'humanId', 'publicKey', 'untrustable'])
      ) {
        const seed = parsed as {
          humanId?: unknown;
          publicKey?: unknown;
          untrustable?: unknown;
        };
        if (
          typeof seed.humanId === 'string' &&
          isCanonicalId(seed.humanId) &&
          typeof seed.publicKey === 'string' &&
          isRawP256PublicKey(seed.publicKey) &&
          seed.untrustable === true
        ) {
          try {
            if ((await beingIdFromPublicKey(seed.publicKey)) === seed.humanId) {
              this.seedHumanId = seed.humanId;
              this.reportSeedIdentity({
                humanId: seed.humanId,
                publicKey: seed.publicKey,
                origin: this.seedOrigin(),
                untrustable: true,
              });
            }
          } catch {
            // Ignore a seed identity frame with an invalid key.
          }
        }
      } else if (
        parsed.type === 'mesh-peers' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type', 'peers'])
      ) {
        // The seed is the only legitimate source of this unsigned control
        // message. Validate the list before it can reach the registry or IDB.
        const peers = await parsePeerAnnouncements(parsed.peers);
        if (peers.length === 0) return;
        for (const announced of peers) this.rememberPeer(announced);
        this.options.onPeers(peers);
      } else if (
        parsed.type === 'mesh-stats' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type', 'stats'])
      ) {
        const stats = parseSeedRelayStats(parsed.stats);
        if (stats) this.reportSeedStats(stats);
      } else if (
        parsed.type === 'mesh-events' &&
        peer.isSeed &&
        hasOnlyKeys(parsed, ['type', 'events', 'generatedAt'])
      ) {
        this.options.onSeedEvents?.(parsed);
      }
      return;
    }
    await this.handleEnvelope(parsed, peer);
  }

  private async answerChallenge(peer: MeshPeer, nonce: string): Promise<void> {
    const body = meshHelloBody(nonce);
    const signature = await signText(this.identity.privateKey, body);
    this.sendControl(peer, {
      type: 'mesh-hello',
      humanId: this.identity.humanId,
      publicKey: this.identity.publicKey,
      nonce,
      signature,
    });
  }

  private sendControl(peer: MeshPeer, value: unknown): void {
    const channel = peer.channel;
    if (!channel || channel.readyState !== 'open') return;
    try {
      channel.send(JSON.stringify(value));
    } catch {
      this.failPeer(peer);
    }
  }

  private async handleEnvelope(value: unknown, source: MeshPeer | null): Promise<void> {
    const transportKey = envelopeTransportKey(value);
    if (transportKey) {
      if (this.inFlight.has(transportKey)) return;
      this.inFlight.add(transportKey);
    }
    try {
      await this.processEnvelope(value, source);
    } finally {
      if (transportKey) this.inFlight.delete(transportKey);
    }
  }

  private async processEnvelope(value: unknown, source: MeshPeer | null): Promise<void> {
    const envelope = await verifyEnvelope(value);
    if (!envelope) return;
    if (!isNotFromFuture(envelope)) return;
    if (envelope.type === 'PING' && !isValidPing(envelope)) return;
    if (envelope.type === 'GOING' && !isValidGoing(envelope)) return;
    if (envelope.type === 'SIGNAL' && Date.now() - envelope.createdAt > SIGNAL_TTL_MS) return;
    if (envelope.type === 'MMMM' && Date.now() - envelope.createdAt > MMMM_TTL_MS) return;
    if (this.isBannedId(envelope.author)) return;
    if (envelope.payload.type === 'SIGNAL' && this.isBannedId(envelope.payload.target)) return;
    if (
      envelope.payload.type === 'SIGNAL' &&
      (!this.canSignalTo(envelope.author) || !this.canSignalTo(envelope.payload.target))
    ) {
      return;
    }

    const id = await envelopeId(envelope);
    const expiresAt = expiryFor(envelope);
    if (expiresAt <= Date.now()) return;
    const prior = this.seen.get(id);
    if (prior && prior > Date.now()) return;

    if (isReceiptableEnvelope(envelope)) {
      if (!(await verifyRelayReceiptChain(envelope, envelope.receipts ?? []))) return;
      this.recordObservedRelayPath(envelope, source);
    }
    const relayed = await this.appendRelayReceipt(envelope);
    if (!relayed) return;
    // Only a verified, forwardable envelope may claim the dedup ID. A bad
    // receipt chain must not poison later valid copies of the same message.
    this.rememberSeen(id, expiresAt);

    if (envelope.type === 'PING' && envelope.author === this.seedHumanId) {
      this.reportSeedIdentity({
        humanId: envelope.author,
        publicKey: envelope.publicKey,
        origin: this.seedOrigin(),
        untrustable: envelope.payload.type === 'PING' && envelope.payload.untrustable === true,
      });
    }

    const peer = this.peerLabel(source);
    const bytes = envelopeBytes(relayed);
    const gameTraffic = envelope.type === 'MMMM';
    if (!gameTraffic || this.options.acceptGameTraffic) {
      this.reportTraffic({
        direction: 'coming',
        envelope,
        peer,
        peerRole: peer ? 'from' : null,
        bytes,
      });
    }

    if (envelope.type === 'PING' || envelope.type === 'GOING' || envelope.type === 'MMMM') {
      this.rememberCached(id, envelope, expiresAt);
      if (!gameTraffic || this.options.acceptGameTraffic) {
        this.options.onEnvelope(envelope);
      }
      this.reportRelay(
        relayed,
        id,
        expiresAt,
        peer,
        this.broadcast(relayed, source),
        bytes,
      );
      return;
    }

    const payload = envelope.payload;
    if (payload.type !== 'SIGNAL') return;
    if (isMeshSignal(payload.signal)) {
      if (payload.target !== this.identity.humanId) {
        this.reportRelay(envelope, id, expiresAt, peer, this.broadcast(envelope, source), bytes);
        return;
      }
      await this.handleMeshSignal(envelope, payload);
      return;
    }
    if (payload.target === this.identity.humanId) {
      this.options.onEnvelope(envelope);
      return;
    }
    this.reportRelay(envelope, id, expiresAt, peer, this.broadcast(envelope, source), bytes);
  }

  private async appendRelayReceipt(envelope: Envelope): Promise<Envelope | null> {
    if (!isReceiptableEnvelope(envelope)) return envelope;
    if (envelope.author === this.identity.humanId) return envelope;
    const receipts = envelope.receipts ?? [];
    if (receipts.some((receipt) => receipt.relay === this.identity.humanId)) return null;
    if (receipts.length >= MAX_RELAY_HOPS) return null;
    try {
      const receipt = await createRelayReceipt(this.identity, envelope, receipts);
      const next: Envelope = { ...envelope, receipts: [...receipts, receipt] };
      return envelopeBytes(next) > MAX_MESSAGE_BYTES ? null : next;
    } catch {
      return null;
    }
  }

  private recordObservedRelayPath(
    envelope: Envelope,
    source: MeshPeer | null,
  ): void {
    if (!isReceiptableEnvelope(envelope) || envelope.author === this.identity.humanId) {
      return;
    }
    const receipts = envelope.receipts ?? [];
    if (receipts.length === 0) {
      if (source?.humanId === envelope.author && this.pathTraces.delete(envelope.author)) {
        this.notifyPath();
      }
      return;
    }
    if (receipts.some((receipt) => receipt.relay === this.identity.humanId)) return;
    const path = receipts.map((receipt) => receipt.relay);
    const existing = this.pathTraces.get(envelope.author);
    const paths = existing ? [...existing.paths] : [];
    const key = path.join(':');
    if (!paths.some((entry) => entry.join(':') === key)) {
      paths.push(path);
      paths.sort(
        (left, right) =>
          left.length - right.length ||
          left.join(':').localeCompare(right.join(':')),
      );
      if (paths.length > MAX_OBSERVED_RELAY_PATHS) paths.length = MAX_OBSERVED_RELAY_PATHS;
    }
    this.pathTraces.set(envelope.author, {
      target: envelope.author,
      paths,
      updatedAt: Date.now(),
    });
    this.notifyPath();
  }

  private notifyPath(): void {
    try {
      this.options.onPath?.();
    } catch {
      // Observability must never break transport.
    }
  }

  private clearPathState(): void {
    this.pathTraces.clear();
  }

  private async handleMeshSignal(envelope: Envelope, payload: SignalPayload): Promise<void> {
    const author = envelope.author;
    if (!this.canSignalTo(author)) return;
    const data = payload.data as { sdp?: unknown; candidate?: unknown } | undefined;
    const offerSdp = parseSdp(data?.sdp, 'offer');
    if (payload.signal === 'mesh-offer' && offerSdp) {
      const existing = this.peers.get(author);
      if (existing?.state === 'open') return;
      if (existing?.state === 'connecting' && existing.outbound) {
        if (author > this.identity.humanId) return;
        this.closePeer(existing, true);
      } else if (existing?.state === 'connecting') {
        return;
      }
      if (!this.options.budget.tryAcquire(`mesh:${author}`)) return;
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const peer: MeshPeer = {
        key: author,
        humanId: author,
        isSeed: false,
        outbound: false,
        attemptId: payload.transferId,
        pc,
        channel: null,
        state: 'connecting',
        remoteDescriptionSet: false,
        signalReady: false,
        seedReady: false,
        pendingIce: [],
        localCandidates: [],
        connectTimer: 0,
        openedAt: 0,
      };
      this.peers.set(author, peer);
      this.wirePeerConnection(peer, author);
      peer.connectTimer = window.setTimeout(() => {
        if (peer.state === 'connecting') this.failPeer(peer);
      }, CONNECT_TIMEOUT_MS);
      try {
        await pc.setRemoteDescription(offerSdp);
        peer.remoteDescriptionSet = true;
        for (const candidate of peer.pendingIce) {
          await pc.addIceCandidate(candidate).catch(() => undefined);
        }
        peer.pendingIce = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (peer.state === 'closed') return;
        this.sendMeshSignal(author, 'mesh-answer', payload.transferId, {
          sdp: plainDescription(pc.localDescription),
        });
        peer.signalReady = true;
        this.flushLocalCandidates(peer, author);
      } catch {
        this.failPeer(peer);
      }
      return;
    }

    const peer = this.peers.get(author);
    if (!peer || peer.attemptId !== payload.transferId) return;

    const answerSdp = parseSdp(data?.sdp, 'answer');
    if (payload.signal === 'mesh-answer' && answerSdp) {
      try {
        await peer.pc.setRemoteDescription(answerSdp);
        peer.remoteDescriptionSet = true;
        for (const candidate of peer.pendingIce) {
          await peer.pc.addIceCandidate(candidate).catch(() => undefined);
        }
        peer.pendingIce = [];
      } catch {
        this.failPeer(peer);
      }
      return;
    }

    const candidate = parseCandidate(data?.candidate);
    if (payload.signal === 'mesh-ice' && candidate) {
      if (!peer.remoteDescriptionSet) {
        if (peer.pendingIce.length < MAX_PENDING_ICE) peer.pendingIce.push(candidate);
      } else {
        await peer.pc.addIceCandidate(candidate).catch(() => undefined);
      }
    }
  }

  private sendMeshSignal(
    target: BeingId,
    signal: SignalKind,
    transferId: string,
    data?: unknown,
  ): void {
    if (!this.canSignalTo(target)) return;
    this.signalChain = this.signalChain
      .then(async () => {
        if (!this.canSignalTo(target)) return;
        const envelope = await createEnvelope(this.identity, {
          type: 'SIGNAL',
          target,
          channelId: '',
          signal,
          transferId,
          ...(data === undefined ? {} : { data }),
        });
        await this.publish(envelope);
      })
      .catch(() => undefined);
  }

  private flushLocalCandidates(peer: MeshPeer, target: BeingId): void {
    const candidates = peer.localCandidates;
    peer.localCandidates = [];
    for (const candidate of candidates) {
      this.sendMeshSignal(target, 'mesh-ice', peer.attemptId, { candidate });
    }
  }

  private async replayTo(peer: MeshPeer): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.cache) {
      if (entry.expiresAt <= now) continue;
      let relayed = entry.relayed;
      if (!relayed) {
        const appended = await this.appendRelayReceipt(entry.envelope);
        if (!appended) continue;
        relayed = appended;
        entry.relayed = appended;
      }
      if (!this.sendTo(peer, relayed)) continue;
      if (peer.humanId !== entry.envelope.author) {
        this.reportRelayCount(id, entry.envelope, entry.expiresAt);
      }
      if (entry.envelope.type !== 'MMMM' || this.options.acceptGameTraffic) {
        this.reportTraffic({
          direction: 'relaying',
          envelope: relayed,
          peer: this.peerLabel(peer),
          peerRole: 'to',
          destinations: 1,
          replayed: true,
          bytes: envelopeBytes(relayed),
        });
      }
    }
  }

  private flushOutbox(peer: MeshPeer): void {
    const now = Date.now();
    for (const envelope of this.outbox) {
      if (expiryFor(envelope) <= now) continue;
      if (envelope.payload.type !== 'SIGNAL') continue;
      if (!this.canSignalTo(envelope.payload.target)) continue;
      this.sendTo(peer, envelope);
    }
  }

  private broadcast(envelope: Envelope, except: MeshPeer | null): number {
    let destinations = 0;
    for (const peer of this.peers.values()) {
      if (peer === except || peer.state !== 'open') continue;
      if (this.sendTo(peer, envelope)) destinations += 1;
    }
    return destinations;
  }

  private sendTo(peer: MeshPeer, envelope: Envelope): boolean {
    if (!peer.isSeed && peer.humanId && !this.canSignalTo(peer.humanId)) return false;
    const channel = peer.channel;
    if (!channel || channel.readyState !== 'open') return false;
    try {
      channel.send(JSON.stringify(envelope));
      return true;
    } catch {
      this.failPeer(peer);
      return false;
    }
  }

  private queueSignal(envelope: Envelope): void {
    this.outbox.push(envelope);
    if (this.outbox.length > MAX_OUTBOX) this.outbox.shift();
  }

  private openPeers(): MeshPeer[] {
    return [...this.peers.values()].filter((peer) => peer.state === 'open');
  }

  private failPeer(peer: MeshPeer): void {
    if (peer.state === 'closed') return;
    if (peer.humanId) this.failedAt.set(peer.humanId, Date.now());
    this.closePeer(peer, true, true);
  }

  private closePeer(peer: MeshPeer, releaseBudget: boolean, markFailure = true): void {
    if (peer.state !== 'closed') peer.state = 'closed';
    if (peer.isSeed) {
      this.seedHumanId = null;
      this.reportSeedIdentity(null);
      this.reportSeedStats(null);
    }
    if (peer.connectTimer) window.clearTimeout(peer.connectTimer);
    peer.connectTimer = 0;
    try {
      peer.pc.close();
    } catch {
      // Ignore.
    }
    if (this.peers.get(peer.key) === peer) this.peers.delete(peer.key);
    const hadRoute = this.routes.delete(peer.key);
    if (releaseBudget) this.options.budget.release(`mesh:${peer.key}`);
    if (markFailure && !peer.isSeed && peer.humanId && peer.openedAt > 0) {
      this.failedAt.set(peer.humanId, Date.now());
    }
    const socketTrying =
      this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING;
    this.setStatus(
      this.openPeers().length ? 'online' : socketTrying ? 'connecting' : 'offline',
    );
    if (hadRoute && !this.stopped) this.options.onRoutes?.();
  }

  private scheduleRotation(): void {
    if (this.stopped || this.rotationTimer !== null) return;
    const delay = 4.5 * 60_000 + Math.floor(Math.random() * 60_000);
    this.rotationTimer = window.setTimeout(() => {
      this.rotationTimer = null;
      this.rotate();
      this.scheduleRotation();
    }, delay);
  }

  private rotate(): void {
    if (this.stopped) return;
    const candidates = [...this.registry.keys()].filter(
      (humanId) =>
        humanId !== this.identity.humanId &&
        this.canSignalTo(humanId) &&
        !this.peers.has(humanId) &&
        !this.recentlyFailed(humanId),
    );
    if (candidates.length === 0) return;
    if (this.options.budget.size < MAX_LIVE_PEER_CONNECTIONS) {
      for (const humanId of candidates) void this.connectTo(humanId);
      return;
    }
    const droppable = [...this.peers.values()].filter(
      (peer) =>
        !peer.isSeed &&
        peer.state === 'open' &&
        peer.humanId !== null &&
        !this.options.isVerified(peer.humanId) &&
        !this.options.isBusy(peer.humanId),
    );
    if (droppable.length === 0) return;
    shuffle(droppable);
    shuffle(candidates);
    const count = Math.max(1, Math.floor(droppable.length * 0.2));
    for (const peer of droppable.slice(0, count)) this.closePeer(peer, true, false);
    for (const humanId of candidates.slice(0, count)) void this.connectTo(humanId);
  }

  private recentlyFailed(humanId: BeingId): boolean {
    const failed = this.failedAt.get(humanId);
    return Boolean(failed && Date.now() - failed < RETRY_AFTER_MS);
  }

  private async refreshRoutes(): Promise<void> {
    if (this.stopped || this.routesRefreshing) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.routesRefreshing = true;
    let changed = false;
    try {
      for (const peer of [...this.peers.values()]) {
        if (peer.state !== 'open') continue;
        const route = await selectedPeerRoute(peer.pc);
        if (this.stopped || peer.state !== 'open' || this.peers.get(peer.key) !== peer) {
          continue;
        }
        const previous = this.routes.get(peer.key);
        if (route) {
          this.routes.set(peer.key, route);
          if (!sameRoute(previous, route)) changed = true;
        } else if (previous) {
          this.routes.delete(peer.key);
          changed = true;
        }
      }
      for (const key of [...this.routes.keys()]) {
        const peer = this.peers.get(key);
        if (!peer || peer.state !== 'open') {
          this.routes.delete(key);
          changed = true;
        }
      }
    } finally {
      this.routesRefreshing = false;
    }
    if (changed && !this.stopped) this.options.onRoutes?.();
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(id);
    }
    for (const [id, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(id);
    }
    for (let index = this.outbox.length - 1; index >= 0; index -= 1) {
      if (expiryFor(this.outbox[index]!) <= now) this.outbox.splice(index, 1);
    }
    for (const [humanId, at] of this.failedAt) {
      if (now - at > RETRY_AFTER_MS) this.failedAt.delete(humanId);
    }
    for (const [beingId, trace] of this.pathTraces) {
      if (now - trace.updatedAt > RELAY_TRACE_TTL_MS) this.pathTraces.delete(beingId);
    }
  }

  private peerLabel(peer: MeshPeer | null): TrafficPeer {
    if (!peer) return null;
    return peer.isSeed ? 'seed' : peer.humanId;
  }

  private reportTraffic(report: TrafficReport): void {
    try {
      this.options.onTraffic(report);
    } catch {
      // Observability must never break transport.
    }
  }

  private reportRelay(
    envelope: Envelope,
    id: string,
    expiresAt: number,
    peer: TrafficPeer,
    destinations: number,
    bytes = envelopeBytes(envelope),
  ): void {
    if (destinations <= 0 || envelope.author === this.identity.humanId) return;
    this.reportRelayCount(id, envelope, expiresAt);
    if (envelope.type !== 'MMMM' || this.options.acceptGameTraffic) {
      this.reportTraffic({
        direction: 'relaying',
        envelope,
        peer,
        peerRole: peer ? 'from' : null,
        destinations,
        bytes,
      });
    }
  }

  private reportRelayCount(id: string, envelope: Envelope, expiresAt: number): void {
    if (envelope.author === this.identity.humanId) return;
    try {
      this.options.onRelay?.(id, expiresAt);
    } catch {
      // Counting never breaks transport.
    }
  }

  private reportSeedStats(stats: SeedRelayStats | null): void {
    try {
      this.options.onSeedStats?.(stats);
    } catch {
      // Observability never breaks transport.
    }
  }

  private reportSeedIdentity(info: SeedIdentityInfo | null): void {
    try {
      this.options.onSeedIdentity?.(info);
    } catch {
      // Observability never breaks transport.
    }
  }

  private seedOrigin(): string {
    try {
      return new URL(this.options.bootstrapUrl).host;
    } catch {
      return '';
    }
  }

  private setStatus(status: MeshStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private publishStatus(): void {
    this.options.onStatus(this.status);
  }
}

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const TEXT_ENCODER = new TextEncoder();

function envelopeBytes(envelope: Envelope): number {
  try {
    return TEXT_ENCODER.encode(JSON.stringify(envelope)).length;
  } catch {
    return 0;
  }
}

export function bootstrapUrlFrom(
  protocol: string,
  host: string,
  search: string,
  configured?: string,
): string {
  const params = new URLSearchParams(search);
  const override = params.get('seed');
  if (override === 'off') return '';
  if (override) return override;
  if (configured?.trim()) return configured.trim();
  const socketProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
  return `${socketProtocol}//${host}/signal`;
}

export function resolveBootstrapUrl(): string {
  return bootstrapUrlFrom(
    window.location.protocol,
    window.location.host,
    window.location.search,
    import.meta.env.VITE_SEED_URL as string | undefined,
  );
}

export function addressFamily(address: unknown): PeerAddressFamily | null {
  if (typeof address !== 'string') return null;
  const value = address.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('::ffff:')) {
    return isIpv4(value.slice(7)) ? 'ipv4' : null;
  }
  if (isIpv4(value)) return value === '0.0.0.0' ? null : 'ipv4';
  if (!value.includes(':')) return null;
  if (value === '::' || value === '0:0:0:0:0:0:0:0') return null;
  return 'ipv6';
}

/**
 * Reduce `RTCPeerConnection.getStats()` rows to the selected path's address
 * family and non-identifying metadata. Addresses, ports, and hostnames never
 * leave this function.
 */
export function peerRouteFromStats(
  rows: Iterable<Record<string, unknown>>,
): PeerRoute | null {
  const reports = new Map<string, Record<string, unknown>>();
  let transportPairId = '';
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    if (id) reports.set(id, row);
    if (row.type === 'transport' && typeof row.selectedCandidatePairId === 'string') {
      transportPairId = row.selectedCandidatePairId;
    }
  }
  const pairs = [...reports.values()].filter((row) => row.type === 'candidate-pair');
  const pair =
    (transportPairId ? reports.get(transportPairId) : undefined) ??
    pairs.find((row) => row.selected === true) ??
    pairs.find((row) => row.state === 'succeeded');
  if (!pair) return null;
  const local =
    typeof pair.localCandidateId === 'string'
      ? reports.get(pair.localCandidateId)
      : undefined;
  const remote =
    typeof pair.remoteCandidateId === 'string'
      ? reports.get(pair.remoteCandidateId)
      : undefined;
  const localFamily = addressFamily(local?.address);
  const remoteFamily = addressFamily(remote?.address);
  const family = remoteFamily ?? localFamily;
  const localAddress = typeof local?.address === 'string' ? local.address : '';
  const remoteAddress = typeof remote?.address === 'string' ? remote.address : '';
  return {
    family,
    hiddenByMdns:
      family === null &&
      [localAddress, remoteAddress].some((address) => address.toLowerCase().endsWith('.local')),
  };
}

async function selectedPeerRoute(pc: RTCPeerConnection): Promise<PeerRoute | null> {
  if (typeof pc.getStats !== 'function') return null;
  try {
    const stats = await pc.getStats();
    const rows: Record<string, unknown>[] = [];
    stats.forEach((row) => rows.push(row as Record<string, unknown>));
    return peerRouteFromStats(rows);
  } catch {
    return null;
  }
}

function sameRoute(left: PeerRoute | undefined, right: PeerRoute): boolean {
  return Boolean(
    left && left.family === right.family && left.hiddenByMdns === right.hiddenByMdns,
  );
}

function isIpv4(value: string): boolean {
  const parts = value.split('.');
  return (
    parts.length === 4 &&
    parts.every((part) => {
      if (!/^\d{1,3}$/.test(part)) return false;
      const number = Number(part);
      return number >= 0 && number <= 255;
    })
  );
}

function expiryFor(envelope: Envelope): number {
  if (envelope.type === 'PING') return envelope.createdAt + 5 * 60_000;
  if (envelope.type === 'MMMM') return envelope.createdAt + MMMM_TTL_MS;
  if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
    return envelope.payload.scheduledAt + 3 * 60_000;
  }
  return envelope.createdAt + SIGNAL_TTL_MS;
}

function isMeshSignal(signal: SignalKind): boolean {
  return signal === 'mesh-offer' || signal === 'mesh-answer' || signal === 'mesh-ice';
}

function isMeshControl(
  value: unknown,
): value is { type: string; peers?: unknown; nonce?: unknown; stats?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const record = value as { type?: unknown };
  return typeof record.type === 'string' && record.type.startsWith('mesh-');
}

function shuffle<T>(values: T[]): void {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const current = values[index]!;
    values[index] = values[swap]!;
    values[swap] = current;
  }
}

function plainDescription(
  description: RTCSessionDescription | null,
): { type: RTCSdpType; sdp: string } | null {
  if (!description) return null;
  return { type: description.type, sdp: description.sdp };
}
