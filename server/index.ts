import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { loadEnvFile } from 'node:process';
import { readFile, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { extname, resolve, sep } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { RTCPeerConnection, type RTCDataChannel } from 'werift';
import { bytesToBase64Url } from '../src/internet/bytes';
import {
  createEnvelope,
  createIdentity,
  envelopeId,
  MAX_CLOCK_SKEW_MS,
  MAX_SCHEDULE_HORIZON_MS,
  MMMM_TTL_MS,
  verifyEnvelope,
  verifyText,
} from '../src/internet/crypto';
import { beingIdFromPublicKey, isCanonicalId } from '../src/internet/ids';
import { envelopeTransportKey, meshHelloBody } from '../src/internet/mesh-control';
import {
  createRelayReceipt,
  isReceiptableEnvelope,
  verifyRelayReceiptChain,
} from '../src/internet/relay-receipts';
import { MAX_RELAY_HOPS } from '../src/internet/relay-receipt-constants';
import { RelayCounter, type SeedRelayStats } from '../src/internet/relay-stats';
import { clientAddressKey } from './client-address';
import { loadSeedEvents, type SeedEvent } from './events';
import { PracticeWordService, parsePracticeRequest } from './practice-words';
import { practiceWordsOrigin } from '../src/mmmm/practice-endpoint';
import {
  hasOnlyKeys,
  isMeshNonce,
  isRawP256PublicKey,
  isRawP256Signature,
  isRecord,
  MAX_MESSAGE_BYTES,
  parseCandidate,
  parseSdp,
} from '../src/internet/validation';
import type { Envelope } from '../src/internet/types';

try {
  loadEnvFile();
} catch {
  // A local .env is optional.
}

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.RENDEZVOUS_HOST?.trim() || process.env.HOST?.trim() || '::';
const DIST_DIR = resolve(process.cwd(), 'dist');
const EVENTS_FILE =
  process.env.MMMM_EVENTS_FILE?.trim() || resolve(process.cwd(), 'events.json');
const SEED_EVENTS: SeedEvent[] = await loadSeedEvents(EVENTS_FILE);
const EVENTS_GENERATED_AT = Date.now();
const TRUST_PROXY = process.env.RENDEZVOUS_TRUST_PROXY?.trim() === '1';
/** Practice bots ask a small model for words when the seed has an Anthropic key. */
const practiceWords = new PracticeWordService(process.env.ANTHROPIC_API_KEY?.trim() || undefined, {
  perClient: Number(process.env.PRACTICE_AI_PER_CLIENT ?? 20),
  windowMs: 10 * 60_000,
  perDay: Number(process.env.PRACTICE_AI_PER_DAY ?? 3_000),
});
const MAX_PRACTICE_BODY = 8_192;
const MAX_SESSIONS = positiveInteger(process.env.RENDEZVOUS_MAX_SESSIONS, 512);
const MAX_SESSIONS_PER_IPV4 = positiveInteger(process.env.RENDEZVOUS_MAX_PER_IPV4, 32);
const MAX_SESSIONS_PER_IPV6_PREFIX = positiveInteger(
  process.env.RENDEZVOUS_MAX_PER_IPV6_PREFIX,
  32,
);
const AUTH_TIMEOUT_MS = 60_000;
const MAX_PENDING_ENVELOPES = 16;
const MAX_PENDING_ENVELOPE_BYTES = 256_000;
const MAX_PENDING_ICE = 100;
const MAX_CACHE_ENTRIES = 1024;
const MAX_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_GAME_CACHE_ENTRIES = 65_536;
const MAX_GAME_CACHE_BYTES = 128 * 1024 * 1024;
/**
 * A newly authenticated session gets at most the newest 16 MiB of game
 * traffic. Late joiners need the latest rounds of live rooms, not the whole
 * cache, and an unbounded replay lets reconnect loops cost the seed hundreds
 * of megabytes each.
 */
const MAX_REPLAY_GAME_BYTES = 16 * 1024 * 1024;
/** Replay pauses while a channel holds more than this many unsent bytes. */
const REPLAY_BUFFER_HIGH_BYTES = 1024 * 1024;
const REPLAY_DRAIN_POLL_MS = 50;
const REPLAY_DRAIN_TIMEOUT_MS = 30_000;
/** Live traffic to a session that cannot keep up is dropped, not queued forever. */
const MAX_CHANNEL_BUFFERED_BYTES = 8 * 1024 * 1024;
const SESSION_TOKEN_CAPACITY = 100;
const SESSION_TOKEN_REFILL_PER_SEC = 30;
const BOOTSTRAP_OFFER_MIN_INTERVAL_MS = 500;
const PEERS_REQUEST_MIN_INTERVAL_MS = 1_000;
const PEERS_BROADCAST_DEBOUNCE_MS = 250;
const PING_TTL_MS = 5 * 60 * 1000;
const SEED_PING_INTERVAL_MS = 3 * 60 * 1000;
const GOING_GRACE_MS = 3 * 60 * 1000;
const SIGNAL_TTL_MS = 2 * 60 * 1000;
const HEARTBEAT_MS = 30_000;
const STATS_INTERVAL_MS = 60_000;
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
const SEED_STARTED_AT = Date.now();
const seedIdentity = await createIdentity();
const SEED_BEING_ID = seedIdentity.humanId;

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

interface CachedEnvelope {
  id: string;
  envelope: Envelope;
  expiresAt: number;
  bytes: number;
  /** Reused receipted copy for replays; receipts are not peer-specific. */
  relayed?: Envelope;
}

interface Session {
  socket: WebSocket;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  humanId: string | null;
  publicKey: string | null;
  alive: boolean;
  remoteReady: boolean;
  pendingIce: RTCIceCandidateInit[];
  challenge: string | null;
  welcomed: boolean;
  pendingEnvelopes: string[];
  pendingEnvelopeBytes: number;
  addressKey: string | null;
  lastBootstrapOfferAt: number;
  lastPeersRequestAt: number;
  tokens: number;
  tokenUpdatedAt: number;
  authTimer: ReturnType<typeof setTimeout> | null;
  lastStatsSentAt: number;
  lastStatsRequestAt: number;
  lastEventsSentAt: number;
  lastEventsRequestAt: number;
}

const sessions = new Set<Session>();
const byHuman = new Map<string, Session>();
const addressSessions = new Map<string, number>();
const cache = new Map<string, CachedEnvelope>();
let cacheBytes = 0;
const gameCache = new Map<string, CachedEnvelope>();
let gameCacheBytes = 0;
const inFlight = new Set<string>();
const relayCounter = new RelayCounter();
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
let peersBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

function removeCached(id: string): void {
  const base = cache.get(id);
  if (base) {
    cache.delete(id);
    cacheBytes = Math.max(0, cacheBytes - base.bytes);
    return;
  }
  const game = gameCache.get(id);
  if (!game) return;
  gameCache.delete(id);
  gameCacheBytes = Math.max(0, gameCacheBytes - game.bytes);
}

function hasCached(id: string): boolean {
  return cache.has(id) || gameCache.has(id);
}

function rememberCached(id: string, envelope: Envelope, expiresAt: number, bytes: number): void {
  if (hasCached(id)) return;
  const game = envelope.type === 'MMMM';
  const target = game ? gameCache : cache;
  const maxEntries = game ? MAX_GAME_CACHE_ENTRIES : MAX_CACHE_ENTRIES;
  const maxBytes = game ? MAX_GAME_CACHE_BYTES : MAX_CACHE_BYTES;
  while (target.size >= maxEntries) {
    const oldest = target.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    removeCached(oldest);
  }
  while (game ? gameCacheBytes + bytes > maxBytes : cacheBytes + bytes > maxBytes) {
    const oldest = target.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    removeCached(oldest);
  }
  target.set(id, { id, envelope, expiresAt, bytes });
  if (game) gameCacheBytes += bytes;
  else cacheBytes += bytes;
}

/** Per-session token bucket; large messages cost proportionally more. */
function takeToken(session: Session, bytes = 0): boolean {
  const now = Date.now();
  const elapsed = Math.max(0, now - session.tokenUpdatedAt) / 1000;
  session.tokens = Math.min(
    SESSION_TOKEN_CAPACITY,
    session.tokens + elapsed * SESSION_TOKEN_REFILL_PER_SEC,
  );
  session.tokenUpdatedAt = now;
  const cost = 1 + Math.floor(Math.max(0, bytes) / 32_000);
  if (session.tokens < cost) return false;
  session.tokens -= cost;
  return true;
}

function clearAuthTimer(session: Session): void {
  if (!session.authTimer) return;
  clearTimeout(session.authTimer);
  session.authTimer = null;
}

function armAuthTimer(session: Session): void {
  clearAuthTimer(session);
  session.authTimer = setTimeout(() => {
    session.authTimer = null;
    if (!session.welcomed) session.socket.close(1008, 'Authentication timeout');
  }, AUTH_TIMEOUT_MS);
  session.authTimer.unref();
}

function schedulePeersBroadcast(): void {
  if (peersBroadcastTimer) return;
  peersBroadcastTimer = setTimeout(() => {
    peersBroadcastTimer = null;
    broadcastPeers();
  }, PEERS_BROADCAST_DEBOUNCE_MS);
  peersBroadcastTimer.unref();
}

function send(socket: WebSocket, value: unknown): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(value));
  } catch {
    socket.close();
  }
}

