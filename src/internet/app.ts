import {
  ANNOUNCEMENT_GRACE_MS,
  createEnvelope,
  envelopeId,
  isNotFromFuture,
  isValidGoing,
  isValidPing,
  PING_INTERVAL_MS,
  PRESENCE_MS,
  SIGNAL_TTL_MS,
  verifyEnvelope,
} from './crypto';
import {
  formatEmoji,
  formatWords,
  idToEmoji,
  idToWords,
  isCanonicalId,
  randomRendezvousId,
  shortEmoji,
  shortWords,
  uniqueEmojiDisplay,
  uniqueWordDisplay,
} from './ids';
import instantHeroMark from './ui/instanthero-mark.svg?raw';
import { version } from '../../package.json';
import { readBlobArrayBuffer } from './blob';
import { Chime } from './chime';
import { ConnectionBudget } from './connection-budget';
import {
  MeshManager,
  resolveBootstrapUrl,
  type MeshStatus,
  type PeerRoute,
  type SeedIdentityInfo,
} from './mesh';
import { NICKNAME_MAX_LENGTH, normalizeNickname } from './nickname';
import { lookupPublicAddresses, type PublicAddresses } from './public-address';
import {
  previousRelayDayKey,
  RelayCounter,
  relayDayKey,
  type RelayDayCount,
  type SeedRelayStats,
} from './relay-stats';
import { RtcManager } from './rtc';
import {
  activeAnnouncements,
  buildChannels,
  filterChannels,
  filterBeings,
  formatDay,
  formatTime,
  goingCount,
  groupAnnouncementsByMinute,
  isOnline,
  audioDurationLabel,
  audioRemaining,
  dedupeAnnouncements,
  nextAnnouncementTimes,
  parseTimeInput as parseTime,
  sortAnnouncements,
  sortBeings,
} from './state';
import { TrafficLog, type TrafficEvent, type TrafficFilter } from './traffic';
import {
  createMaskRecord,
  deleteBan,
  deleteEnvelopes,
  loadBans,
  loadEnvelopes,
  loadMaskState,
  loadPeerRegistry,
  loadPins,
  loadRelayCounterState,
  loadVerifications,
  MAX_BANS,
  pruneRelaySeen,
  removeMaskRecord,
  removePin,
  saveBan,
  saveEnvelope,
  saveMask,
  savePeerRegistryEntries,
  savePeerRegistryEntry,
  savePin,
  saveRelayCounterTotals,
  saveRelaySeenEntries,
  setActiveMask,
  setNickname,
  setVerification,
} from './store';
import type {
  AudioSession,
  BanRecord,
  ChannelView,
  Envelope,
  GoingAnnouncement,
  Being,
  ImageTransferProgress,
  IncomingAudioRequest,
  IncomingImageOffer,
  MaskRecord,
  PeerRecord,
  PinRecord,
  SignalKind,
  VerificationRecord,
} from './types';

// Keep in sync with the 26s orbit-dot animation in styles.css.
const ORBIT_DURATION_MS = 26_000;
// Bound the temporary canvas used to display a received photo. A phone photo
// can be far larger than its on-screen size, especially on a Retina display.
const MAX_DECODE_PIXELS = 4_000_000;
// Browser-local so the first-load introduction survives reloads but returns
// when site data is cleared with the masks.
const MASK_INTRO_KEY = 'rdz.mask-intro.dismissed';
const BAN_CHANNEL_NAME = 'rdz-bans';
const MAX_ANNOUNCEMENTS = 512;
const MAX_SEEN_ENVELOPES = 4096;
const MAX_BEINGS = 2048;
const BEING_RETENTION_MS = 24 * 60 * 60 * 1000;

type AppView =
  | { kind: 'landing' }
  | { kind: 'traffic' }
  | { kind: 'channel'; channelId: string };

type AddressCheck =
  | { status: 'idle' }
  | { status: 'checking' }
  | ({ status: 'done' } & PublicAddresses);

type Modal =
  | { type: 'set-time'; channelId: string | null }
  | { type: 'pin'; channelId: string }
  | { type: 'being'; humanId: string }
  | { type: 'ban'; humanId: string }
  | { type: 'unban'; humanId: string }
  | { type: 'identity' }
  | { type: 'connection' }
  | { type: 'requests' }
  | { type: 'send-photo'; humanId: string; channelId: string; direct: boolean }
  | null;

interface PendingRequest {
  transferId: string;
  kind: 'photo' | 'voice';
  sender: string;
  direct: boolean;
  channelId: string;
  receivedAt: number;
  sizeMb?: number;
}

interface RequestToast {
  sender: string;
  kind: 'photo' | 'voice';
  direct: boolean;
  channelId: string;
  waitingForVisible: boolean;
}

interface ImageViewer {
  transferId: string;
  url: string;
  blob: Blob;
  label: string;
  size: number;
  filename: string;
  /** The full image starts behind a heavy CSS blur until the receiver removes it. */
  revealed: boolean;
  bitmap: ImageBitmap | null;
  intrinsicWidth: number;
  intrinsicHeight: number;
  bitmapGeneration: number;
  decodeQueued: boolean;
  resizing: boolean;
  resizeFrame: number;
  observedViewport: HTMLDivElement | null;
  resizeObserver: ResizeObserver | null;
  scrollLocked: boolean;
  scrollX: number;
  scrollY: number;
  previousOverflow: string;
}

export class RdzApp {
  private masks: MaskRecord[] = [];
  private identity!: MaskRecord;
  private verifications = new Map<string, VerificationRecord>();
  private bans = new Map<string, BanRecord>();
  private banChannel: BroadcastChannel | null = null;
  private pins: PinRecord[] = [];
  private beings = new Map<string, Being>();
  private announcements = new Map<string, GoingAnnouncement>();
  private goingEnvelopes = new Map<string, Envelope>();
  private seen = new Map<string, number>();
  private mesh: MeshManager | null = null;
  private rtc!: RtcManager;
  private meshStatus: MeshStatus = 'offline';
  private readonly budget = new ConnectionBudget();
  private runtimeGeneration = 0;
  private signalChain: Promise<void> = Promise.resolve();
  private now = Date.now();
  private query = '';
  private landingTab: 'beings' | 'rendezvous' = 'beings';
  private activeChannelId: string | null = null;
  private channelInfo: 'time' | 'pin' | null = null;
  private readonly traffic = new TrafficLog();
  private trafficOpen = false;
  private trafficFilter: TrafficFilter = 'all';
  private readonly expandedTraffic = new Set<number>();
  private relayCounter = new RelayCounter();
  private relaySaveChain: Promise<void> = Promise.resolve();
  private readonly relayPendingSeen = new Map<string, number>();
  private relayFlushTimer = 0;
  private relayTotalsDirty = false;
  private relayPruneAt = 0;
  private seedStats: SeedRelayStats | null = null;
  private seedStatsTicker = 0;
  private seedBeingId: string | null = null;
  private seedOrigin = '';
  private readonly untrustableCleared = new Set<string>();
  private addressCheck: AddressCheck = { status: 'idle' };
  private addressCheckGeneration = 0;
  private modal: Modal = null;
  private incomingImages = new Map<string, IncomingImageOffer>();
  private incomingAudio = new Map<string, IncomingAudioRequest>();
  private imageProgress = new Map<string, ImageTransferProgress>();
  private imageViewer: ImageViewer | null = null;
  private audioSession: AudioSession | null = null;
  private readonly chime = new Chime();
  private remoteAudio: HTMLAudioElement | null = null;
  private audioTicker = 0;
  private ticker = 0;
  private pingTicker = 0;
  private renderQueued = false;
  private renderedView = '';
  private renderedRegions = new Map<string, string>();
  private lastRenderedClock = '';
  private toast = '';
  private toastTimer = 0;
  private requestToast: RequestToast | null = null;
  private requestToastTimer = 0;
  private lastImage: File | null = null;
  private pendingSend: { humanId: string; channelId: string; direct: boolean } | null = null;
  private signalExplainerOpen = false;
  private maskIntroOpen = readMaskIntroFlag();
  private fileInput!: HTMLInputElement;
  private readonly orbitStartedAt = Date.now();
  private readonly imageViewerMedia = window.matchMedia('(pointer: fine)');