function sendChannel(session: Session, value: unknown): boolean {
  if (!session.dc || session.dc.readyState !== 'open') return false;
  // A stalled reader must not make the seed buffer everyone else's traffic.
  if (session.dc.bufferedAmount > MAX_CHANNEL_BUFFERED_BYTES) return false;
  try {
    session.dc.send(JSON.stringify(value));
    return true;
  } catch {
    // A closed channel is cleaned up by its state handler.
    return false;
  }
}

function seedStats(now = Date.now()): SeedRelayStats {
  return {
    ...relayCounter.snapshot(now),
    today: relayCounter.today(now),
    startedAt: SEED_STARTED_AT,
    observedAt: now,
  };
}

function sendSeedStats(session: Session): void {
  const now = Date.now();
  if (now - session.lastStatsSentAt < STATS_INTERVAL_MS) return;
  if (!sendChannel(session, { type: 'mesh-stats', stats: seedStats(now) })) return;
  session.lastStatsSentAt = now;
}

function sendSeedEvents(session: Session): void {
  const now = Date.now();
  if (now - session.lastEventsSentAt < STATS_INTERVAL_MS) return;
  const snapshot = {
    type: 'mesh-events',
    generatedAt: EVENTS_GENERATED_AT,
    events: SEED_EVENTS,
  };
  if (!sendChannel(session, snapshot)) return;
  session.lastEventsSentAt = now;
}

function cacheExpiry(envelope: Envelope): number {
  if (envelope.type === 'PING') return envelope.createdAt + PING_TTL_MS;
  if (envelope.type === 'MMMM') return envelope.createdAt + MMMM_TTL_MS;
  if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
    return envelope.payload.scheduledAt + GOING_GRACE_MS;
  }
  return envelope.createdAt + SIGNAL_TTL_MS;
}

function prune(): void {
  const now = Date.now();
  for (const map of [cache, gameCache]) {
    for (const [id, entry] of map) {
      if (entry.expiresAt <= now) removeCached(id);
    }
  }
}

async function appendSeedReceipt(envelope: Envelope): Promise<Envelope | null> {
  if (!isReceiptableEnvelope(envelope)) return envelope;
  if (!(await verifyRelayReceiptChain(envelope, envelope.receipts ?? []))) return null;
  if (envelope.author === SEED_BEING_ID) return envelope;
  const receipts = envelope.receipts ?? [];
  if (receipts.some((receipt) => receipt.relay === SEED_BEING_ID)) return null;
  if (receipts.length >= MAX_RELAY_HOPS) return null;
  try {
    const receipt = await createRelayReceipt(seedIdentity, envelope, receipts);
    return { ...envelope, receipts: [...receipts, receipt] };
  } catch {
    return null;
  }
}

/** The newest game entries that fit the replay budget, oldest first. */
function replayGameEntries(): CachedEnvelope[] {
  const entries = [...gameCache.values()];
  let bytes = 0;
  let start = entries.length;
  while (start > 0) {
    const entry = entries[start - 1]!;
    if (bytes + entry.bytes > MAX_REPLAY_GAME_BYTES) break;
    bytes += entry.bytes;
    start -= 1;
  }
  return entries.slice(start);
}

/** Wait until the channel drains below the replay high-water mark. */
async function waitForDrain(session: Session, channel: RTCDataChannel): Promise<boolean> {
  const deadline = Date.now() + REPLAY_DRAIN_TIMEOUT_MS;
  while (channel.bufferedAmount > REPLAY_BUFFER_HIGH_BYTES) {
    if (session.dc !== channel || channel.readyState !== 'open') return false;
    if (Date.now() >= deadline) return false;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, REPLAY_DRAIN_POLL_MS));
  }
  return session.dc === channel && channel.readyState === 'open';
}

async function replay(session: Session): Promise<void> {
  prune();
  const channel = session.dc;
  if (!channel) return;
  const now = Date.now();
  for (const entries of [[...cache.values()], replayGameEntries()]) {
    for (const entry of entries) {
      if (now >= entry.expiresAt) continue;
      if (!(await waitForDrain(session, channel))) return;
      let relayed = entry.relayed;
      if (!relayed) {
        const appended = await appendSeedReceipt(entry.envelope);
        if (!appended) continue;
        relayed = appended;
        entry.relayed = appended;
      }
      if (!sendChannel(session, relayed)) continue;
      if (session.humanId !== entry.envelope.author && entry.envelope.author !== SEED_BEING_ID) {
        relayCounter.record(entry.id, now, entry.expiresAt);
      }
    }
  }
}