  async start(): Promise<void> {
    const maskState = await loadMaskState();
    this.masks = maskState.masks;
    this.identity = this.masks.find((mask) => mask.id === maskState.activeMaskId) ?? this.masks[0]!;
    this.verifications = await loadVerifications(this.identity.id);
    this.bans = new Map((await loadBans()).map((ban) => [ban.humanId, ban]));
    this.pins = await loadPins();
    try {
      this.relayCounter = new RelayCounter(await loadRelayCounterState());
    } catch {
      // The counters are observability only; transport must still start.
      this.relayCounter = new RelayCounter();
    }
    this.addSelfBeing();
    this.rtc = this.createRtc();
    this.mesh = this.createMesh();

    const cached = await loadEnvelopes();
    const expired: string[] = [];
    for (const entry of cached) {
      const envelope = await verifyEnvelope(entry.envelope);
      if (
        !envelope ||
        envelope.type !== 'GOING' ||
        !isValidGoing(envelope) ||
        this.isBanned(envelope.author)
      ) {
        expired.push(entry.id);
        continue;
      }
      this.mesh.remember(envelope);
      void this.processEnvelope(envelope, false, envelope);
    }
    await deleteEnvelopes(expired);
    this.trimAnnouncements();

    this.mesh.start();
    void this.considerKnownPeers();
    try {
      this.banChannel = new BroadcastChannel(BAN_CHANNEL_NAME);
      this.banChannel.onmessage = () => void this.reloadBans();
    } catch {
      this.banChannel = null;
    }

    this.ticker = window.setInterval(() => this.tick(), 10_000);
    this.pingTicker = window.setInterval(() => this.sendPing(), PING_INTERVAL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.sendPing();
        this.tick();
        void this.reloadBans();
        if (this.requestToast?.waitingForVisible) {
          this.requestToast = { ...this.requestToast, waitingForVisible: false };
          this.armRequestToastTimer();
          this.scheduleRender();
        }
      }
    });
    this.imageViewerMedia.addEventListener('change', () => this.syncImageViewer());
    window.addEventListener('resize', () => this.syncImageViewer());
    this.initializeHistory();
    this.bind();
    this.render();
    this.sendPing();
  }

  private createRtc(): RtcManager {
    const generation = this.runtimeGeneration;
    const current = (): boolean => this.runtimeGeneration === generation;
    return new RtcManager(
      this.identity,
      {
        sendSignal: (target, channelId, signal, transferId, data) => {
          if (current()) this.sendSignal(target, channelId, signal, transferId, data);
        },
        isVerified: (humanId) => this.isVerified(humanId),
        canAcceptChannel: (humanId, channelId, direct) =>
          this.canAcceptChannel(humanId, channelId, direct),
        onImageOffer: (offer) => {
          if (current()) this.handleImageOffer(offer);
        },
        onImageProgress: (progress) => {
          if (current()) this.handleImageProgress(progress);
        },
        onImageComplete: (transferId, blob, mime) => {
          if (current()) this.handleImageComplete(transferId, blob, mime);
        },
        onImageFailed: (transferId, message) => {
          if (current()) this.handleImageFailed(transferId, message);
        },
        onAudioRequest: (request) => {
          if (current()) this.handleAudioRequest(request);
        },
        onAudioState: (session) => {
          if (current()) this.handleAudioState(session);
        },
        onAudioNotice: (message) => {
          if (current()) this.showToast(message);
        },
      },
      this.budget,
    );
  }

  private createMesh(): MeshManager {
    const generation = this.runtimeGeneration;
    const current = (): boolean => this.runtimeGeneration === generation;
    return new MeshManager(this.identity, {
      budget: this.budget,
      bootstrapUrl: resolveBootstrapUrl(),
      isVerified: (humanId) => this.isVerified(humanId),
      isBanned: (humanId) => this.isBanned(humanId),
      verifiedOnlySignalling: () => this.identity.verifiedOnlySignalling,
      isBusy: (humanId) => this.rtc.busyPeers().has(humanId),
      onEnvelope: (value) => {
        if (current()) void this.handleMeshEnvelope(value);
      },
      onStatus: (status) => {
        if (current()) this.handleMeshStatus(status);
      },
      onPeers: (peers) => {
        if (!current()) return;
        const records: PeerRecord[] = [];
        const now = Date.now();
        for (const peer of peers) {
          if (this.isLocalMask(peer.humanId) || this.isBanned(peer.humanId)) continue;
          this.mesh?.considerPeer(peer.humanId, peer.publicKey);
          records.push({ humanId: peer.humanId, publicKey: peer.publicKey, lastSeen: now });
        }
        if (records.length > 0) void savePeerRegistryEntries(records);
      },
      onTraffic: (report) => {
        if (!current()) return;
        this.traffic.record(report);
        this.scheduleRender();
      },
      onRelay: (id, expiresAt) => {
        if (!current()) return;
        this.recordRelay(id, expiresAt);
      },
      onSeedIdentity: (info) => {
        if (!current()) return;
        this.handleSeedIdentity(info);
      },
      onSeedStats: (stats) => {
        if (!current()) return;
        this.seedStats = stats;
        this.scheduleRender();
      },
      onRoutes: () => {
        if (current()) this.scheduleRender();
      },
      onPath: () => {
        if (current()) this.scheduleRender();
      },
    });
  }

  private handleSeedIdentity(info: SeedIdentityInfo | null): void {
    this.seedBeingId = info?.humanId ?? null;
    this.seedOrigin = info?.origin ?? '';
    if (!info) {
      this.scheduleRender();
      return;
    }
    const existing = this.beings.get(info.humanId);
    this.beings.set(info.humanId, {
      id: info.humanId,
      publicKey: info.publicKey,
      words: idToWords(info.humanId),
      emoji: idToEmoji(info.humanId),
      lastSeen: Math.max(existing?.lastSeen ?? 0, Date.now()),
      verified: false,
      ...(info.untrustable ? { untrustable: true } : {}),
    });
    if (info.untrustable) this.markUntrustable(info.humanId, info.publicKey);
    this.scheduleRender();
  }

  private recordRelay(id: string, expiresAt: number): void {
    if (!this.relayCounter.record(id, Date.now(), expiresAt)) return;
    this.relayPendingSeen.set(id, expiresAt);
    this.relayTotalsDirty = true;
    if (this.relayPendingSeen.size >= 64) this.flushRelayPersistence();
    else this.scheduleRelayFlush();
    this.scheduleRender();
  }

  /** Coalesce relay writes so a message flood cannot become one IDB write each. */
  private scheduleRelayFlush(): void {
    if (this.relayFlushTimer) return;
    this.relayFlushTimer = window.setTimeout(() => {
      this.relayFlushTimer = 0;
      this.flushRelayPersistence();
    }, 250);
  }

  private flushRelayPersistence(): void {
    if (this.relayFlushTimer) {
      window.clearTimeout(this.relayFlushTimer);
      this.relayFlushTimer = 0;
    }
    const seen = [...this.relayPendingSeen].map(([id, expiresAt]) => ({ id, expiresAt }));
    this.relayPendingSeen.clear();
    const saveTotals = this.relayTotalsDirty;
    this.relayTotalsDirty = false;
    if (seen.length === 0 && !saveTotals) return;
    const totals = saveTotals ? this.relayCounter.exportTotals() : null;
    this.relaySaveChain = this.relaySaveChain
      .then(async () => {
        await Promise.all([
          totals ? saveRelayCounterTotals(totals.total, totals.days) : Promise.resolve(),
          seen.length > 0 ? saveRelaySeenEntries(seen) : Promise.resolve(),
        ]);
      })
      .catch(() => undefined);
  }

  private addSelfBeing(): void {
    this.beings.set(this.identity.humanId, {
      id: this.identity.humanId,
      publicKey: this.identity.publicKey,
      words: idToWords(this.identity.humanId),
      emoji: idToEmoji(this.identity.humanId),
      lastSeen: Date.now(),
      verified: true,
    });
  }

  private bind(): void {
    const root = document.querySelector<HTMLDivElement>('#app');
    if (!root) throw new Error('App root missing.');
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'image/*';
    this.fileInput.hidden = true;
    document.body.append(this.fileInput);
    this.fileInput.addEventListener('change', () => void this.onFileChosen());

    root.addEventListener('click', (event) => {
      if (this.remoteAudio?.srcObject) {
        // Browsers can block playback until a gesture. Every click is a chance
        // to restore the other person's voice.
        void this.remoteAudio.play().catch(() => undefined);
      }
      const target = event.target as HTMLElement;
      const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
      if (this.channelInfo && action !== 'toggle-channel-info') {
        this.channelInfo = null;
        this.scheduleRender();
      }
      if (!action) return;
      const id = target.closest<HTMLElement>('[data-id]')?.dataset.id ?? '';
      const transferId = target.closest<HTMLElement>('[data-transfer]')?.dataset.transfer ?? '';
      void this.onAction(action, id, transferId);
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.channelInfo) return;
      this.channelInfo = null;
      this.render();
    });
    root.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement;
      if (target.id === 'filter') {
        this.query = target.value;
        this.render();
        const next = document.querySelector<HTMLInputElement>('#filter');
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      }
    });
    root.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.target as HTMLFormElement;
      void this.onSubmit(form);
    });
    root.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement;
      if (target.id === 'time-input') {
        // The value is read on submit; no re-render needed.
      }
    });
  }

  private initializeHistory(): void {
    // The current entry is always the landing view, so the first browser back
    // from a channel or the traffic page cannot leave RDZ.
    window.history.replaceState(historyState({ kind: 'landing' }), '');
    window.addEventListener('popstate', (event) => {
      this.applyHistoryView(viewFromHistory(event.state) ?? { kind: 'landing' });
    });
  }

  private syncHistory(): void {
    const view = this.currentView();
    const current = viewFromHistory(window.history.state);
    if (current && sameView(current, view)) return;
    const state = historyState(view);
    if (!current || current.kind === 'landing') {
      window.history.pushState(state, '');
    } else {
      // Landing, channels, and traffic form one level. Replacing keeps the
      // in-app back action and browser back aligned on returning to landing.
      window.history.replaceState(state, '');
    }
  }

  private backToLanding(): void {
    const current = viewFromHistory(window.history.state);
    if (current && current.kind !== 'landing') {
      window.history.back();
      return;
    }
    this.activeChannelId = null;
    this.trafficOpen = false;
    this.closeImageViewer();
    this.render();
  }

  private applyHistoryView(view: AppView): void {
    this.trafficOpen = view.kind === 'traffic';
    this.activeChannelId = view.kind === 'channel' ? view.channelId : null;
    this.modal = null;
    this.channelInfo = null;
    this.closeImageViewer();
    this.render();
    const target =
      view.kind === 'channel'
        ? '.channel .back'
        : view.kind === 'traffic'
          ? '.traffic-page .back'
          : '.traffic-stream';
    document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }

  private currentView(): AppView {
    if (this.trafficOpen) return { kind: 'traffic' };
    if (this.activeChannelId) return { kind: 'channel', channelId: this.activeChannelId };
    return { kind: 'landing' };
  }

  private async handleMeshEnvelope(value: unknown): Promise<void> {
    await this.processEnvelope(value, true);
  }

  private async processEnvelope(
    value: unknown,
    persist: boolean,
    known?: Envelope,
  ): Promise<void> {
    const envelope = known ?? (await verifyEnvelope(value));
    if (!envelope) return;
    // MMMM is opaque game traffic. The base UI never treats it as a being or
    // rendezvous message, and never stores or renders it.
    if (envelope.type === 'MMMM') return;
    if (!isNotFromFuture(envelope)) return;
    if (envelope.type === 'PING' && !isValidPing(envelope)) return;
    if (envelope.type === 'GOING' && !isValidGoing(envelope)) return;
    if (envelope.type === 'SIGNAL' && Date.now() - envelope.createdAt > SIGNAL_TTL_MS) return;
    if (this.isBanned(envelope.author)) return;
    if (envelope.payload.type === 'SIGNAL' && this.isBanned(envelope.payload.target)) return;

    const id = await envelopeId(envelope);
    const expiresAt = envelopeExpiry(envelope);
    if (expiresAt <= Date.now()) return;
    const prior = this.seen.get(id);
    if (prior && prior > Date.now()) return;
    this.rememberSeen(id, expiresAt);

    const beingChanged = this.upsertBeing(envelope);
    if (envelope.author !== this.identity.humanId && !this.isLocalMask(envelope.author)) {
      this.mesh?.considerPeer(envelope.author, envelope.publicKey);
      void savePeerRegistryEntry({
        humanId: envelope.author,
        publicKey: envelope.publicKey,
        lastSeen: Date.now(),
      });
    }
    if (persist && envelope.type === 'GOING') {
      void saveEnvelope(id, envelope);
    }

    if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
      this.rememberGoing(id, envelope, {
        envelopeId: id,
        author: envelope.author,
        publicKey: envelope.publicKey,
        channelId: envelope.payload.rendezvousId,
        scheduledAt: envelope.payload.scheduledAt,
        createdAt: envelope.createdAt,
      });
      this.scheduleRender();
      return;
    }
    if (envelope.type === 'SIGNAL') {
      await this.rtc.handleSignal(envelope);
      return;
    }
    if (beingChanged) this.scheduleRender();
  }

  private upsertBeing(envelope: Envelope): boolean {
    if (this.isBanned(envelope.author)) return false;
    const existing = this.beings.get(envelope.author);
    const verification = this.verifications.get(envelope.author);
    const otherLocalMask = this.masks.some(
      (mask) => mask.id !== this.identity.id && mask.humanId === envelope.author,
    );
    let untrustable = existing?.untrustable === true;
    if (envelope.type === 'PING' && envelope.payload.type === 'PING') {
      untrustable = envelope.payload.untrustable === true;
      if (!untrustable) this.untrustableCleared.delete(envelope.author);
    }
    const verified =
      !untrustable &&
      !otherLocalMask &&
      (envelope.author === this.identity.humanId ||
        Boolean(verification?.verifiedAt && verification.publicKey === envelope.publicKey));
    const next: Being = {
      id: envelope.author,
      publicKey: envelope.publicKey,
      words: idToWords(envelope.author),
      emoji: idToEmoji(envelope.author),
      lastSeen: otherLocalMask ? 0 : Math.max(existing?.lastSeen ?? 0, envelope.createdAt),
      verified,
      ...(untrustable ? { untrustable: true } : {}),
    };
    this.beings.set(envelope.author, next);
    if (untrustable) this.markUntrustable(envelope.author, envelope.publicKey);
    if (this.beings.size > MAX_BEINGS) this.trimBeings();
    return (
      !existing ||
      existing.verified !== next.verified ||
      Boolean(existing.untrustable) !== Boolean(next.untrustable) ||
      !isOnline(existing)
    );
  }

  private rememberSeen(id: string, expiresAt: number): void {
    this.seen.set(id, expiresAt);
    this.trimSeen();
  }

  private trimSeen(): void {
    if (this.seen.size <= MAX_SEEN_ENVELOPES) return;
    const excess = this.seen.size - MAX_SEEN_ENVELOPES;
    let removed = 0;
    for (const key of this.seen.keys()) {
      if (removed >= excess) break;
      this.seen.delete(key);
      removed += 1;
    }
  }

  private rememberGoing(
    id: string,
    envelope: Envelope,
    announcement: GoingAnnouncement,
  ): void {
    if (this.announcements.has(id)) return;
    this.goingEnvelopes.set(id, envelope);
    this.announcements.set(id, announcement);
    this.trimAnnouncements();
  }

  /**
   * Keep the board bounded without discarding the user's own announcements
   * first. The seen map intentionally retains evicted ids until they expire so
   * a relay cannot immediately put the same announcement back.
   */
  private trimAnnouncements(): void {
    if (this.announcements.size <= MAX_ANNOUNCEMENTS) return;
    const victims = [...this.announcements.values()]
      .sort((left, right) => {
        const leftOwn = left.author === this.identity.humanId ? 1 : 0;
        const rightOwn = right.author === this.identity.humanId ? 1 : 0;
        if (leftOwn !== rightOwn) return leftOwn - rightOwn;
        return left.scheduledAt - right.scheduledAt;
      })
      .slice(0, this.announcements.size - MAX_ANNOUNCEMENTS)
      .map((entry) => entry.envelopeId);
    for (const id of victims) {
      this.announcements.delete(id);
      this.goingEnvelopes.delete(id);
    }
    if (victims.length > 0) void deleteEnvelopes(victims);
  }

  private pruneBeings(): void {
    const cutoff = this.now - BEING_RETENTION_MS;
    for (const [id, being] of this.beings) {
      if (id === this.identity.humanId || this.isLocalMask(id) || being.verified) continue;
      if (being.lastSeen < cutoff) this.beings.delete(id);
    }
    this.trimBeings();
  }

  private trimBeings(): void {
    if (this.beings.size <= MAX_BEINGS) return;
    const candidates = [...this.beings.values()]
      .filter(
        (being) =>
          being.id !== this.identity.humanId &&
          !this.isLocalMask(being.id) &&
          !being.verified,
      )
      .sort((left, right) => left.lastSeen - right.lastSeen);
    let excess = this.beings.size - MAX_BEINGS;
    for (const being of candidates) {
      if (excess <= 0) break;
      this.beings.delete(being.id);
      excess -= 1;
    }
  }

  private handleMeshStatus(status: MeshStatus): void {
    this.meshStatus = status;
    if (status === 'online') {
      this.sendPing();
    }
    this.scheduleRender();
  }

  private async checkPublicAddresses(): Promise<void> {
    if (this.addressCheck.status === 'checking') return;
    const generation = ++this.addressCheckGeneration;
    this.addressCheck = { status: 'checking' };
    this.render();
    const addresses = await lookupPublicAddresses();
    if (generation !== this.addressCheckGeneration) return;
    this.addressCheck = { status: 'done', ...addresses };
    this.render();
    if (!addresses.v4 && !addresses.v6) {
      this.showToast('Could not check your public addresses. Try again.');
    }
  }

  private sendPing(): void {
    void this.buildAndSend({ type: 'PING' }).then((envelope) => {
      if (!envelope) return;
      const self = this.beings.get(this.identity.humanId);
      if (self) {
        self.publicKey = this.identity.publicKey;
        self.lastSeen = Date.now();
        self.verified = true;
      }
    });
  }

  private async buildAndSend(payload: Parameters<typeof createEnvelope>[1]): Promise<Envelope | null> {
    if (!this.identity) return null;
    const generation = this.runtimeGeneration;
    const envelope = await createEnvelope(this.identity, payload);
    if (generation !== this.runtimeGeneration) return null;
    void this.mesh?.publish(envelope);
    return envelope;
  }

  private sendSignal(
    target: string,
    channelId: string,
    signal: SignalKind,
    transferId: string,
    data?: unknown,
  ): void {
    const generation = this.runtimeGeneration;
    this.signalChain = this.signalChain
      .then(async () => {
        if (generation !== this.runtimeGeneration) return;
        const envelope = await createEnvelope(this.identity, {
          type: 'SIGNAL',
          target,
          channelId,
          signal,
          transferId,
          ...(data === undefined ? {} : { data }),
        });
        if (generation !== this.runtimeGeneration) return;
        await this.mesh?.publish(envelope);
      })
      .catch(() => undefined);
  }

  private isVerified(humanId: string): boolean {
    if (this.isBanned(humanId)) return false;
    if (humanId === this.identity.humanId) return true;
    const record = this.verifications.get(humanId);
    const being = this.beings.get(humanId);
    return Boolean(
      !being?.untrustable && record?.verifiedAt && being?.publicKey === record.publicKey,
    );
  }

  private isBanned(humanId: string): boolean {
    return humanId !== this.seedBeingId && this.bans.has(humanId);
  }

  private async reloadBans(): Promise<void> {
    try {
      const records = await loadBans();
      const next = new Map(records.map((ban) => [ban.humanId, ban]));
      const added = [...next.keys()].filter((humanId) => !this.bans.has(humanId));
      this.bans = next;
      for (const humanId of added) this.applyBanState(humanId);
      this.mesh?.refreshSignallingPolicy();
      if (added.length > 0) this.scheduleRender();
    } catch {
      // Bans are best effort; a storage read failure must not stop the mesh.
    }
  }

  private broadcastBanChange(): void {
    try {
      this.banChannel?.postMessage('changed');
    } catch {
      // Cross-tab propagation is best effort.
    }
  }

  private async banBeing(humanId: string): Promise<void> {
    if (humanId === this.identity.humanId || this.isLocalMask(humanId)) {
      this.showToast('You cannot ban your own mask.');
      return;
    }
    if (humanId === this.seedBeingId) {
      this.showToast('The connected seed is infrastructure and is not bannable.');
      return;
    }
    if (this.isBanned(humanId)) return;
    if (this.bans.size >= MAX_BANS) {
      this.showToast('The ban list is full. Unban someone before adding another.');
      return;
    }
    const being = this.beings.get(humanId);
    if (!being) {
      this.showToast('That being is no longer available to ban.');
      return;
    }
    const bannedAt = Date.now();
    try {
      await saveBan({ humanId, publicKey: being.publicKey, bannedAt });
    } catch {
      this.showToast('Could not save the ban.');
      return;
    }
    this.bans.set(humanId, { humanId, publicKey: being.publicKey, bannedAt });
    this.applyBanState(humanId);
    this.broadcastBanChange();
    this.showToast('Banned. This being is hidden on this browser.');
  }

  private async unbanBeing(humanId: string): Promise<void> {
    try {
      await deleteBan(humanId);
    } catch {
      this.showToast('Could not remove the ban.');
      return;
    }
    this.bans.delete(humanId);
    this.broadcastBanChange();
    this.showToast('Unbanned. The being can appear again on its next announcement.');
    this.scheduleRender();
  }

  private applyBanState(humanId: string): void {
    this.beings.delete(humanId);
    for (const [id, entry] of [...this.announcements]) {
      if (entry.author !== humanId) continue;
      this.announcements.delete(id);
      this.goingEnvelopes.delete(id);
    }
    for (const [transferId, offer] of [...this.incomingImages]) {
      if (offer.sender !== humanId) continue;
      this.incomingImages.delete(transferId);
      this.rtc?.cancelImage(transferId);
    }
    for (const [transferId, request] of [...this.incomingAudio]) {
      if (request.sender !== humanId) continue;
      this.incomingAudio.delete(transferId);
      this.rtc?.declineAudio(transferId);
    }
    for (const [transferId, progress] of [...this.imageProgress]) {
      if (progress.peer !== humanId) continue;
      this.rtc?.cancelImage(transferId);
      this.imageProgress.delete(transferId);
    }
    if (this.audioSession?.peer === humanId) {
      this.rtc?.endAudio();
      this.audioSession = null;
    }
    if (this.requestToast?.sender === humanId) {
      this.requestToast = null;
      window.clearTimeout(this.requestToastTimer);
    }
    if (this.pendingSend?.humanId === humanId) this.pendingSend = null;
    if (
      (this.modal?.type === 'being' ||
        this.modal?.type === 'ban' ||
        this.modal?.type === 'unban' ||
        this.modal?.type === 'send-photo') &&
      this.modal.humanId === humanId
    ) {
      this.modal = null;
    }
    this.mesh?.refreshSignallingPolicy();
    this.scheduleRender();
  }

  private renderBannedBeings(): string {
    if (this.bans.size === 0) return '';
    return `
      <section class="signal-policy" aria-labelledby="banned-beings-title">
        <div class="signal-policy-copy">
          <p class="eyebrow">local safety</p>
          <h3 id="banned-beings-title">Banned beings</h3>
          <p>These beings are hidden on this browser. Their traffic is dropped and never relayed. This list is local, silent, and not a report.</p>
        </div>
        <div class="mask-list">
          ${[...this.bans.values()]
            .sort((left, right) => right.bannedAt - left.bannedAt)
            .map((ban) => {
              const words = formatWords(idToWords(ban.humanId));
              const emoji = formatEmoji(idToEmoji(ban.humanId));
              return `
                <div class="mask-row">
                  <div class="mask-copy">
                    <span class="mask-emoji">${escapeHtml(emoji)}</span>
                    <strong>${escapeHtml(words)}</strong>
                    <span class="modal-copy">banned ${escapeHtml(new Date(ban.bannedAt).toLocaleDateString())}</span>
                  </div>
                  <div class="row-actions">
                    <button class="small ghost" data-action="unban-being" data-id="${escapeAttr(ban.humanId)}" type="button">unban</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `;
  }

  private markUntrustable(humanId: string, publicKey: string): void {
    const being = this.beings.get(humanId);
    if (being) {
      being.untrustable = true;
      being.verified = false;
    }
    if (!this.verifications.has(humanId) || this.untrustableCleared.has(humanId)) return;
    this.untrustableCleared.add(humanId);
    void (async () => {
      try {
        await setVerification(this.identity.id, humanId, publicKey, false);
        this.verifications = await loadVerifications(this.identity.id);
        this.refreshVerifiedFlags();
        this.mesh?.refreshSignallingPolicy();
        this.scheduleRender();
      } catch {
        this.untrustableCleared.delete(humanId);
      }
    })();
  }

  private nicknameFor(humanId: string): string | null {
    if (humanId === this.identity.humanId || this.isBanned(humanId)) return null;
    const record = this.verifications.get(humanId);
    if (!record?.verifiedAt) return null;
    const being = this.beings.get(humanId);
    if (!being || being.publicKey !== record.publicKey) return null;
    return normalizeNickname(record.nickname);
  }

  private nicknameMap(): Map<string, string> {
    const nicknames = new Map<string, string>();
    for (const being of this.beings.values()) {
      const nickname = this.nicknameFor(being.id);
      if (nickname) nicknames.set(being.id, nickname);
    }
    return nicknames;
  }

  private async saveBeingNickname(humanId: string, value: string): Promise<void> {
    const being = this.beings.get(humanId);
    if (!being || !this.isVerified(humanId)) {
      this.showToast('Verify this being before adding a nickname.');
      return;
    }
    const nickname = normalizeNickname(value);
    if (nickname && nickname.length > NICKNAME_MAX_LENGTH) {
      this.showToast(`Nicknames are limited to ${NICKNAME_MAX_LENGTH} characters.`);
      return;
    }
    try {
      await setNickname(this.identity.id, humanId, being.publicKey, value);
    } catch {
      this.showToast('Could not save the nickname. Verify this being and try again.');
      return;
    }
    this.verifications = await loadVerifications(this.identity.id);
    this.showToast(nickname ? 'Nickname saved.' : 'Nickname cleared.');
    document
      .querySelector<HTMLInputElement>('form[data-form="nickname"] input[name="nickname"]')
      ?.focus({ preventScroll: true });
  }

  private canAcceptChannel(humanId: string, channelId: string, direct = false): boolean {
    if (!this.isVerified(humanId)) return false;
    if (direct) return channelId === '';
    if (this.activeChannelId === channelId) return true;
    const now = Date.now();
    return [...this.announcements.values()].some(
      (entry) =>
        entry.author === this.identity.humanId &&
        entry.channelId === channelId &&
        entry.scheduledAt + ANNOUNCEMENT_GRACE_MS >= now,
    );
  }

  private tick(): void {
    this.now = Date.now();
    const cutoff = this.now - ANNOUNCEMENT_GRACE_MS - 5 * 60_000;
    const removed: string[] = [];
    for (const [id, entry] of this.announcements) {
      if (entry.scheduledAt < cutoff) {
        this.announcements.delete(id);
        this.goingEnvelopes.delete(id);
        removed.push(id);
      }
    }
    if (removed.length) void deleteEnvelopes(removed);
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt <= this.now) this.seen.delete(id);
    }
    this.trimAnnouncements();
    this.trimSeen();
    this.pruneBeings();
    if (this.now - this.relayPruneAt >= 5 * 60_000) {
      this.relayPruneAt = this.now;
      this.flushRelayPersistence();
      this.relayCounter.prune(this.now);
      void pruneRelaySeen(this.now).catch(() => undefined);
    }
    if (this.timeSensitiveState() !== this.lastRenderedClock) this.render();
  }

  private timeSensitiveState(): string {
    const online = [...this.beings.values()]
      .map((being) => `${being.id}:${isOnline(being, this.now) ? 1 : 0}`)
      .sort()
      .join(',');
    const active = activeAnnouncements([...this.announcements.values()], this.now)
      .map((entry) => entry.envelopeId)
      .sort()
      .join(',');
    return `${new Date(this.now).toDateString()}|${online}|${active}`;
  }

  private handleImageOffer(offer: IncomingImageOffer): void {
    const being = this.beings.get(offer.sender);
    this.incomingImages.set(offer.transferId, {
      ...offer,
      senderWords: being?.words ?? idToWords(offer.sender),
      senderEmoji: being?.emoji ?? idToEmoji(offer.sender),
      verified: this.isVerified(offer.sender),
    });
    this.chime.play('request');
    this.notifyIncomingRequest('photo', offer.sender, offer.direct, offer.channelId);
    this.scheduleRender();
  }

  private handleImageProgress(progress: ImageTransferProgress): void {
    this.imageProgress.set(progress.transferId, progress);
    if (progress.phase === 'done') {
      window.setTimeout(() => {
        this.imageProgress.delete(progress.transferId);
        this.scheduleRender();
      }, 2500);
    }
    if (progress.phase === 'declined') {
      this.showToast('The image was declined.');
    }
    if (progress.phase === 'cancelled') {
      this.imageProgress.delete(progress.transferId);
      this.showToast('Image transfer cancelled.');
    }
    if (progress.phase === 'failed') {
      this.showToast(progress.error ?? 'The image transfer failed.');
    }
    this.scheduleRender();
  }

  private handleImageComplete(transferId: string, blob: Blob, mime: string): void {
    this.incomingImages.delete(transferId);
    this.imageProgress.delete(transferId);
    this.closeImageViewer();
    const url = URL.createObjectURL(blob);
    this.imageViewer = {
      transferId,
      url,
      blob,
      label: 'image',
      size: blob.size,
      filename: safeImageFilename(mime),
      revealed: false,
      bitmap: null,
      intrinsicWidth: 0,
      intrinsicHeight: 0,
      bitmapGeneration: 0,
      decodeQueued: false,
      resizing: false,
      resizeFrame: 0,
      observedViewport: null,
      resizeObserver: null,
      scrollLocked: false,
      scrollX: 0,
      scrollY: 0,
      previousOverflow: '',
    };
    this.scheduleRender();
  }

  private handleImageFailed(transferId: string, message: string): void {
    this.incomingImages.delete(transferId);
    const existing = this.imageProgress.get(transferId);
    if (existing) this.imageProgress.set(transferId, { ...existing, phase: 'failed', error: message });
    this.showToast(message);
    this.scheduleRender();
  }

  private handleAudioRequest(request: IncomingAudioRequest): void {
    const being = this.beings.get(request.sender);
    this.incomingAudio.set(request.transferId, {
      ...request,
      senderWords: being?.words ?? idToWords(request.sender),
      senderEmoji: being?.emoji ?? idToEmoji(request.sender),
      verified: this.isVerified(request.sender),
    });
    this.chime.play('request');
    this.notifyIncomingRequest('voice', request.sender, request.direct, request.channelId);
    this.scheduleRender();
  }

  private handleAudioState(session: AudioSession | null): void {
    const wasLive = this.audioSession?.phase === 'live';
    const isLive = session?.phase === 'live';
    if (isLive && !wasLive) this.chime.play('voice-start');
    else if (wasLive && !isLive) this.chime.play('voice-end');
    this.audioSession = session;
    if (session?.remoteStream) {
      if (!this.remoteAudio) {
        this.remoteAudio = document.createElement('audio');
        this.remoteAudio.autoplay = true;
        this.remoteAudio.hidden = true;
        document.body.append(this.remoteAudio);
      }
      if (this.remoteAudio.srcObject !== session.remoteStream) {
        this.remoteAudio.srcObject = session.remoteStream;
        void this.remoteAudio.play().catch(() => {
          if (this.remoteAudio?.srcObject === session.remoteStream) {
            this.showToast('Your browser blocked the incoming audio. Click the page to enable sound.');
          }
        });
      }
    } else if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
    }
    if (session?.phase === 'live') {
      if (!this.audioTicker) {
        this.audioTicker = window.setInterval(() => this.scheduleRender(), 250);
      }
    } else if (this.audioTicker) {
      window.clearInterval(this.audioTicker);
      this.audioTicker = 0;
    }
    this.scheduleRender();
  }

  private async onAction(action: string, id: string, transferId: string): Promise<void> {
    try {
      await this.handleAction(action, id, transferId);
    } catch {
      this.showToast('Something went wrong. Try again.');
    }
  }

  private async handleAction(action: string, id: string, transferId: string): Promise<void> {
    if (action === 'toggle-channel-info') {
      const kind = id === 'time' || id === 'pin' ? id : null;
      if (!kind) return;
      this.channelInfo = this.channelInfo === kind ? null : kind;
      this.render();
      return;
    }
    if (action === 'open-traffic') {
      this.trafficOpen = true;
      this.modal = null;
      this.syncHistory();
      this.render();
      window.scrollTo(0, 0);
      document.querySelector<HTMLElement>('.traffic-page .back')?.focus();
      return;
    }
    if (action === 'close-traffic') {
      this.backToLanding();
      return;
    }
    if (action === 'traffic-filter') {
      this.trafficFilter =
        id === 'coming' || id === 'going' || id === 'relaying' ? id : 'all';
      this.render();
      document.querySelector<HTMLElement>(`.traffic-filter[data-id="${this.trafficFilter}"]`)?.focus();
      return;
    }
    if (action === 'toggle-traffic') {
      const seq = Number.parseInt(id, 10);
      if (!Number.isInteger(seq)) return;
      if (this.expandedTraffic.has(seq)) this.expandedTraffic.delete(seq);
      else this.expandedTraffic.add(seq);
      this.render();
      document.querySelector<HTMLElement>(`.traffic-entry[data-id="${seq}"]`)?.focus();
      return;
    }
    if (action === 'clear-traffic') {
      this.traffic.clear();
      this.expandedTraffic.clear();
      this.render();
      return;
    }
    if (action === 'open-channel') {
      this.activeChannelId = id;
      this.trafficOpen = false;
      this.modal = null;
      this.syncHistory();
      this.render();
      return;
    }
    if (action === 'back') {
      this.backToLanding();
      return;
    }
    if (action === 'landing-tab') {
      this.landingTab = id === 'rendezvous' ? 'rendezvous' : 'beings';
      this.render();
      document
        .querySelector<HTMLElement>(`.landing-tab[data-id="${this.landingTab}"]`)
        ?.focus();
      return;
    }
    if (action === 'new-rendezvous') {
      this.trafficOpen = false;
      this.modal = { type: 'set-time', channelId: null };
      this.render();
      return;
    }
    if (action === 'set-time') {
      this.modal = { type: 'set-time', channelId: this.activeChannelId };
      this.render();
      return;
    }
    if (action === 'join-now') {
      if (!this.activeChannelId) return;
      const scheduledAt = Math.floor(Date.now() / 60_000) * 60_000;
      await this.announceRendezvous(this.activeChannelId, scheduledAt);
      return;
    }
    if (action === 'pin') {
      if (this.activeChannelId) {
        this.modal = { type: 'pin', channelId: this.activeChannelId };
        this.render();
      }
      return;
    }
    if (action === 'unpin') {
      await removePin(id);
      this.pins = await loadPins();
      this.render();
      return;
    }
    if (action === 'open-being') {
      this.modal = { type: 'being', humanId: id };
      this.render();
      return;
    }
    if (action === 'ban-being') {
      this.modal = { type: 'ban', humanId: id };
      this.render();
      return;
    }
    if (action === 'unban-being') {
      this.modal = { type: 'unban', humanId: id };
      this.render();
      return;
    }
    if (action === 'confirm-ban') {
      const humanId = this.modal?.type === 'ban' ? this.modal.humanId : id;
      this.modal = null;
      await this.banBeing(humanId);
      this.render();
      return;
    }
    if (action === 'confirm-unban') {
      const humanId = this.modal?.type === 'unban' ? this.modal.humanId : id;
      this.modal = null;
      await this.unbanBeing(humanId);
      this.render();
      return;
    }
    if (action === 'identity') {
      this.modal = { type: 'identity' };
      this.render();
      return;
    }
    if (action === 'connection') {
      this.modal = { type: 'connection' };
      this.render();
      return;
    }
    if (action === 'check-addresses') {
      await this.checkPublicAddresses();
      return;
    }
    if (action === 'dismiss-mask-intro') {
      this.maskIntroOpen = false;
      try {
        window.localStorage.setItem(MASK_INTRO_KEY, '1');
      } catch {
        // The card still closes for this visit when storage is unavailable.
      }
      this.render();
      document.querySelector<HTMLInputElement>('#filter')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'toggle-signal-policy') {
      await this.toggleVerifiedOnlySignalling();
      return;
    }
    if (action === 'toggle-signal-explainer') {
      this.signalExplainerOpen = !this.signalExplainerOpen;
      this.render();
      return;
    }
    if (action === 'create-mask') {
      await this.createMask();
      return;
    }
    if (action === 'switch-mask') {
      await this.activateMask(id);
      return;
    }
    if (action === 'remove-mask') {
      await this.removeMask(id);
      return;
    }
    if (action === 'close-modal') {
      this.modal = null;
      this.render();
      return;
    }
    if (action === 'open-requests') {
      this.modal = this.modal?.type === 'requests' ? null : { type: 'requests' };
      this.render();
      document.querySelector<HTMLElement>('[data-action="open-requests"]')?.focus({ preventScroll: true });
      return;
    }
    if (action === 'verify-being') {
      const being = this.beings.get(id);
      if (!being) return;
      if (being.untrustable) {
        this.showToast('This peer is untrustable by design.');
        return;
      }
      await setVerification(this.identity.id, id, being.publicKey, true);
      this.verifications = await loadVerifications(this.identity.id);
      being.verified = true;
      this.mesh?.refreshSignallingPolicy();
      this.showToast('Being verified.');
      this.modal = null;
      this.render();
      return;
    }
    if (action === 'unverify-being') {
      const being = this.beings.get(id);
      if (!being) return;
      await setVerification(this.identity.id, id, being.publicKey, false);
      this.verifications = await loadVerifications(this.identity.id);
      being.verified = false;
      this.mesh?.refreshSignallingPolicy();
      this.render();
      return;
    }
    if (action === 'clear-nickname') {
      await this.saveBeingNickname(id, '');
      return;
    }
    if (action === 'cancel-nickname') {
      const input = document.querySelector<HTMLInputElement>(
        'form[data-form="nickname"] input[name="nickname"]',
      );
      if (input) {
        input.value = this.nicknameFor(id) ?? '';
        input.focus({ preventScroll: true });
      }
      return;
    }
    if (action === 'send-photo') {
      const being = this.beings.get(id);
      if (!being || !this.isVerified(id)) {
        this.showToast('Verify this being before sending.');
        return;
      }
      if (!isOnline(being, this.now)) {
        this.showToast('This being is offline. Try again when they are here.');
        return;
      }
      if (this.rtc.isSendingImage) {
        this.showToast('Wait for the current image to finish.');
        return;
      }
      const direct = this.activeChannelId === null;
      this.modal = {
        type: 'send-photo',
        humanId: id,
        channelId: direct ? '' : this.activeChannelId ?? '',
        direct,
      };
      this.render();
      return;
    }
    if (action === 'choose-photo') {
      const direct =
        this.modal?.type === 'send-photo'
          ? this.modal.direct
          : this.activeChannelId === null;
      this.pendingSend = {
        humanId: id,
        channelId: direct ? '' : this.activeChannelId ?? '',
        direct,
      };
      this.modal = null;
      this.fileInput.value = '';
      this.fileInput.click();
      this.render();
      return;
    }
    if (action === 'reuse-photo') {
      if (!this.lastImage) return;
      const direct =
        this.modal?.type === 'send-photo'
          ? this.modal.direct
          : this.activeChannelId === null;
      this.modal = null;
      this.startSend(id, direct ? '' : this.activeChannelId ?? '', this.lastImage, direct);
      this.render();
      return;
    }
    if (action === 'open-voice') {
      const being = this.beings.get(id);
      if (!being || !this.isVerified(id)) {
        this.showToast('Verify this being before opening voice.');
        return;
      }
      if (!isOnline(being, this.now)) {
        this.showToast('This being is offline. Try again when they are here.');
        return;
      }
      if (this.audioSession) {
        this.showToast('An audio conversation is already active.');
        return;
      }
      const direct = this.activeChannelId === null;
      this.modal = null;
      await this.rtc.requestAudio(id, direct ? '' : this.activeChannelId ?? '', direct);
      this.render();
      return;
    }
    if (action === 'accept-image') {
      if (this.hasActiveIncomingImage()) {
        this.showToast('Finish the current image first.');
        return;
      }
      if (!this.incomingImages.has(transferId)) {
        this.showToast('That image offer is no longer available.');
        return;
      }
      await this.rtc.acceptImage(transferId);
      this.incomingImages.delete(transferId);
      if (this.modal?.type === 'requests') this.modal = null;
      this.render();
      return;
    }
    if (action === 'decline-image') {
      this.rtc.declineImage(transferId);
      this.incomingImages.delete(transferId);
      this.closeRequestsIfResolved();
      this.render();
      return;
    }
    if (action === 'cancel-image') {
      this.rtc.cancelImage(transferId);
      this.render();
      return;
    }
    if (action === 'accept-audio') {
      if (this.audioSession) {
        this.showToast('Finish the current voice conversation first.');
        return;
      }
      // The request becomes a connecting voice panel immediately; the browser
      // permission prompt is part of that panel, not a second listing.
      this.incomingAudio.delete(transferId);
      if (this.modal?.type === 'requests') this.modal = null;
      this.render();
      await this.rtc.acceptAudio(transferId);
      return;
    }
    if (action === 'decline-audio') {
      this.rtc.declineAudio(transferId);
      this.incomingAudio.delete(transferId);
      this.closeRequestsIfResolved();
      this.render();
      return;
    }
    if (action === 'end-audio') {
      this.rtc.endAudio();
      this.render();
      return;
    }
    if (action === 'mute-audio') {
      this.rtc.toggleMute();
      this.render();
      return;
    }
    if (action === 'reveal-image') {
      const viewer = this.imageViewer;
      if (!viewer || viewer.revealed) return;
      viewer.revealed = true;
      this.render();
      document
        .querySelector<HTMLElement>('.image-viewer [data-action="dismiss-image"]')
        ?.focus({ preventScroll: true });
      return;
    }
    if (action === 'dismiss-image') {
      this.closeImageViewer();
      this.render();
    }
  }

  private async onSubmit(form: HTMLFormElement): Promise<void> {
    try {
      await this.handleSubmit(form);
    } catch {
      this.showToast('Something went wrong. Try again.');
    }
  }

  private async handleSubmit(form: HTMLFormElement): Promise<void> {
    if (form.dataset.form === 'set-time') {
      const input = form.querySelector<HTMLInputElement>('input[name="time"]');
      const channelId = form.dataset.channel ?? '';
      const scheduledAt = input ? parseTime(input.value) : null;
      if (scheduledAt === null) {
        this.showToast('Choose a valid time.');
        return;
      }
      await this.announceRendezvous(channelId || null, scheduledAt);
      return;
    }
    if (form.dataset.form === 'pin') {
      const input = form.querySelector<HTMLInputElement>('input[name="label"]');
      const channelId = form.dataset.channel ?? '';
      const label = input?.value.trim() || 'circle';
      await savePin({ channelId, label, createdAt: Date.now() });
      this.pins = await loadPins();
      this.modal = null;
      this.render();
    }
    if (form.dataset.form === 'nickname') {
      const input = form.querySelector<HTMLInputElement>('input[name="nickname"]');
      await this.saveBeingNickname(form.dataset.id ?? '', input?.value ?? '');
    }
  }

  private async announceRendezvous(channelId: string | null, scheduledAt: number): Promise<void> {
    const id = channelId || randomRendezvousId();
    const envelope = await this.buildAndSend({
      type: 'GOING',
      rendezvousId: id,
      scheduledAt,
    });
    if (envelope) {
      const envelopeKey = await envelopeId(envelope);
      this.rememberSeen(envelopeKey, scheduledAt + ANNOUNCEMENT_GRACE_MS);
      this.rememberGoing(envelopeKey, envelope, {
        envelopeId: envelopeKey,
        author: envelope.author,
        publicKey: envelope.publicKey,
        channelId: id,
        scheduledAt,
        createdAt: envelope.createdAt,
      });
      void saveEnvelope(envelopeKey, envelope);
    }
    this.activeChannelId = id;
    this.modal = null;
    this.syncHistory();
    this.render();
  }

  private async toggleVerifiedOnlySignalling(): Promise<void> {
    const enabled = !this.identity.verifiedOnlySignalling;
    const identity = { ...this.identity, verifiedOnlySignalling: enabled };
    await saveMask(identity);
    this.identity = identity;
    this.masks = this.masks.map((mask) => (mask.id === identity.id ? identity : mask));
    this.mesh?.refreshSignallingPolicy();
    this.showToast(
      enabled
        ? 'Verified-only signalling on. Public presence stays open.'
        : 'Verified-only signalling off. Unverified mesh peers are allowed again.',
    );
  }

  private async createMask(): Promise<void> {
    const mask = await createMaskRecord();
    await saveMask(mask);
    this.masks = (await loadMaskState()).masks;
    await this.activateMask(mask.id);
  }

  private async activateMask(maskId: string): Promise<void> {
    const mask = this.masks.find((entry) => entry.id === maskId);
    if (!mask) return;
    await setActiveMask(maskId);
    if (mask.id === this.identity.id) {
      this.scheduleRender();
      return;
    }
    this.identity = mask;
    this.verifications = await loadVerifications(maskId);
    this.teardownForMaskSwitch();
    this.restartRuntime();
    this.refreshVerifiedFlags();
    this.addSelfBeing();
    this.showToast('Mask active. Reconnecting.');
    this.render();
  }

  private async removeMask(maskId: string): Promise<void> {
    const mask = this.masks.find((entry) => entry.id === maskId);
    if (!mask) return;
    const being = this.beings.get(mask.humanId);
    if (being) {
      being.lastSeen = 0;
      being.verified = false;
    }
    const wasActive = this.identity.id === maskId;
    await removeMaskRecord(maskId);
    const state = await loadMaskState();
    this.masks = state.masks;
    if (wasActive) {
      await this.activateMask(state.activeMaskId);
      return;
    }
    this.verifications = await loadVerifications(this.identity.id);
    this.refreshVerifiedFlags();
    this.showToast('Mask removed.');
    this.render();
  }

  private teardownForMaskSwitch(): void {
    this.flushRelayPersistence();
    this.runtimeGeneration += 1;
    this.mesh?.stop();
    this.mesh = null;
    this.rtc?.stop();
    this.signalChain = Promise.resolve();
    this.budget.clear();
    this.seedStats = null;
    this.incomingImages.clear();
    this.incomingAudio.clear();
    this.imageProgress.clear();
    if (this.audioSession?.phase === 'live') this.chime.play('voice-end');
    this.audioSession = null;
    this.closeImageViewer();
    this.lastImage = null;
    this.pendingSend = null;
    this.channelInfo = null;
    this.requestToast = null;
    window.clearTimeout(this.requestToastTimer);
    this.requestToastTimer = 0;
    if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
    }
    if (this.audioTicker) {
      window.clearInterval(this.audioTicker);
      this.audioTicker = 0;
    }
    if (this.modal && this.modal.type !== 'identity') this.modal = null;
  }

  private restartRuntime(): void {
    this.rtc = this.createRtc();
    this.mesh = this.createMesh();
    this.mesh.start();
    this.sendPing();
    void this.considerKnownPeers();
  }

  private async considerKnownPeers(): Promise<void> {
    const peers = await loadPeerRegistry();
    for (const peer of peers) {
      if (this.isLocalMask(peer.humanId)) continue;
      this.mesh?.considerPeer(peer.humanId, peer.publicKey);
    }
  }

  private isLocalMask(humanId: string): boolean {
    return this.masks.some((mask) => mask.humanId === humanId);
  }

  private refreshVerifiedFlags(): void {
    for (const being of this.beings.values()) {
      const record = this.verifications.get(being.id);
      being.verified =
        !being.untrustable &&
        (being.id === this.identity.humanId ||
          Boolean(record?.verifiedAt && record.publicKey === being.publicKey));
    }
    for (const mask of this.masks) {
      if (mask.humanId === this.identity.humanId) continue;
      const being = this.beings.get(mask.humanId);
      if (being) {
        being.lastSeen = 0;
        being.verified = false;
      }
    }
  }

  private onFileChosen(): void {
    const file = this.fileInput.files?.[0];
    if (!file || !this.pendingSend) return;
    const { humanId, channelId, direct } = this.pendingSend;
    this.pendingSend = null;
    this.startSend(humanId, channelId, file, direct);
  }

  private startSend(humanId: string, channelId: string, file: File, direct: boolean): void {
    try {
      this.rtc.sendImage(humanId, channelId, file, direct);
      this.lastImage = file;
      this.render();
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : 'Could not send the image.');
    }
  }

  private hasActiveIncomingImage(): boolean {
    if (this.imageViewer) return true;
    return [...this.imageProgress.values()].some(
      (entry) =>
        entry.direction === 'incoming' &&
        (entry.phase === 'connecting' || entry.phase === 'transferring'),
    );
  }

  private pendingRequests(): PendingRequest[] {
    const requests: PendingRequest[] = [];
    for (const offer of this.incomingImages.values()) {
      requests.push({
        transferId: offer.transferId,
        kind: 'photo',
        sender: offer.sender,
        direct: offer.direct,
        channelId: offer.channelId,
        receivedAt: offer.receivedAt,
        sizeMb: offer.sizeMb,
      });
    }
    for (const request of this.incomingAudio.values()) {
      requests.push({
        transferId: request.transferId,
        kind: 'voice',
        sender: request.sender,
        direct: request.direct,
        channelId: request.channelId,
        receivedAt: request.receivedAt,
      });
    }
    return requests.sort((left, right) => left.receivedAt - right.receivedAt);
  }

  private requestOrigin(direct: boolean, channelId: string): string {
    if (direct || !channelId) return 'direct';
    const words = formatWords(shortWords(idToSafeWords(channelId)));
    const emoji = formatEmoji(shortEmoji(idToSafeEmoji(channelId)));
    const pin = this.pins.find((entry) => entry.channelId === channelId);
    return pin ? `${pin.label} · ${emoji} ${words}` : `${emoji} ${words}`;
  }

  private notifyIncomingRequest(
    kind: 'photo' | 'voice',
    sender: string,
    direct: boolean,
    channelId: string,
  ): void {
    this.requestToast = {
      sender,
      kind,
      direct,
      channelId,
      waitingForVisible: document.hidden,
    };
    window.clearTimeout(this.requestToastTimer);
    this.requestToastTimer = 0;
    if (!document.hidden) this.armRequestToastTimer();
    this.render();
  }

  private armRequestToastTimer(): void {
    window.clearTimeout(this.requestToastTimer);
    this.requestToastTimer = window.setTimeout(() => {
      this.requestToast = null;
      this.requestToastTimer = 0;
      this.render();
    }, 5000);
  }

  private closeRequestsIfResolved(): void {
    if (this.modal?.type === 'requests' && this.pendingRequests().length === 0) {
      this.modal = null;
    }
  }

  private showToast(message: string): void {
    this.toast = message;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast = '';
      this.render();
    }, 4000);
    this.render();
  }

  private scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  // The shell is built once per screen; live updates only replace the regions
  // whose markup actually changed, so the hero, orbit, and focused inputs stay put.
  private render(): void {
    if (!this.identity) return;
    const root = document.querySelector<HTMLDivElement>('#app');
    if (!root) return;
    this.now = Date.now();

    const view = this.trafficOpen
      ? 'traffic'
      : this.activeChannelId
        ? `channel:${this.activeChannelId}`
        : 'landing';
    this.syncTrafficStatsPolling();
    if (view !== this.renderedView) {
      this.renderedView = view;
      this.renderedRegions.clear();
      root.innerHTML = this.renderShell();
    }

    this.patchRegion('topbar', this.renderTopbar());
    this.patchRegion('live-media', this.renderGlobalMedia());
    this.patchRegion('request-toast', this.renderRequestToast());
    if (this.trafficOpen) {
      this.patchRegion('traffic-relay', this.renderRelayBreakdown());
      this.patchRegion('traffic-summary', this.renderTrafficSummary());
      this.patchRegion('traffic-filters', this.renderTrafficFilters());
      this.patchRegion('traffic-list', this.renderTrafficList());
    } else if (this.activeChannelId) {
      const regions = this.renderChannel(this.activeChannelId);
      for (const [name, html] of Object.entries(regions)) this.patchRegion(name, html);
    } else {
      this.patchRegion('mask-intro', this.renderMaskIntro());
      this.patchRegion('filter', this.renderFilterRow());
      this.patchRegion('landing-tabs', this.renderLandingTabs());
      this.patchRegion('channels-panel', this.renderChannelsPanel());
      this.patchRegion('beings-panel', this.renderBeingsPanel());
      this.patchRegion('traffic-stream-label', this.renderTrafficStreamLabel());
      this.patchRegion('traffic-stream-rows', this.renderTrafficStreamRows());
      this.patchRegion('traffic-signalling', this.renderTrafficSignalling());
    }
    root.querySelector<HTMLElement>('.columns')?.setAttribute('data-tab', this.landingTab);
    this.patchRegion('dock', this.renderDock());
    this.patchRegion('modal', this.renderModal());
    this.patchRegion('image', this.renderImage());
    this.patchRegion(
      'toast',
      this.toast ? `<div class="toast" role="status">${escapeHtml(this.toast)}</div>` : '',
    );
    this.lastRenderedClock = this.timeSensitiveState();
    this.syncImageViewer();
  }

  private syncTrafficStatsPolling(): void {
    if (this.trafficOpen) {
      this.mesh?.requestSeedStats();
      if (!this.seedStatsTicker) {
        this.seedStatsTicker = window.setInterval(() => {
          this.mesh?.requestSeedStats();
        }, 60_000);
      }
    } else if (this.seedStatsTicker) {
      window.clearInterval(this.seedStatsTicker);
      this.seedStatsTicker = 0;
    }
  }

  private patchRegion(name: string, html: string): void {
    if (this.renderedRegions.get(name) === html) return;
    const container = document.querySelector<HTMLElement>(`#app [data-region="${name}"]`);
    if (!container) return;
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && container.contains(active)
        ? active.closest<HTMLElement>('[data-action]')
        : null;
    const action = focused?.dataset.action;
    const id = focused?.dataset.id;
    container.innerHTML = html;
    this.renderedRegions.set(name, html);
    if (action) {
      const actionSelector = `[data-action="${CSS.escape(action)}"]`;
      const selector = id ? `${actionSelector}[data-id="${CSS.escape(id)}"]` : actionSelector;
      container.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    }
  }

  private renderShell(): string {
    return `
      <div class="shell">
        <p class="masthead">
          <a class="masthead-link" href="https://instanthero.ca" target="_blank" rel="noopener noreferrer">
            <span class="masthead-name">rendezvous</span>
            <span class="masthead-star" aria-hidden="true">
              <svg viewBox="0 0 32 32"><path d="M16 4v24M5.6 10l20.8 12M26.4 10 5.6 22" /></svg>
            </span>
            <span class="masthead-by">by</span>
            <span class="masthead-stamp" role="img" aria-label="InstantHero">${instantHeroMark}</span>
          </a>
        </p>
        <span class="version-stamp">v${escapeHtml(version)}</span>
        <header class="topbar" data-region="topbar"></header>
        <div class="region global-media" data-region="live-media"></div>
        <div class="region" data-region="screen">
          ${
            this.trafficOpen
              ? this.renderTrafficShell()
              : this.activeChannelId
                ? this.renderChannelShell()
                : this.renderLandingShell()
          }
        </div>
        <footer class="site-footer">
          <a class="site-footer-link" href="https://hfxaiguy.com" target="_blank" rel="noopener noreferrer">
            <span>Designed by HFX ai guy</span>
            <img class="site-footer-avatar" src="/anton-avatar.webp" alt="Anton Kats" width="28" height="28" loading="lazy" decoding="async" />
          </a>
        </footer>
      </div>
      <div class="region" data-region="dock"></div>
      <div class="region" data-region="modal"></div>
      <div class="region" data-region="image"></div>
      <div class="region" data-region="request-toast"></div>
      <div class="region" data-region="toast"></div>
    `;
  }

  private renderTopbar(): string {
    const statusLabel =
      this.meshStatus === 'online' ? 'live' : this.meshStatus === 'connecting' ? 'connecting' : 'off';
    const statusClass = this.meshStatus === 'online' ? 'is-live' : '';
    const ownShortWords = formatWords(shortWords(idToWords(this.identity.humanId)));
    const ownShortEmoji = formatEmoji(shortEmoji(idToEmoji(this.identity.humanId)));
    const pendingCount = this.pendingRequests().length;
    return `
      <div class="top-actions">
        ${
          pendingCount
            ? `<button class="pending-requests" data-action="open-requests" type="button" aria-label="${pendingCount} pending ${pendingCount === 1 ? 'request' : 'requests'}">
                <span class="pending-count" aria-hidden="true">${pendingCount}</span>
                <span class="pending-label" aria-hidden="true">pending</span>
              </button>`
            : ''
        }
        <button class="live ${statusClass}" data-action="connection" type="button" title="Connection details" aria-haspopup="dialog" aria-label="Connection details. Current status: ${statusLabel}.">
          <span class="dot" aria-hidden="true"></span>${statusLabel}
        </button>
        <button class="identity-chip" data-action="identity" type="button">
          <span class="identity-emoji">${escapeHtml(ownShortEmoji)}</span>
          <span class="identity-words">${escapeHtml(ownShortWords)}</span>
        </button>
      </div>
    `;
  }

  private renderAddressCheck(): string {
    const state = this.addressCheck;
    const checking = state.status === 'checking';
    const display = (family: 'v4' | 'v6'): string => {
      if (state.status === 'idle') return 'not checked';
      if (state.status === 'checking') return 'checking…';
      return state[family] ?? 'not available';
    };
    return `
      <section class="address-check" aria-labelledby="address-check-title">
        <div class="address-check-head">
          <div>
            <p class="eyebrow">public addresses</p>
            <h3 id="address-check-title">How the internet sees this network</h3>
          </div>
          <button class="small" data-action="check-addresses" type="button" ${checking ? 'disabled' : ''}>
            ${checking ? 'checking…' : state.status === 'done' ? 'check again' : 'check addresses'}
          </button>
        </div>
        <div class="address-list" role="status" aria-live="polite">
          <div class="address-row"><span>IPv4</span><strong class="mono">${escapeHtml(display('v4'))}</strong></div>
          <div class="address-row"><span>IPv6</span><strong class="mono">${escapeHtml(display('v6'))}</strong></div>
        </div>
        <p class="modal-copy">
          The check contacts icanhazip.com's family-specific echo services only when you press it. RDZ does not store these addresses or send them to anyone.
        </p>
        <p class="modal-copy">
          An address belongs to your network. If a family is unavailable, RDZ cannot create one for you.
        </p>
      </section>
    `;
  }

  private renderSignalToggle(id: string): string {
    const enabled = this.identity.verifiedOnlySignalling;
    return `
      <button
        class="signal-toggle${enabled ? ' is-on' : ''}"
        data-action="toggle-signal-policy"
        data-id="${escapeAttr(id)}"
        type="button"
        role="switch"
        aria-checked="${enabled}"
        aria-label="Rely only on verified beings for signalling"
        title="${enabled ? 'Direct mesh signalling is limited to verified beings' : 'Allow direct mesh signalling with any being'}"
      >
        <span class="signal-toggle-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">
            <path d="M12 3 19 6v5c0 4.4-2.9 7.7-7 10-4.1-2.3-7-5.6-7-10V6z"></path>
            <path d="m9 12 2 2 4-4"></path>
          </svg>
        </span>
        <span class="signal-toggle-label">verified only</span>
        <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
      </button>
    `;
  }

  private renderTrafficSignalling(): string {
    return `
      ${this.renderSignalToggle('traffic')}
      <p class="signal-policy-note">
        We encourage you to keep your public relay on to help the network stay connected and strong
        (<button class="inline-link" data-action="toggle-signal-explainer" type="button" aria-expanded="${this.signalExplainerOpen}" aria-controls="signal-policy-explainer">read why?</button>),
        but we understand if you turn it off.
      </p>
      <div class="signal-explainer" id="signal-policy-explainer" role="note"${this.signalExplainerOpen ? '' : ' hidden'}>
        Every peer you connect with helps other beings find a route to one another and keeps the network resilient. No personal data passes through your browser: photographs and voice travel only between the beings sending and receiving them. Peers relay connection requests and public presence signals, not private content. Verified-only mode also limits your direct signalling circle to beings you trust. It can reduce the number of available routes, so turning it off is a reasonable choice when broader reachability matters more.
      </div>
    `;
  }

  private renderLandingShell(): string {
    // The shell survives live updates, so the orbit only needs a phase offset
    // when the landing is rebuilt after leaving a channel.
    const orbitDelay = `${(((this.orbitStartedAt - this.now) % ORBIT_DURATION_MS) / 1000).toFixed(3)}s`;
    return `
      <main class="landing">
        <section class="hero">
          <div class="orbit" aria-hidden="true" style="--orbit-delay: ${orbitDelay}"></div>
          <div class="traffic-widget">
            <button class="traffic-stream" data-action="open-traffic" type="button" aria-label="Open network traffic">
              <span class="traffic-stream-label" data-region="traffic-stream-label"></span>
              <span class="traffic-stream-rows" data-region="traffic-stream-rows"></span>
            </button>
            <div class="traffic-signalling" data-region="traffic-signalling"></div>
          </div>
          <div class="hero-content">
            <h1>The Internet is Here</h1>
            <button class="primary" data-action="new-rendezvous" type="button">Set a rendezvous</button>
          </div>
        </section>
        <div class="region" data-region="mask-intro"></div>
        <div class="filter-row" data-region="filter"></div>
        <div class="landing-tabs" data-region="landing-tabs" role="group" aria-label="Landing view"></div>
        <div class="columns" data-tab="${this.landingTab}">
          <section class="panel panel-beings" data-region="beings-panel"></section>
          <section class="panel panel-channels" data-region="channels-panel"></section>
        </div>
      </main>
    `;
  }

  private renderChannelShell(): string {
    return `
      <main class="channel">
        <nav class="channel-nav" aria-label="Rendezvous navigation" data-region="channel-nav"></nav>
        <div class="channel-head" data-region="channel-head"></div>
        <div class="region" data-region="audio-requests"></div>
        <div class="region" data-region="image-offers"></div>
        <div class="region" data-region="own-announcements"></div>
        <section class="time-groups" data-region="time-groups"></section>
        <div class="region" data-region="channel-note"></div>
      </main>
    `;
  }

  private renderMaskIntro(): string {
    if (!this.maskIntroOpen) return '';
    const words = formatWords(idToWords(this.identity.humanId));
    const emoji = formatEmoji(idToEmoji(this.identity.humanId));
    return `
      <section class="mask-intro" aria-labelledby="mask-intro-title">
        <div class="mask-intro-head">
          <p class="eyebrow">first visit</p>
          <button class="inline-link mask-intro-dismiss" data-action="dismiss-mask-intro" type="button">got it</button>
        </div>
        <div class="mask-intro-identity">
          <h2 class="mask-intro-title" id="mask-intro-title">
            <span>Your mask</span>
            <svg class="mask-intro-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M2 9c1.6-2.8 4.4-4.2 7-3.9 1.6.2 2.5 1.2 3 2.3.5-1.1 1.4-2.1 3-2.3 2.6-.3 5.4 1.1 7 3.9-.6 2.2-2.4 4.6-5 5.6-1.8.7-3.8.6-5-.4-1.2 1-3.2 1.1-5 .4-2.6-1-4.4-3.4-5-5.6Z"></path>
              <path d="M7 10.5c1.2-1 2.6-.8 3.5.3M13.5 10.8c.9-1.1 2.3-1.3 3.5-.3"></path>
            </svg>
            <span>is:</span>
          </h2>
          <p class="mask-intro-emoji">${escapeHtml(emoji)}</p>
          <p class="mask-intro-words mono">${escapeHtml(words)}</p>
        </div>
        <div class="mask-intro-tutorial">
          <p class="eyebrow">mini-tutorial</p>
          <ol>
            <li><strong>This is your identity.</strong> It lives in this browser. There is no account and no recovery; the mask chip at the top shows these words again.</li>
            <li><strong>Verify out loud.</strong> Compare a being's eight words through another app or in person, then mark them verified here.</li>
            <li><strong>Set a rendezvous.</strong> Offer a photo or live voice; the other being must accept before anything is shared.</li>
          </ol>
        </div>
      </section>
    `;
  }

  private renderFilterRow(): string {
    return `
      <div class="filter-field">
        <svg class="filter-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="10.5" cy="10.5" r="6.25"></circle>
          <path d="m15.2 15.2 4.3 4.3"></path>
        </svg>
        <input id="filter" class="filter" type="search" placeholder="filter beings or channels by words or emoji" value="${escapeAttr(this.query)}" />
      </div>
    `;
  }

  private renderLandingTabs(): string {
    const tabs = [
      { id: 'beings', label: 'Beings' },
      { id: 'rendezvous', label: 'Rendezvous' },
    ] as const;
    return tabs
      .map(({ id, label }) => {
        const active = this.landingTab === id;
        return `<button class="landing-tab${active ? ' is-active' : ''}" data-action="landing-tab" data-id="${id}" type="button" aria-pressed="${active}">${label}</button>`;
      })
      .join('');
  }

  private renderTrafficStreamLabel(): string {
    const counts = this.traffic.counts();
    return `
      <span class="traffic-stream-label">
        <span class="traffic-stream-title">network traffic</span>
        <span class="traffic-stream-alltime"><span>all time</span> <strong>${formatRelayCount(this.relayCounter.size)}</strong></span>
      </span>
      <span class="traffic-stream-session">
        <span class="traffic-stream-counts">
          <span class="traffic-count is-coming">↓ ${counts.coming}</span>
          <span class="traffic-count is-going">↑ ${counts.going}</span>
          <span class="traffic-count is-relaying">⇄ ${counts.relaying}</span>
        </span>
        <span class="traffic-stream-open">open ↗</span>
      </span>
    `;
  }

  private renderTrafficStreamRows(): string {
    const events = this.traffic.all().slice(0, 9);
    if (events.length === 0) {
      return '<span class="traffic-stream-empty">waiting for mesh traffic</span>';
    }
    return events
      .map((event) => {
        const meta = trafficDirectionMeta(event.direction);
        return `
          <span class="traffic-stream-row">
            <span class="traffic-stream-time">${escapeHtml(formatTrafficTime(event.at))}</span>
            <span class="traffic-stream-dir is-${event.direction}">${meta.glyph} ${meta.label}</span>
            <span class="traffic-stream-type">${event.type}</span>
            <span class="traffic-stream-who">${escapeHtml(trafficTickerDetail(event))}</span>
          </span>
        `;
      })
      .join('');
  }

  private renderTrafficShell(): string {
    return `
      <main class="traffic-page">
        <nav class="traffic-nav" aria-label="Traffic navigation">
          <button class="back" data-action="close-traffic" type="button">← back</button>
        </nav>
        <header class="traffic-page-head">
          <div class="traffic-page-copy">
            <p class="eyebrow">local observability</p>
            <h1>Network traffic</h1>
            <p>Signed envelopes crossing this browser's WebRTC mesh.</p>
          </div>
          <button class="small ghost" data-action="clear-traffic" type="button">clear</button>
        </header>
        <div class="traffic-relay" data-region="traffic-relay"></div>
        <div class="traffic-summary" data-region="traffic-summary"></div>
        <div class="traffic-filters" data-region="traffic-filters" role="group" aria-label="Filter traffic"></div>
        <div class="traffic-list" data-region="traffic-list"></div>
      </main>
    `;
  }

  private renderTrafficSummary(): string {
    const counts = this.traffic.counts();
    return TRAFFIC_DIRECTIONS.map(
      (meta) => `
        <div class="traffic-stat is-${meta.id}">
          <span class="traffic-stat-label">${meta.glyph} ${meta.label}</span>
          <strong>${counts[meta.id]}</strong>
        </div>
      `,
    ).join('');
  }

  private renderRelayBreakdown(): string {
    const local = this.relayCounter.snapshot(this.now);
    const today =
      local.days.find((entry) => entry.day === relayDayKey(this.now))?.count ?? 0;
    return `
      <section class="relay-breakdown" aria-label="Relay counters">
        <article class="relay-card">
          <div class="relay-card-head">
            <div class="relay-title">
              <p class="eyebrow">relayed here</p>
              <h2>this peer</h2>
            </div>
            <div class="relay-total">
              <strong>${formatRelayCount(local.total)}</strong>
              <span>all time</span>
            </div>
          </div>
          <div class="relay-today">
            <span>today</span>
            <strong>${formatRelayCount(today)}</strong>
          </div>
          ${this.renderRelayDays(local.days)}
          <p class="relay-note">Distinct signed messages this browser forwarded to another peer. A replay or a second recipient does not count again.</p>
        </article>
        ${this.renderSeedRelayCard()}
      </section>
    `;
  }

  private renderSeedRelayCard(): string {
    const explanation =
      'A seed peer is an always-on, headless relay that helps browsers find each other. It is not a being, never handles photographs or voice, and forgets its counts when it restarts.';
    const stats = this.seedStats;
    if (!stats) {
      return `
        <article class="relay-card is-seed is-unavailable">
          <div class="relay-card-head">
            <div class="relay-title">
              <p class="eyebrow">seed stats</p>
              <h2>seed peer</h2>
            </div>
            <span class="relay-unavailable">not connected</span>
          </div>
          <p class="relay-note">${escapeHtml(explanation)}</p>
        </article>
      `;
    }
    return `
      <article class="relay-card is-seed">
        <div class="relay-card-head">
          <div class="relay-title">
            <p class="eyebrow">seed stats</p>
            <h2>seed peer</h2>
          </div>
          <div class="relay-total">
            <strong>${formatRelayCount(stats.total)}</strong>
            <span>all time</span>
          </div>
        </div>
        <p class="relay-meta">observed ${escapeHtml(formatTrafficDate(stats.observedAt))} · counting since ${escapeHtml(formatTrafficDate(stats.startedAt))}</p>
        <div class="relay-today">
          <span>today</span>
          <strong>${formatRelayCount(stats.today)}</strong>
        </div>
        ${this.renderRelayDays(stats.days)}
        <p class="relay-note">${escapeHtml(explanation)}</p>
      </article>
    `;
  }

  private renderRelayDays(days: readonly RelayDayCount[]): string {
    if (days.length === 0) {
      return '<p class="relay-days-empty">No relays yet.</p>';
    }
    const largest = Math.max(...days.map((entry) => entry.count), 1);
    return `
      <ol class="relay-days" aria-label="Relayed messages by day">
        ${days
          .map(({ day, count }) => {
            const share = Math.max(4, Math.round((count / largest) * 100));
            return `
              <li class="relay-day">
                <span class="relay-day-name">${escapeHtml(formatRelayDay(day, this.now))}</span>
                <span class="relay-day-bar" aria-hidden="true"><span style="--relay-share: ${share}%"></span></span>
                <span class="relay-day-count">${formatRelayCount(count)}</span>
              </li>
            `;
          })
          .join('')}
      </ol>
    `;
  }

  private renderTrafficFilters(): string {
    const counts = this.traffic.counts();
    const filters: Array<{ id: TrafficFilter; label: string; count: number }> = [
      { id: 'all', label: 'all', count: this.traffic.size },
      ...TRAFFIC_DIRECTIONS.map((meta) => ({
        id: meta.id,
        label: meta.label,
        count: counts[meta.id],
      })),
    ];
    return filters
      .map(({ id, label, count }) => {
        const active = this.trafficFilter === id;
        return `<button class="traffic-filter${active ? ' is-active' : ''}" data-action="traffic-filter" data-id="${id}" type="button" aria-pressed="${active}">${label} <span>${count}</span></button>`;
      })
      .join('');
  }

  private renderTrafficList(): string {
    const events = this.traffic.filtered(this.trafficFilter);
    if (events.length === 0) {
      const direction =
        this.trafficFilter === 'all'
          ? 'all'
          : trafficDirectionMeta(this.trafficFilter).label;
      const message = this.traffic.size
        ? `No ${direction} traffic in this session.`
        : 'No traffic yet. Messages appear here as the mesh connects.';
      return `<p class="empty traffic-empty">${escapeHtml(message)}</p>`;
    }
    return events.map((event) => this.renderTrafficEvent(event)).join('');
  }

  private renderTrafficEvent(event: TrafficEvent): string {
    const meta = trafficDirectionMeta(event.direction);
    const expanded = this.expandedTraffic.has(event.seq);
    const emoji = trafficIdShortEmoji(event.author, 6);
    const words = trafficIdShortWords(event.author, 4);
    return `
      <button class="traffic-entry is-${event.direction}" data-action="toggle-traffic" data-id="${event.seq}" type="button" aria-expanded="${expanded}">
        <span class="traffic-entry-head">
          <span class="traffic-dir is-${event.direction}">${meta.glyph} ${meta.label}</span>
          <span class="traffic-type">${event.type}</span>
          <span class="traffic-entry-time">${escapeHtml(formatTrafficTime(event.at))}</span>
        </span>
        <span class="traffic-entry-body">
          <span class="traffic-entry-author"><span class="traffic-entry-emoji">${escapeHtml(emoji)}</span><span class="traffic-entry-words">${escapeHtml(words)}</span></span>
          <span class="traffic-entry-summary">${escapeHtml(trafficEventSummary(event))}</span>
        </span>
        ${
          expanded
            ? this.renderTrafficDetail(event)
            : '<span class="traffic-entry-hint">details</span>'
        }
      </button>
    `;
  }

  private renderTrafficDetail(event: TrafficEvent): string {
    const rows: Array<[string, string]> = [
      ['direction', trafficDirectionMeta(event.direction).label],
      ['message', event.signal ? `${event.type} · ${event.signal}` : event.type],
      ['author', trafficIdFull(event.author)],
      ['created', `${formatTrafficDate(event.createdAt)} · ${event.createdAt}`],
      ['observed', `${formatTrafficDate(event.at)} · ${event.at}`],
      ['size', formatBytes(event.bytes)],
    ];
    if (event.direction === 'coming') {
      rows.push(['received from', trafficPeerFull(event.peer)]);
    } else if (event.direction === 'going') {
      rows.push(['sent', trafficGoingRoute(event)]);
    } else {
      rows.push([
        event.replayed ? 'replayed to' : 'forwarded from',
        trafficPeerFull(event.peer),
      ]);
      if (!event.replayed) rows.push(['forwarded to', trafficDestinationCount(event.destinations)]);
    }
    if (event.channelId) rows.push(['rendezvous', trafficIdFull(event.channelId)]);
    if (event.scheduledAt !== null) {
      rows.push([
        'scheduled',
        `${formatTime(event.scheduledAt)}${formatDay(event.scheduledAt, this.now) ? ` · ${formatDay(event.scheduledAt, this.now)}` : ''} · ${event.scheduledAt}`,
      ]);
    }
    if (event.target) rows.push(['target', trafficIdFull(event.target)]);
    rows.push(['event', `#${event.seq}`]);
    return `
      <span class="traffic-detail">
        ${rows
          .map(
            ([label, value]) => `
              <span class="traffic-detail-row">
                <span class="traffic-detail-label">${escapeHtml(label)}</span>
                <span class="traffic-detail-value">${escapeHtml(value)}</span>
              </span>
            `,
          )
          .join('')}
      </span>
    `;
  }

  private renderChannelsPanel(): string {
    const allChannels = buildChannels([...this.announcements.values()], this.pins, this.now);
    const channels = filterChannels(allChannels, this.query);
    const channelIds = allChannels.map((channel) => channel.id);
    return `
      <div class="panel-head">
        <div class="panel-title">
          <h2>Rendezvous</h2>
          <p class="panel-sub">places and times for meeting</p>
        </div>
        <span>${channels.length}</span>
      </div>
      <div class="list">
        ${
          channels.length
            ? channels.map((channel) => this.renderChannelCard(channel, channelIds)).join('')
            : '<button class="empty empty-action" data-action="new-rendezvous" type="button">No live rendezvous. <span class="empty-link">Set one</span>.</button>'
        }
      </div>
    `;
  }

  private renderBeingsPanel(): string {
    const beings = sortBeings(
      [...this.beings.values()].filter(
        (being) =>
          being.id === this.identity.humanId || isOnline(being, this.now) || being.verified,
      ),
      this.now,
    );
    const visibleBeings = filterBeings(beings, this.query, this.nicknameMap());
    const beingIds = visibleBeings.map((being) => being.id);
    return `
      <div class="panel-head">
        <div class="panel-title">
          <h2>Beings</h2>
          <p class="panel-sub">humans or other entities on the internet</p>
        </div>
        <span>${visibleBeings.length}</span>
      </div>
      <div class="list beings">
        ${
          visibleBeings.length
            ? visibleBeings.map((being) => this.renderBeingRow(being, false, beingIds)).join('')
            : '<p class="empty">Nobody else is visible yet.</p>'
        }
      </div>
    `;
  }

  private renderChannelCard(channel: ChannelView, ids: readonly string[]): string {
    const words = formatWords(uniqueWordDisplay(ids, channel.id));
    const emoji = formatEmoji(uniqueEmojiDisplay(ids, channel.id, 3));
    const times = nextAnnouncementTimes(channel.announcements).map((at) => {
      const day = formatDay(at, this.now);
      return day ? `${formatTime(at)} (${day})` : formatTime(at);
    });
    const next = times.length ? times.join(' · ') : 'pinned';
    const going = goingCount(channel.announcements);
    return `
      <button class="channel-card" data-action="open-channel" data-id="${escapeAttr(channel.id)}" type="button">
        <span class="channel-emoji">${escapeHtml(emoji)}</span>
        <span class="channel-copy">
          <strong>${escapeHtml(channel.pinnedLabel ?? words)}</strong>
          <span>${escapeHtml(words)}</span>
        </span>
        <span class="channel-meta">${escapeHtml(next)}<small>${going} going</small></span>
      </button>
    `;
  }

  private renderBeingConnection(
    beingId: string,
    isSeed: boolean,
    isSelf: boolean,
    online: boolean,
  ): string {
    if (isSelf) return '';
    const direct = isSeed
      ? this.mesh?.seedConnected === true
      : this.mesh?.isDirectPeer(beingId) === true;
    if (!direct && !online) return '';
    if (direct) {
      const route = this.mesh?.routeFor(isSeed ? 'seed' : beingId) ?? null;
      const family =
        route?.family === 'ipv4'
          ? 'IPv4'
          : route?.family === 'ipv6'
            ? 'IPv6'
            : route?.hiddenByMdns
              ? 'address family hidden by mDNS'
              : 'address family unavailable';
      const label = route ? `direct · ${this.routeFamilyLabel(route)}` : 'direct';
      const detail = route ? `connected directly · ${family}` : 'connected directly';
      return ` · <span class="being-route is-direct" title="${escapeAttr(detail)}">${label}</span>`;
    }
    const trace = this.mesh?.pathTraceFor(beingId);
    const shortest = trace?.paths[0];
    if (shortest && shortest.length > 0) {
      const visible = shortest.slice(0, 3).map((id) => this.pathPeerLabel(id));
      const more = shortest.length - visible.length;
      const detail = `relayed ${this.pathFullLabel(shortest, beingId)}${
        trace.paths.length > 1 ? ` · ${trace.paths.length} paths observed` : ''
      }`;
      const label = `relay · via ${visible.join(' · ')}${more > 0 ? ` +${more}` : ''}`;
      return ` · <span class="being-route is-relay is-path" title="${escapeAttr(detail)}">${escapeHtml(label)}</span>`;
    }
    return ' · <span class="being-route is-relay" title="connected through relay">relay</span>';
  }

  private pathPeerLabel(beingId: string): string {
    if (beingId === this.seedBeingId) return 'seed';
    const nickname = this.nicknameFor(beingId);
    if (nickname) return nickname;
    return formatWords(shortWords(idToWords(beingId), 1));
  }

  private pathPeerFullLabel(beingId: string): string {
    if (beingId === this.seedBeingId) {
      return this.seedOrigin ? `seed: ${this.seedOrigin}` : 'seed';
    }
    const words = formatWords(idToWords(beingId));
    const nickname = this.nicknameFor(beingId);
    return nickname ? `${nickname} (${words})` : words;
  }

  private pathFullLabel(path: readonly string[], targetId: string): string {
    return [
      this.pathPeerFullLabel(targetId),
      ...path.map((id) => this.pathPeerFullLabel(id)),
      'you',
    ].join(' → ');
  }

  private renderBeingRelayPaths(being: Being): string {
    if (
      being.id === this.identity.humanId ||
      being.id === this.seedBeingId ||
      this.mesh?.isDirectPeer(being.id) === true ||
      !isOnline(being, this.now)
    ) {
      return '';
    }
    const trace = this.mesh?.pathTraceFor(being.id);
    if (!trace || trace.paths.length === 0) {
      return `
        <section class="being-relay-paths" aria-label="Relay path">
          <p class="eyebrow">relay path</p>
          <p class="modal-copy">No relay path has been observed yet. Relayed presence and game messages carry signed hop receipts.</p>
        </section>
      `;
    }
    return `
      <section class="being-relay-paths" aria-label="Relay paths">
        <p class="eyebrow">relay path${trace.paths.length === 1 ? '' : 's'}</p>
        <ol>
          ${trace.paths
            .map((path) => `<li>${escapeHtml(this.pathFullLabel(path, being.id))}</li>`)
            .join('')}
        </ol>
        <p class="modal-copy">Shortest first. These are best-effort observations from messages received from this being, not routing guarantees.</p>
      </section>
    `;
  }

  private routeFamilyLabel(route: PeerRoute): string {
    if (route.family === 'ipv4') return 'v4';
    if (route.family === 'ipv6') return 'v6';
    return 'hidden';
  }

  private renderBeingRow(being: Being, channel: boolean, ids?: readonly string[]): string {
    const words = formatWords(ids ? uniqueWordDisplay(ids, being.id) : shortWords(being.words));
    const emoji = formatEmoji(ids ? uniqueEmojiDisplay(ids, being.id) : shortEmoji(being.emoji));
    const isSelf = being.id === this.identity.humanId;
    const online = isSelf || isOnline(being, this.now);
    const nickname = this.nicknameFor(being.id);
    const isSeed = being.id === this.seedBeingId;
    const untrustable = Boolean(being.untrustable);
    const displayName =
      isSeed && this.seedOrigin ? `seed: ${this.seedOrigin}` : nickname ?? words;
    return `
      <div class="being-row ${being.verified ? 'is-verified' : ''} ${untrustable ? 'is-untrustable' : ''} ${isSelf ? 'is-self' : ''}">
        <button class="being-main" data-action="${isSelf ? 'identity' : 'open-being'}" data-id="${escapeAttr(being.id)}" type="button">
          <span class="being-emoji">${escapeHtml(emoji)}</span>
          <span class="being-copy">
            <strong class="${nickname ? 'being-nickname' : ''}">${escapeHtml(displayName)}</strong>
            ${nickname || isSeed ? `<span class="being-words">${escapeHtml(words)}</span>` : ''}
            <span>${isSelf ? 'me · active mask' : untrustable ? 'untrustable by design' : verifiedLabel(being.verified)}${this.renderBeingConnection(being.id, isSeed, isSelf, online)}</span>
          </span>
          <span class="presence ${online ? 'online' : ''}">${online ? 'here now' : 'away'}</span>
        </button>
        ${
          channel
            ? isSelf
              ? '<span class="row-actions"><span class="mask-active">me</span></span>'
              : untrustable
                ? ''
                : `<span class="row-actions">
                ${
                  online && being.verified
                    ? `<button class="small ghost" data-action="send-photo" data-id="${escapeAttr(being.id)}" type="button">send photo</button>
                       <button class="small ghost" data-action="open-voice" data-id="${escapeAttr(being.id)}" type="button">open voice</button>`
                    : `<button class="small ghost" data-action="open-being" data-id="${escapeAttr(being.id)}" type="button">${being.verified ? 'offline' : 'verify'}</button>`
                }
              </span>`
            : ''
        }
      </div>
    `;
  }

  private renderChannel(channelId: string): Record<string, string> {
    const channel = buildChannels([...this.announcements.values()], this.pins, this.now).find(
      (entry) => entry.id === channelId,
    );
    const entries = sortAnnouncements(
      dedupeAnnouncements(
        activeAnnouncements(
          [...this.announcements.values()].filter(
            (entry) => entry.channelId === channelId && entry.author !== this.identity.humanId,
          ),
          this.now,
        ),
      ),
      this.beings,
    );
    const ownEntries = sortAnnouncements(
      dedupeAnnouncements(
        activeAnnouncements(
          [...this.announcements.values()].filter(
            (entry) =>
              entry.channelId === channelId && entry.author === this.identity.humanId,
          ),
          this.now,
        ),
      ),
      this.beings,
    );
    const groups = groupAnnouncementsByMinute(entries);
    const authorIds = [...new Set(entries.map((entry) => entry.author))];
    const channelWords = idToSafeWords(channelId);
    const channelEmoji = idToSafeEmoji(channelId);
    const words = formatWords(shortWords(channelWords));
    const emoji = formatEmoji(shortEmoji(channelEmoji));
    const channelPins = this.pins.find((pin) => pin.channelId === channelId);
    const incoming = [...this.incomingImages.values()]
      .filter((offer) => !offer.direct && offer.channelId === channelId)
      .sort((left, right) => Number(right.verified) - Number(left.verified) || left.receivedAt - right.receivedAt);
    const audioRequests = [...this.incomingAudio.values()]
      .filter((request) => !request.direct && request.channelId === channelId)
      .sort((left, right) => Number(right.verified) - Number(left.verified) || left.receivedAt - right.receivedAt);
    const timeInfoOpen = this.channelInfo === 'time';
    const pinInfoOpen = this.channelInfo === 'pin';
    const channelNav = '<button class="back" data-action="back" type="button">← back to landing</button>';
    const channelHead = `
      <div class="channel-title">
        <span class="channel-emoji">${escapeHtml(emoji)}</span>
        <div>
          <p class="eyebrow">rendezvous channel</p>
          <h1>${escapeHtml(channelPins?.label ?? words)}</h1>
          <p class="mono">${escapeHtml(words)}</p>
        </div>
      </div>
      <div class="channel-actions">
        ${
          ownEntries.length
            ? ''
            : '<button class="inline-link channel-join" data-action="join-now" type="button">join now</button>'
        }
        <span class="channel-action-group">
          <button class="inline-link channel-add-time" data-action="set-time" type="button">set rendezvous</button>
          <button
            class="channel-info-trigger"
            data-action="toggle-channel-info"
            data-id="time"
            type="button"
            aria-label="About set rendezvous"
            aria-expanded="${timeInfoOpen}"
            aria-controls="channel-info-time"
          ><span aria-hidden="true">i</span></button>
        </span>
        <span class="channel-action-group">
          ${
            channelPins
              ? `<button class="small ghost channel-pin-toggle" data-action="unpin" data-id="${escapeAttr(channelId)}" type="button">unpin</button>`
              : `<button class="small ghost channel-pin-toggle" data-action="pin" type="button">pin to gathering circle</button>`
          }
          <button
            class="channel-info-trigger"
            data-action="toggle-channel-info"
            data-id="pin"
            type="button"
            aria-label="About pin to gathering circle"
            aria-expanded="${pinInfoOpen}"
            aria-controls="channel-info-pin"
          ><span aria-hidden="true">i</span></button>
        </span>
      </div>
      <p class="channel-info${timeInfoOpen ? ' is-open' : ''}" id="channel-info-time" data-info="time" role="note">
        Choose a time to meet in this channel. Your announcement stays on the board until three minutes after that time. You can set more than one.
      </p>
      <p class="channel-info${pinInfoOpen ? ' is-open' : ''}" id="channel-info-pin" data-info="pin" role="note">
        A gathering circle is a channel you keep close. Pinning adds it to your dock and keeps it on the board even without a live time. Its label stays in this browser.
      </p>
    `;
    const groupsHtml = groups.size
      ? [...groups.entries()]
          .map(
            ([minute, rows]) => `
              <div class="time-group">
                <div class="time-separator"><span>${escapeHtml(formatTime(minute))}${formatDay(minute, this.now) ? ` · ${escapeHtml(formatDay(minute, this.now))}` : ''}</span></div>
                ${rows
                  .map((row) => {
                    const being = this.beings.get(row.author);
                    if (!being) return '';
                    return this.renderBeingRow(being, true, authorIds);
                  })
                  .join('')}
              </div>
            `,
          )
          .join('')
      : '<p class="empty">No one else has announced a time here yet.</p>';
    return {
      'channel-nav': channelNav,
      'channel-head': channelHead,
      'audio-requests': audioRequests.length ? this.renderAudioRequests(audioRequests) : '',
      'image-offers': incoming.length ? this.renderImageOffers(incoming) : '',
      'own-announcements': ownEntries.length ? this.renderOwnAnnouncements(ownEntries) : '',
      'time-groups': groupsHtml,
      'channel-note': channel
        ? ''
        : '<p class="empty">This channel is pinned but has no live announcements.</p>',
    };
  }

  private renderOwnAnnouncements(entries: GoingAnnouncement[]): string {
    return `
      <section class="own-announcements" aria-label="Your rendezvous announcements">
        <p class="eyebrow">your rendezvous</p>
        ${entries
          .map(
            (entry) => `
              <p class="own-announcement">
                You set this rendezvous for
                <strong>${escapeHtml(formatTime(entry.scheduledAt))}</strong>${formatDay(entry.scheduledAt, this.now) ? ` · ${escapeHtml(formatDay(entry.scheduledAt, this.now))}` : ''}.
              </p>
            `,
          )
          .join('')}
      </section>
    `;
  }

  private renderImageOffers(offers: IncomingImageOffer[]): string {
    return `
      <section class="offers panel">
        <div class="panel-head"><h2>Image offers</h2><span>${offers.length}</span></div>
        ${offers
          .map((offer) => {
            const nickname = this.nicknameFor(offer.sender);
            const words = formatWords(shortWords(offer.senderWords));
            return `
              <div class="offer ${offer.verified ? 'is-verified' : ''}">
                <div>
                  <span class="offer-emoji">${escapeHtml(formatEmoji(offer.senderEmoji))}</span>
                  <span class="offer-being">
                    <strong>${escapeHtml(nickname ?? words)}</strong>
                    ${nickname ? `<span class="offer-words">${escapeHtml(words)}</span>` : ''}
                    ${offer.verified ? `<span class="offer-verification">${verifiedLabel(true)}</span>` : ''}
                  </span>
                  <span class="offer-size">${formatMb(offer.sizeMb)}</span>
                </div>
                <div class="row-actions">
                  <button class="small" data-action="accept-image" data-transfer="${escapeAttr(offer.transferId)}" type="button">accept</button>
                  <button class="small ghost" data-action="decline-image" data-transfer="${escapeAttr(offer.transferId)}" type="button">decline</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </section>
    `;
  }

  private renderAudioRequests(requests: IncomingAudioRequest[]): string {
    const duration = audioDurationLabel(this.rtc.audioLimitMs);
    return `
      <section class="offers panel">
        <div class="panel-head"><h2>Voice requests</h2><span>${requests.length}</span></div>
        ${requests
          .map((request) => {
            const nickname = this.nicknameFor(request.sender);
            const words = formatWords(shortWords(request.senderWords));
            return `
              <div class="offer ${request.verified ? 'is-verified' : ''}">
                <div>
                  <span class="offer-emoji">${escapeHtml(formatEmoji(request.senderEmoji))}</span>
                  <span class="offer-being">
                    <strong>${escapeHtml(nickname ?? words)}</strong>
                    ${nickname ? `<span class="offer-words">${escapeHtml(words)}</span>` : ''}
                    <span class="offer-verification${request.verified ? '' : ' is-unverified'}">${verifiedLabel(request.verified)}</span>
                  </span>
                  <span class="offer-duration">${duration}</span>
                </div>
                <div class="row-actions">
                  <button class="small" data-action="accept-audio" data-transfer="${escapeAttr(request.transferId)}" type="button">accept</button>
                  <button class="small ghost" data-action="decline-audio" data-transfer="${escapeAttr(request.transferId)}" type="button">decline</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </section>
    `;
  }

  private renderPendingRequestList(): string {
    const requests = this.pendingRequests();
    if (requests.length === 0) {
      return '<p class="empty">No pending requests.</p>';
    }
    const duration = audioDurationLabel(this.rtc.audioLimitMs);
    return `
      <div class="requests-list">
        ${requests
          .map((request) => {
            const being = this.beings.get(request.sender);
            const nickname = this.nicknameFor(request.sender);
            const words = formatWords(shortWords(being?.words ?? idToSafeWords(request.sender)));
            const emoji = formatEmoji(shortEmoji(being?.emoji ?? idToSafeEmoji(request.sender)));
            const kind =
              request.kind === 'photo'
                ? `photo · ${formatMb(request.sizeMb ?? 0)}`
                : `voice · ${duration}`;
            return `
              <div class="request-row">
                <div class="request-identity">
                  <span class="offer-emoji">${escapeHtml(emoji)}</span>
                  <span class="offer-being">
                    <strong>${escapeHtml(nickname ?? words)}</strong>
                    ${nickname ? `<span class="offer-words">${escapeHtml(words)}</span>` : ''}
                  </span>
                </div>
                <div class="request-meta">
                  <span>${escapeHtml(kind)}</span>
                  <span class="request-origin">${escapeHtml(this.requestOrigin(request.direct, request.channelId))}</span>
                  <span>${escapeHtml(formatTime(request.receivedAt))}</span>
                </div>
                <div class="row-actions">
                  <button class="small" data-action="${request.kind === 'photo' ? 'accept-image' : 'accept-audio'}" data-transfer="${escapeAttr(request.transferId)}" type="button">accept</button>
                  <button class="small ghost" data-action="${request.kind === 'photo' ? 'decline-image' : 'decline-audio'}" data-transfer="${escapeAttr(request.transferId)}" type="button">decline</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  private renderProgress(progress: ImageTransferProgress[]): string {
    return `
      <section class="progress-panel panel">
        ${progress
          .map(
            (entry) => `
              <div class="transfer">
                <div class="transfer-head">
                  <div class="transfer-copy">
                    <strong>${entry.direction === 'outgoing' ? 'sending' : 'receiving'} ${escapeHtml(entry.name)}</strong>
                    <span>${entry.phase}${entry.error ? ` · ${escapeHtml(entry.error)}` : ''}</span>
                  </div>
                  <button class="small ghost" data-action="cancel-image" data-transfer="${escapeAttr(entry.transferId)}" type="button">cancel</button>
                </div>
                <div class="bar"><span style="width:${entry.size ? Math.min(100, (entry.transferred / entry.size) * 100) : 10}%"></span></div>
              </div>
            `,
          )
          .join('')}
      </section>
    `;
  }

  private renderAudioPanel(): string {
    const session = this.audioSession;
    if (!session) return '';
    const limit = this.rtc.audioLimitMs;
    const remaining = audioRemaining(session.startedAt, this.now, limit);
    const words = formatWords(shortWords(idToWords(session.peer)));
    const emoji = formatEmoji(shortEmoji(idToEmoji(session.peer)));
    const nickname = this.nicknameFor(session.peer);
    const progress =
      remaining === null || limit === null
        ? ''
        : `<div class="pink-bar"><span style="width:${(remaining / limit) * 100}%"></span></div>`;
    return `
      <section class="audio-panel panel">
        <div class="panel-head"><h2>voice · ${audioDurationLabel(limit)}</h2><span>${session.phase}</span></div>
        <div class="audio-being">
          <span class="being-emoji">${escapeHtml(emoji)}</span>
          <strong>${escapeHtml(nickname ?? words)}</strong>
          ${nickname ? `<span class="audio-being-words">${escapeHtml(words)}</span>` : ''}
        </div>
        ${progress}
        <div class="row-actions">
          <button class="small ghost" data-action="mute-audio" type="button">${session.muted ? 'unmute' : 'mute'}</button>
          <button class="small" data-action="end-audio" type="button">end</button>
        </div>
      </section>
    `;
  }

  private renderGlobalMedia(): string {
    const progress = [...this.imageProgress.values()].filter(
      (entry) => entry.phase === 'waiting' || entry.phase === 'connecting' || entry.phase === 'transferring',
    );
    return `${this.renderAudioPanel()}${progress.length ? this.renderProgress(progress) : ''}`;
  }

  private renderRequestToast(): string {
    const toast = this.requestToast;
    const count = this.pendingRequests().length;
    if (!toast || count === 0) return '';
    const being = this.beings.get(toast.sender);
    const nickname = this.nicknameFor(toast.sender);
    const words = formatWords(shortWords(being?.words ?? idToSafeWords(toast.sender)));
    const emoji = formatEmoji(shortEmoji(being?.emoji ?? idToSafeEmoji(toast.sender)));
    const kind = toast.kind === 'photo' ? 'photo request' : 'voice request';
    const origin = this.requestOrigin(toast.direct, toast.channelId);
    return `
      <div class="request-toast" role="status">
        <div class="request-toast-copy">
          <p class="eyebrow">${escapeHtml(kind)} · ${escapeHtml(origin)}</p>
          <p class="request-toast-being">
            ${nickname ? `<strong>${escapeHtml(nickname)}</strong><span>${escapeHtml(emoji)} ${escapeHtml(words)}</span>` : `<strong>${escapeHtml(emoji)} ${escapeHtml(words)}</strong>`}
          </p>
        </div>
        <span class="request-toast-count">${count} pending</span>
      </div>
    `;
  }

  private renderDock(): string {
    if (this.pins.length === 0) return '';
    return `
      <nav class="dock" aria-label="pinned circles">
        ${this.pins
          .map(
            (pin) => `
              <button class="dock-item" data-action="open-channel" data-id="${escapeAttr(pin.channelId)}" title="${escapeAttr(pin.label)}" type="button">
                ${escapeHtml(formatEmoji(shortEmoji(idToSafeEmoji(pin.channelId), 2)))}
              </button>
            `,
          )
          .join('')}
      </nav>
    `;
  }

  private renderModal(): string {
    if (!this.modal) return '';
    if (this.modal.type === 'set-time') {
      const channelId = this.modal.channelId ?? '';
      const now = new Date(this.now + 5 * 60_000);
      const value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      return this.modalShell(
        channelId ? 'Set a time here' : 'Set a rendezvous',
        `
          <p class="modal-copy">${channelId ? 'This sends a signed GOING for this channel.' : 'A new channel ID is generated and announced.'}</p>
          <form data-form="set-time" data-channel="${escapeAttr(channelId)}">
            <label class="field">time<input id="time-input" name="time" type="time" value="${value}" required /></label>
            <div class="modal-actions"><button class="primary" type="submit">${channelId ? 'announce time' : 'create & go'}</button><button class="small ghost" data-action="close-modal" type="button">cancel</button></div>
          </form>
        `,
      );
    }
    if (this.modal.type === 'pin') {
      return this.modalShell(
        'Pin this channel',
        `
          <form data-form="pin" data-channel="${escapeAttr(this.modal.channelId)}">
            <label class="field">local label<input name="label" type="text" maxlength="48" placeholder="circle" autofocus /></label>
            <p class="modal-copy">The label stays on this browser.</p>
            <div class="modal-actions"><button class="primary" type="submit">pin</button><button class="small ghost" data-action="close-modal" type="button">cancel</button></div>
          </form>
        `,
      );
    }
    if (this.modal.type === 'ban') {
      const being = this.beings.get(this.modal.humanId);
      if (!being) return '';
      return this.modalShell(
        'Ban this being?',
        `
          <p class="modal-copy">This stays on this browser. ${escapeHtml(this.nicknameFor(being.id) ?? '')}</p>
          <div class="identity-words full">${escapeHtml(formatEmoji(being.emoji))}</div>
          <div class="identity-words full mono">${escapeHtml(formatWords(being.words))}</div>
          <ul class="modal-copy">
            <li>The being is not notified.</li>
            <li>The ban is one-way and does not hide you from them.</li>
            <li>Their traffic is dropped and never relayed by this browser.</li>
            <li>Active media and game sessions close immediately.</li>
            <li>You can undo this from Masks at any time.</li>
            <li>A new mask creates a new being ID and is not covered by this ban.</li>
          </ul>
          <div class="modal-actions">
            <button class="small" data-action="confirm-ban" data-id="${escapeAttr(being.id)}" type="button">ban being</button>
            <button class="small ghost" data-action="close-modal" type="button">cancel</button>
          </div>
        `,
      );
    }
    if (this.modal.type === 'unban') {
      const ban = this.bans.get(this.modal.humanId);
      if (!ban) return '';
      return this.modalShell(
        'Unban this being?',
        `
          <p class="modal-copy">Their verification and nickname will return. They will reappear on their next announcement.</p>
          <div class="identity-words full">${escapeHtml(formatEmoji(idToEmoji(ban.humanId)))}</div>
          <div class="identity-words full mono">${escapeHtml(formatWords(idToWords(ban.humanId)))}</div>
          <div class="modal-actions">
            <button class="small" data-action="confirm-unban" data-id="${escapeAttr(ban.humanId)}" type="button">unban</button>
            <button class="small ghost" data-action="close-modal" type="button">cancel</button>
          </div>
        `,
      );
    }
    if (this.modal.type === 'being') {
      const being = this.beings.get(this.modal.humanId);
      if (!being) return '';
      if (being.untrustable) {
        const isSeed = being.id === this.seedBeingId;
        const canBan = !isSeed && !this.isLocalMask(being.id);
        return this.modalShell(
          isSeed && this.seedOrigin ? `seed: ${this.seedOrigin}` : 'Untrustable peer',
          `
            <div class="identity-words full">${escapeHtml(formatEmoji(being.emoji))}</div>
            <div class="identity-words full mono">${escapeHtml(formatWords(being.words))}</div>
            <p class="modal-copy">This peer declares itself untrustable by design. It can still be discovered and relay traffic, but it cannot be verified, pinned, nicknamed, or used for media.</p>
            <p class="presence ${isOnline(being, this.now) ? 'online' : ''}">${isOnline(being, this.now) ? 'here now' : 'away'}</p>
          ${this.renderBeingRelayPaths(being)}
            <div class="modal-actions">
              ${canBan ? `<button class="small" data-action="ban-being" data-id="${escapeAttr(being.id)}" type="button">ban being</button>` : ''}
              <button class="small ghost" data-action="close-modal" type="button">close</button>
            </div>
          `,
        );
      }
      const nickname = this.nicknameFor(being.id);
      const canBan =
        being.id !== this.identity.humanId &&
        being.id !== this.seedBeingId &&
        !this.isLocalMask(being.id);
      return this.modalShell(
        being.verified ? '✓ Verified being' : 'Verify this being',
        `
          ${nickname ? `<p class="modal-nickname">${escapeHtml(nickname)}</p>` : ''}
          <div class="identity-words full">${escapeHtml(formatEmoji(being.emoji))}</div>
          <div class="identity-words full mono">${escapeHtml(formatWords(being.words))}</div>
          <p class="modal-copy">Compare these eight words out loud or through another app. Do not compare them over the same channel that delivered the introduction.</p>
          <p class="presence ${isOnline(being, this.now) ? 'online' : ''}">${isOnline(being, this.now) ? 'here now' : 'away'}</p>
          ${this.renderBeingRelayPaths(being)}
          ${
            being.verified && isOnline(being, this.now)
              ? `<div class="modal-actions direct-media-actions">
                  <button class="small" data-action="send-photo" data-id="${escapeAttr(being.id)}" type="button">send photo</button>
                  <button class="small" data-action="open-voice" data-id="${escapeAttr(being.id)}" type="button">open voice</button>
                </div>`
              : ''
          }
          ${
            being.verified
              ? `<form class="nickname-form" data-form="nickname" data-id="${escapeAttr(being.id)}">
                  <label class="field">local nickname<input name="nickname" type="text" maxlength="${NICKNAME_MAX_LENGTH}" value="${escapeAttr(nickname ?? '')}" placeholder="optional" /></label>
                  <p class="modal-copy">Only this mask sees the nickname. It is never sent to anyone.</p>
                  <div class="modal-actions">
                    <button class="small" type="submit">save nickname</button>
                    ${nickname ? `<button class="small ghost" data-action="clear-nickname" data-id="${escapeAttr(being.id)}" type="button">clear nickname</button>` : ''}
                    <button class="small ghost" data-action="cancel-nickname" data-id="${escapeAttr(being.id)}" type="button">cancel</button>
                  </div>
                </form>`
              : ''
          }
          <div class="modal-actions">
            ${
              being.verified
                ? `<button class="small" data-action="unverify-being" data-id="${escapeAttr(being.id)}" type="button">unverify</button>`
                : `<button class="primary" data-action="verify-being" data-id="${escapeAttr(being.id)}" type="button">mark as verified</button>`
            }
            ${canBan ? `<button class="small ghost" data-action="ban-being" data-id="${escapeAttr(being.id)}" type="button">ban being</button>` : ''}
            <button class="small ghost" data-action="close-modal" type="button">close</button>
          </div>
        `,
      );
    }
    if (this.modal.type === 'connection') {
      const statusLabel =
        this.meshStatus === 'online' ? 'live' : this.meshStatus === 'connecting' ? 'connecting' : 'off';
      const statusClass = this.meshStatus === 'online' ? 'is-live' : '';
      const statusCopy =
        this.meshStatus === 'online'
          ? 'Connected to the WebRTC mesh.'
          : this.meshStatus === 'connecting'
            ? 'Looking for a route into the mesh.'
            : 'No mesh connection right now. Check your network or try again.';
      return this.modalShell(
        'Connection',
        `
          <div class="connection-state">
            <span class="live ${statusClass}"><span class="dot" aria-hidden="true"></span>${statusLabel}</span>
            <p class="modal-copy">${escapeHtml(statusCopy)}</p>
          </div>
          ${this.renderAddressCheck()}
          <div class="modal-actions">
            <button class="small ghost" data-action="close-modal" type="button">close</button>
          </div>
        `,
      );
    }
    if (this.modal.type === 'identity') {
      return this.modalShell(
        'Masks',
        `
          <p class="modal-copy">One mask is active at a time. Switching closes media and reconnects as the chosen identity.</p>
          <section class="signal-policy${this.identity.verifiedOnlySignalling ? ' is-on' : ''}" aria-labelledby="signal-policy-title">
            <div class="signal-policy-copy">
              <p class="eyebrow">signalling privacy</p>
              <h3 id="signal-policy-title">Verified beings only</h3>
              <p>Limit direct mesh links and SIGNAL traffic to beings verified by this mask. Public presence and rendezvous discovery stay open.</p>
            </div>
            ${this.renderSignalToggle('identity')}
          </section>
          <div class="mask-list">
            ${this.masks
              .map((mask) => {
                const active = mask.id === this.identity.id;
                const words = formatWords(idToWords(mask.humanId));
                const emoji = formatEmoji(idToEmoji(mask.humanId));
                return `
                  <div class="mask-row ${active ? 'is-active' : ''}">
                    <div class="mask-copy">
                      <span class="mask-emoji">${escapeHtml(emoji)}</span>
                      <strong>${escapeHtml(words)}</strong>
                    </div>
                    <div class="row-actions">
                      ${active ? '<span class="mask-active">active</span>' : `<button class="small ghost" data-action="switch-mask" data-id="${escapeAttr(mask.id)}" type="button">switch</button>`}
                      <button class="small ghost" data-action="remove-mask" data-id="${escapeAttr(mask.id)}" type="button">remove</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
          ${this.renderBannedBeings()}
          <p class="modal-copy">Full verification set for the active mask:</p>
          <div class="identity-words full">${escapeHtml(formatEmoji(idToEmoji(this.identity.humanId)))}</div>
          <div class="identity-words full mono">${escapeHtml(formatWords(idToWords(this.identity.humanId)))}</div>
          <p class="modal-copy">These eight words and eleven emoji are this mask's verification set. They are derived from its key. There is no account to recover.</p>
          <div class="modal-actions">
            <button class="primary" data-action="create-mask" type="button">new mask</button>
            <button class="small ghost" data-action="close-modal" type="button">close</button>
          </div>
        `,
      );
    }
    if (this.modal.type === 'requests') {
      return this.modalShell('Pending requests', this.renderPendingRequestList());
    }
    if (this.modal.type === 'send-photo') {
      return this.modalShell(
        'Send an image',
        `
          <p class="modal-copy">${this.modal.direct ? 'A direct photo request. No rendezvous is involved. ' : ''}One image at a time. Both beings must have verified each other. The recipient must accept before any bytes move.</p>
          <div class="modal-actions">
            <button class="primary" data-action="choose-photo" data-id="${escapeAttr(this.modal.humanId)}" type="button">choose image</button>
            ${this.lastImage ? `<button class="small" data-action="reuse-photo" data-id="${escapeAttr(this.modal.humanId)}" type="button">reuse last image</button>` : ''}
            <button class="small ghost" data-action="close-modal" type="button">cancel</button>
          </div>
        `,
      );
    }
    return '';
  }

  private renderImage(): string {
    const viewer = this.imageViewer;
    if (!viewer) return '';
    const revealed = viewer.revealed;
    const title = revealed ? viewer.label : 'photo preview';
    const copy = revealed
      ? `${formatBytes(viewer.size)} · save it now; dismissing removes the in-app copy.`
      : `${formatBytes(viewer.size)} · blurred preview. Remove the blur to view it in full detail.`;
    const imageClass = revealed ? 'received-image' : 'received-image is-blurred';
    const actions = revealed
      ? `
          <a class="primary" href="${escapeAttr(viewer.url)}" download="${escapeAttr(viewer.filename)}">save to device</a>
          <button class="small ghost" data-action="dismiss-image" type="button">dismiss</button>
        `
      : `
          <button class="primary" data-action="reveal-image" type="button">remove blur</button>
          <button class="small ghost" data-action="dismiss-image" type="button">dismiss</button>
        `;
    return `
      <div class="image-viewer-backdrop${this.desktopImageViewer() ? ' desktop' : ''}">
        <div class="modal image-viewer" role="dialog" aria-modal="true" aria-label="${escapeAttr(title)}">
          <div class="modal-head"><h2>${escapeHtml(title)}</h2><button class="icon-button" data-action="dismiss-image" type="button" aria-label="close">×</button></div>
          <div class="received-image-viewport" data-region="received-image">
            <img class="${imageClass}" src="${escapeAttr(viewer.url)}" alt="${revealed ? 'received image' : 'blurred received image'}" draggable="false" />
          </div>
          <p class="modal-copy">${copy}</p>
          <div class="modal-actions">${actions}</div>
        </div>
      </div>
    `;
  }

  private desktopImageViewer(): boolean {
    return (
      window.innerWidth > 820 &&
      this.imageViewerMedia.matches &&
      typeof window.createImageBitmap === 'function'
    );
  }

  private syncImageViewer(): void {
    const viewer = this.imageViewer;
    const viewport = document.querySelector<HTMLDivElement>(
      '#app [data-region="image"] .received-image-viewport',
    );
    const desktop = Boolean(
      viewport && this.desktopImageViewer() && window.innerWidth > 820,
    );
    const backdrop = document.querySelector<HTMLElement>(
      '#app [data-region="image"] .image-viewer-backdrop',
    );
    backdrop?.classList.toggle('desktop', desktop);
    if (!viewer || !viewport || !desktop) {
      this.stopImageViewerResize();
      if (viewer?.bitmap) {
        viewer.bitmapGeneration += 1;
        viewer.bitmap.close();
        viewer.bitmap = null;
        viewport?.querySelector<HTMLImageElement>('.received-image')?.setAttribute('src', viewer.url);
      }
      return;
    }
    this.lockImageViewerScroll();
    if (viewer.observedViewport !== viewport) {
      this.stopImageViewerResize();
      viewer.observedViewport = viewport;
      viewer.resizeObserver = new ResizeObserver(() => this.scheduleImageViewerDecode());
      viewer.resizeObserver.observe(viewport);
    }
    this.scheduleImageViewerDecode();
  }

  private stopImageViewerResize(): void {
    const viewer = this.imageViewer;
    if (!viewer) return;
    viewer.resizeObserver?.disconnect();
    viewer.resizeObserver = null;
    viewer.observedViewport = null;
    if (viewer.resizeFrame) {
      window.cancelAnimationFrame(viewer.resizeFrame);
      viewer.resizeFrame = 0;
    }
  }

  private scheduleImageViewerDecode(): void {
    const viewer = this.imageViewer;
    if (!viewer || viewer.decodeQueued || viewer.resizing) return;
    viewer.decodeQueued = true;
    viewer.resizeFrame = window.requestAnimationFrame(() => {
      viewer.resizeFrame = 0;
      viewer.decodeQueued = false;
      void this.resizeImageViewer();
    });
  }

  private async resizeImageViewer(): Promise<void> {
    const viewer = this.imageViewer;
    const viewport = viewer?.observedViewport;
    if (!viewer || !viewport || !viewport.isConnected || viewer.resizing) return;
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width <= 0 || height <= 0) return;
    const image = viewport.querySelector<HTMLImageElement>('.received-image');
    if (!image) return;
    if (!viewer.intrinsicWidth || !viewer.intrinsicHeight) {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        viewer.intrinsicWidth = image.naturalWidth;
        viewer.intrinsicHeight = image.naturalHeight;
      } else {
        // The original Blob URL is still decoding. Wait for its real dimensions
        // rather than guessing an aspect ratio or forcing a square bitmap.
        image.addEventListener(
          'load',
          () => {
            if (this.imageViewer !== viewer || !viewport.isConnected) return;
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              viewer.intrinsicWidth = image.naturalWidth;
              viewer.intrinsicHeight = image.naturalHeight;
              this.scheduleImageViewerDecode();
            }
          },
          { once: true },
        );
        return;
      }
    }

    viewer.resizing = true;
    const generation = ++viewer.bitmapGeneration;
    try {
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const sourcePixels = viewer.intrinsicWidth * viewer.intrinsicHeight;
      const scale = Math.min(
        1,
        (width * pixelRatio) / viewer.intrinsicWidth,
        (height * pixelRatio) / viewer.intrinsicHeight,
        Math.sqrt(MAX_DECODE_PIXELS / sourcePixels),
      );
      let targetWidth = Math.max(1, Math.round(viewer.intrinsicWidth * scale));
      let targetHeight = Math.max(1, Math.round(viewer.intrinsicHeight * scale));
      let bitmap: ImageBitmap | null = null;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (generation !== viewer.bitmapGeneration || this.imageViewer !== viewer) return;
        try {
          bitmap = await this.decodeImage(viewer.blob, targetWidth, targetHeight);
          break;
        } catch {
          if (targetWidth <= 1 && targetHeight <= 1) break;
          // Very large or resource-constrained images may reject a decode even
          // at a reduced size. Retry smaller before using the original URL.
          targetWidth = Math.max(1, Math.floor(targetWidth / 2));
          targetHeight = Math.max(1, Math.floor(targetHeight / 2));
        }
      }
      if (generation !== viewer.bitmapGeneration || this.imageViewer !== viewer) {
        bitmap?.close();
        return;
      }
      if (image && bitmap) {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        try {
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Canvas is unavailable.');
          context.drawImage(bitmap, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          if (!dataUrl.startsWith('data:image/')) throw new Error('Canvas is empty.');
          image.src = dataUrl;
        } catch {
          bitmap.close();
          bitmap = null;
          image.src = viewer.url;
        } finally {
          canvas.width = 1;
          canvas.height = 1;
        }
      } else if (image && !bitmap) {
        image.src = viewer.url;
      }
      const previous = viewer.bitmap;
      viewer.bitmap = bitmap;
      previous?.close();
      // The viewport can grow while decoding; settle at its final measured size.
      if (viewport.clientWidth !== width || viewport.clientHeight !== height) {
        this.scheduleImageViewerDecode();
      }
    } finally {
      if (this.imageViewer === viewer) viewer.resizing = false;
    }
  }

  private lockImageViewerScroll(): void {
    const viewer = this.imageViewer;
    if (!viewer || viewer.scrollLocked) return;
    const root = document.documentElement;
    viewer.scrollLocked = true;
    viewer.scrollX = window.scrollX;
    viewer.scrollY = window.scrollY;
    viewer.previousOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
  }

  private closeImageViewer(): void {
    const viewer = this.imageViewer;
    if (!viewer) return;
    this.imageViewer = null;
    viewer.bitmapGeneration += 1;
    this.stopImageViewerResize();
    viewer.bitmap?.close();
    URL.revokeObjectURL(viewer.url);
    if (viewer.scrollLocked) {
      document.documentElement.style.overflow = viewer.previousOverflow;
      window.scrollTo(viewer.scrollX, viewer.scrollY);
    }
  }

  private async decodeImage(blob: Blob, width: number, height: number): Promise<ImageBitmap> {
    const source = await readBlobArrayBuffer(blob);
    return window.createImageBitmap(new Blob([source], { type: blob.type }), {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high',
    });
  }

  private modalShell(title: string, body: string): string {
    return `
      <div class="modal-backdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-label="${escapeAttr(title)}">
          <div class="modal-head"><h2>${escapeHtml(title)}</h2><button class="icon-button" data-action="close-modal" type="button" aria-label="close">×</button></div>
          ${body}
        </div>
      </div>
    `;
  }
}

function historyState(view: AppView): { rdz: string; channelId?: string } {
  return view.kind === 'channel'
    ? { rdz: 'channel', channelId: view.channelId }
    : { rdz: view.kind };
}

function viewFromHistory(value: unknown): AppView | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as { rdz?: unknown; channelId?: unknown };
  if (state.rdz === 'landing') return { kind: 'landing' };
  if (state.rdz === 'traffic') return { kind: 'traffic' };
  if (state.rdz === 'channel' && typeof state.channelId === 'string' && state.channelId) {
    return { kind: 'channel', channelId: state.channelId };
  }
  return null;
}

function sameView(left: AppView, right: AppView): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'channel' && right.kind === 'channel') {
    return left.channelId === right.channelId;
  }
  return true;
}

const TRAFFIC_DIRECTIONS = [
  { id: 'coming', glyph: '↓', label: 'inbound' },
  { id: 'going', glyph: '↑', label: 'outbound' },
  { id: 'relaying', glyph: '⇄', label: 'relaying' },
] as const;

function trafficDirectionMeta(
  direction: (typeof TRAFFIC_DIRECTIONS)[number]['id'],
): (typeof TRAFFIC_DIRECTIONS)[number] {
  return TRAFFIC_DIRECTIONS.find((meta) => meta.id === direction) ?? TRAFFIC_DIRECTIONS[0];
}

function trafficTickerDetail(event: TrafficEvent): string {
  if (event.direction === 'coming') return `from ${trafficPeerShort(event.peer)}`;
  if (event.direction === 'going') {
    if (event.destinations) return `to ${trafficDestinationCount(event.destinations)}`;
    return event.type === 'SIGNAL' ? 'queued' : 'no peers yet';
  }
  if (event.replayed) return `replay to ${trafficPeerShort(event.peer)}`;
  return `from ${trafficPeerShort(event.peer)} · ${event.destinations} out`;
}

function trafficEventSummary(event: TrafficEvent): string {
  if (event.direction === 'coming') return `from ${trafficPeerLabel(event.peer)}`;
  if (event.direction === 'going') {
    if (event.destinations) return `sent to ${trafficDestinationCount(event.destinations)}`;
    return event.type === 'SIGNAL' ? 'queued for the first peer' : 'no peers yet';
  }
  return event.replayed
    ? `replayed to ${trafficPeerLabel(event.peer)}`
    : `from ${trafficPeerLabel(event.peer)} · forwarded to ${trafficDestinationCount(event.destinations)}`;
}

function trafficGoingRoute(event: TrafficEvent): string {
  if (event.destinations) return `sent to ${trafficDestinationCount(event.destinations)}`;
  return event.type === 'SIGNAL' ? 'queued for the first peer' : 'no peers yet';
}

function trafficDestinationCount(count: number): string {
  return `${count} peer${count === 1 ? '' : 's'}`;
}

function trafficPeerShort(peer: TrafficEvent['peer']): string {
  if (!peer) return 'mesh';
  if (peer === 'seed') return 'seed';
  return trafficIdShortEmoji(peer, 4);
}

function trafficPeerLabel(peer: TrafficEvent['peer']): string {
  if (!peer) return 'mesh';
  if (peer === 'seed') return 'seed';
  return `${trafficIdShortEmoji(peer, 6)} ${trafficIdShortWords(peer, 4)}`;
}

function trafficPeerFull(peer: TrafficEvent['peer']): string {
  if (!peer) return 'mesh';
  if (peer === 'seed') return 'seed';
  return trafficIdFull(peer);
}

function trafficIdShortEmoji(id: string, length: number): string {
  try {
    return formatEmoji(shortEmoji(idToEmoji(id), length));
  } catch {
    return 'peer';
  }
}

/**
 * Display helpers that tolerate a non-canonical identifier instead of throwing
 * inside a render pass. The transport boundary rejects such IDs, but a value
 * restored from older local state must never brick the interface.
 */
function idToSafeWords(id: string): string[] {
  return isCanonicalId(id) ? idToWords(id) : [id];
}

function idToSafeEmoji(id: string): string[] {
  return isCanonicalId(id) ? idToEmoji(id) : [id];
}

function trafficIdShortWords(id: string, length: number): string {
  try {
    return formatWords(shortWords(idToWords(id), length));
  } catch {
    return id;
  }
}

function trafficIdFull(id: string): string {
  try {
    return `${formatEmoji(idToEmoji(id))} · ${formatWords(idToWords(id))}`;
  } catch {
    return id;
  }
}

function formatRelayCount(value: number): string {
  return Math.max(0, Math.floor(value))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatRelayDay(day: string, now: number): string {
  if (day === relayDayKey(now)) return 'today';
  if (day === previousRelayDayKey(now)) return 'yesterday';
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const value = new Date(year, month - 1, date);
  const sameYear = value.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(
    undefined,
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  ).format(value);
}

function formatTrafficTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

function formatTrafficDate(at: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(at);
  } catch {
    return 'unknown';
  }
}

function envelopeExpiry(envelope: Envelope): number {
  if (envelope.type === 'PING') return envelope.createdAt + PRESENCE_MS;
  if (envelope.type === 'GOING' && envelope.payload.type === 'GOING') {
    return envelope.payload.scheduledAt + ANNOUNCEMENT_GRACE_MS;
  }
  return envelope.createdAt + SIGNAL_TTL_MS;
}

function formatMb(sizeMb: number): string {
  return `${Math.max(0.1, sizeMb).toFixed(1)} MB`;
}

function readMaskIntroFlag(): boolean {
  try {
    return window.localStorage.getItem(MASK_INTRO_KEY) !== '1';
  } catch {
    return true;
  }
}

function verifiedLabel(verified: boolean): string {
  return verified
    ? '<span class="verified-check" aria-hidden="true">✓</span> verified'
    : 'not verified';
}

function safeImageFilename(mime: string): string {
  const extension =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/jpeg'
        ? 'jpg'
        : mime === 'image/webp'
          ? 'webp'
          : mime === 'image/gif'
            ? 'gif'
            : mime === 'image/avif'
              ? 'avif'
              : 'img';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `rdz-image-${stamp}.${extension}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}