async function publishSeedPing(): Promise<void> {
  try {
    const envelope = await createEnvelope(seedIdentity, {
      type: 'PING',
      untrustable: true,
    } as const);
    const id = await envelopeId(envelope);
    const expiresAt = envelope.createdAt + PING_TTL_MS;
    const bytes = Buffer.byteLength(JSON.stringify(envelope));
    rememberCached(id, envelope, expiresAt, bytes);
    broadcast(envelope, null);
  } catch (error) {
    console.warn('[seed] Could not publish PING:', (error as Error).message);
  }
}

function peerList(): Array<{ humanId: string; publicKey: string }> {
  const peers = new Map<string, string>();
  for (const session of sessions) {
    if (!session.humanId || !session.publicKey) continue;
    if (!session.dc || session.dc.readyState !== 'open') continue;
    peers.set(session.humanId, session.publicKey);
  }
  return [...peers].map(([humanId, publicKey]) => ({ humanId, publicKey }));
}

function broadcastPeers(): void {
  const peers = peerList();
  for (const session of sessions) {
    if (!session.welcomed) continue;
    sendChannel(session, {
      type: 'mesh-peers',
      peers: peers.filter((peer) => peer.humanId !== session.humanId),
    });
  }
}

function broadcast(envelope: Envelope, except: Session | null): number {
  let destinations = 0;
  for (const session of sessions) {
    if (session === except || !session.welcomed) continue;
    if (sendChannel(session, envelope)) destinations += 1;
  }
  return destinations;
}

async function handleData(session: Session, raw: string): Promise<void> {
  const bytes = Buffer.byteLength(raw);
  if (bytes > MAX_MESSAGE_BYTES) return;
  if (!takeToken(session, bytes)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;
  const type = (parsed as { type?: unknown }).type;

  if (type === 'mesh-hello') {
    await handleMeshHello(session, parsed);
    return;
  }
  if (!session.welcomed) {
    if (type !== 'PING' && type !== 'GOING' && type !== 'SIGNAL') return;
    if (session.pendingEnvelopes.length >= MAX_PENDING_ENVELOPES) return;
    if (session.pendingEnvelopeBytes + bytes > MAX_PENDING_ENVELOPE_BYTES) return;
    session.pendingEnvelopes.push(raw);
    session.pendingEnvelopeBytes += bytes;
    return;
  }
  if (type === 'mesh-peers-request') {
    if (!hasOnlyKeys(parsed, ['type'])) return;
    const now = Date.now();
    if (now - session.lastPeersRequestAt < PEERS_REQUEST_MIN_INTERVAL_MS) return;
    session.lastPeersRequestAt = now;
    schedulePeersBroadcast();
    return;
  }
  if (type === 'mesh-stats-request') {
    if (!hasOnlyKeys(parsed, ['type'])) return;
    const now = Date.now();
    if (now - session.lastStatsRequestAt < STATS_INTERVAL_MS) return;
    session.lastStatsRequestAt = now;
    sendSeedStats(session);
    return;
  }
  if (type === 'mesh-events-request') {
    if (!hasOnlyKeys(parsed, ['type'])) return;
    const now = Date.now();
    if (now - session.lastEventsRequestAt < STATS_INTERVAL_MS) return;
    session.lastEventsRequestAt = now;
    sendSeedEvents(session);
    return;
  }

  const transportKey = envelopeTransportKey(parsed);
  if (transportKey) {
    if (inFlight.has(transportKey)) return;
    inFlight.add(transportKey);
  }
  try {
    await processEnvelopeData(session, parsed);
  } finally {
    if (transportKey) inFlight.delete(transportKey);
  }
}

async function processEnvelopeData(session: Session, parsed: unknown): Promise<void> {
  let envelope: Envelope | null;
  try {
    envelope = await verifyEnvelope(parsed);
  } catch {
    return;
  }
  if (!envelope) return;
  if (envelope.createdAt > Date.now() + MAX_CLOCK_SKEW_MS) return;

  if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
    if (envelope.payload.scheduledAt > envelope.createdAt + MAX_SCHEDULE_HORIZON_MS) return;
    if (envelope.payload.scheduledAt + GOING_GRACE_MS <= Date.now()) return;
  }
  if (envelope.type === 'PING' && envelope.createdAt + PING_TTL_MS <= Date.now()) return;
  if (envelope.type === 'SIGNAL' && envelope.createdAt + SIGNAL_TTL_MS <= Date.now()) return;

  const id = await envelopeId(envelope);
  if (envelope.type === 'MMMM') {
    // Opaque game traffic. The seed relays and replays it and counts a
    // successful relay like any other signed envelope, but never interprets
    // the game body.
    if (hasCached(id)) return;
    const expiresAt = envelope.createdAt + MMMM_TTL_MS;
    if (expiresAt <= Date.now()) return;
    const relayed = await appendSeedReceipt(envelope);
    if (!relayed) return;
    const bytes = Buffer.byteLength(JSON.stringify(relayed));
    if (bytes > MAX_MESSAGE_BYTES) return;
    rememberCached(id, envelope, expiresAt, Buffer.byteLength(JSON.stringify(envelope)));
    const destinations = broadcast(relayed, session);
    if (destinations > 0) relayCounter.record(id, Date.now(), expiresAt);
    return;
  }
  if (envelope.type === 'SIGNAL') {
    if (envelope.payload.type !== 'SIGNAL') return;
    const target = byHuman.get(envelope.payload.target);
    let destinations = 0;
    if (target && target !== session) {
      if (sendChannel(target, envelope)) destinations = 1;
    } else if (!target) {
      destinations = broadcast(envelope, session);
    }
    if (destinations > 0) {
      relayCounter.record(id, Date.now(), envelope.createdAt + SIGNAL_TTL_MS);
    }
    return;
  }

  if (hasCached(id)) return;
  const expiresAt = cacheExpiry(envelope);
  const relayed = await appendSeedReceipt(envelope);
  if (!relayed) return;
  const bytes = Buffer.byteLength(JSON.stringify(relayed));
  if (bytes > MAX_MESSAGE_BYTES) return;
  rememberCached(id, envelope, expiresAt, Buffer.byteLength(JSON.stringify(envelope)));
  const destinations = broadcast(relayed, session);
  if (destinations > 0) relayCounter.record(id, Date.now(), expiresAt);
}

async function handleMeshHello(session: Session, value: unknown): Promise<void> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['type', 'humanId', 'publicKey', 'nonce', 'signature'])) {
    return;
  }
  const record = value;
  if (
    session.welcomed ||
    !session.challenge ||
    value.type !== 'mesh-hello' ||
    typeof record.humanId !== 'string' ||
    !isCanonicalId(record.humanId) ||
    !isRawP256PublicKey(record.publicKey) ||
    !isMeshNonce(record.nonce) ||
    !isRawP256Signature(record.signature) ||
    record.nonce !== session.challenge
  ) {
    return;
  }
  try {
    const derived = await beingIdFromPublicKey(record.publicKey);
    if (derived !== record.humanId) return;
    const valid = await verifyText(
      record.publicKey,
      record.signature,
      meshHelloBody(record.nonce),
    );
    if (!valid) return;
  } catch {
    return;
  }
  clearAuthTimer(session);
  const existing = byHuman.get(record.humanId);
  if (existing && existing !== session) {
    existing.socket.close(1008, 'Session replaced');
  }
  session.humanId = record.humanId;
  session.publicKey = record.publicKey;
  session.welcomed = true;
  byHuman.set(record.humanId, session);
  sendChannel(session, { type: 'mesh-welcome' });
  sendChannel(session, {
    type: 'mesh-seed',
    humanId: SEED_BEING_ID,
    publicKey: seedIdentity.publicKey,
    untrustable: true,
  });
  // Small control snapshots go first: a large replay to a slow channel waits
  // for the buffer to drain and must not hold back the peer list.
  sendSeedStats(session);
  sendSeedEvents(session);
  schedulePeersBroadcast();
  await replay(session);
  const pending = session.pendingEnvelopes.splice(0);
  session.pendingEnvelopeBytes = 0;
  for (const raw of pending) void handleData(session, raw).catch(() => undefined);
}

function onDataOpen(session: Session): void {
  if (session.humanId && byHuman.get(session.humanId) === session) {
    byHuman.delete(session.humanId);
  }
  session.humanId = null;
  session.publicKey = null;
  session.challenge = bytesToBase64Url(new Uint8Array(randomBytes(16)));
  session.welcomed = false;
  session.pendingEnvelopes = [];
  session.pendingEnvelopeBytes = 0;
  sendChannel(session, { type: 'mesh-challenge', nonce: session.challenge });
  schedulePeersBroadcast();
}

function attachChannel(session: Session, channel: RTCDataChannel): void {
  session.dc = channel;
  channel.onMessage.subscribe((data) => {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    void handleData(session, text).catch(() => undefined);
  });
  channel.stateChange.subscribe((state) => {
    if (state === 'open') {
      session.dc = channel;
      onDataOpen(session);
    } else if (state === 'closing' || state === 'closed') {
      if (session.dc === channel) session.dc = null;
      if (session.humanId && byHuman.get(session.humanId) === session) {
        byHuman.delete(session.humanId);
      }
      schedulePeersBroadcast();
    }
  });
}

async function handleBootstrap(session: Session, raw: string): Promise<void> {
  const bytes = Buffer.byteLength(raw);
  if (bytes > MAX_MESSAGE_BYTES) return;
  if (!takeToken(session, bytes)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;
  const message = parsed as {
    type?: unknown;
    sdp?: unknown;
    candidate?: unknown;
  };

  if (message.type === 'PING' || message.type === 'GOING' || message.type === 'SIGNAL') {
    // FR-0: application messages are never accepted over WebSocket.
    session.socket.close(1008, 'Application messages require WebRTC');
    return;
  }

  if (message.type === 'bootstrap-offer') {
    if (!hasOnlyKeys(parsed, ['type', 'sdp'])) return;
    const sdp = parseSdp(message.sdp, 'offer');
    if (!sdp) return;
    const now = Date.now();
    if (now - session.lastBootstrapOfferAt < BOOTSTRAP_OFFER_MIN_INTERVAL_MS) return;
    session.lastBootstrapOfferAt = now;
    closePeerConnection(session);
    session.remoteReady = false;
    session.pendingIce = [];
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    session.pc = pc;
    pc.onDataChannel.subscribe((channel) => attachChannel(session, channel));
    pc.onIceCandidate.subscribe((candidate) => {
      if (!candidate) return;
      send(session.socket, { type: 'bootstrap-ice', candidate: candidate.toJSON() });
    });
    pc.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed') {
        if (session.pc === pc) closePeerConnection(session);
      }
    });
    try {
      await pc.setRemoteDescription(sdp);
      session.remoteReady = true;
      for (const candidate of session.pendingIce) {
        await pc.addIceCandidate(candidate).catch(() => undefined);
      }
      session.pendingIce = [];
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const description = pc.localDescription;
      if (description) {
        send(session.socket, {
          type: 'bootstrap-answer',
          sdp: { type: description.type, sdp: description.sdp },
        });
      }
    } catch {
      closePeerConnection(session);
    }
    return;
  }

  if (message.type === 'bootstrap-ice') {
    if (!hasOnlyKeys(parsed, ['type', 'candidate'])) return;
    const candidate = parseCandidate(message.candidate);
    if (!candidate || !session.pc) return;
    if (!session.remoteReady) {
      if (session.pendingIce.length < MAX_PENDING_ICE) session.pendingIce.push(candidate);
    } else {
      await session.pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }
}

function closePeerConnection(session: Session): void {
  if (session.humanId && byHuman.get(session.humanId) === session) {
    byHuman.delete(session.humanId);
  }
  if (session.dc) {
    try {
      session.dc.close();
    } catch {
      // Ignore.
    }
    session.dc = null;
  }
  if (!session.pc) return;
  try {
    session.pc.close();
  } catch {
    // Ignore.
  }
  session.pc = null;
  session.remoteReady = false;
  session.pendingIce = [];
  session.challenge = null;
  session.welcomed = false;
  session.pendingEnvelopes = [];
  session.pendingEnvelopeBytes = 0;
}

wss.on('connection', (socket, request) => {
  const client = clientAddressKey(
    request.socket.remoteAddress,
    request.headers['x-forwarded-for'],
    TRUST_PROXY,
  );
  if (client) {
    const limit =
      client.family === 'ipv4' ? MAX_SESSIONS_PER_IPV4 : MAX_SESSIONS_PER_IPV6_PREFIX;
    if ((addressSessions.get(client.key) ?? 0) >= limit) {
      socket.close(1013, 'Busy');
      return;
    }
  }
  if (sessions.size >= MAX_SESSIONS) {
    socket.close(1013, 'Busy');
    return;
  }
  const session: Session = {
    socket,
    pc: null,
    dc: null,
    humanId: null,
    publicKey: null,
    alive: true,
    remoteReady: false,
    pendingIce: [],
    challenge: null,
    welcomed: false,
    pendingEnvelopes: [],
    pendingEnvelopeBytes: 0,
    addressKey: client?.key ?? null,
    lastBootstrapOfferAt: 0,
    lastPeersRequestAt: 0,
    tokens: SESSION_TOKEN_CAPACITY,
    tokenUpdatedAt: Date.now(),
    authTimer: null,
    lastStatsSentAt: 0,
    lastStatsRequestAt: 0,
    lastEventsSentAt: 0,
    lastEventsRequestAt: 0,
  };
  if (client) addressSessions.set(client.key, (addressSessions.get(client.key) ?? 0) + 1);
  sessions.add(session);
  armAuthTimer(session);

  socket.on('pong', () => {
    session.alive = true;
  });
  socket.on('message', (data) => {
    void handleBootstrap(session, String(data)).catch(() => undefined);
  });
  socket.on('close', () => {
    clearAuthTimer(session);
    if (session.humanId && byHuman.get(session.humanId) === session) {
      byHuman.delete(session.humanId);
    }
    if (session.addressKey) {
      const remaining = (addressSessions.get(session.addressKey) ?? 1) - 1;
      if (remaining > 0) addressSessions.set(session.addressKey, remaining);
      else addressSessions.delete(session.addressKey);
    }
    closePeerConnection(session);
    sessions.delete(session);
    schedulePeersBroadcast();
  });
  socket.on('error', () => socket.close());
});

const heartbeat = setInterval(() => {
  for (const session of sessions) {
    if (!session.alive) {
      session.socket.terminate();
      continue;
    }
    session.alive = false;
    try {
      session.socket.ping();
    } catch {
      session.socket.terminate();
    }
  }
  prune();
}, HEARTBEAT_MS);
heartbeat.unref();

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
  'content-security-policy': [
    "default-src 'self'",
    // PostHog loads optional extensions (such as surveys) from its API host.
    // TikTok Pixel loads its SDK and sends events to TikTok analytics hosts.
    "script-src 'self' https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com",
    "style-src 'self' 'unsafe-inline'",
    // The welcome splash embeds two YouTube Shorts and loads their posters.
    "img-src 'self' blob: data: https://i.ytimg.com https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com",
    "media-src 'self' blob:",
    `connect-src 'self' ws: wss: https://ipv4.icanhazip.com https://ipv6.icanhazip.com https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com${practiceWordsOrigin() ? ` ${practiceWordsOrigin()}` : ''}`,
    "font-src 'self'",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com bytedance: sslocal:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
} as const;

/** Text types worth compressing; fonts and images are already compressed. */
const COMPRESSIBLE = new Set(['.css', '.html', '.svg', '.js', '.json']);
const MIN_COMPRESS_BYTES = 1024;
const MAX_STATIC_CACHE_BYTES = 64 * 1024 * 1024;

interface StaticFile {
  mtimeMs: number;
  size: number;
  body: Buffer;
  etag: string;
  gzip: Buffer | null;
  brotli: Buffer | null;
}

/** Built files are immutable between deploys; keep them and their encodings in memory. */
const staticFiles = new Map<string, StaticFile>();
let staticFileBytes = 0;

async function loadStaticFile(path: string, mtimeMs: number, size: number): Promise<StaticFile> {
  const cached = staticFiles.get(path);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached;
  const body = await readFile(path);
  const compress = COMPRESSIBLE.has(extname(path)) && body.length >= MIN_COMPRESS_BYTES;
  const file: StaticFile = {
    mtimeMs,
    size,
    body,
    etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
    gzip: compress ? gzipSync(body, { level: 9 }) : null,
    brotli: compress
      ? brotliCompressSync(body, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 },
        })
      : null,
  };
  const fileBytes = (file: StaticFile): number =>
    file.body.length + (file.gzip?.length ?? 0) + (file.brotli?.length ?? 0);
  if (cached) {
    staticFiles.delete(path);
    staticFileBytes -= fileBytes(cached);
  }
  const bytes = fileBytes(file);
  if (bytes > MAX_STATIC_CACHE_BYTES) return file;
  while (staticFileBytes + bytes > MAX_STATIC_CACHE_BYTES) {
    const oldest = staticFiles.entries().next().value as [string, StaticFile] | undefined;
    if (!oldest) break;
    staticFiles.delete(oldest[0]);
    staticFileBytes -= fileBytes(oldest[1]);
  }
  staticFiles.set(path, file);
  staticFileBytes += bytes;
  return file;
}

function acceptedEncoding(header: string | undefined): 'br' | 'gzip' | null {
  const accepted = new Map<string, number>();
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const quality = params
      .map((param) => param.trim())
      .find((param) => param.startsWith('q='));
    const q = quality ? Number(quality.slice(2)) : 1;
    accepted.set(name, Number.isFinite(q) ? q : 0);
  }
  if ((accepted.get('br') ?? 0) > 0) return 'br';
  if ((accepted.get('gzip') ?? 0) > 0) return 'gzip';
  return null;
}

/**
 * Vite fingerprints everything under /assets/, so those URLs never change
 * content and are cached for good. Every other file keeps its URL across
 * deploys (HTML entry points, /version.json, fonts, images), so browsers must
 * revalidate it on each use; the ETag makes that a cheap 304. Together this
 * means a deploy reaches every visitor on their next load, with no stale mix
 * of old HTML and new assets.
 */
function cacheControl(pathname: string): string {
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  return 'no-cache';
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header
    .split(',')
    .map((entry) => entry.trim().replace(/^W\//u, ''))
    .includes(etag);
}

async function serveStatic(
  pathname: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  // Each product is a Vite multi-page entry. Directories resolve to their own
  // index.html so /internet/ and /mmmm/ never fall back to another product.
  // The site root itself redirects to /mmmm/ before this function runs.
  const requested =
    pathname === '/'
      ? '/index.html'
      : pathname.endsWith('/')
        ? `${pathname}index.html`
        : pathname;
  const resolved = resolve(DIST_DIR, `.${requested}`);
  if (!resolved.startsWith(DIST_DIR + sep)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const info = await stat(resolved);
    if (!info.isFile()) throw new Error('not a file');
    const file = await loadStaticFile(resolved, info.mtimeMs, info.size);
    const cacheHeaders: Record<string, string> = {
      'cache-control': cacheControl(pathname),
      etag: file.etag,
    };
    if (file.brotli || file.gzip) cacheHeaders.vary = 'Accept-Encoding';
    if (etagMatches(request.headers['if-none-match'], file.etag)) {
      response.writeHead(304, { ...SECURITY_HEADERS, ...cacheHeaders });
      response.end();
      return;
    }
    const encoding = file.brotli || file.gzip
      ? acceptedEncoding(request.headers['accept-encoding'])
      : null;
    const body =
      encoding === 'br' && file.brotli
        ? file.brotli
        : encoding === 'gzip' && file.gzip
          ? file.gzip
          : file.body;
    const headers: Record<string, string> = {
      ...SECURITY_HEADERS,
      'content-type': MIME[extname(resolved)] ?? 'application/octet-stream',
      ...cacheHeaders,
      'content-length': String(body.length),
    };
    if (body !== file.body) headers['content-encoding'] = encoding!;
    response.writeHead(200, headers);
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    // A missing file may exist after the next deploy; never let it stick.
    response.writeHead(404, {
      ...SECURITY_HEADERS,
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end('Not found');
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

/** POST { rounds } → { pip, juno }: the practice bots' next words. */
async function handlePracticeWords(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'method' });
    return;
  }
  if (!practiceWords.enabled) {
    request.resume();
    sendJson(response, 503, { error: 'disabled' });
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_PRACTICE_BODY) {
        sendJson(response, 413, { error: 'too-large' });
        request.destroy();
        return;
      }
      chunks.push(chunk as Buffer);
    }
  } catch {
    return;
  }
  let practice;
  try {
    practice = parsePracticeRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    practice = null;
  }
  if (!practice) {
    sendJson(response, 400, { error: 'invalid' });
    return;
  }
  const client = clientAddressKey(
    request.socket.remoteAddress,
    request.headers['x-forwarded-for'],
    TRUST_PROXY,
  );
  const result = await practiceWords.words(practice, client?.key ?? 'unknown');
  if (result.ok) sendJson(response, 200, result.words);
  else sendJson(response, result.status, { error: result.reason });
}

/** A malformed request target or Host header must not take down the seed. */
function parseRequestUrl(request: IncomingMessage): URL | null {
  try {
    return new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  } catch {
    return null;
  }
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  const url = parseRequestUrl(request);
  if (!url) {
    response.writeHead(400, {
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      connection: 'close',
    });
    response.end('Bad Request');
    return;
  }
  if (url.pathname === '/health') {
    response.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': 'application/json',
    });
    response.end(
      JSON.stringify({
        ok: true,
        sessions: sessions.size,
        peers: peerList().length,
        cached: cache.size + gameCache.size,
        events: SEED_EVENTS.length,
        dualStack: HOST === '::',
        seedId: SEED_BEING_ID,
      }),
    );
    return;
  }
  if (url.pathname === '/signal') {
    response.writeHead(426).end('Upgrade required');
    return;
  }
  if (url.pathname === '/api/practice-words') {
    void handlePracticeWords(request, response);
    return;
  }
  if (url.pathname === '/') {
    response.writeHead(308, {
      ...SECURITY_HEADERS,
      location: `/mmmm/${url.search}`,
    });
    response.end();
    return;
  }
  if (url.pathname === '/internet' || url.pathname === '/mmmm') {
    response.writeHead(308, {
      ...SECURITY_HEADERS,
      location: `${url.pathname}/${url.search}`,
    });
    response.end();
    return;
  }
  void serveStatic(url.pathname, request, response);
});

server.on('upgrade', (request, socket, head) => {
  const url = parseRequestUrl(request);
  if (!url || url.pathname !== '/signal') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
});

server.listen(PORT, HOST, () => {
  const family = HOST === '::' ? 'dual-stack' : HOST;
  console.log(
    `[rdz] headless seed peer listening on ${HOST}:${PORT} (${family}; ${SEED_EVENTS.length} events; seed ${SEED_BEING_ID})`,
  );
  void publishSeedPing();
  const seedPingTimer = setInterval(() => void publishSeedPing(), SEED_PING_INTERVAL_MS);
  seedPingTimer.unref();
});
