import { icon, type IconName } from './icons';
import { version } from '../../package.json';
import { watchForUpdates, type UpdateWatch } from '../update-check';
import { canonicalJson } from '../internet/bytes';
import {
  createEnvelope,
  isNotFromFuture,
  PING_INTERVAL_MS,
  PRESENCE_MS,
  verifyEnvelope,
  verifyText,
} from '../internet/crypto';
import { ConnectionBudget } from '../internet/connection-budget';
import {
  formatEmoji,
  formatWords,
  idToEmoji,
  idToWords,
  isCanonicalId,
  shortEmoji,
  shortWords,
} from '../internet/ids';
import {
  MeshManager,
  resolveBootstrapUrl,
  type MeshStatus,
  type PeerRoute,
} from '../internet/mesh';
import { loadMaskState, loadBans, loadVerifications, saveBan, deleteBan, MAX_BANS } from '../internet/store';
import { stripRelayReceipts } from '../internet/relay-receipts';
import type { BanRecord, Envelope, MaskRecord, VerificationRecord } from '../internet/types';
import { posthog } from '../analytics';
import { AudioChannel, type AudioChannelState } from './audio';
import { practiceWordsUrl } from './practice-endpoint';
import {
  PRACTICE_BOTS,
  PRACTICE_SELF,
  advancePractice,
  applyBotWords,
  firstWordsFor,
  awaitBotWords,
  continuePractice,
  PRACTICE_TARGET,
  practiceFinished,
  practiceHistory,
  practicePlayers,
  practiceSealed,
  practiceTip,
  practiceWinner,
  releaseBotWords,
  sendPracticeWord,
  sharedPracticeWords,
  startPractice,
  summarizePractice,
  type PracticeBot,
  type PracticeGameLog,
  type PracticeState,
} from './practice';
import { GAME_TRAFFIC_TTL_MS, GameTrafficBuffer } from './game-buffer';
import {
  formatEventCountdown,
  isEventLive,
  parseEventSnapshot,
  type EventSnapshot,
  type GameEvent,
} from './events';
import {
  buildWorldHistory,
  pairKey,
  type PairHistory,
  type WorldHistory,
} from './world-history';
import {
  WorldMap,
  type WorldBeing,
  type WorldLink,
  type WorldRoom,
  type WorldRoomState,
} from './world-map';
import {
  canonicalRank,
  commitmentFor,
  computeThinkTiming,
  createGameEnvelope,
  createGameId,
  createRoomConfig,
  DEFAULT_MAX_PLAYERS,
  DEFAULT_POINTS_TARGET,
  FINAL_PAUSE_MS,
  gameFromEnvelope,
  gameWinner,
  lowestBeing,
  normalizeWord,
  REVEAL_WINDOW_MS,
  ROOM_ANNOUNCEMENT_TTL_MS,
  ROOM_REFRESH_MS,
  ROSTER_INTERVAL_MS,
  ROSTER_LIVE_MS,
  ROSTER_SETTLE_MS,
  roundHasMinimumSeals,
  roundTimedOut,
  roundTimeoutAt,
  scoreReveals,
  sortedRoster,
  THINK_BASE_MS,
  type GameEndPayload,
  type GameStartPayload,
  type MmmmGamePayload,
  type RecordOfferPayload,
  type RevealPayload,
  type RoomAnnouncement,
  type RoomConfig,
  type RoomPayload,
  type RosterClaim,
  type RoundResult,
  type RoundStartPayload,
  type SealPayload,
} from './protocol';
import {
  recordBody,
  recordDigest,
  recordParticipants,
  roundReceiptFromRound,
  roundReceiptSize,
  roundReceiptsFromRecord,
  verifyRecordBody,
  type GameRecord,
  type RecordBody,
  type RoundReceipt,
  type RoundRecord,
} from './record';
import {
  AUTO_MOVE_FRESH_MS,
  AUTO_MOVE_RETRY_MS,
  AUTO_MOVE_SETTLE_MS,
  canSplitRoom,
  chooseAutoJoinRoom,
  chooseAutoMoveRoom,
  defaultPointsTargetForCapacity,
  isNewRoomMaxPlayers,
  splitRoomConfig,
  splitRoster,
} from './rooms';
import {
  EMPTY_ROOM_RESUME_MS,
  ROOM_RESUME_WAIT_MS,
  clearSavedRoom,
  clearSavedSeal,
  readSavedRoom,
  readSavedSeal,
  writeSavedRoom,
  writeSavedSeal,
} from './resume';
import {
  confirmedGameIds,
  confirmedRoster,
  gameRosterWithGrace,
  mutualRoster,
  relayLivePeers,
  rosterKey,
} from './roster';
import {
  addRecordWitness,
  loadDeadRooms,
  loadRecords,
  loadRoundReceipts,
  deleteRecord,
  loadRegistrations,
  MAX_STORED_ROUND_RECEIPT_BYTES,
  MAX_STORED_ROUND_RECEIPTS,
  saveDeadRoom,
  saveRecord,
  saveRoundReceipts,
  setRegistration,
  type DeadRoomRecord,
} from './store';

const CREATE_DISCOVERY_MS = 3_000;
/** Let seed and peer replay deliver game traffic before the local clock advances. */
const JOIN_SYNC_MS = 2_000;
/** A game participant gets this long to reconnect before their seat counts as gone. */
const GAME_EXIT_GRACE_MS = 30_000;
const BAN_CHANNEL_NAME = 'rdz-bans';
const TICK_MS = 250;
const MAX_PENDING = 64;
const MAX_NOTICES = 3;
const MAX_ROOM_CLAIMS = 512;
const MAX_ROOMS = 512;
const MAX_ONLINE_BEINGS = 2048;
const HISTORY_RECENT_ROUNDS = 2;
/**
 * The reveal window shows only the per-player word grid. Flip this on to
 * restore the grouped-result preview below it; the renderer stays alive.
 */
const SHOW_REVEAL_GROUPED_RESULT = false;
const RECORD_CHUNK_BYTES = 32 * 1024;
/**
 * Query parameter of an invite link. It names the inviting player, not a room,
 * so the link still leads to them after they move, or their room ends or splits.
 */
const INVITE_PARAM = 'with';
/** How long an invited player waits to find the inviter's room. */
const INVITE_WAIT_MS = 10_000;
/** Record transfers in flight. Each can hold a whole record, so keep few. */
const MAX_PENDING_RECORDS = 8;
/** A transfer that has not finished by then is abandoned. */
const PENDING_RECORD_TTL_MS = 60_000;
/**
 * Serving a record publishes every chunk to the whole mesh, so one requester
 * gets one copy of one record per window.
 */
const RECORD_SERVE_COOLDOWN_MS = 30_000;
const MAX_RECORD_SERVES = 256;
const WELCOME_SEEN_KEY = 'mmmm-welcome-seen-v1';
/** `?ref=save` marks a link a player saved from practice: they know the game. */
const SAVED_LINK_REF = 'save';
/** `?practice` opens practice even for a returning player (ads, demos, tests). */
const PRACTICE_PARAM = 'practice';
/** Rooms the client opens by itself offer voice, so players can turn it on mid-game. */
const AUTO_ROOM_AUDIO = true;
const WELCOME_SHORTS = [
  { id: 'WsLqI-i7wmU', label: 'example one' },
  { id: 'sMQcO00ecmw', label: 'example two' },
] as const;

interface ClaimState {
  claim: RosterClaim;
  publicKey: string;
  createdAt: number;
  /** Local receipt time, so clock skew cannot make a live peer look stale. */
  receivedAt: number;
  /** Start of this uninterrupted receipt streak, used to reject cache replays. */
  firstReceivedAt: number;
}

interface SealState {
  author: string;
  commitment: string;
  createdAt: number;
}

interface RevealState {
  author: string;
  word: string;
  nonce: string;
  createdAt: number;
}

interface LocalSeal {
  word: string;
  nonce: string;
  commitment: string;
}

interface LiveGame {
  gameId: string;
  players: string[];
  startedAt: number;
  round: number;
  roundPlayers: string[];
  roundStartedAt: number;
  phase: 'waiting' | 'think' | 'reveal' | 'result' | 'final';
  thinkEnd: number;
  revealEnd: number;
  resultUntil: number;
  finalUntil: number;
  seals: Map<string, SealState>;
  reveals: Map<string, RevealState>;
  localSeal: LocalSeal | null;
  localSealEnvelope: Envelope | null;
  localRevealEnvelope: Envelope | null;
  localRevealPublished: boolean;
  lastSealRetry: number;
  lastRevealRetry: number;
  totals: Map<string, number>;
  roundResult: RoundResult | null;
  rounds: RoundRecord[];
  waitingShown: boolean;
  envelopes: Envelope[];
  final: { winner: string | null; totals: Array<{ beingId: string; total: number }>; reason: 'target' | 'abandoned' } | null;
  pendingEnd: GameEndPayload | null;
  endedAt: number | null;
  record: GameRecord | null;
  endPublished: boolean;
  nextRoundAttempted: number;
  splitPending: boolean;
}

interface ActiveRoomState {
  config: RoomAnnouncement;
  roomEnvelope: Envelope;
  confirmed: string[];
  confirmedSince: number;
  game: LiveGame | null;
  joinedAt: number;
  /** No game clock, timeout, or abandonment runs before this instant. */
  syncingUntil: number;
  /** Roster convergence can take a heartbeat; do not read an empty room as dead. */
  arrivalUntil: number;
  /** Game participants that left the live roster, mapped to their last claim time. */
  absentSince: Map<string, number>;
  dead: boolean;
  starting: boolean;
  splitting: boolean;
  lastGameStartAttempt: number;
  lastRoster: number;
  lastRefresh: number;
}

interface Notice {
  id: string;
  text: string;
  at: number;
}

interface PendingRecord {
  offer: RecordOfferPayload;
  from: string;
  chunks: Map<number, string>;
  requested: boolean;
  count: number;
  createdAt: number;
}

type ModalKind =
  | 'welcome'
  | 'create'
  | 'room'
  | 'record'
  | 'being'
  | 'connection'
  | 'ban'
  | 'bot-connection'
  | 'warmup'
  | null;

export class MmmmApp {
  private readonly root: HTMLElement;
  private mask: MaskRecord | null = null;
  private verifications = new Map<string, VerificationRecord>();
  private mesh: MeshManager | null = null;
  private budget = new ConnectionBudget();
  private status: MeshStatus = 'offline';
  private rooms = new Map<string, RoomAnnouncement>();
  private roomEnvelopes = new Map<string, Envelope>();
  private claims = new Map<string, Map<string, ClaimState>>();
  /** Recent game traffic seen before this client rebuilt the room's game. */
  private readonly gameTraffic = new GameTrafficBuffer();
  private records: GameRecord[] = [];
  private roundReceipts: RoundReceipt[] = [];
  private roundReceiptBytes = 0;
  private deadRooms = new Map<string, DeadRoomRecord>();
  private registrations = new Set<string>();
  private presence = new Map<string, number>();
  private beingKeys = new Map<string, string>();
  private bans = new Map<string, BanRecord>();
  private banChannel: BroadcastChannel | null = null;
  private localMaskIds = new Set<string>();
  private events: EventSnapshot | null = null;
  private active: ActiveRoomState | null = null;
  /** The room drawer collapses to a 300px rail so the map can be used. */
  private roomMinimized = false;
  /** Matches the narrow-screen breakpoint that hides the map inside a room. */
  private readonly narrowQuery = window.matchMedia('(max-width: 980px)');
  private selectedRoomId: string | null = null;
  private selectedBeingId: string | null = null;
  private selectedPair: { a: string; b: string } | null = null;
  /** The bot whose connection card is open, or the warm-up (by its end time) being replayed. */
  private selectedBot: string | null = null;
  private selectedWarmup: number | null = null;
  private modal: ModalKind = null;
  private recordView: GameRecord | null = null;
  private notices: Notice[] = [];
  private pending = new Map<string, Envelope>();
  private pendingRecords = new Map<string, PendingRecord>();
  private updates: UpdateWatch | null = null;
  /** A seal is being hashed and signed; a second Send must not make another. */
  private sealing = false;
  /** `${requester}:${digest}` → when this client last served that record. */
  private recordServes = new Map<string, number>();
  private playerCountCache = new Map<
    string,
    { key: string; count: number; players: string[] }
  >();
  private graph: WorldMap | null = null;
  private audio: AudioChannel | null = null;
  private untrustable = new Set<string>();
  private worldHistory: WorldHistory = { beings: new Map(), pairs: new Map() };
  private historyDirty = true;
  private worldOnline = new Set<string>();
  private worldRooms = new Map<string, WorldRoom>();
  private worldMemberships = new Map<string, string>();
  private graphDirty = true;
  private dirty = true;
  private now = Date.now();
  private lastSecond = 0;
  private lastRosterTick = 0;
  private lastGraphTick = 0;
  private lastSeedCheck = 0;
  private lastClaimPrune = 0;
  private lastEventState = '';
  private createDismissed = false;
  private autoEntered = false;
  private welcomeSeen = false;
  private autoMoveBlockedUntil = 0;
  private discoveryAt = 0;
  private savedRoomId: string | null = null;
  /** Player named by the invite link this page was opened with, until resolved. */
  private invitedBy: string | null = null;
  private inviteDeadline = 0;
  /** After "Invite a friend" this room keeps its lone player for the friend. */
  private inviteHoldRoomId: string | null = null;
  private rejoinDeadline = 0;
  /** Test and development control: keep automatic entry from racing manual joins. */
  private autoEntryDisabled = false;
  private initialRender = false;
  private focusDialog = false;
  private historyExpanded = false;
  private mutedExpanded = false;
  /** A local game against bots; while it runs the mesh keeps no room. */
  private practice: PracticeState | null = null;
  private practiceSource: 'first-visit' | 'waiting' | 'replay' | 'help' = 'first-visit';
  private practiceSealedCount = 0;
  private practiceLoggedRounds = 0;
  private practiceStatsSaved = false;
  /** The player invited a friend from the warm-up: hold the next room for them. */
  private holdRoomForInvite = false;
  private practiceGames: PracticeGameLog[] = readPracticeGames();
  private practiceStats: PracticeStats = practiceStatsOf(this.practiceGames);
  /** The seed has no model key, or kept failing: the bots use their own rule. */
  private practiceAiOff = false;
  private practiceAiFailures = 0;
  /** The last practice round the model was asked about, so each round asks once. */
  private practiceView = '';
  /** `?why` shows each bot's reasoning under its word, for tuning the prompt. */
  private readonly practiceShowWhy = new URLSearchParams(window.location.search).has('why');
  private practiceAskedRound = 0;
  /** How many rows each long list shows; "Show more" raises it. Reset when a dialog closes. */
  private listLimits = new Map<string, number>();
  private roomPage: 'play' | 'history' = 'play';
  private historyGameId = '';
  private dialogKey = '';
  private tickTimer = 0;
  private noticeTimer = 0;
  private pingTimer = 0;
  private offeredRecords = new Set<string>();

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async start(): Promise<void> {
    const state = await loadMaskState();
    this.mask = state.masks.find((mask) => mask.id === state.activeMaskId) ?? state.masks[0] ?? null;
    if (!this.mask) throw new Error('No active mask is available.');
    this.welcomeSeen = readWelcomeSeen();
    // A warm-up cut short by closing or reloading the tab still lands on the card.
    window.addEventListener('pagehide', () => {
      if (this.practice) this.savePracticeLog(this.practice);
    });
    this.localMaskIds = new Set(state.masks.map((mask) => mask.humanId));
    this.bans = new Map((await loadBans()).map((ban) => [ban.humanId, ban]));
    try {
      this.banChannel = new BroadcastChannel(BAN_CHANNEL_NAME);
      this.banChannel.onmessage = () => void this.reloadBans();
    } catch {
      this.banChannel = null;
    }
    this.verifications = await loadVerifications(this.mask.id).catch(
      () => new Map<string, VerificationRecord>(),
    );
    this.records = await loadRecords();
    this.roundReceipts = await loadRoundReceipts();
    this.roundReceiptBytes = this.roundReceipts.reduce(
      (sum, receipt) => sum + roundReceiptSize(receipt),
      0,
    );
    this.trimRoundReceipts();
    await this.backfillRoundReceipts();
    this.deadRooms = new Map((await loadDeadRooms()).map((row) => [row.roomId, row]));
    this.registrations = await loadRegistrations();
    this.audio = new AudioChannel(this.mask.humanId, {
      roomId: () => this.active?.config.roomId ?? null,
      isAudioRoom: () =>
        Boolean(this.active && !this.active.dead && this.active.config.audio),
      roster: () => this.active?.confirmed ?? [],
      sendState: (roomId, enabled, muted) => {
        void this.sendGame({ kind: 'audio-state', roomId, enabled, muted }, false);
      },
      sendSignal: (payload) => {
        void this.sendGame(payload, false);
      },
      onChange: () => {
        this.dirty = true;
        this.render();
      },
      onNotice: (text) => this.showNotice(text),
    });
    this.discoveryAt = Date.now();
    this.rejoinDeadline = this.discoveryAt + ROOM_RESUME_WAIT_MS;
    this.autoEntryDisabled = new URLSearchParams(window.location.search).has('noauto');
    this.loadSavedRoom();
    this.readInviteLink();
    const params = new URLSearchParams(window.location.search);
    if (params.get('ref') === SAVED_LINK_REF) {
      // Saved from practice in another browser: skip straight to real play.
      const url = new URL(window.location.href);
      url.searchParams.delete('ref');
      window.history.replaceState(window.history.state, '', url.toString());
      this.welcomeSeen = true;
      rememberWelcomeSeen();
      posthog.capture('mmmm_saved_link_opened');
    }
    if (params.has(PRACTICE_PARAM) || (!this.welcomeSeen && !this.invitedBy)) {
      // A first visit plays at once: a practice round with bots, no explainer first.
      this.beginPractice(params.has(PRACTICE_PARAM) ? 'replay' : 'first-visit', false);
    } else if (!this.welcomeSeen) {
      this.modal = 'welcome';
      this.focusDialog = true;
    }
    this.renderShell();
    this.startMesh();
    this.startTimers();
    this.sendPing();
    this.render();
    // A new deploy loads between games: never inside a room, and never over
    // an open dialog unless the tab is in the background.
    this.updates = watchForUpdates({
      canReload: () => !this.active && !this.practice && (document.hidden || this.modal === null),
      onAvailable: () => {
        if (this.active) this.showNotice('A new version is ready. It loads when you leave the room.');
      },
    });
  }

  stop(): void {
    this.updates?.stop();
    this.updates = null;
    window.clearInterval(this.tickTimer);
    window.clearInterval(this.noticeTimer);
    window.clearInterval(this.pingTimer);
    this.root.removeEventListener('click', this.handleClick);
    this.root.removeEventListener('submit', this.handleSubmit);
    this.root.removeEventListener('input', this.handleInput);
    this.root.removeEventListener('toggle', this.handleHistoryToggle, true);
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('hashchange', this.handleHashChange);
    window.removeEventListener('resize', this.handleViewportChange);
    window.visualViewport?.removeEventListener('resize', this.handleViewportChange);
    this.banChannel?.close();
    this.banChannel = null;
    this.audio?.disable(false);
    this.graph?.destroy();
    this.mesh?.stop();
  }

  private renderShell(): void {
    const words = idToWords(this.mask!.humanId);
    const emoji = idToEmoji(this.mask!.humanId);
    this.root.innerHTML = `
      <div class="mmmm-app">
        <header class="mmmm-topbar">
          <a class="mmmm-brand" href="/" aria-label="Back to the doors">
            <span class="mmmm-wordmark">MMMM</span>
          </a>
          <span class="mmmm-live" data-action="noop" role="status" aria-live="polite"></span>
          <span class="mmmm-version">v${escapeHtml(version)}</span>
          <button class="mmmm-help mmmm-welcome-open" type="button" data-action="open-welcome" aria-haspopup="dialog" aria-label="how it works">?</button>
          <span class="mmmm-mask" title="${escapeAttr(`${formatEmoji(shortEmoji(emoji, 6))} ${formatWords(words)}`)}">${this.renderAvatar(this.mask!.humanId)}</span>
        </header>

        <main class="mmmm-main">
          <section class="mmmm-landing" data-region="landing">
            <aside class="mmmm-side" data-region="side"></aside>
            <div class="mmmm-graph-panel" id="mmmm-map">
              <div class="mmmm-graph-head">
                <a class="mmmm-back" href="#" data-action="show-home" aria-label="back to the lobby">${icon('chevron-left')}</a>
                <div>
                  <p class="mmmm-eyebrow">player map</p>
                  <h1>Every being, <em>connected by words.</em></h1>
                  <p class="mmmm-graph-sub">Dots are players, circles are rooms. A line means two players matched a word.</p>
                </div>
              </div>
              <div class="mmmm-graph-wrap">
                <canvas id="mmmm-graph" aria-label="World map of beings connected by shared recorded words" aria-describedby="mmmm-map-hint"></canvas>
                <div class="mmmm-map-legend" role="list" aria-label="World map legend">
                  <span class="mmmm-legend-item" role="listitem" title="online being" aria-label="online being"><span class="mmmm-legend-being is-online" aria-hidden="true"></span>online</span>
                  <span class="mmmm-legend-item" role="listitem" title="offline being" aria-label="offline being"><span class="mmmm-legend-being" aria-hidden="true"></span>offline</span>
                  <span class="mmmm-legend-item" role="listitem" title="your being" aria-label="your being"><span class="mmmm-legend-being is-self" aria-hidden="true"></span>you</span>
                  <span class="mmmm-legend-item" role="listitem" title="waiting room" aria-label="waiting room"><span class="mmmm-legend-room is-waiting" aria-hidden="true"></span>waiting room</span>
                  <span class="mmmm-legend-item" role="listitem" title="active room" aria-label="active room"><span class="mmmm-legend-room is-active" aria-hidden="true"></span>active room</span>
                  <span class="mmmm-legend-item" role="listitem" title="full room" aria-label="full room"><span class="mmmm-legend-room is-full" aria-hidden="true"></span>full room</span>
                  <span class="mmmm-legend-item" role="listitem" title="shared recorded match" aria-label="shared recorded match"><span class="mmmm-legend-link" aria-hidden="true"></span>shared matches</span>
                </div>
                <p class="mmmm-map-hint" id="mmmm-map-hint">drag to pan · scroll or pinch to zoom · select a link to inspect</p>
                <div class="mmmm-map-tools">
                  <button type="button" data-action="map-zoom-out" aria-label="zoom out">−</button>
                  <button type="button" data-action="recenter-world" aria-label="recenter on you">◎</button>
                  <button type="button" data-action="map-zoom-in" aria-label="zoom in">+</button>
                </div>
                <div class="mmmm-graph-overlay" data-region="graph-overlay"></div>
              </div>
            </div>
          </section>

          <section class="mmmm-room-view" id="mmmm-room" data-region="room" hidden></section>
          <button
            class="mmmm-drawer-tab"
            type="button"
            data-action="toggle-room-drawer"
            data-region="drawer-tab"
            aria-controls="mmmm-room"
            aria-expanded="false"
            hidden
          ><span data-region="drawer-tab-label">lobby</span></button>
        </main>

        <footer class="mmmm-footer">
          <span>No accounts. No passwords. Just play.</span>
          <span><a href="/internet/">the internet base</a></span>
        </footer>

        <div class="mmmm-notices" data-region="notices" aria-live="polite"></div>
        <div class="mmmm-dialog-root" data-region="dialog"></div>
      </div>
    `;

    const canvas = this.root.querySelector<HTMLCanvasElement>('#mmmm-graph');
    if (canvas) {
      this.graph = new WorldMap(canvas, {
        onSelectBeing: (beingId) => this.openBeing(beingId),
        onSelectRoom: (roomId) => this.selectRoom(roomId),
        onSelectLink: (a, b) => this.openConnection(a, b),
      });
    }
    this.root.addEventListener('click', this.handleClick);
    this.root.addEventListener('submit', this.handleSubmit);
    this.root.addEventListener('input', this.handleInput);
    this.root.addEventListener('toggle', this.handleHistoryToggle, true);
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('hashchange', this.handleHashChange);
    window.addEventListener('resize', this.handleViewportChange);
    window.visualViewport?.addEventListener('resize', this.handleViewportChange);
  }

  /** Keep the map animation in step with the narrow-screen room layout. */
  private readonly handleViewportChange = (): void => {
    this.graph?.setVisible(this.mapVisible());
  };

  /** The map is hidden while a narrow screen shows only the open room. */
  private mapVisible(): boolean {
    return this.lobbyView() === 'map' && (!this.active || this.roomMinimized);
  }

  /** The lobby shows either the home column or the player map page (#map). */
  private lobbyView(): 'home' | 'map' {
    return window.location.hash === '#map' ? 'map' : 'home';
  }

  private handleHashChange = (): void => {
    this.graphDirty = true;
    this.dirty = true;
    this.render();
    window.scrollTo(0, 0);
  };

  private startMesh(): void {
    if (!this.mask) return;
    this.mesh = new MeshManager(this.mask, {
      budget: this.budget,
      bootstrapUrl: resolveBootstrapUrl(),
      isVerified: () => true,
      isBanned: (humanId) => this.isBanned(humanId),
      verifiedOnlySignalling: () => false,
      isBusy: () => false,
      onEnvelope: (value) => void this.handleMeshEnvelope(value),
      onStatus: (status) => this.handleStatus(status),
      onPeers: (peers) => this.handlePeers(peers),
      onTraffic: () => undefined,
      onSeedEvents: (value) => this.handleSeedEvents(value),
      onRoutes: () => {
        this.dirty = true;
        this.render();
      },
      onPath: () => {
        this.dirty = true;
        this.render();
      },
      acceptGameTraffic: true,
    });
    this.mesh.start();
  }

  private startTimers(): void {
    this.tickTimer = window.setInterval(() => this.tick(), TICK_MS);
    this.pingTimer = window.setInterval(() => this.sendPing(), PING_INTERVAL_MS);
    this.noticeTimer = window.setInterval(() => {
      const cutoff = Date.now() - 5_000;
      if (this.notices.some((notice) => notice.at < cutoff)) {
        this.notices = this.notices.filter((notice) => notice.at >= cutoff);
        this.dirty = true;
        this.render();
      }
    }, 1_000);
  }

  private tick(): void {
    this.now = Date.now();
    this.pruneRooms();
    this.prunePresence();
    if (this.now - this.lastClaimPrune >= 30_000) {
      this.lastClaimPrune = this.now;
      this.pruneClaims();
    }
    if (this.active) {
      this.updateRoster();
      this.advanceGame();
      this.maybeRefreshRoom();
    }
    if (this.practice) this.tickPractice();
    this.audio?.tick();
    if (this.now - this.lastRosterTick >= ROSTER_INTERVAL_MS && this.active && !this.active.dead) {
      this.lastRosterTick = this.now;
      void this.publishRoster();
    }
    if (this.now - this.lastSeedCheck >= 5_000) {
      this.lastSeedCheck = this.now;
      if (this.mesh?.seedConnected) this.mesh.requestSeedEvents();
    }
    this.maybeJoinInvitedRoom();
    this.maybeRejoinRoom();
    this.maybeAutoEnterRoom();
    if (this.holdRoomForInvite && this.active && !this.active.dead) {
      this.holdRoomForInvite = false;
      this.inviteHoldRoomId = this.active.config.roomId;
      this.dirty = true;
    }
    this.maybeAutoMoveRoom();
    if (this.now - this.lastGraphTick >= 1_000) {
      this.lastGraphTick = this.now;
      this.graphDirty = true;
    }
    const second = Math.floor(this.now / 1_000);
    if (this.dirty) {
      this.lastSecond = second;
      this.render();
    } else if (second !== this.lastSecond) {
      this.lastSecond = second;
      this.updateClock();
    }
  }

  private updateClock(): void {
    if (this.practice) {
      this.updatePracticeClock();
      return;
    }
    const timer = this.root.querySelector<HTMLElement>('[data-room-timer]');
    const game = this.active?.game;
    if (timer && game) {
      const seconds = this.phaseTimer(game);
      timer.innerHTML = `${seconds}<small>s</small>`;
      timer.dataset.digits = String(String(seconds).length);
      timer.classList.toggle('is-urgent', seconds <= 5);
    }
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-room-countdown]')) {
      if (!game) continue;
      const until =
        node.dataset.roomCountdown === 'reveal'
          ? game.revealEnd
          : node.dataset.roomCountdown === 'result'
            ? game.resultUntil
            : node.dataset.roomCountdown === 'timeout'
              ? roundTimeoutAt(game.roundStartedAt)
              : game.finalUntil;
      node.textContent = `${Math.max(0, Math.ceil((until - this.now) / 1000))}s`;
    }
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-event-countdown]')) {
      const id = node.dataset.eventCountdown;
      const event = this.events?.events.find((entry) => entry.id === id);
      if (!event) continue;
      const live = isEventLive(event, this.now);
      node.textContent = live
        ? `ends in ${formatEventCountdown(event.endsAt, this.now)}`
        : `starts in ${formatEventCountdown(event.startsAt, this.now)}`;
    }
    const eventState = (this.events?.events ?? [])
      .map((event) => `${event.id}:${isEventLive(event, this.now) ? 1 : 0}`)
      .join(',');
    if (eventState !== this.lastEventState) {
      this.lastEventState = eventState;
      this.dirty = true;
      this.render();
    }
  }

  private pruneRooms(): void {
    let changed = false;
    for (const [roomId, room] of this.rooms) {
      if (this.now - room.createdAt > ROOM_ANNOUNCEMENT_TTL_MS) {
        this.rooms.delete(roomId);
        changed = true;
      }
    }
    if (changed) this.graphDirty = true;
  }

  private prunePresence(): void {
    let changed = false;
    for (const [beingId, lastSeen] of this.presence) {
      if (lastSeen + PRESENCE_MS <= this.now) {
        this.presence.delete(beingId);
        changed = true;
      }
    }
    if (changed) {
      this.dirty = true;
      this.graphDirty = true;
    }
  }

  private recordPresence(beingId: string, seenAt: number): void {
    if (!this.mask || beingId === this.mask.humanId) return;
    const previous = this.presence.get(beingId) ?? 0;
    if (seenAt <= previous) return;
    this.presence.set(beingId, seenAt);
    this.graphDirty = true;
    if (this.presence.size > MAX_ONLINE_BEINGS) {
      let oldestId: string | null = null;
      let oldestSeen = Number.POSITIVE_INFINITY;
      for (const [id, lastSeen] of this.presence) {
        if (lastSeen < oldestSeen) {
          oldestSeen = lastSeen;
          oldestId = id;
        }
      }
      if (oldestId) this.presence.delete(oldestId);
    }
    this.dirty = true;
  }

  /**
   * Beings that are not people: the seed (and anything else that announces
   * itself untrustable) and players this browser has banned. The online
   * counter and the world map both leave them out.
   */
  private isHiddenBeing(beingId: string): boolean {
    return (
      beingId === this.mesh?.seedBeingId ||
      this.untrustable.has(beingId) ||
      this.isBanned(beingId)
    );
  }

  private onlineBeingCount(): number {
    if (!this.mask) return 0;
    let count = 1;
    for (const [beingId, lastSeen] of this.presence) {
      if (beingId === this.mask.humanId || this.isHiddenBeing(beingId)) continue;
      if (lastSeen + PRESENCE_MS > this.now) count += 1;
    }
    return count;
  }

  private sendPing(): void {
    if (!this.mask) return;
    void createEnvelope(this.mask, { type: 'PING' })
      .then((envelope) => this.mesh?.publish(envelope))
      .catch(() => undefined);
  }

  private pruneClaims(): void {
    let changed = false;
    for (const [roomId, byRoom] of this.claims) {
      for (const [beingId, state] of byRoom) {
        if (this.now - state.claim.observedAt > 5 * 60_000) {
          byRoom.delete(beingId);
          changed = true;
        }
      }
      if (byRoom.size === 0) this.claims.delete(roomId);
    }
    if (changed) this.graphDirty = true;
  }

  private isBanned(beingId: string): boolean {
    return beingId !== this.mesh?.seedBeingId && this.bans.has(beingId);
  }

  private async reloadBans(): Promise<void> {
    try {
      const records = await loadBans();
      const next = new Map(records.map((ban) => [ban.humanId, ban]));
      const added = [...next.keys()].filter((beingId) => !this.bans.has(beingId));
      this.bans = next;
      for (const beingId of added) this.applyBanState(beingId);
      this.dirty = true;
      this.graphDirty = true;
      this.render();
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

  private async banBeing(beingId: string): Promise<void> {
    if (
      beingId === this.mask?.humanId ||
      this.localMaskIds.has(beingId) ||
      beingId === this.mesh?.seedBeingId
    ) {
      this.showNotice("That player can't be muted from here.");
      return;
    }
    if (this.isBanned(beingId)) return;
    if (this.bans.size >= MAX_BANS) {
      this.showNotice('Your muted list is full. Unmute someone first.');
      return;
    }
    const publicKey =
      this.beingKeys.get(beingId) ??
      [...this.claims.values()]
        .map((claims) => claims.get(beingId)?.publicKey)
        .find((key) => Boolean(key)) ??
      this.records
        .flatMap((record) => record.envelopes)
        .find((envelope) => envelope.author === beingId)?.publicKey;
    if (!publicKey) {
      this.showNotice('That player is no longer available to mute.');
      return;
    }
    const bannedAt = Date.now();
    try {
      await saveBan({ humanId: beingId, publicKey, bannedAt });
    } catch {
      this.showNotice('Could not mute this player.');
      return;
    }
    this.bans.set(beingId, { humanId: beingId, publicKey, bannedAt });
    this.applyBanState(beingId);
    this.broadcastBanChange();
  }

  private async unbanBeing(beingId: string): Promise<void> {
    try {
      await deleteBan(beingId);
    } catch {
      this.showNotice('Could not unmute this player.');
      return;
    }
    this.bans.delete(beingId);
    this.broadcastBanChange();
    this.showNotice("Unmuted. You'll see them again next time they're online.");
    this.dirty = true;
    this.graphDirty = true;
    this.render();
  }

  private applyBanState(beingId: string): void {
    this.presence.delete(beingId);
    this.untrustable.delete(beingId);
    for (const byRoom of this.claims.values()) byRoom.delete(beingId);
    for (const [roomId, room] of [...this.rooms]) {
      if (room.author !== beingId) continue;
      this.rooms.delete(roomId);
      this.roomEnvelopes.delete(roomId);
    }
    for (const [digest, pending] of [...this.pendingRecords]) {
      if (pending.from === beingId) this.pendingRecords.delete(digest);
    }
    if (this.selectedBeingId === beingId) {
      this.selectedBeingId = null;
      this.modal = null;
    }
    if (this.selectedPair && (this.selectedPair.a === beingId || this.selectedPair.b === beingId)) {
      this.selectedPair = null;
      this.modal = null;
    }
    if (this.active && !this.active.dead) {
      this.excludeBannedFromLiveGame(beingId);
      this.updateRoster();
    }
    this.mesh?.refreshSignallingPolicy();
    this.dirty = true;
    this.graphDirty = true;
    this.showNotice("Muted. You won't see or play with them.");
    this.render();
  }

  private excludeBannedFromLiveGame(beingId: string): void {
    const game = this.active?.game;
    if (!game) return;
    game.seals.delete(beingId);
    game.reveals.delete(beingId);
    game.roundPlayers = game.roundPlayers.filter((player) => player !== beingId);
    if (game.phase === 'think') this.recomputeThinkEnd();
    this.dirty = true;
  }

  private async handleMeshEnvelope(value: unknown): Promise<void> {
    const envelope = await verifyEnvelope(value);
    if (!envelope || !isNotFromFuture(envelope)) return;
    if (this.isBanned(envelope.author)) return;
    this.beingKeys.set(envelope.author, envelope.publicKey);
    if (envelope.type === 'PING') {
      if (envelope.payload.type === 'PING' && envelope.payload.untrustable === true) {
        this.untrustable.add(envelope.author);
      } else {
        this.untrustable.delete(envelope.author);
      }
      this.recordPresence(envelope.author, envelope.createdAt);
      return;
    }
    if (envelope.type !== 'MMMM') return;
    await this.handleGameEnvelope(envelope, false);
  }

  private async handleGameEnvelope(envelope: Envelope, local: boolean): Promise<void> {
    if (this.isBanned(envelope.author)) return;
    const game = gameFromEnvelope(envelope);
    if (!game) return;
    if (game.kind === 'room') {
      await this.handleRoom(envelope, game);
      return;
    }
    if (game.kind === 'roster') {
      this.handleRoster(envelope, game);
      return;
    }
    if (game.kind === 'record-offer') {
      await this.handleRecordOffer(envelope, game);
      return;
    }
    if (game.kind === 'record-request') {
      await this.handleRecordRequest(envelope, game);
      return;
    }
    if (game.kind === 'record-chunk') {
      this.handleRecordChunk(envelope, game);
      return;
    }
    if (game.kind === 'record-sign') {
      await this.handleRecordSign(envelope, game);
      return;
    }
    if (game.kind === 'record-decline') {
      this.handleRecordDecline(envelope, game);
      return;
    }
    if (!this.active && this.savedRoomId === game.roomId) {
      this.maybeRejoinRoom();
    }
    if (!this.active || this.active.config.roomId !== game.roomId) {
      // The seed replays a room's traffic once, at connection. Keep the game
      // part until the player actually joins, otherwise a fresh join can miss
      // the start and wait for a round that already began.
      this.rememberRoomGame(game, envelope);
      return;
    }
    if (!this.active.dead) {
      // Keep the active room's game traffic too, for the whole game. Before
      // the game is rebuilt, a replayed round-start can arrive ahead of the
      // roster claims that let adoption verify it. During the game, a player
      // who leaves and comes back in the same page load gets no seed replay:
      // without every round-start here, the rejoin rebuilt only the first
      // game-start and sat on "Get ready" while the others waited for its seal.
      this.rememberRoomGame(game, envelope);
    }
    if (game.kind === 'audio-state') {
      this.audio?.handleState(envelope.author, game, envelope.createdAt);
      return;
    }
    if (game.kind === 'audio-signal') {
      this.audio?.handleSignal(envelope.author, game);
      return;
    }
    if (game.kind === 'game-start') {
      await this.handleGameStart(envelope, game, local);
      return;
    }
    if (game.kind === 'round-start') {
      this.handleRoundStart(envelope, game);
      return;
    }
    if (game.kind === 'seal') {
      this.handleSeal(envelope, game);
      return;
    }
    if (game.kind === 'reveal') {
      await this.handleReveal(envelope, game);
      return;
    }
    if (game.kind === 'game-end') {
      await this.handleGameEnd(envelope, game);
    }
  }

  private async handleRoom(envelope: Envelope, payload: RoomPayload): Promise<void> {
    const existing = this.rooms.get(payload.roomId);
    if (
      existing &&
      (existing.maxPlayers !== payload.maxPlayers ||
        existing.pointsTarget !== payload.pointsTarget ||
        existing.audio !== payload.audio)
    ) {
      return;
    }
    if (existing && existing.createdAt >= envelope.createdAt) return;
    const record: RoomAnnouncement = {
      ...payload,
      author: envelope.author,
      publicKey: envelope.publicKey,
      createdAt: envelope.createdAt,
      envelopeId: `${envelope.author}:${envelope.createdAt}`,
    };
    if (!this.rooms.has(payload.roomId) && this.rooms.size >= MAX_ROOMS) {
      const activeId = this.active?.config.roomId;
      const oldest = [...this.rooms.entries()]
        .filter(([roomId]) => roomId !== activeId)
        .sort((left, right) => left[1].createdAt - right[1].createdAt)[0];
      if (oldest) {
        this.rooms.delete(oldest[0]);
        this.roomEnvelopes.delete(oldest[0]);
      }
    }
    this.rooms.set(payload.roomId, record);
    this.roomEnvelopes.set(payload.roomId, envelope);
    if (this.active?.config.roomId === payload.roomId) {
      this.active.config = record;
      this.active.roomEnvelope = envelope;
    }
    // Seed replay sends the room announcement before its cached game traffic.
    // Join immediately so the following game envelopes are not dropped while
    // waiting for the next tick.
    if (!this.active && this.savedRoomId === payload.roomId) {
      this.maybeRejoinRoom();
    }
    this.graphDirty = true;
    this.dirty = true;
  }

  private handleRoster(envelope: Envelope, payload: RosterClaim): void {
    const now = this.now;
    if (now - envelope.createdAt > 5 * 60_000) return;
    if (this.isBanned(envelope.author)) return;
    const claim: RosterClaim = {
      ...payload,
      players: payload.players.filter((player) => !this.isBanned(player)),
    };
    let byRoom = this.claims.get(claim.roomId);
    if (!byRoom) {
      byRoom = new Map();
      this.claims.set(claim.roomId, byRoom);
    }
    const existing = byRoom.get(envelope.author);
    if (existing && existing.claim.observedAt >= claim.observedAt) return;
    const receivedAt = Date.now();
    const continuing = Boolean(
      existing && receivedAt - existing.receivedAt <= ROSTER_LIVE_MS,
    );
    byRoom.set(envelope.author, {
      claim,
      publicKey: envelope.publicKey,
      createdAt: envelope.createdAt,
      receivedAt,
      firstReceivedAt: continuing ? existing!.firstReceivedAt : receivedAt,
    });
    if (byRoom.size > MAX_ROOM_CLAIMS) {
      const oldest = [...byRoom.entries()].sort(
        (left, right) => left[1].claim.observedAt - right[1].claim.observedAt,
      )[0];
      if (oldest) byRoom.delete(oldest[0]);
    }
    if (this.active?.config.roomId === claim.roomId) {
      this.updateRoster();
      this.considerRoomPeers();
    }
    this.graphDirty = true;
    this.dirty = true;
  }

  private async handleGameStart(
    envelope: Envelope,
    payload: GameStartPayload,
    local: boolean,
  ): Promise<void> {
    const room = this.active;
    if (!room || room.dead || room.config.roomId !== payload.roomId) return;
    const players = payload.players.filter((player) => !this.isBanned(player));
    if (players.length < 2) return;
    if (players.length > room.config.maxPlayers) return;
    const trusted = this.trustedStartRoster(room);
    if (!trusted.has(envelope.author)) return;
    if (!players.includes(envelope.author)) return;
    if (!players.every((player) => trusted.has(player))) return;
    if (room.game) {
      // A reload can replay the next game-start while the previous game is
      // still on its final board. Move to the live game instead of stalling.
      if (room.game.gameId === payload.gameId || room.game.phase !== 'final') return;
      if (!room.game.record) {
        void this.saveGameRecordIfNeeded(room.game.final?.reason ?? 'target', true);
      }
      room.game = null;
    }
    const totals = new Map<string, number>();
    for (const player of players) totals.set(player, 0);
    room.game = {
      gameId: payload.gameId,
      players,
      startedAt: payload.startedAt,
      round: 0,
      roundPlayers: [...players],
      roundStartedAt: 0,
      phase: 'waiting',
      thinkEnd: 0,
      revealEnd: 0,
      resultUntil: 0,
      finalUntil: 0,
      seals: new Map(),
      reveals: new Map(),
      localSeal: null,
      localSealEnvelope: null,
      localRevealEnvelope: null,
      localRevealPublished: false,
      lastSealRetry: 0,
      lastRevealRetry: 0,
      totals,
      roundResult: null,
      rounds: [],
      waitingShown: false,
      envelopes: [stripRelayReceipts(envelope)],
      final: null,
      pendingEnd: null,
      endedAt: null,
      record: null,
      endPublished: false,
      nextRoundAttempted: 0,
      splitPending: false,
    };
    room.absentSince.clear();
    room.starting = false;
    this.addGameEnvelope(envelope);
    this.dirty = true;
    if (local) {
      void this.publishRoster();
    }
  }

  private handleRoundStart(envelope: Envelope, payload: RoundStartPayload): void {
    const room = this.active;
    if (!room || room.dead || room.config.roomId !== payload.roomId) return;
    const players = payload.players.filter((player) => !this.isBanned(player));
    if (players.length < 2 || players.length > room.config.maxPlayers) return;
    const trusted = this.trustedStartRoster(room);
    if (!trusted.has(envelope.author)) return;
    if (!players.includes(envelope.author)) return;
    const allowed = new Set(trusted);
    if (room.game?.gameId === payload.gameId) {
      for (const player of room.game.players) allowed.add(player);
    } else {
      // Adoption and game rollover: a confirmed claim that names this game can
      // also name a player in its exit grace. The author still has to be
      // confirmed, so an outsider cannot use this to inject a roster.
      for (const { beingId, claim } of this.liveRemoteClaimEntries(room.config.roomId)) {
        if (!trusted.has(beingId) || claim.gameId !== payload.gameId) continue;
        for (const player of claim.players) allowed.add(player);
      }
    }
    if (!players.every((player) => allowed.has(player))) return;
    let game = room.game;
    if (!game) {
      // A game-start can age out of the relay cache while the game is still
      // live. Join the current game from a signed round-start when room-mates
      // confirm that game ID.
      if (!this.liveRemoteGames(room.config.roomId, null).has(payload.gameId)) return;
      this.adoptRemoteGame(room, payload, envelope.createdAt);
      game = room.game;
      if (!game) return;
    } else if (game.gameId !== payload.gameId) {
      // The room moved on to a new game while this client was away.
      if (game.phase !== 'final' || envelope.createdAt < game.finalUntil) return;
      if (!this.liveRemoteGames(room.config.roomId, null).has(payload.gameId)) return;
      if (!game.record) void this.saveGameRecordIfNeeded(game.final?.reason ?? 'target', true);
      room.game = null;
      this.adoptRemoteGame(room, payload, envelope.createdAt);
      game = room.game;
      if (!game) return;
    }
    if (game.phase === 'final') return;
    if (game.round > 0 && payload.round <= game.round) return;
    // A faster peer can publish the next round before this client's five-second
    // reveal window closes, or a reload can replay several rounds at once.
    // Close and score the current round first so its words and points enter the
    // history instead of being skipped.
    if (payload.round > game.round && game.round > 0) {
      this.finalizePreviousRound(game);
      if (this.active?.game?.phase === 'final') return;
    }
    for (const player of players) {
      if (!game.players.includes(player)) {
        game.players.push(player);
        game.totals.set(player, 0);
      }
    }
    game.round = payload.round;
    game.roundPlayers = players;
    game.roundStartedAt = envelope.createdAt;
    game.phase = 'think';
    game.thinkEnd = envelope.createdAt + THINK_BASE_MS;
    game.revealEnd = 0;
    game.resultUntil = 0;
    game.finalUntil = 0;
    game.seals.clear();
    game.reveals.clear();
    game.localSeal = null;
    game.localSealEnvelope = null;
    game.localRevealEnvelope = null;
    game.localRevealPublished = false;
    game.lastSealRetry = 0;
    game.lastRevealRetry = 0;
    game.roundResult = null;
    game.waitingShown = false;
    game.nextRoundAttempted = 0;
    this.restoreSavedSeal(room, game);
    this.addGameEnvelope(envelope);
    this.dirty = true;
    if (this.mask && players.includes(this.mask.humanId)) {
      void this.publishRoster();
    }
  }

  /**
   * Score a round that finished while this client was catching up. If two
   * seals are held, publish the local reveal first; a round with missing
   * traffic is left unscored rather than inventing a result.
   */
  private finalizePreviousRound(game: LiveGame): void {
    if (game.round <= 0) return;
    if (game.rounds.some((round) => round.round === game.round)) return;
    if (game.phase === 'think' && roundHasMinimumSeals(game.seals.size)) {
      this.endThink();
    }
    if (game.phase === 'reveal') this.computeResult();
  }

  /** Rebuild a live game from a signed round-start when its start is gone. */
  private adoptRemoteGame(
    room: ActiveRoomState,
    payload: RoundStartPayload,
    startedAt: number,
  ): void {
    const players = payload.players.filter((player) => !this.isBanned(player));
    if (players.length < 2) return;
    const totals = new Map<string, number>();
    for (const player of players) totals.set(player, 0);
    room.game = {
      gameId: payload.gameId,
      players: [...players],
      startedAt,
      round: 0,
      roundPlayers: [...players],
      roundStartedAt: 0,
      phase: 'waiting',
      thinkEnd: 0,
      revealEnd: 0,
      resultUntil: 0,
      finalUntil: 0,
      seals: new Map(),
      reveals: new Map(),
      localSeal: null,
      localSealEnvelope: null,
      localRevealEnvelope: null,
      localRevealPublished: false,
      lastSealRetry: 0,
      lastRevealRetry: 0,
      totals,
      roundResult: null,
      rounds: [],
      waitingShown: false,
      envelopes: [],
      final: null,
      pendingEnd: null,
      endedAt: null,
      record: null,
      endPublished: false,
      nextRoundAttempted: 0,
      splitPending: false,
    };
    room.absentSince.clear();
    this.dirty = true;
  }

  private handleSeal(envelope: Envelope, payload: SealPayload): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || game.phase !== 'think' || game.gameId !== payload.gameId) return;
    if (game.round !== payload.round || !game.roundPlayers.includes(envelope.author)) return;
    if (game.seals.has(envelope.author)) return;
    game.seals.set(envelope.author, {
      author: envelope.author,
      commitment: payload.commitment,
      createdAt: envelope.createdAt,
    });
    this.addGameEnvelope(envelope);
    this.recomputeThinkEnd();
    this.dirty = true;
  }

  private async handleReveal(envelope: Envelope, payload: RevealPayload): Promise<void> {
    const room = this.active;
    const game = room?.game;
    if (
      !room ||
      !game ||
      (game.phase !== 'think' && game.phase !== 'reveal') ||
      game.gameId !== payload.gameId
    ) {
      return;
    }
    if (game.round !== payload.round || !game.roundPlayers.includes(envelope.author)) return;
    if (game.reveals.has(envelope.author)) return;
    const seal = game.seals.get(envelope.author);
    if (!seal) {
      return;
    }
    const expected = await commitmentFor(
      payload.roomId,
      payload.gameId,
      payload.round,
      payload.word,
      payload.nonce,
    );
    if (expected !== seal.commitment) {
      return;
    }
    game.reveals.set(envelope.author, {
      author: envelope.author,
      word: payload.word,
      nonce: payload.nonce,
      createdAt: envelope.createdAt,
    });
    this.addGameEnvelope(envelope);
    this.dirty = true;
  }

  private async handleGameEnd(envelope: Envelope, payload: GameEndPayload): Promise<void> {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || game.gameId !== payload.gameId) return;
    const trusted = this.trustedStartRoster(room);
    if (!trusted.has(envelope.author)) return;
    if (!game.players.includes(envelope.author)) return;
    if (!payload.scores.every((entry) => game.players.includes(entry.beingId))) return;
    if (payload.winner !== null && !game.players.includes(payload.winner)) return;
    if (payload.reason === 'abandoned') {
      if (game.final?.reason !== 'target') {
        await this.markRoomDead('abandoned', game, payload.scores);
      }
      return;
    }
    if (game.final?.reason === 'abandoned') return;
    const roundFinalized = game.rounds.some((round) => round.round === game.round);
    const canFinishLocalRound =
      game.phase === 'reveal' ||
      (game.phase === 'think' && roundHasMinimumSeals(game.seals.size));
    if (!roundFinalized && game.round > 0 && canFinishLocalRound) {
      // The starter can publish the final scores before this peer has closed
      // its own reveal window. Keep the signed end and finish the round first
      // so the game history does not vanish on the receiving peer.
      game.pendingEnd = payload;
      this.addGameEnvelope(envelope);
      if (game.phase === 'think') {
        this.endThink();
        // Leave a moment for the local reveal to echo through the mesh.
        game.revealEnd = this.now + 1_000;
      }
      if (
        game.phase === 'reveal' &&
        (this.now >= game.revealEnd || game.reveals.size >= game.roundPlayers.length)
      ) {
        this.computeResult();
      } else {
        this.dirty = true;
      }
      return;
    }
    game.phase = 'final';
    game.endedAt = envelope.createdAt;
    game.finalUntil = envelope.createdAt + FINAL_PAUSE_MS;
    game.final = {
      winner: payload.winner,
      totals: payload.scores,
      reason: 'target',
    };
    game.splitPending =
      game.splitPending || canSplitRoom(room.config.maxPlayers, room.confirmed.length);
    for (const entry of payload.scores) {
      game.totals.set(entry.beingId, entry.total);
    }
    this.addGameEnvelope(envelope);
    await this.saveGameRecordIfNeeded('target', true);
    this.clearSavedSealForGame(game);
    this.dirty = true;
  }

  private recomputeThinkEnd(): void {
    const game = this.active?.game;
    if (!game || game.phase !== 'think') return;
    const timing = computeThinkTiming(
      game.roundStartedAt,
      game.roundPlayers,
      [...game.seals.values()].map((seal) => ({
        author: seal.author,
        createdAt: seal.createdAt,
      })),
    );
    game.thinkEnd = timing.thinkEnd;
    if (timing.allSubmitted) {
      game.thinkEnd = Math.max(game.roundStartedAt, timing.thinkEnd);
    }
  }

  private advanceGame(): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || room.dead) return;
    // A reload receives cached game traffic before the live roster confirms.
    // Hold the local clock so replay cannot close or abandon the room.
    if (this.now < room.syncingUntil) return;
    // A reload can briefly drop the room to one confirmed peer. Keep running
    // while the game roster still holds that peer's exit grace instead of
    // freezing the round until the room is actually abandoned.
    if (this.gameRoster(room).length < 2) return;
    // The room has already moved past this round. Wait for the signed
    // round-start instead of timing out or advancing from partial traffic.
    const remoteRound =
      game.phase === 'final' ? null : this.liveRemoteRound(room.config.roomId, game.gameId);
    if (remoteRound !== null && remoteRound > game.round) return;
    if (game.phase === 'waiting') {
      this.maybeStartRound();
      return;
    }
    if (game.phase === 'think') {
      if (game.localSealEnvelope && this.now - game.lastSealRetry >= 1_000) {
        game.lastSealRetry = this.now;
        void this.mesh?.publish(game.localSealEnvelope);
      }
      // The clients that started this round own its timeout. A rejoining
      // client with partial traffic must never close the live room.
      if (
        game.roundStartedAt >= room.joinedAt &&
        roundTimedOut(game.roundStartedAt, game.seals.size, this.now)
      ) {
        void this.timeoutRound(game);
        return;
      }
      if (!roundHasMinimumSeals(game.seals.size) && this.now >= game.thinkEnd && !game.waitingShown) {
        game.waitingShown = true;
        this.dirty = true;
      }
      if (roundHasMinimumSeals(game.seals.size) && this.now >= game.thinkEnd) this.endThink();
      return;
    }
    if (game.phase === 'reveal') {
      if (game.localRevealEnvelope && this.now - game.lastRevealRetry >= 1_000) {
        game.lastRevealRetry = this.now;
        void this.mesh?.publish(game.localRevealEnvelope);
      }
      if (this.now >= game.revealEnd) this.computeResult();
      return;
    }
    if (game.phase === 'result') {
      if (this.now >= game.resultUntil) this.maybeStartRound();
      return;
    }
    if (game.phase === 'final') {
      if (this.now >= game.finalUntil) this.finishFinal();
    }
  }

  private endThink(): void {
    const game = this.active?.game;
    if (!game || game.phase !== 'think' || !roundHasMinimumSeals(game.seals.size)) return;
    game.phase = 'reveal';
    game.revealEnd = Math.max(this.now, game.thinkEnd) + REVEAL_WINDOW_MS;
    if (game.localSeal && !game.localRevealPublished && this.mask) {
      game.localRevealPublished = true;
      const reveal: RevealPayload = {
        kind: 'reveal',
        roomId: this.active!.config.roomId,
        gameId: game.gameId,
        round: game.round,
        word: game.localSeal.word,
        nonce: game.localSeal.nonce,
      };
      void this.sendGame(reveal, true).then((envelope) => {
        if (envelope) game.localRevealEnvelope = envelope;
      });
    }
    this.dirty = true;
  }

  private computeResult(): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || game.phase !== 'reveal') return;
    const reveals = new Map<string, string>();
    for (const [author, reveal] of game.reveals) reveals.set(author, reveal.word);
    const result = scoreReveals(reveals);
    for (const player of game.roundPlayers) {
      const points = result.scores.get(player)?.points ?? 0;
      game.totals.set(player, (game.totals.get(player) ?? 0) + points);
    }
    const roundRecord: RoundRecord = {
      round: game.round,
      startedAt: game.roundStartedAt,
      players: [...game.roundPlayers],
      seals: [...game.seals.values()].map((seal) => ({
        author: seal.author,
        commitment: seal.commitment,
        createdAt: seal.createdAt,
      })),
      reveals: [...game.reveals.values()].map((reveal) => ({
        author: reveal.author,
        word: reveal.word,
        nonce: reveal.nonce,
        createdAt: reveal.createdAt,
      })),
      scores: game.roundPlayers.map((player) => {
        const score = result.scores.get(player);
        return {
          beingId: player,
          word: score?.word ?? '',
          matches: score?.matches ?? 0,
          characters: score?.characters ?? 0,
          points: score?.points ?? 0,
        };
      }),
    };
    game.rounds.push(roundRecord);
    this.rememberRoundReceipt(
      roundReceiptFromRound(
        room.config.roomId,
        game.gameId,
        roundRecord,
        Math.max(this.now, roundRecord.startedAt),
      ),
    );
    game.roundResult = result;
    const pendingEnd = game.pendingEnd;
    game.pendingEnd = null;
    if (pendingEnd) {
      for (const entry of pendingEnd.scores) game.totals.set(entry.beingId, entry.total);
    }
    const end = pendingEnd
      ? { ended: true, winner: pendingEnd.winner, totals: pendingEnd.scores }
      : gameWinner(game.totals, room.config.pointsTarget);
    if (end.ended) {
      game.phase = 'final';
      game.finalUntil = this.now + FINAL_PAUSE_MS;
      game.final = { winner: end.winner, totals: end.totals, reason: 'target' };
      game.splitPending = canSplitRoom(room.config.maxPlayers, room.confirmed.length);
      if (pendingEnd) {
        void this.saveGameRecordIfNeeded('target', true);
      } else {
        this.maybePublishGameEnd();
      }
    } else {
      // The reveal window already showed the result. The next round is due as
      // soon as the window closes; this short result phase covers relay delay.
      game.phase = 'result';
      game.resultUntil = this.now;
      this.maybeStartRound();
    }
    this.clearSavedSealForGame(game);
    this.dirty = true;
  }

  private maybeStartRound(): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || room.dead || room.confirmed.length < 2) return;
    const now = this.now;
    const baseAt =
      game.phase === 'result' ? game.resultUntil : game.phase === 'waiting' ? game.startedAt : 0;
    if (!baseAt) return;
    // Keep a recently-lost player in the next round so a reconnect can resume
    // without losing the round, but never let grace exceed the room capacity.
    const players = this.gameRoster(room);
    const self = this.mask!.humanId;
    if (!room.confirmed.includes(self) || !players.includes(self)) return;
    // The starter role follows the current confirmed roster, not a graced
    // absent seat, so a ghost cannot delay the round as its nominal starter.
    const lowest = lowestBeing(room.confirmed);
    if (!lowest) return;
    const delay = Math.min(4_000, canonicalRank(room.confirmed, self) * 2_000);
    if (lowest === self ? now < baseAt : now < baseAt + delay) return;
    if (game.nextRoundAttempted === game.round + 1) return;
    game.nextRoundAttempted = game.round + 1;
    const nextRound = game.round + 1;
    void this.sendGame(
      {
        kind: 'round-start',
        roomId: room.config.roomId,
        gameId: game.gameId,
        round: nextRound,
        players: [...players],
      } satisfies RoundStartPayload,
      true,
    );
  }

  private finishFinal(): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || game.phase !== 'final') return;
    if (room.confirmed.length < 2) {
      // A player lost near the final board gets the same exit grace before
      // the room is closed for good.
      if (this.gameRoster(room).length >= 2) return;
      void this.markRoomDead('abandoned', game, this.totalEntries(game));
      return;
    }
    if (
      game.final?.reason === 'target' &&
      game.splitPending &&
      canSplitRoom(room.config.maxPlayers, room.confirmed.length)
    ) {
      if (!room.splitting) {
        room.splitting = true;
        void this.splitRoom(room, game);
      }
      return;
    }
    if (!game.record) void this.saveGameRecordIfNeeded('target');
    room.game = null;
    room.absentSince.clear();
    room.confirmedSince = this.now - ROSTER_SETTLE_MS;
    this.maybeStartGame();
    this.dirty = true;
  }

  /**
   * A full room closes after its game and reopens as two smaller rooms. Every
   * peer derives the same child IDs and roster split from the confirmed roster,
   * so each client walks into its assigned room without another round of
   * discovery. Children gain two capacity slots and keep the parent's rules.
   */
  private async splitRoom(room: ActiveRoomState, game: LiveGame): Promise<void> {
    const [first, second] = splitRoster(room.confirmed);
    if (first.length < 2 || second.length < 2) {
      room.splitting = false;
      return;
    }
    const self = this.mask!.humanId;
    const index: 0 | 1 = first.includes(self) ? 0 : 1;
    let config: RoomConfig;
    try {
      config = await splitRoomConfig(room.config, index);
    } catch {
      room.splitting = false;
      this.showNotice('The room could not be split. It will try again after the final pause.');
      return;
    }
    if (this.active !== room) return;
    const childEnvelope = await this.publishRoom(config);
    if (!childEnvelope) {
      room.splitting = false;
      this.showNotice('The split room could not be announced.');
      return;
    }
    if (this.active !== room) return;
    await this.markRoomDead('target', game, this.totalEntries(game));
    if (this.active !== room) return;
    this.joinRoom(config.roomId, true);
    this.showNotice(
      `The full room split into ${first.length} and ${second.length} players. You joined a ${config.maxPlayers}-player room.`,
    );
  }

  private maybeStartGame(): void {
    const room = this.active;
    if (!room || room.game || room.dead || room.starting) return;
    if (this.now < room.syncingUntil) return;
    // A joiner can receive the current round before its game-start. Never
    // invent a second game while any live room-mate reports one.
    if (this.liveRemoteGames(room.config.roomId).size > 0) return;
    if (room.confirmed.length < 2) return;
    const self = this.mask!.humanId;
    if (!room.confirmed.includes(self)) return;
    const delay = Math.min(6_000, canonicalRank(room.confirmed, self) * 2_000);
    if (this.now - room.confirmedSince < ROSTER_SETTLE_MS + delay) return;
    if (this.now - room.lastGameStartAttempt < 2_000) return;
    room.starting = true;
    room.lastGameStartAttempt = this.now;
    const gameId = createGameId();
    void this.sendGame({
      kind: 'game-start',
      roomId: room.config.roomId,
      gameId,
      players: [...room.confirmed],
      startedAt: this.now,
    } satisfies GameStartPayload, true).finally(() => {
      if (room.starting) room.starting = false;
    });
  }

  private maybePublishGameEnd(): void {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || !game.final || game.endPublished) return;
    if (lowestBeing(game.players) !== this.mask!.humanId) return;
    game.endPublished = true;
    void this.sendGame(
      {
        kind: 'game-end',
        roomId: room.config.roomId,
        gameId: game.gameId,
        reason: 'target',
        scores: game.final.totals,
        winner: game.final.winner,
      } satisfies GameEndPayload,
      true,
    );
  }

  private async timeoutRound(game: LiveGame): Promise<void> {
    const room = this.active;
    if (
      !room ||
      room.dead ||
      game.phase !== 'think' ||
      roundHasMinimumSeals(game.seals.size)
    ) {
      return;
    }
    const roomId = room.config.roomId;
    game.endedAt = this.now;
    try {
      await this.markRoomDead('abandoned', game, this.totalEntries(game));
    } finally {
      // A timeout is a forced exit for every client, not a rematch.
      if (this.active?.config.roomId === roomId) this.leaveRoom(false);
      this.showNotice('Not enough beings answered. The room closed; no one was placed in another room.');
    }
  }

  private async markRoomDead(
    reason: 'target' | 'abandoned',
    game: LiveGame,
    scores: Array<{ beingId: string; total: number }>,
  ): Promise<void> {
    const room = this.active;
    if (!room || room.dead) return;
    this.audio?.disable();
    this.clearRoomMemory();
    room.dead = true;
    room.game = game;
    room.absentSince.clear();
    this.gameTraffic.clear(room.config.roomId);
    game.phase = 'final';
    if (!game.final || game.final.reason !== 'target') {
      game.final = { winner: null, totals: scores, reason };
    }
    game.finalUntil = this.now;
    await this.saveGameRecordIfNeeded(game.final.reason);
    const config = {
      roomId: room.config.roomId,
      maxPlayers: room.config.maxPlayers,
      pointsTarget: room.config.pointsTarget,
      audio: room.config.audio === true,
    };
    await saveDeadRoom({
      roomId: room.config.roomId,
      config,
      deadAt: this.now,
    });
    this.deadRooms.set(room.config.roomId, {
      roomId: room.config.roomId,
      config,
      deadAt: this.now,
    });
    this.graphDirty = true;
    this.dirty = true;
  }

  private totalEntries(game: LiveGame): Array<{ beingId: string; total: number }> {
    return [...game.totals].map(([beingId, total]) => ({ beingId, total }));
  }

  private trimRoundReceipts(): void {
    if (
      this.roundReceipts.length <= MAX_STORED_ROUND_RECEIPTS &&
      this.roundReceiptBytes <= MAX_STORED_ROUND_RECEIPT_BYTES
    ) {
      return;
    }
    this.roundReceipts.sort((left, right) => right.endedAt - left.endedAt);
    const kept: RoundReceipt[] = [];
    let bytes = 0;
    for (const receipt of this.roundReceipts) {
      const size = roundReceiptSize(receipt);
      if (
        kept.length >= MAX_STORED_ROUND_RECEIPTS ||
        bytes + size > MAX_STORED_ROUND_RECEIPT_BYTES
      ) {
        break;
      }
      kept.push(receipt);
      bytes += size;
    }
    this.roundReceipts = kept;
    this.roundReceiptBytes = bytes;
  }

  private rememberRoundReceipt(receipt: RoundReceipt): void {
    const previous = this.roundReceipts.find((entry) => entry.id === receipt.id);
    this.roundReceipts = [
      receipt,
      ...this.roundReceipts.filter((entry) => entry.id !== receipt.id),
    ];
    this.roundReceiptBytes += roundReceiptSize(receipt);
    if (previous) this.roundReceiptBytes -= roundReceiptSize(previous);
    this.trimRoundReceipts();
    this.historyDirty = true;
    this.graphDirty = true;
    this.dirty = true;
    void saveRoundReceipts([receipt]).catch(() => {
      this.showNotice('The round closeness record could not be saved locally.');
    });
  }

  /**
   * A final record carries the same rounds as the live receipts. Backfill any
   * receipt this browser did not observe live so closeness survives even when
   * the record is later trimmed from local storage.
   */
  private rememberRecordReceipts(record: GameRecord): void {
    const known = new Set(this.roundReceipts.map((entry) => entry.id));
    const missing = roundReceiptsFromRecord(record).filter((entry) => !known.has(entry.id));
    if (missing.length === 0) return;
    this.roundReceipts = [...missing, ...this.roundReceipts];
    this.roundReceiptBytes += missing.reduce(
      (sum, receipt) => sum + roundReceiptSize(receipt),
      0,
    );
    this.trimRoundReceipts();
    this.historyDirty = true;
    this.graphDirty = true;
    this.dirty = true;
    void saveRoundReceipts(missing).catch(() => undefined);
  }

  private async backfillRoundReceipts(): Promise<void> {
    const known = new Set(this.roundReceipts.map((entry) => entry.id));
    const missing = this.records
      .flatMap((record) => roundReceiptsFromRecord(record))
      .filter((entry) => !known.has(entry.id));
    if (missing.length === 0) return;
    this.roundReceipts = [...missing, ...this.roundReceipts];
    this.roundReceiptBytes += missing.reduce(
      (sum, receipt) => sum + roundReceiptSize(receipt),
      0,
    );
    this.trimRoundReceipts();
    this.historyDirty = true;
    await saveRoundReceipts(missing).catch(() => undefined);
  }

  private async saveGameRecordIfNeeded(
    reason: 'target' | 'abandoned',
    force = false,
  ): Promise<void> {
    const room = this.active;
    const game = room?.game;
    if (!room || !game) return;
    if (game.record && !force) return;
    if (reason === 'target' && game.rounds.length === 0) return;
    const existing = this.records.find(
      (entry) => entry.roomId === room.config.roomId && entry.gameId === game.gameId,
    );
    const body = {
      roomId: room.config.roomId,
      gameId: game.gameId,
      config: {
        roomId: room.config.roomId,
        maxPlayers: room.config.maxPlayers,
        pointsTarget: room.config.pointsTarget,
        audio: room.config.audio === true,
      },
      startedAt: game.startedAt,
      endedAt: game.endedAt ?? this.now,
      players: sortedRoster(game.players),
      rounds: game.rounds,
      scores: [...game.totals]
        .map(([beingId, total]) => ({ beingId, total }))
        .sort((left, right) => right.total - left.total || left.beingId.localeCompare(right.beingId)),
      winner: game.final?.winner ?? null,
      reason,
      envelopes: dedupeEnvelopes(game.envelopes),
    };
    try {
      const digest = await recordDigest(body);
      if (existing && existing.digest !== digest) {
        await deleteRecord(existing.digest).catch(() => undefined);
        this.records = this.records.filter((entry) => entry.digest !== existing.digest);
        this.historyDirty = true;
      }
      const record: GameRecord = {
        ...body,
        digest,
        signatures: existing?.digest === digest ? existing.signatures : [],
      };
      await saveRecord(record);
      this.rememberRecordReceipts(record);
      game.record = record;
      this.records = [record, ...this.records.filter((entry) => entry.digest !== digest)];
      this.historyDirty = true;
      this.graphDirty = true;
      this.dirty = true;
      this.maybeOfferRecord(record);
    } catch {
      this.showNotice('The game record could not be saved locally.');
    }
  }

  private maybeOfferRecord(record: GameRecord): void {
    if (this.offeredRecords.has(record.digest)) return;
    const signed = new Set(record.signatures.map((entry) => entry.author));
    const candidates = record.players
      .filter((player) => player !== this.mask!.humanId && !signed.has(player))
      .sort();
    if (candidates.length === 0) return;
    this.offeredRecords.add(record.digest);
    const target = candidates[0]!;
    this.debugLog('offer', record.digest.slice(0, 6), 'to', target.slice(0, 6), 'sigs', record.signatures.length);
    const summary = {
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      players: record.players,
      scores: record.scores,
      winner: record.winner,
    };
    const body = canonicalJson(recordBody(record));
    const bytes = new TextEncoder().encode(body);
    const chunkCount = Math.max(1, Math.ceil(bytes.length / RECORD_CHUNK_BYTES));
    void this.sendGame(
      {
        kind: 'record-offer',
        roomId: record.roomId,
        gameId: record.gameId,
        digest: record.digest,
        summary,
        signatures: record.signatures,
        bodySize: bytes.length,
        chunkCount,
        target,
      } satisfies RecordOfferPayload,
      false,
      target,
    );
  }

  private async handleRecordOffer(
    envelope: Envelope,
    offer: RecordOfferPayload,
  ): Promise<void> {
    if (offer.target !== this.mask!.humanId) return;
    // Only a player of the game asks another player of it to witness the
    // record. Anyone else would just make this client download and verify.
    if (
      !offer.summary.players.includes(envelope.author) ||
      !offer.summary.players.includes(this.mask!.humanId)
    ) {
      return;
    }
    const local = this.records.find((record) => record.digest === offer.digest);
    this.debugLog('offer-in', offer.digest.slice(0, 6), 'from', envelope.author.slice(0, 6), 'local', Boolean(local), 'sigs', offer.signatures.length);
    if (local) {
      await this.signAndForward(local, offer);
      return;
    }
    const now = Date.now();
    for (const [digest, entry] of this.pendingRecords) {
      if (now - entry.createdAt >= PENDING_RECORD_TTL_MS) this.pendingRecords.delete(digest);
    }
    this.pendingRecords.delete(offer.digest);
    while (this.pendingRecords.size >= MAX_PENDING_RECORDS) {
      const oldest = this.pendingRecords.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.pendingRecords.delete(oldest);
    }
    const pending: PendingRecord = {
      offer,
      from: envelope.author,
      chunks: new Map(),
      requested: false,
      count: offer.chunkCount,
      createdAt: now,
    };
    this.pendingRecords.set(offer.digest, pending);
    pending.requested = true;
    void this.sendGame({
      kind: 'record-request',
      roomId: offer.roomId,
      gameId: offer.gameId,
      digest: offer.digest,
      target: envelope.author,
    }, false, envelope.author);
  }

  private async handleRecordRequest(
    envelope: Envelope,
    request: { roomId: string; gameId: string; digest: string; target: string },
  ): Promise<void> {
    if (request.target !== this.mask!.humanId) return;
    const record = this.records.find((entry) => entry.digest === request.digest);
    if (!record) return;
    // Records go to the game's own players, and each copy is published to
    // the whole mesh, so a requester cannot turn a tiny request into
    // repeated half-megabyte broadcasts.
    if (!record.players.includes(envelope.author)) return;
    const now = Date.now();
    const serveKey = `${envelope.author}:${record.digest}`;
    const lastServed = this.recordServes.get(serveKey);
    if (lastServed !== undefined && now - lastServed < RECORD_SERVE_COOLDOWN_MS) return;
    for (const [key, at] of this.recordServes) {
      if (now - at >= RECORD_SERVE_COOLDOWN_MS) this.recordServes.delete(key);
    }
    if (this.recordServes.size >= MAX_RECORD_SERVES) return;
    this.recordServes.set(serveKey, now);
    const body = canonicalJson(recordBody(record));
    const bytes = new TextEncoder().encode(body);
    const chunks = Math.max(1, Math.ceil(bytes.length / RECORD_CHUNK_BYTES));
    if (chunks > 64) return;
    for (let index = 0; index < chunks; index += 1) {
      const slice = bytes.slice(index * RECORD_CHUNK_BYTES, (index + 1) * RECORD_CHUNK_BYTES);
      const data = bytesToBase64UrlLocal(slice);
      void this.sendGame({
        kind: 'record-chunk',
        roomId: request.roomId,
        gameId: request.gameId,
        digest: request.digest,
        index,
        count: chunks,
        data,
        target: envelope.author,
      }, false, envelope.author);
    }
  }

  private handleRecordChunk(
    envelope: Envelope,
    chunk: { digest: string; index: number; count: number; data: string; target: string },
  ): void {
    if (chunk.target !== this.mask!.humanId) return;
    const pending = this.pendingRecords.get(chunk.digest);
    if (!pending || pending.from !== envelope.author) return;
    if (chunk.index >= chunk.count) return;
    if (chunk.count !== pending.count) {
      // The sender's own chunking wins over the offer's estimate.
      pending.count = chunk.count;
      pending.chunks.clear();
    }
    pending.chunks.set(chunk.index, chunk.data);
    if (pending.chunks.size < pending.count) return;
    void this.finishPendingRecord(pending);
  }

  private async finishPendingRecord(pending: PendingRecord): Promise<void> {
    const data = [...pending.chunks.entries()]
      .sort((left, right) => left[0] - right[0])
      .map((entry) => entry[1])
      .join('');
    let bytes: Uint8Array;
    try {
      bytes = base64UrlToBytesLocal(data);
    } catch {
      this.pendingRecords.delete(pending.offer.digest);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      this.pendingRecords.delete(pending.offer.digest);
      return;
    }
    if (!isRecordRecord(body)) {
      this.pendingRecords.delete(pending.offer.digest);
      return;
    }
    const digest = await recordDigest(body);
    if (digest !== pending.offer.digest || body.roomId !== pending.offer.roomId) {
      this.pendingRecords.delete(pending.offer.digest);
      return;
    }
    const verification = await verifyRecordBody(body as RecordBody);
    if (!verification.ok) {
      this.debugLog(
        'verify-fail',
        pending.offer.digest.slice(0, 6),
        verification.reason,
        JSON.stringify(body.rounds),
        JSON.stringify(body.scores),
      );
      this.pendingRecords.delete(pending.offer.digest);
      void this.sendGame({
        kind: 'record-decline',
        roomId: pending.offer.roomId,
        gameId: pending.offer.gameId,
        digest: pending.offer.digest,
        reason: verification.reason.slice(0, 200),
        target: pending.from,
      }, false, pending.from);
      return;
    }
    const existing = this.records.find(
      (entry) => entry.roomId === body.roomId && entry.gameId === body.gameId,
    );
    const incoming: GameRecord = { ...body, digest, signatures: [] };
    if (existing && existing.digest !== digest) {
      if (!preferIncomingRecord(existing, incoming)) {
        this.pendingRecords.delete(digest);
        await this.signAndForward(existing, pending.offer);
        return;
      }
      await deleteRecord(existing.digest).catch(() => undefined);
      this.records = this.records.filter((entry) => entry.digest !== existing.digest);
      this.historyDirty = true;
    }
    const same = this.records.find((entry) => entry.digest === digest);
    const record: GameRecord = { ...incoming, signatures: same?.signatures ?? [] };
    await saveRecord(record);
    this.rememberRecordReceipts(record);
    this.records = [record, ...this.records.filter((entry) => entry.digest !== digest)];
    this.historyDirty = true;
    this.graphDirty = true;
    this.pendingRecords.delete(digest);
    await this.signAndForward(record, pending.offer);
  }

  private async signAndForward(record: GameRecord, offer: RecordOfferPayload): Promise<void> {
    const verification = await verifyRecordBody(recordBody(record));
    if (!verification.ok) {
      this.debugLog(
        'witness-reject',
        record.digest.slice(0, 6),
        verification.reason,
        JSON.stringify(record.rounds),
        JSON.stringify(record.scores),
      );
      return;
    }
    let merged = record;
    const keys = new Map(record.envelopes.map((envelope) => [envelope.author, envelope.publicKey]));
    for (const signature of offer.signatures) {
      if (merged.signatures.some((entry) => entry.author === signature.author)) continue;
      const publicKey = keys.get(signature.author);
      if (!publicKey) continue;
      const valid = await verifyText(
        publicKey,
        signature.signature,
        recordSignatureBody(merged.digest),
      );
      if (!valid) continue;
      const updated = await addRecordWitness(
        merged.digest,
        signature.author,
        signature.signature,
      );
      if (updated) merged = updated;
    }
    if (merged.signatures.some((entry) => entry.author === this.mask!.humanId)) {
      await this.replaceRecord(merged);
      return;
    }
    const signature = await signRecordDigest(this.mask!, merged.digest);
    const updated = await addRecordWitness(
      merged.digest,
      this.mask!.humanId,
      signature,
    );
    merged = updated ?? {
      ...merged,
      signatures: [...merged.signatures, { author: this.mask!.humanId, signature }],
    };
    await this.replaceRecord(merged);
    const signed = new Set(merged.signatures.map((entry) => entry.author));
    const next = merged.players
      .filter(
        (player) =>
          player !== this.mask!.humanId &&
          !this.isBanned(player) &&
          !signed.has(player),
      )
      .sort()[0];
    if (!next) {
      this.debugLog('signed', merged.digest.slice(0, 6), 'sigs', merged.signatures.length, 'no-next');
      return;
    }
    this.debugLog('signed', merged.digest.slice(0, 6), 'sigs', merged.signatures.length, 'next', next.slice(0, 6));
    const body = canonicalJson(recordBody(merged));
    const bytes = new TextEncoder().encode(body);
    void this.sendGame({
      kind: 'record-offer',
      roomId: merged.roomId,
      gameId: merged.gameId,
      digest: merged.digest,
      summary: {
        startedAt: merged.startedAt,
        endedAt: merged.endedAt,
        players: merged.players,
        scores: merged.scores,
        winner: merged.winner,
      },
      signatures: merged.signatures,
      bodySize: bytes.length,
      chunkCount: Math.max(1, Math.ceil(bytes.length / RECORD_CHUNK_BYTES)),
      target: next,
    }, false, next);
    this.dirty = true;
  }

  private async replaceRecord(record: GameRecord): Promise<void> {
    const index = this.records.findIndex((entry) => entry.digest === record.digest);
    if (index >= 0) this.records[index] = record;
    else this.records.unshift(record);
    this.dirty = true;
  }

  private async handleRecordSign(
    envelope: Envelope,
    payload: { digest: string; signature: string; target: string },
  ): Promise<void> {
    if (payload.target !== this.mask!.humanId) return;
    const valid = await verifyText(
      envelope.publicKey,
      payload.signature,
      recordSignatureBody(payload.digest),
    );
    if (!valid) return;
    const record = await addRecordWitness(payload.digest, envelope.author, payload.signature);
    if (record) {
      const index = this.records.findIndex((entry) => entry.digest === record.digest);
      if (index >= 0) this.records[index] = record;
      else this.records.unshift(record);
      this.dirty = true;
    }
  }

  private handleRecordDecline(envelope: Envelope, payload: { target: string }): void {
    if (payload.target !== this.mask!.humanId) return;
    this.showNotice('A peer could not verify the game record.');
  }

  private addGameEnvelope(envelope: Envelope): void {
    const game = this.active?.game;
    if (!game) return;
    const clean = stripRelayReceipts(envelope);
    if (game.envelopes.some((entry) => sameEnvelope(entry, clean))) return;
    game.envelopes.push(clean);
    if (game.envelopes.length > 400) game.envelopes.shift();
  }

  /**
   * A being is present when it has a direct data channel or has sent fresh
   * signed roster claims through the mesh after this client joined the room.
   * Any connected MMMM peer relays game traffic, so a mutually claimed but
   * NAT-blocked pair can still confirm and play; the seed is only one possible
   * relay. Claims refresh every two seconds and drop out after ROSTER_LIVE_MS.
   */
  private connectedRoomPeers(roomId: string): Set<string> {
    const live = new Set(
      (this.mesh?.livePeerIds() ?? []).filter((beingId) => !this.isBanned(beingId)),
    );
    const claimMap = this.claims.get(roomId);
    if (!claimMap) return live;
    const joinedAt = this.active?.config.roomId === roomId ? this.active.joinedAt : 0;
    for (const id of relayLivePeers(
      claimMap,
      this.now,
      joinedAt,
      ROSTER_LIVE_MS,
      ROSTER_INTERVAL_MS,
    )) {
      if (!this.isBanned(id)) live.add(id);
    }
    return live;
  }

  /**
   * Fresh claims from other beings that prove live peer traffic after this
   * client joined. Cache replays are excluded by the heartbeat window.
   */
  private liveRemoteClaimEntries(roomId: string): Array<{ beingId: string; claim: RosterClaim }> {
    const claimMap = this.claims.get(roomId);
    if (!claimMap || !this.mask) return [];
    const joinedAt = this.active?.config.roomId === roomId ? this.active.joinedAt : 0;
    const live = new Set(
      relayLivePeers(claimMap, this.now, joinedAt, ROSTER_LIVE_MS, ROSTER_INTERVAL_MS),
    );
    return [...claimMap]
      .filter(([id]) => id !== this.mask!.humanId && live.has(id) && !this.isBanned(id))
      .map(([beingId, state]) => ({ beingId, claim: state.claim }));
  }

  /**
   * Game IDs other confirmed-room beings report as active. Claims outside the
   * confirmed set never veto a start; a stranded peer can keep refreshing an
   * old game ID forever without being able to play with this room.
   */
  private liveRemoteGames(
    roomId: string,
    confirmed: readonly string[] | null = this.active?.confirmed ?? [],
  ): Set<string> {
    const claims = this.liveRemoteClaimEntries(roomId).map(({ beingId, claim }) => ({
      beingId,
      gameId: claim.gameId,
    }));
    // Adoption may run during the seed replay, before the roster has caught
    // up. A fresh live claim is enough to prove the game exists; only the
    // start veto requires the claimant to be confirmed.
    if (confirmed === null) {
      const games = new Set<string>();
      for (const claim of claims) {
        if (claim.beingId === this.mask!.humanId || claim.gameId === null) continue;
        games.add(claim.gameId);
      }
      return games;
    }
    return new Set(confirmedGameIds(claims, confirmed, this.mask!.humanId));
  }

  /** The highest round other confirmed beings report for this game, if any. */
  private liveRemoteRound(
    roomId: string,
    gameId: string,
    confirmed: readonly string[] = this.active?.confirmed ?? [],
  ): number | null {
    const allowed = new Set(confirmed);
    let highest: number | null = null;
    for (const { beingId, claim } of this.liveRemoteClaimEntries(roomId)) {
      if (!allowed.has(beingId) || claim.gameId !== gameId || claim.round === null) continue;
      if (highest === null || claim.round > highest) highest = claim.round;
    }
    return highest;
  }

  /**
   * Recompute the confirmed roster from the current claims. The tick-owned
   * `room.confirmed` can lag behind replay and fresh traffic, so start and end
   * authorization reads this instead of the stored snapshot.
   */
  private freshConfirmed(roomId: string): string[] {
    if (!this.mask) return [];
    const claimMap = this.claims.get(roomId) ?? new Map();
    const live = this.connectedRoomPeers(roomId);
    const claimEntries = [...claimMap].filter(
      ([id]) => !this.isBanned(id) && live.has(id),
    );
    const selfPlayers = sortedRoster([
      this.mask.humanId,
      ...claimEntries.map(([id]) => id),
    ]);
    const claims = new Map(claimEntries.map(([id, state]) => [id, state.claim]));
    return confirmedRoster(this.mask.humanId, selfPlayers, [...live], claims);
  }

  private trustedStartRoster(room: ActiveRoomState): Set<string> {
    const trusted = new Set(this.freshConfirmed(room.config.roomId));
    for (const player of room.confirmed) trusted.add(player);
    return trusted;
  }

  private updateRoster(): void {
    const room = this.active;
    if (!room || room.dead) return;
    const confirmed = this.freshConfirmed(room.config.roomId);
    const changed = rosterKey(room.confirmed) !== rosterKey(confirmed);
    if (changed) {
      room.confirmed = confirmed;
      room.confirmedSince = this.now;
      // Once the room has confirmed a real pair, a later drop below two is a
      // real abandonment rather than a resume still waiting for claims.
      if (confirmed.length >= 2) room.arrivalUntil = 0;
      this.dirty = true;
      this.graphDirty = true;
    }
    this.refreshExitGrace(room, confirmed);
    if (room.game && !room.dead) {
      const gamePlayers = this.gameRoster(room);
      // A dropped player keeps their seat for the exit grace, so this only
      // abandons once the game's effective roster is really below two.
      if (gamePlayers.length < 2 && this.now >= room.arrivalUntil) {
        void this.markRoomDead('abandoned', room.game, this.totalEntries(room.game));
      }
    }
    this.audio?.setRoster(confirmed);
    if (!room.game && confirmed.length >= 2) {
      this.replayBufferedGame(room, confirmed);
      this.maybeStartGame();
    }
  }

  /**
   * Rebuild the game a confirmed room-mate is already playing from traffic
   * received before this client joined. Only a game the confirmed roster
   * names is replayed; older buffered games are discarded instead of reviving
   * a finished or abandoned board.
   */
  private rememberRoomGame(game: MmmmGamePayload, envelope: Envelope): void {
    if (!isReplayableGamePayload(game)) return;
    if (this.savedRoomId !== game.roomId && !this.rooms.has(game.roomId)) return;
    if (Date.now() - envelope.createdAt > GAME_TRAFFIC_TTL_MS) return;
    this.gameTraffic.add(game.roomId, game.gameId, envelope, Date.now());
  }

  private replayBufferedGame(room: ActiveRoomState, confirmed: readonly string[]): void {
    if (room.game || room.dead) return;
    const remoteGames = this.liveRemoteGames(room.config.roomId, confirmed);
    if (remoteGames.size === 0) return;
    const allowed = new Set(confirmed);
    const candidates = this.gameTraffic.peek(room.config.roomId, remoteGames, Date.now());
    if (candidates.length === 0) {
      this.gameTraffic.clear(room.config.roomId);
      return;
    }
    // Wait until a confirmed author has supplied a boundary. Otherwise a
    // partial confirmation (say, one of three room-mates) could consume the
    // buffer and drop the start before its signer joins the confirmed set.
    const hasBoundary = candidates.some((envelope) => {
      const game = gameFromEnvelope(envelope);
      return (
        (game?.kind === 'game-start' || game?.kind === 'round-start') &&
        allowed.has(envelope.author)
      );
    });
    if (!hasBoundary) return;
    const envelopes = candidates.filter((envelope) => {
      const game = gameFromEnvelope(envelope);
      if (!game) return false;
      // Round boundaries and ends must come from the confirmed roster. Seals
      // and reveals keep their normal round-roster checks inside the handlers.
      if (game.kind === 'seal' || game.kind === 'reveal') return true;
      return allowed.has(envelope.author);
    });
    this.gameTraffic.clear(room.config.roomId);
    if (envelopes.length === 0) return;
    void this.applyBufferedGame(room.config.roomId, envelopes);
  }

  private async applyBufferedGame(roomId: string, envelopes: readonly Envelope[]): Promise<void> {
    for (const envelope of envelopes) {
      const active = this.active;
      if (!active || active.dead || active.config.roomId !== roomId) return;
      await this.handleGameEnvelope(envelope, false);
    }
    if (this.active?.config.roomId === roomId) this.updateRoster();
  }

  /**
   * A game participant that stops confirming keeps their seat for a short
   * grace. The window starts at their last claim, so a bad connection has the
   * full thirty seconds to return before the game reads it as an exit.
   */
  private refreshExitGrace(
    room: ActiveRoomState,
    confirmed: readonly string[],
  ): void {
    const game = room.game;
    if (!game) {
      if (room.absentSince.size > 0) {
        room.absentSince.clear();
        this.dirty = true;
      }
      return;
    }
    let changed = false;
    const present = new Set(confirmed);
    const participants = new Set(game.players);
    for (const [id] of room.absentSince) {
      // An expired entry is kept as a tombstone so claim pruning cannot give
      // the same departed seat a fresh grace window later. A return removes it.
      if (!participants.has(id) || present.has(id) || this.isBanned(id)) {
        room.absentSince.delete(id);
        changed = true;
      }
    }
    const claims = this.claims.get(room.config.roomId);
    for (const id of game.players) {
      if (present.has(id) || this.isBanned(id)) continue;
      if (room.absentSince.has(id)) continue;
      // The claim map keeps the last receipt time even after the liveness
      // window closes, so the grace is measured from the last heartbeat. A
      // claim can arrive just after the clock tick, so clamp to local now.
      const since = Math.min(this.now, claims?.get(id)?.receivedAt ?? this.now);
      room.absentSince.set(id, since);
      changed = true;
    }
    if (changed) this.dirty = true;
  }

  /** The roster that play uses: confirmed players plus unexpired exit grace. */
  private gameRoster(room: ActiveRoomState): string[] {
    const participants = room.game
      ? room.game.players.filter((player) => !this.isBanned(player))
      : [];
    return gameRosterWithGrace(
      room.confirmed,
      participants,
      room.absentSince,
      this.now,
      GAME_EXIT_GRACE_MS,
      room.config.maxPlayers,
    );
  }

  private async publishRoster(): Promise<void> {
    const room = this.active;
    if (!room || room.dead || !room.config) return;
    const claimMap = this.claims.get(room.config.roomId) ?? new Map();
    const live = this.connectedRoomPeers(room.config.roomId);
    const players = sortedRoster([
      this.mask!.humanId,
      ...[...claimMap.keys()].filter((id) => !this.isBanned(id) && live.has(id)),
    ]);
    await this.sendGame({
      kind: 'roster',
      roomId: room.config.roomId,
      gameId: room.game?.gameId ?? null,
      round: room.game?.round ?? null,
      players,
      observedAt: Date.now(),
    }, false);
  }

  private considerRoomPeers(): void {
    const room = this.active;
    if (!room || !this.mesh) return;
    const claims = this.claims.get(room.config.roomId);
    if (!claims) return;
    for (const [id, state] of claims) {
      if (id !== this.mask!.humanId) this.mesh.considerPeer(id, state.publicKey);
      for (const player of state.claim.players) {
        if (player !== this.mask!.humanId) this.mesh.considerPeer(player);
      }
    }
  }

  private maybeRefreshRoom(): void {
    const room = this.active;
    if (!room || room.dead) return;
    if (this.now - room.lastRefresh < ROOM_REFRESH_MS) return;
    room.lastRefresh = this.now;
    void this.sendGame({
      kind: 'room',
      roomId: room.config.roomId,
      maxPlayers: room.config.maxPlayers,
      pointsTarget: room.config.pointsTarget,
      audio: room.config.audio === true,
    }, true);
  }

  private async sendGame(
    game: MmmmGamePayload,
    apply: boolean,
    target?: string,
  ): Promise<Envelope | null> {
    if (!this.mask) return null;
    if (target && this.isBanned(target)) return null;
    const payload = target
      ? ({ ...game, target } as MmmmGamePayload)
      : game;
    const envelope = await createGameEnvelope(this.mask, payload);
    if (apply) await this.handleGameEnvelope(envelope, true);
    if (this.mesh && this.status === 'online') {
      await this.mesh.publish(envelope);
    } else if (this.pending.size < MAX_PENDING) {
      this.pending.set(`${envelope.author}:${envelope.createdAt}:${game.kind}`, envelope);
    }
    return envelope;
  }

  private handleStatus(status: MeshStatus): void {
    this.status = status;
    if (status === 'online') {
      for (const envelope of this.pending.values()) void this.mesh?.publish(envelope);
      this.pending.clear();
      if (this.active) {
        void this.publishRoster();
        this.maybeRefreshRoom();
      }
      this.sendPing();
      this.mesh?.requestSeedEvents();
    }
    this.dirty = true;
    this.render();
  }

  private handlePeers(peers: { humanId: string; publicKey: string }[]): void {
    // Seed peer announcements are useful only for the room this peer is in.
    if (!this.active) return;
    const roomClaims = this.claims.get(this.active.config.roomId);
    if (!roomClaims) return;
    for (const peer of peers) {
      if (peer.humanId === this.mask!.humanId || this.isBanned(peer.humanId)) continue;
      this.beingKeys.set(peer.humanId, peer.publicKey);
      if (roomClaims.has(peer.humanId)) this.mesh?.considerPeer(peer.humanId, peer.publicKey);
    }
  }

  private handleSeedEvents(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const record = value as { generatedAt?: unknown; events?: unknown };
    const snapshot = parseEventSnapshot(record);
    if (!snapshot) return;
    this.events = snapshot;
    this.dirty = true;
  }

  /**
   * An invite link is `/mmmm/?with=<beingId>`. The parameter is removed from
   * the address right away, so a later reload follows the normal resume path
   * instead of replaying the invite.
   */
  private readInviteLink(): void {
    const url = new URL(window.location.href);
    const beingId = url.searchParams.get(INVITE_PARAM);
    if (beingId === null) return;
    url.searchParams.delete(INVITE_PARAM);
    window.history.replaceState(window.history.state, '', url.toString());
    if (!isCanonicalId(beingId)) {
      this.showNotice("That invite link doesn't look right. Pick a game below.");
      return;
    }
    // Opening your own link, or one from a player you banned, is a plain visit.
    if (beingId === this.mask?.humanId || this.localMaskIds.has(beingId)) return;
    if (this.isBanned(beingId)) return;
    this.invitedBy = beingId;
    this.inviteDeadline = this.discoveryAt + INVITE_WAIT_MS;
  }

  /**
   * The room a player is in right now: the newest of their live seat claims.
   * Liveness is the same rule that counts a room's players, so a seed replay
   * of an old roster does not send the friend to a room the inviter has left.
   */
  private currentRoomOf(beingId: string): string | null {
    let best: { roomId: string; observedAt: number } | null = null;
    for (const [roomId, roomClaims] of this.claims) {
      const state = roomClaims.get(beingId);
      if (!state) continue;
      const live = relayLivePeers(roomClaims, this.now, 0, ROSTER_LIVE_MS, ROSTER_INTERVAL_MS);
      if (!live.includes(beingId)) continue;
      if (!best || state.claim.observedAt > best.observedAt) {
        best = { roomId, observedAt: state.claim.observedAt };
      }
    }
    return best?.roomId ?? null;
  }

  /**
   * Join the inviter's current room once it is known. It waits while a dialog
   * (such as the first-visit welcome) is open, so a new player does not take a
   * seat they cannot use yet. An inviter who is not in a game, or whose room is
   * full or ended, falls back to normal automatic entry with a notice.
   */
  private maybeJoinInvitedRoom(): void {
    const inviter = this.invitedBy;
    if (!inviter) return;
    if (this.modal || this.practice) {
      this.inviteDeadline = Math.max(this.inviteDeadline, this.now + INVITE_WAIT_MS);
      return;
    }
    const expired = this.now >= this.inviteDeadline;
    const roomId = this.currentRoomOf(inviter);
    if (roomId && this.active?.config.roomId === roomId) {
      this.invitedBy = null;
      return;
    }
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!roomId || !room) {
      if (expired) this.endInvite("Your friend isn't in a game right now. Pick a game below.");
      return;
    }
    if (this.deadRooms.has(roomId) || this.now - room.createdAt > ROOM_ANNOUNCEMENT_TTL_MS) {
      if (expired) this.endInvite("Your friend's game has ended. Pick a game below.");
      return;
    }
    if (this.roomPlayerCount(roomId) >= room.maxPlayers) {
      this.endInvite("Your friend's room is full. Pick a game below.");
      return;
    }
    this.invitedBy = null;
    if (this.joinRoom(roomId, true, true)) {
      this.showNotice("You're in your friend's room.");
    } else {
      this.showNotice("Couldn't join your friend's room. Pick a game below.");
    }
  }

  private endInvite(text: string): void {
    this.invitedBy = null;
    this.showNotice(text);
  }

  private loadSavedRoom(): void {
    const saved = readSavedRoom();
    if (!saved) return;
    if (!this.mask || saved.maskId !== this.mask.id) {
      clearSavedRoom();
      clearSavedSeal();
      return;
    }
    this.savedRoomId = saved.roomId;
  }

  private rememberRoom(roomId: string): void {
    if (!this.mask) return;
    this.savedRoomId = null;
    writeSavedRoom({
      maskId: this.mask.id,
      roomId,
      savedAt: Date.now(),
    });
  }

  /**
   * Stop remembering the active room and its local seal. Called on an explicit
   * leave, room death, and a failed resume. A room that filled or vanished
   * while the page was away cannot be resumed and drops back to the map.
   */
  private clearRoomMemory(): void {
    this.savedRoomId = null;
    clearSavedRoom();
    clearSavedSeal();
  }

  private maybeRejoinRoom(): void {
    const roomId = this.savedRoomId;
    if (!roomId || this.active || this.modal || this.invitedBy || this.practice) return;
    const room = this.rooms.get(roomId);
    if (!room) {
      if (this.now < this.rejoinDeadline) return;
      this.clearRoomMemory();
      this.showNotice('Your room is no longer reachable. You are on the world map.');
      return;
    }
    if (this.deadRooms.has(roomId) || this.now - room.createdAt > ROOM_ANNOUNCEMENT_TTL_MS) {
      this.clearRoomMemory();
      this.showNotice('Your room has ended. You are on the world map.');
      return;
    }
    const players = this.roomPlayerCount(roomId);
    if (players === 0 && this.now - room.createdAt > EMPTY_ROOM_RESUME_MS) {
      this.clearRoomMemory();
      this.showNotice('Your room has ended. You are on the world map.');
      return;
    }
    if (players >= room.maxPlayers) {
      this.clearRoomMemory();
      this.showNotice('Your room filled while you were away. You are on the world map.');
      return;
    }
    if (this.joinRoom(roomId, true, true)) {
      this.showNotice('Rejoined your room.');
    } else {
      this.clearRoomMemory();
    }
  }

  private maybeAutoEnterRoom(): void {
    if (this.active || this.practice || this.modal || this.autoEntered || this.createDismissed) return;
    if (this.autoEntryDisabled || this.savedRoomId || this.invitedBy) return;
    if (this.now - this.discoveryAt < CREATE_DISCOVERY_MS) return;
    this.autoEntered = true;
    const roomId = chooseAutoJoinRoom(
      this.openRooms().map((room) => ({
        roomId: room.roomId,
        players: this.roomPlayerCount(room.roomId),
      })),
    );
    if (roomId) {
      this.joinRoom(roomId);
      return;
    }
    void this.createRoom(DEFAULT_MAX_PLAYERS, DEFAULT_POINTS_TARGET, AUTO_ROOM_AUDIO);
  }

  /**
   * After a settle window, a lone waiting room looks for company. A room with
   * 2+ players is preferred, because its occupants are not lone and do not
   * move back. Otherwise the lowest-ID lone room is the anchor; moves between
   * lone rooms only go down in room-ID order, so two clients cannot trade
   * rooms while their views are still converging.
   */
  private maybeAutoMoveRoom(): void {
    const room = this.active;
    if (!room || room.dead || room.game || this.modal) return;
    if (this.inviteHoldRoomId === room.config.roomId) {
      // Someone arrived: the invite did its job, normal moves apply again.
      if (room.confirmed.length >= 2) this.inviteHoldRoomId = null;
      // The player invited a friend into this room; moving would strand them.
      else return;
    }
    if (room.confirmed.length !== 1) return;
    if (this.now - room.confirmedSince < AUTO_MOVE_SETTLE_MS) return;
    if (this.now < this.autoMoveBlockedUntil) return;

    const selfRoomId = room.config.roomId;
    const candidates = this.openRooms()
      .filter((candidate) => candidate.roomId !== selfRoomId)
      .map((candidate) => {
        const occupancy = this.roomOccupancy(candidate.roomId, AUTO_MOVE_FRESH_MS);
        return { roomId: candidate.roomId, players: occupancy.count, fresh: occupancy.fresh };
      })
      .filter((candidate) => candidate.players > 0 && candidate.fresh)
      .map(({ roomId, players }) => ({ roomId, players }));
    candidates.push({ roomId: selfRoomId, players: 1 });

    const target = chooseAutoMoveRoom(selfRoomId, candidates);
    if (!target) return;
    this.autoMoveBlockedUntil = this.now + AUTO_MOVE_RETRY_MS;
    if (this.joinRoom(target, false, true)) {
      this.showNotice('You were alone, so you moved to another room.');
    }
  }

  private knownDeadRooms(): DeadRoomRecord[] {
    const byId = new Map(this.deadRooms);
    for (const record of this.records) {
      if (byId.has(record.roomId)) continue;
      if (this.active?.config.roomId === record.roomId) continue;
      // A cached announcement does not keep a record alive: a room with no
      // live beings is dead, and its concluded games stay available as records.
      if (this.rooms.has(record.roomId) && this.roomPlayerCount(record.roomId) > 0) {
        continue;
      }
      byId.set(record.roomId, {
        roomId: record.roomId,
        config: record.config,
        deadAt: record.endedAt,
      });
    }
    return [...byId.values()];
  }

  private knownDeadRoom(roomId: string): DeadRoomRecord | undefined {
    return this.knownDeadRooms().find((room) => room.roomId === roomId);
  }

  private roomPlayerCount(roomId: string): number {
    return this.roomOccupancy(roomId, ROSTER_LIVE_MS).count;
  }

  private roomOccupancy(
    roomId: string,
    freshWithinMs: number,
  ): { count: number; fresh: boolean } {
    const roomClaims = this.claims.get(roomId);
    if (!roomClaims) return { count: 0, fresh: false };
    const live = new Set(
      relayLivePeers(roomClaims, this.now, 0, ROSTER_LIVE_MS, ROSTER_INTERVAL_MS),
    );
    const key = [
      [...live].sort().join(','),
      ...[...roomClaims.entries()]
        .map(
          ([id, state]) =>
            `${id}:${state.claim.observedAt}:${state.receivedAt}:${state.firstReceivedAt}`,
        )
        .sort(),
    ].join('|');
    const cached = this.playerCountCache.get(roomId);
    if (cached?.key === key) {
      return {
        count: cached.count,
        fresh: this.claimsAreFresh(roomClaims, cached.players, freshWithinMs),
      };
    }
    const players = mutualRoster(
      new Map(
        [...roomClaims]
          .filter(([id]) => live.has(id))
          .map(([id, state]) => [id, state.claim]),
      ),
    );
    this.playerCountCache.set(roomId, { key, count: players.length, players });
    return {
      count: players.length,
      fresh: this.claimsAreFresh(roomClaims, players, freshWithinMs),
    };
  }

  private claimsAreFresh(
    roomClaims: ReadonlyMap<string, ClaimState>,
    players: readonly string[],
    withinMs: number,
  ): boolean {
    if (players.length === 0) return false;
    return players.every((id) => {
      const state = roomClaims.get(id);
      return Boolean(state && this.now - state.receivedAt <= withinMs);
    });
  }

  private openRooms(): RoomAnnouncement[] {
    return [...this.rooms.values()].filter((room) => {
      if (this.deadRooms.has(room.roomId)) return false;
      if (this.now - room.createdAt > ROOM_ANNOUNCEMENT_TTL_MS) return false;
      const players = this.roomPlayerCount(room.roomId);
      return players > 0 && players < room.maxPlayers;
    });
  }

  private joinRoom(roomId: string, allowEmpty = false, quiet = false): boolean {
    const config = this.rooms.get(roomId);
    if (!config) return false;
    const envelope = this.roomEnvelopes.get(roomId);
    if (!envelope) {
      if (!quiet) this.showNotice('This room is no longer reachable.');
      return false;
    }
    if (this.deadRooms.has(roomId)) {
      if (!quiet) this.showNotice('This room is dead and cannot be joined.');
      return false;
    }
    const claims = this.roomPlayerCount(roomId);
    if (!allowEmpty && claims < 1) {
      if (!quiet) this.showNotice('This room is dead and cannot be joined.');
      return false;
    }
    if (claims >= config.maxPlayers) {
      if (!quiet) this.showNotice('This room is full.');
      return false;
    }
    this.autoEntered = true;
    if (this.active) this.leaveRoom(false);
    this.roomMinimized = false;
    this.audio?.disable(false);
    const joinedAt = this.now;
    this.active = {
      config,
      roomEnvelope: envelope,
      confirmed: [this.mask!.humanId],
      confirmedSince: this.now,
      game: null,
      joinedAt,
      syncingUntil: joinedAt + JOIN_SYNC_MS,
      arrivalUntil: joinedAt + ROSTER_LIVE_MS,
      absentSince: new Map(),
      dead: false,
      starting: false,
      splitting: false,
      lastGameStartAttempt: 0,
      lastRoster: 0,
      lastRefresh: 0,
    };
    this.rememberRoom(roomId);
    const savedSeal = readSavedSeal();
    if (savedSeal && savedSeal.roomId !== roomId) clearSavedSeal();
    this.mesh?.setConnectionLimit(config.maxPlayers);
    this.considerRoomPeers();
    this.modal = null;
    this.selectedRoomId = roomId;
    this.dirty = true;
    this.graphDirty = true;
    const roomView = this.root.querySelector<HTMLElement>('[data-region="room"]');
    if (roomView) roomView.scrollTop = 0;
    void this.publishRoster();
    this.maybeRefreshRoom();
    this.render();
    return true;
  }

  private leaveRoom(render = true): void {
    // An explicit leave returns to the open world. It must not immediately
    // auto-join another room, even if this is the first room of the load.
    this.autoEntered = true;
    this.roomPage = 'play';
    this.inviteHoldRoomId = null;
    this.audio?.disable();
    this.clearRoomMemory();
    this.active = null;
    this.roomMinimized = false;
    this.selectedRoomId = null;
    this.selectedPair = null;
    this.modal = null;
    this.mesh?.dropDirectPeers();
    this.mesh?.setConnectionLimit(100);
    this.dirty = true;
    this.graphDirty = true;
    if (render) this.render();
  }

  private selectRoom(roomId: string): void {
    if (this.active?.config.roomId === roomId) {
      this.modal = null;
      this.selectedPair = null;
      this.render();
      return;
    }
    this.selectedRoomId = roomId;
    this.selectedBeingId = null;
    this.selectedPair = null;
    this.modal = 'room';
    this.focusDialog = true;
    this.graphDirty = true;
    this.render();
  }

  private openBeing(beingId: string): void {
    this.selectedBeingId = beingId;
    this.selectedRoomId = null;
    this.selectedPair = null;
    this.modal = 'being';
    this.focusDialog = true;
    this.graphDirty = true;
    this.render();
  }

  private openConnection(left: string, right: string): void {
    if (left === right) return;
    if (this.isBanned(left) || this.isBanned(right)) {
      this.showNotice('You muted this player.');
      return;
    }
    this.selectedPair = left < right ? { a: left, b: right } : { a: right, b: left };
    this.selectedBeingId = null;
    this.selectedRoomId = null;
    this.modal = 'connection';
    this.focusDialog = true;
    this.graphDirty = true;
    this.render();
  }

  private toggleEvent(eventId: string): void {
    const next = !this.registrations.has(eventId);
    if (next) this.registrations.add(eventId);
    else this.registrations.delete(eventId);
    void setRegistration(eventId, next).catch(() => {
      if (next) this.registrations.delete(eventId);
      else this.registrations.add(eventId);
      this.showNotice('Could not save your event registration.');
    });
    this.dirty = true;
    this.render();
  }

  private handleClick = async (event: MouseEvent): Promise<void> => {
    const target = event.target as HTMLElement;
    if (target.closest('a[href]')) return;
    const historySummary = target.closest<HTMLElement>('.mmmm-history-more > summary');
    if (historySummary?.parentElement instanceof HTMLDetailsElement) {
      this.historyExpanded = !historySummary.parentElement.open;
    }
    const actionElement = target.closest<HTMLElement>('[data-action]');
    if (
      actionElement?.classList.contains('mmmm-dialog-backdrop') &&
      target.closest('.mmmm-dialog')
    ) {
      return;
    }
    const action = actionElement?.dataset.action;
    const id = target.closest<HTMLElement>('[data-id]')?.dataset.id ?? '';
    if (!action) return;
    if (action === 'noop') return;
    if (action === 'open-welcome') {
      this.openWelcome();
      return;
    }
    if (action === 'dismiss-welcome') {
      this.dismissWelcome();
      return;
    }
    if (action === 'play-short') {
      this.playWelcomeShort(actionElement, id);
      return;
    }
    if (action === 'create-room') {
      this.modal = 'create';
      this.focusDialog = true;
      this.render();
      return;
    }
    if (action === 'dismiss-create') {
      this.createDismissed = true;
      this.modal = null;
      this.render();
      return;
    }
    if (action === 'close-dialog') {
      for (const key of ['connections', 'pair-records', 'being-records', 'bot-records']) this.listLimits.delete(key);
      this.modal = null;
      this.selectedRoomId = null;
      this.selectedBeingId = null;
      this.selectedPair = null;
      this.selectedBot = null;
      this.selectedWarmup = null;
      this.recordView = null;
      this.graphDirty = true;
      this.render();
      return;
    }
    if (action === 'select-room') {
      this.selectRoom(id);
      return;
    }
    if (action === 'open-being') {
      this.openBeing(id);
      return;
    }
    if (action === 'open-bot-connection' || action === 'open-warmup') {
      if (action === 'open-bot-connection') this.selectedBot = id;
      else this.selectedWarmup = Number(id);
      this.modal = action === 'open-bot-connection' ? 'bot-connection' : 'warmup';
      this.focusDialog = true;
      this.render();
      return;
    }
    if (action === 'open-connection') {
      const [a, b] = id.split('|');
      if (a && b) this.openConnection(a, b);
      return;
    }
    if (action === 'ban-being') {
      if (!id || this.isBanned(id)) return;
      this.selectedBeingId = id;
      this.modal = 'ban';
      this.focusDialog = true;
      this.render();
      return;
    }
    if (action === 'confirm-ban') {
      const beingId = this.selectedBeingId;
      this.modal = null;
      this.selectedBeingId = null;
      if (beingId) await this.banBeing(beingId);
      this.render();
      return;
    }
    if (action === 'unban-being') {
      await this.unbanBeing(id);
      return;
    }
    if (action === 'recenter-world') {
      this.graph?.recenter();
      return;
    }
    if (action === 'map-zoom-in') {
      this.graph?.zoomBy(1.25);
      return;
    }
    if (action === 'map-zoom-out') {
      this.graph?.zoomBy(0.8);
      return;
    }
    if (action === 'join-room') {
      this.joinRoom(id);
      return;
    }
    if (action === 'play-now') {
      if (this.active) return;
      const roomId = chooseAutoJoinRoom(
        this.openRooms().map((room) => ({
          roomId: room.roomId,
          players: this.roomPlayerCount(room.roomId),
        })),
      );
      if (roomId) this.joinRoom(roomId);
      else void this.createRoom(DEFAULT_MAX_PLAYERS, DEFAULT_POINTS_TARGET, AUTO_ROOM_AUDIO);
      return;
    }
    if (action === 'invite') {
      void this.inviteFriend();
      return;
    }
    if (action === 'practice-start') {
      if (this.modal) this.modal = null;
      this.beginPractice(this.active ? 'waiting' : 'replay');
      return;
    }
    if (action === 'practice-next') {
      if (!this.practice) return;
      continuePractice(this.practice, this.now);
      this.afterPracticeStep();
      return;
    }
    if (action === 'practice-play-real' || action === 'leave-practice') {
      this.endPractice(action === 'practice-play-real' ? 'play-real' : 'left');
      return;
    }
    if (action === 'practice-invite') {
      void this.inviteFromPractice();
      return;
    }
    if (action === 'save-game') {
      void this.saveGame();
      return;
    }
    if (action === 'show-map') {
      event.preventDefault();
      if (this.active) this.roomMinimized = true;
      window.location.hash = 'map';
      return;
    }
    if (action === 'show-home') {
      event.preventDefault();
      history.replaceState(null, '', window.location.pathname + window.location.search);
      this.handleHashChange();
      return;
    }
    if (action === 'open-room-history' || action === 'close-room-history') {
      this.roomPage = action === 'open-room-history' ? 'history' : 'play';
      this.dirty = true;
      this.render();
      window.scrollTo(0, 0);
      return;
    }
    if (action === 'leave-room-final') {
      this.leaveRoom();
      return;
    }
    if (action === 'step-field') {
      const form = actionElement.closest('form');
      const field = form?.querySelector<HTMLInputElement>(`input[name="${actionElement.dataset.field ?? ''}"]`);
      if (field) {
        const min = Number(field.min);
        const max = Number(field.max);
        const next = (Number(field.value) || min) + Number(actionElement.dataset.delta ?? 0);
        field.value = String(Math.min(max, Math.max(min, next)));
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    if (action === 'welcome-practice') {
      this.dismissWelcome();
      this.beginPractice('help');
      return;
    }
    if (action === 'leave-room') {
      this.leaveRoom();
      return;
    }
    if (action === 'toggle-room-drawer') {
      if (!this.active) return;
      this.roomMinimized = !this.roomMinimized;
      this.dirty = true;
      this.render();
      return;
    }
    if (action === 'toggle-event') {
      this.toggleEvent(id);
      return;
    }
    if (action === 'enable-audio') {
      void this.audio?.enable();
      return;
    }
    if (action === 'disable-audio') {
      this.audio?.disable();
      return;
    }
    if (action === 'toggle-mute') {
      this.audio?.toggleMute();
      return;
    }
    if (action === 'show-more' && id) {
      this.listLimits.set(id, this.listLimit(id) + LIST_PAGE);
      this.render();
      return;
    }
    if (action === 'open-record') {
      const record = this.records.find((entry) => entry.digest === id);
      if (record) {
        this.recordView = record;
        this.modal = 'record';
        this.focusDialog = true;
        this.render();
      }
      return;
    }
    if (action === 'request-witness') {
      this.showNotice('Witness requests travel lazily through the room.');
      return;
    }
  };

  private readonly handleInput = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== 'maxPlayers') return;
    const form = input.closest<HTMLFormElement>('form[data-form="create-room"]');
    if (!form) return;
    const maxPlayers = Number(input.value);
    if (!isNewRoomMaxPlayers(maxPlayers)) return;
    const points = form.querySelector<HTMLInputElement>('input[name="pointsTarget"]');
    if (!points) return;
    const autoTarget = form.dataset.autoPointsTarget;
    if (autoTarget !== undefined && points.value !== autoTarget) return;
    const next = defaultPointsTargetForCapacity(maxPlayers);
    points.value = String(next);
    form.dataset.autoPointsTarget = String(next);
  };

  private readonly handleHistoryToggle = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLDetailsElement)) return;
    if (target.classList.contains('mmmm-card-muted')) {
      this.mutedExpanded = target.open;
      return;
    }
    if (!target.classList.contains('mmmm-history-more')) return;
    this.historyExpanded = target.open;
  };

  private handleSubmit = (event: SubmitEvent): void => {
    const form = event.target as HTMLFormElement;
    event.preventDefault();
    if (form.dataset.form === 'create-room') {
      const data = new FormData(form);
      const maxPlayers = Number(data.get('maxPlayers'));
      const pointsTarget = Number(data.get('pointsTarget'));
      const audio = data.get('audio') !== null;
      void this.createRoom(maxPlayers, pointsTarget, audio);
      return;
    }
    if (form.dataset.form === 'seal-word') {
      const word = String(new FormData(form).get('word') ?? '');
      void this.sealWord(word);
      return;
    }
    if (form.dataset.form === 'practice-word') {
      this.sendPractice(String(new FormData(form).get('word') ?? ''));
    }
  };

  private handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.modal) return;
    if (this.modal === 'welcome') {
      this.dismissWelcome();
      return;
    }
    this.modal = null;
    this.selectedRoomId = null;
    this.selectedBeingId = null;
    this.selectedPair = null;
    this.recordView = null;
    this.graphDirty = true;
    this.render();
  };

  /**
   * Start a local practice game against bots. Practice holds no room: a
   * waiting room is left first, and automatic entry waits until it ends.
   */
  private beginPractice(source: 'first-visit' | 'waiting' | 'replay' | 'help', render = true): void {
    if (this.active) this.leaveRoom(false);
    const now = Date.now();
    this.now = now;
    this.practice = startPractice(now, Math.random, firstWordsFor(navigator.language));
    this.practiceAiFailures = 0;
    // Round 1 needs no model: the board is empty, and the bots draw their first
    // words at random from the built-in list so every warm-up opens differently.
    this.practiceAskedRound = 1;
    this.practiceSource = source;
    this.practiceSealedCount = 0;
    this.practiceLoggedRounds = 0;
    this.practiceStatsSaved = false;
    this.modal = null;
    this.roomMinimized = false;
    this.dirty = true;
    posthog.capture('practice_started', { source });
    if (render) {
      const roomView = this.root.querySelector<HTMLElement>('[data-region="room"]');
      if (roomView) roomView.scrollTop = 0;
      this.render();
    }
  }

  private tickPractice(): void {
    const practice = this.practice;
    if (!practice) return;
    if (advancePractice(practice, this.now) !== 'none') {
      this.afterPracticeStep();
      return;
    }
    const sealed = practiceSealed(practice, this.now);
    if (sealed !== this.practiceSealedCount) {
      this.practiceSealedCount = sealed;
      this.dirty = true;
    }
  }

  /** Log new reveals and the end of practice, then redraw. */
  private afterPracticeStep(): void {
    const practice = this.practice;
    if (!practice) return;
    const view = `${practice.phase}:${practice.round}`;
    if (view !== this.practiceView) {
      this.practiceView = view;
      // A new screen starts at its top: on a phone the input or the words would
      // otherwise sit below the fold wherever the last screen was scrolled to.
      if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
    if (practice.phase === 'think' && practice.round > this.practiceAskedRound) {
      this.practiceAskedRound = practice.round;
      void this.requestPracticeWords(practice);
    }
    while (this.practiceLoggedRounds < practice.rounds.length) {
      const round = practice.rounds[this.practiceLoggedRounds]!;
      this.practiceLoggedRounds += 1;
      posthog.capture('practice_round', {
        source: this.practiceSource,
        round: round.round,
        sent: round.words.has(PRACTICE_SELF),
        ai: Boolean(round.ai),
        points: round.result?.scores.get(PRACTICE_SELF)?.points ?? 0,
      });
      if (practice.firstMatchRound === round.round) {
        posthog.capture('practice_first_match', { source: this.practiceSource, round: round.round });
      }
    }
    if (practice.phase === 'done' && !this.practiceStatsSaved) {
      this.practiceStatsSaved = true;
      const winner = practiceWinner(practice);
      const points = practice.totals.get(PRACTICE_SELF) ?? 0;
      this.savePracticeLog(practice);
      posthog.capture('practice_finished', {
        source: this.practiceSource,
        rounds: practice.rounds.length,
        matched: practice.firstMatchRound > 0,
        won: winner === PRACTICE_SELF,
        points,
        ai_rounds: practice.rounds.filter((round) => round.ai).length,
      });
    }
    this.practiceSealedCount = practiceSealed(practice, this.now);
    this.dirty = true;
    this.render();
  }

  /**
   * Ask the seed's model what the bots should write this round. The rule-based
   * words already planned stay if the answer is slow, refused, or missing.
   */
  private async requestPracticeWords(practice: PracticeState): Promise<void> {
    if (this.practiceAiOff) return;
    const round = practice.round;
    // The player has 20 s; the bots hold their words up to 10 s for the model,
    // with one retry inside that time if a request fails.
    awaitBotWords(practice);
    const deadline = Date.now() + 10_000;
    const body = JSON.stringify({ rounds: practiceHistory(practice), language: navigator.language });
    try {
      for (let attempt = 1; attempt <= 2 && Date.now() < deadline - 1_000; attempt += 1) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), deadline - Date.now());
        try {
          const response = await fetch(practiceWordsUrl(), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
            signal: controller.signal,
          });
          if (response.status === 503 || response.status === 404) {
            this.practiceAiOff = true;
            return;
          }
          // A rate limit is temporary: this round uses the emergency words.
          if (response.status === 429) return;
          if (!response.ok) throw new Error(`practice words ${response.status}`);
          const words = (await response.json()) as { pip?: unknown; juno?: unknown; pipWhy?: unknown; junoWhy?: unknown };
          if (typeof words.pip !== 'string' || typeof words.juno !== 'string') throw new Error('bad words');
          this.practiceAiFailures = 0;
          if (this.practice === practice) {
            const why = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 60) : '');
            applyBotWords(practice, round, { pip: words.pip, juno: words.juno, pipWhy: why(words.pipWhy), junoWhy: why(words.junoWhy) }, Date.now());
          }
          return;
        } catch (error) {
          console.warn(`practice words: attempt ${attempt} failed`, error);
        } finally {
          window.clearTimeout(timer);
        }
      }
      this.practiceAiFailures += 1;
      if (this.practiceAiFailures >= 3) this.practiceAiOff = true;
    } finally {
      releaseBotWords(practice, round, Date.now());
    }
  }

  private sendPractice(input: string): void {
    const practice = this.practice;
    if (!practice) return;
    const word = sendPracticeWord(practice, input);
    if (!word) {
      if (practice.phase === 'think' && !practice.current.words.has(PRACTICE_SELF)) {
        this.showNotice('Write one word: letters or numbers, no spaces.');
      }
      return;
    }
    posthog.capture('practice_word_sent', { source: this.practiceSource, round: practice.round });
    this.practiceSealedCount = practiceSealed(practice, this.now);
    this.dirty = true;
    this.render();
  }

  /**
   * Leave practice. "Play with real people" hands over to automatic entry;
   * the back button returns to the lobby without joining anything.
   */
  /**
   * Keep a warm-up on the player's card: once when it finishes, or when the
   * player leaves it early after sending at least one word.
   */
  private savePracticeLog(practice: PracticeState): void {
    if (this.practiceStatsSaved) return;
    if (!practice.rounds.some((round) => round.words.has(PRACTICE_SELF))) return;
    this.practiceStatsSaved = true;
    this.practiceGames = savePracticeGame(summarizePractice(practice, Date.now()));
    this.practiceStats = practiceStatsOf(this.practiceGames);
  }

  private endPractice(reason: 'play-real' | 'left'): void {
    const practice = this.practice;
    if (!practice) return;
    this.savePracticeLog(practice);
    posthog.capture('practice_ended', {
      source: this.practiceSource,
      reason,
      rounds: practice.rounds.length,
      matched: practice.firstMatchRound > 0,
    });
    this.practice = null;
    this.welcomeSeen = true;
    rememberWelcomeSeen();
    if (reason === 'play-real') {
      this.autoEntered = false;
      this.createDismissed = false;
    } else {
      this.autoEntered = true;
    }
    this.dirty = true;
    this.graphDirty = true;
    this.render();
  }

  /**
   * Keep the game past the ad. In-app browsers (Facebook, Instagram) lose the
   * page when they close, so Android hands it to Chrome; elsewhere the link is
   * shared or copied. The link skips practice next time.
   */
  private async saveGame(): Promise<void> {
    const link = new URL('/mmmm/', window.location.origin);
    link.searchParams.set('ref', SAVED_LINK_REF);
    const url = link.toString();
    const agent = navigator.userAgent;
    const inApp = /FBAN|FBAV|FB_IAB|FBIOS|Instagram/iu.test(agent);
    if (inApp && /Android/iu.test(agent)) {
      posthog.capture('save_game', { method: 'open-chrome', in_app: inApp });
      window.location.href =
        `intent://${link.host}${link.pathname}${link.search}` +
        `#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
      return;
    }
    const text = `MMMM: write one word, match minds. Play again here:\n${url}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'MMMM', text });
        posthog.capture('save_game', { method: 'share', in_app: inApp });
        return;
      }
      await navigator.clipboard.writeText(url);
      posthog.capture('save_game', { method: 'copy', in_app: inApp });
      this.showNotice(
        inApp
          ? 'Link copied. Tap ••• and “Open in browser” to keep playing there.'
          : 'Link copied. Bookmark it or send it to yourself.',
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      posthog.capture('save_game', { method: 'shown', in_app: inApp });
      this.showNotice(`Save this link to play again: ${url}`);
    }
  }

  private updatePracticeClock(): void {
    const practice = this.practice;
    if (!practice) return;
    const timer = this.root.querySelector<HTMLElement>('[data-practice-timer]');
    if (timer && practice.phase === 'think') {
      const seconds = Math.max(0, Math.ceil((practice.thinkEnd - this.now) / 1000));
      timer.innerHTML = `${seconds}<small>s</small>`;
      timer.dataset.digits = String(String(seconds).length);
      timer.classList.toggle('is-urgent', seconds <= 5);
    }
    const next = this.root.querySelector<HTMLElement>('[data-practice-countdown]');
    if (next && practice.phase === 'result') {
      next.textContent = `${Math.max(0, Math.ceil((practice.resultUntil - this.now) / 1000))}s`;
    }
  }

  private practiceName(player: string): string {
    if (player === PRACTICE_SELF) return 'You';
    return PRACTICE_BOTS.find((bot) => bot.id === player)?.name ?? player;
  }

  private warmupResult(log: PracticeGameLog): string {
    return !log.finished ? 'left early' : log.winner ? `${this.practiceName(log.winner)} won` : 'draw';
  }

  /** A past warm-up in a list: opens its rounds, read-only. */
  private renderWarmupRow(log: PracticeGameLog): string {
    return `
                        <button class="mmmm-record-row" type="button" data-action="open-warmup" data-id="${log.endedAt}">
                          <span>Warm-up · ${new Date(log.endedAt).toLocaleDateString()}</span>
                          <span>${escapeHtml(this.warmupResult(log))} · ${log.points} pts</span>
                        </button>`;
  }

  /** You and one bot, like a connection with a player: the warm-ups and the words you met on. */
  private renderBotConnectionDialog(botId: string): string {
    const shared = this.practiceStats.bots.get(botId) ?? { games: 0, rounds: 0, points: 0 };
    const words = sharedPracticeWords(this.practiceGames, botId);
    const games = [...this.practiceGames].reverse();
    const self = this.mask!.humanId;
    const name = this.practiceName(botId);
    const tile = (value: number, label: string): string =>
      `<div class="mmmm-stat-tile"><strong>${value}</strong><span>${label}</span></div>`;
    return `
      <div class="mmmm-dialog-backdrop" data-action="close-dialog">
        <section class="mmmm-dialog mmmm-being-dialog mmmm-connection-dialog mmmm-card-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-connection-title">
          <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
          <header class="mmmm-card-hero">
            <div class="mmmm-connection-ends">
              <button class="mmmm-connection-end" type="button" data-action="open-being" data-id="${escapeAttr(self)}">${this.renderAvatar(self, 'is-large')}<span class="mmmm-sr-only">You</span></button>
              <span class="mmmm-connection-link" aria-hidden="true">${icon('sparkles')}</span>
              <span class="mmmm-connection-end">${this.renderPracticeAvatar(botId, 'is-large')}</span>
            </div>
            <h2 class="mmmm-connection-title" id="mmmm-connection-title">You &amp; ${escapeHtml(name)}</h2>
            <p class="mmmm-card-status">Practice bot${games[0] ? ` · last warm-up ${new Date(games[0].endedAt).toLocaleDateString()}` : ''}</p>
          </header>
          <div class="mmmm-stat-tiles">
            ${tile(shared.games, 'warm-ups')}${tile(shared.rounds, 'matched rounds')}${tile(shared.points, 'shared points')}
          </div>
          <section class="mmmm-card-section">
            <h3 class="mmmm-card-label">shared words <span>${words.length}</span></h3>
            ${
              words.length === 0
                ? '<p class="mmmm-empty-card">Words you both wrote in the same round will show up here.</p>'
                : `<ul class="mmmm-shared-words">${words
                    .slice(0, 12)
                    .map(
                      (entry) => `
                        <li class="mmmm-shared-word">
                          <bdi>${escapeHtml(entry.word)}</bdi>
                          <span class="mmmm-shared-word-count">${entry.rounds} ${entry.rounds === 1 ? 'round' : 'rounds'}</span>
                        </li>`,
                    )
                    .join('')}</ul>`
            }
          </section>
          <section class="mmmm-card-section">
            <h3 class="mmmm-card-label">warm-ups together <span>${games.length}</span></h3>
            <div class="mmmm-record-list">${games.slice(0, this.listLimit('bot-records')).map((log) => this.renderWarmupRow(log)).join('')}</div>
            ${this.renderShowMore('bot-records', games.length)}
            <p class="mmmm-muted mmmm-practice-note">Warm-ups are kept on this device only.</p>
            <button class="mmmm-button is-ghost mmmm-card-warmup" type="button" data-action="practice-start">${icon('play')}New warm-up</button>
          </section>
        </section>
      </div>
    `;
  }

  /** A past warm-up, round by round. Read-only: playing again always starts a new one. */
  private renderWarmupDialog(endedAt: number): string {
    const log = this.practiceGames.find((entry) => entry.endedAt === endedAt);
    if (!log) return '';
    const [pip, juno] = PRACTICE_BOTS as [PracticeBot, PracticeBot];
    const cell = (who: string, word: string | null, met: boolean): string =>
      `<span class="mmmm-warmup-word ${met ? 'is-match' : ''}"><small>${escapeHtml(who)}</small><bdi>${word ? escapeHtml(word) : '—'}</bdi></span>`;
    return `
      <div class="mmmm-dialog-backdrop" data-action="close-dialog">
        <section class="mmmm-dialog mmmm-card-dialog mmmm-warmup-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-warmup-title">
          <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
          <header class="mmmm-warmup-head">
            <p class="mmmm-eyebrow">warm-up · ${new Date(log.endedAt).toLocaleDateString()}</p>
            <h2 id="mmmm-warmup-title">${escapeHtml(capitalize(this.warmupResult(log)))}</h2>
            <p class="mmmm-muted">You scored ${log.points} ${log.points === 1 ? 'point' : 'points'} in ${log.rounds} ${log.rounds === 1 ? 'round' : 'rounds'}.</p>
          </header>
          ${
            log.history.length === 0
              ? '<p class="mmmm-empty-card">The words of this warm-up were not kept.</p>'
              : `<ol class="mmmm-warmup-rounds">${log.history
                  .map((round, index) => {
                    const words = [round.you, round.pip, round.juno];
                    const met = (word: string | null): boolean => Boolean(word) && words.filter((other) => other === word).length > 1;
                    return `<li><span class="mmmm-warmup-index">${index + 1}</span>${cell('You', round.you, met(round.you))}${cell(pip.name, round.pip, met(round.pip))}${cell(juno.name, round.juno, met(round.juno))}</li>`;
                  })
                  .join('')}</ol>`
          }
          <button class="mmmm-button mmmm-card-warmup" type="button" data-action="practice-start">${icon('play')}New warm-up</button>
        </section>
      </div>
    `;
  }

  private renderPracticeAvatar(player: string, size = ''): string {
    if (player === PRACTICE_SELF) return this.renderAvatar(this.mask!.humanId, size);
    const bot = PRACTICE_BOTS.find((entry) => entry.id === player);
    return `<span class="mmmm-avatar ${size}" style="--hue: ${bot?.hue ?? 200}; --avatar-bg: ${avatarColor(player)}" aria-hidden="true"><span class="mmmm-avatar-glyph">${escapeHtml(bot?.emoji ?? '🤖')}</span></span>`;
  }

  private renderPractice(container: HTMLElement | null): void {
    const practice = this.practice;
    if (!container || !practice) return;
    morphHtml(container, `
      <div class="mmmm-room-head" data-practice>
        <button class="mmmm-back" type="button" data-action="leave-practice" aria-label="leave practice">${icon('chevron-left')}</button>
        <span class="mmmm-room-badge is-head" style="--avatar-bg: ${avatarColor('practice', 3)}" aria-hidden="true"><span class="mmmm-avatar-glyph">🤖</span></span>
        <div class="mmmm-room-head-copy">
          <h1>Warm-up</h1>
          <p class="mmmm-room-sub"><span>${icon('users')}you + 2 bots</span><span>${icon('trophy')}then real people</span></p>
        </div>
        <button class="mmmm-button is-ghost mmmm-practice-save" type="button" data-action="save-game" aria-label="save game for later">${icon('share-2')}<span class="mmmm-practice-save-label">Save</span></button>
      </div>
      ${practice.phase === 'done' ? this.renderPracticeDone(practice) : this.renderPracticeRound(practice)}
    `);
  }

  private renderPracticeRound(practice: PracticeState): string {
    const players = practicePlayers();
    const scores = `
      <p class="mmmm-section-label">Points</p>
      <ol class="mmmm-score-list">
        ${players
          .map((player) => ({ player, total: practice.totals.get(player) ?? 0 }))
          .sort((left, right) => right.total - left.total)
          .map(({ player, total }, index) => `<li class="${player === PRACTICE_SELF ? 'is-winner' : ''}"><span class="mmmm-rank">${index + 1}</span>${this.renderPracticeAvatar(player)}<span class="mmmm-score-name">${escapeHtml(this.practiceName(player))}${player === PRACTICE_SELF ? '' : '<small class="mmmm-bot-tag"> · bot</small>'}${this.renderPracticeStatus(practice, player)}</span><strong>${total}</strong></li>`)
          .join('')}
      </ol>`;
    let body: string;
    if (practice.phase === 'think') {
      const seconds = Math.max(0, Math.ceil((practice.thinkEnd - this.now) / 1000));
      const mine = practice.current.words.get(PRACTICE_SELF);
      const slot = mine
        ? `
          <div class="mmmm-answer-slot mmmm-sealed">
            <span class="mmmm-sealed-label">Your word</span>
            <bdi class="mmmm-sealed-word ${mine.length > 10 ? 'is-long' : ''}">${escapeHtml(mine)}</bdi>
            <strong>${icon('check')}Word sent</strong>
          </div>`
        : `
          <form class="mmmm-answer-slot mmmm-seal-form" data-form="practice-word">
            <label class="mmmm-sr-only" for="mmmm-practice-word">Write one word</label>
            <div class="mmmm-seal-row">
              <input id="mmmm-practice-word" name="word" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="send" placeholder="your word" />
              <button class="mmmm-button" type="submit">${icon('send')}Send</button>
            </div>
          </form>`;
      const sub =
        practice.round === 1
          ? 'Any word. Same word as someone? You both score.'
          : 'A new word that links the last round. Where will minds meet?';
      body = `
        <div class="mmmm-round-head is-think">
          <span class="mmmm-timer ${seconds <= 5 ? 'is-urgent' : ''}" data-practice-timer data-digits="${String(seconds).length}">${seconds}<small>s</small></span>
          <div class="mmmm-round-copy">
            <p class="mmmm-eyebrow">warm-up · round ${practice.round}</p>
            <h2>Write one word</h2>
            <p class="mmmm-round-sub">${escapeHtml(sub)}</p>
          </div>
        </div>
        ${slot}
        <div class="mmmm-round-status">
          ${this.renderSealedCount(practiceSealed(practice, this.now), players.length)}
          <span>Hidden until the reveal</span>
        </div>
        ${this.renderPracticeLastRound(practice)}
      `;
    } else {
      const last = practice.rounds[practice.rounds.length - 1]!;
      const result = last.result!;
      const finished = practiceFinished(practice);
      const left = Math.max(0, Math.ceil((practice.resultUntil - this.now) / 1000));
      body = `
        <div class="mmmm-round-head is-result">
          <div class="mmmm-round-copy">
            <p class="mmmm-eyebrow">warm-up · round ${last.round}</p>
            <h2>The words are in</h2>
          </div>
        </div>
        ${this.renderPracticeBanner(result)}
        <div class="mmmm-reveal-grid">
          ${players.map((player) => {
            const word = last.words.get(player);
            const points = result.scores.get(player)?.points ?? 0;
            return `
              <article class="mmmm-reveal ${word ? '' : 'is-missing'} ${points > 0 ? 'is-match' : ''}">
                ${this.renderPracticeAvatar(player)}
                <div class="mmmm-reveal-copy">
                  <span class="mmmm-reveal-who">${escapeHtml(this.practiceName(player))}${player === PRACTICE_SELF ? '' : '<small class="mmmm-bot-tag"> · bot</small>'}</span>
                  <strong>${word ? `<bdi>${escapeHtml(word)}</bdi>` : 'lost in thought'}</strong>
                  ${this.practiceShowWhy && last.why?.get(player) ? `<small class="mmmm-bot-why">${escapeHtml(last.why.get(player)!)}</small>` : ''}
                </div>
                <span class="mmmm-reveal-points">
                  ${points > 0 ? `<b>+${points}</b>` : ''}
                </span>
              </article>`;
          }).join('')}
        </div>
        <p class="mmmm-practice-tip">${escapeHtml(practiceTip(practice))}</p>
        <div class="mmmm-waiting-actions">
          <button class="mmmm-button" type="button" data-action="practice-next">${icon(finished ? 'trophy' : 'arrow-right')}${finished ? 'See who won' : 'Next round'}${practice.idle || finished ? '' : ` <small class="mmmm-next-in" data-practice-countdown>${left}s</small>`}</button>
        </div>
      `;
    }
    return `
      <div class="mmmm-room-layout is-${practice.phase === 'think' ? 'think' : 'result'}" data-practice-layout>
        <div class="mmmm-room-stage">${body}${this.renderPracticeInvite()}</div>
        <aside class="mmmm-room-aside"><div class="mmmm-game-meta">${scores}</div></aside>
      </div>
    `;
  }

  private renderPracticeBanner(result: RoundResult): string {
    const groups = result.groups.filter((group) => group.players.length > 1);
    if (groups.length === 0) {
      return '';
    }
    const mine = groups.find((group) => group.players.includes(PRACTICE_SELF));
    const group = mine ?? groups[0]!;
    const others = group.players.filter((player) => player !== PRACTICE_SELF).map((player) => this.practiceName(player));
    const who = mine
      ? `You and ${listNames(others)} both wrote`
      : `${listNames(group.players.map((player) => this.practiceName(player)))} matched on`;
    const perLetter = group.players.length - 1;
    return `
      <div class="mmmm-match-banner ${mine ? 'is-mine' : ''}">
        <p class="mmmm-match-kicker">${mine ? "It's a match!" : 'A match!'}</p>
        <p class="mmmm-match-who">${escapeHtml(who)}</p>
        ${this.renderLetterTiles(group.word, perLetter)}
        <p class="mmmm-match-score"><b>+${group.pointsEach}</b><span>points each<small>${perLetter === 1 ? 'one point' : `${perLetter} points`} per letter</small></span></p>
      </div>
    `;
  }

  private renderPracticeLastRound(practice: PracticeState): string {
    const last = practice.rounds[practice.rounds.length - 1];
    if (!last) return '';
    return `
      <section class="mmmm-last-round" aria-label="last round">
        <p class="mmmm-section-label">Last round</p>
        <ul class="mmmm-last-list">
          ${practicePlayers()
            .filter((player) => last.words.has(player))
            .map((player) => {
              const points = last.result?.scores.get(player)?.points ?? 0;
              return `
              <li class="${points > 0 ? 'is-match' : ''}">
                ${this.renderPracticeAvatar(player, 'is-small')}
                <span class="mmmm-last-copy">
                  <span class="mmmm-last-name">${escapeHtml(this.practiceName(player))}</span>
                  <bdi class="mmmm-last-word">${escapeHtml(last.words.get(player)!)}</bdi>
                </span>
                ${points > 0 ? `<b class="mmmm-last-points">+${points}</b>` : ''}
              </li>`;
            })
            .join('')}
        </ul>
        <p class="mmmm-last-hint">${icon('lightbulb')}<span>Everyone sees these words. Use them to guess what the others will write.</span></p>
      </section>
    `;
  }

  /**
   * Share an invite link, then leave the warm-up for a real room that waits for
   * the friend. The link names this player, so it finds whichever room they sit in.
   */
  private async inviteFromPractice(): Promise<void> {
    posthog.capture('practice_invite', { source: this.practiceSource, round: this.practice?.round ?? 0 });
    this.holdRoomForInvite = true;
    this.endPractice('play-real');
    await this.inviteFriend();
  }

  /** "typing…" until a bot has sent its word this round, then "sent". */
  private renderPracticeStatus(practice: PracticeState, player: string): string {
    if (practice.phase !== 'think' || player === PRACTICE_SELF) return '';
    const plan = practice.planned.get(player);
    const sent = Boolean(plan && !practice.awaitingWords && plan.at <= this.now);
    return sent
      ? `<small class="mmmm-bot-status is-sent">${icon('check')}sent</small>`
      : '<small class="mmmm-bot-status is-typing">typing<span>.</span><span>.</span><span>.</span></small>';
  }

  /**
   * The page's goal: the real game is with people. Invite a friend (the link
   * brings them to this player's table), or join whoever is online now.
   */
  private renderPracticeInvite(final = false): string {
    const online = this.onlineBeingCount() - 1;
    const live = online > 0
      ? `<p class="mmmm-practice-online"><span class="mmmm-live-dot" aria-hidden="true"></span>${online} ${online === 1 ? 'player' : 'players'} online now</p>`
      : '';
    if (!final) {
      return `
      <section class="mmmm-practice-invite is-compact" aria-label="play with people">
        <p class="mmmm-practice-invite-title">Real games are with people${online > 0 ? ` <span class="mmmm-practice-online"><span class="mmmm-live-dot" aria-hidden="true"></span>${online} online</span>` : ''}</p>
        <div class="mmmm-practice-invite-row">
          <button class="mmmm-button is-ghost" type="button" data-action="practice-invite">${icon('user-plus')}Invite</button>
          <button class="mmmm-button is-ghost" type="button" data-action="practice-play-real">${icon('users')}Find players</button>
        </div>
      </section>
    `;
    }
    return `
      <section class="mmmm-practice-invite is-final" aria-label="play with people">
        <p class="mmmm-practice-invite-title">${final ? 'Now play it for real' : 'Real games are with people'}</p>
        <p class="mmmm-practice-invite-copy">Invite a friend: your link brings them straight to your table. No sign-up for them either.</p>
        ${live}
        <div class="mmmm-waiting-actions">
          <button class="mmmm-button" type="button" data-action="practice-invite">${icon('user-plus')}Invite a friend</button>
          <button class="mmmm-button is-ghost" type="button" data-action="practice-play-real">${icon('users')}${online > 0 ? 'Join a live room' : 'Find a room'}</button>
        </div>
      </section>
    `;
  }

  /** The end of a practice game: who won, the rules now that the player has felt them, and the way on. */
  private renderPracticeDone(practice: PracticeState): string {
    const winner = practiceWinner(practice);
    const points = practice.totals.get(PRACTICE_SELF) ?? 0;
    const won = winner === PRACTICE_SELF;
    const title = won ? 'You win the warm-up!' : winner ? `${this.practiceName(winner)} wins the warm-up` : "It's a draw!";
    const stats = this.practiceStats;
    return `
      <div class="mmmm-final mmmm-practice-done">
        <div class="mmmm-winner">
          <span class="mmmm-trophy">${icon('trophy')}</span>
          ${winner ? this.renderPracticeAvatar(winner, 'is-hero') : ''}
          <h2>${escapeHtml(title)}</h2>
          <p>You scored ${points} in ${practice.rounds.length} rounds</p>
        </div>
        <p class="mmmm-section-label">Final scores</p>
        <ol class="mmmm-score-list">
          ${practicePlayers()
            .map((player) => ({ player, total: practice.totals.get(player) ?? 0 }))
            .sort((left, right) => right.total - left.total)
            .map(({ player, total }, index) => `<li class="${player === winner ? 'is-winner' : ''}"><span class="mmmm-rank">${index + 1}</span>${this.renderPracticeAvatar(player)}<span class="mmmm-score-name">${escapeHtml(this.practiceName(player))}${player === PRACTICE_SELF ? '' : '<small class="mmmm-bot-tag"> · bot</small>'}</span><strong>${total}</strong></li>`)
            .join('')}
        </ol>
        <p class="mmmm-muted">Your warm-ups: ${stats.games} · wins ${stats.wins} · best ${stats.best} points</p>
        <ol class="mmmm-welcome-steps is-compact">
          <li><span class="mmmm-step-badge is-sky">${icon('pencil')}</span><div><strong>One word, all at once</strong><span>No question. Words stay hidden until the reveal.</span></div></li>
          <li><span class="mmmm-step-badge is-mint">${icon('eye')}</span><div><strong>A new word each round</strong><span>Look at the last round and write what links it.</span></div></li>
          <li><span class="mmmm-step-badge is-gold">${icon('sparkles')}</span><div><strong>Match to score</strong><span>Same word as someone: a point per letter. First to ${PRACTICE_TARGET} wins.</span></div></li>
        </ol>
        ${this.renderPracticeInvite(true)}
        <button class="mmmm-text-link" type="button" data-action="practice-start">${icon('refresh-cw')} Warm up again ›</button>
      </div>
    `;
  }

  private openWelcome(): void {
    this.modal = 'welcome';
    this.focusDialog = true;
    this.render();
  }

  private dismissWelcome(): void {
    this.welcomeSeen = true;
    rememberWelcomeSeen();
    if (this.modal === 'welcome') this.modal = null;
    this.graphDirty = true;
    this.render();
  }

  /** Swap a short's designed poster for the real player only after a click. */
  private playWelcomeShort(button: HTMLElement | null, id: string): void {
    const short = WELCOME_SHORTS.find((entry) => entry.id === id);
    const frame = button?.closest<HTMLElement>('.mmmm-video-frame');
    if (!short || !frame) return;
    frame.classList.add('is-playing');
    frame.innerHTML = `
      <iframe
        src="https://www.youtube-nocookie.com/embed/${short.id}?autoplay=1&playsinline=1&rel=0"
        title="MMMM welcome ${escapeAttr(short.label)}"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerpolicy="strict-origin-when-cross-origin"
        allowfullscreen
      ></iframe>
    `;
    frame.querySelector<HTMLIFrameElement>('iframe')?.focus();
  }

  private async createRoom(
    maxPlayers: number,
    pointsTarget: number,
    audio: boolean,
  ): Promise<void> {
    if (
      !isNewRoomMaxPlayers(maxPlayers) ||
      !Number.isInteger(pointsTarget) ||
      pointsTarget < 1 ||
      pointsTarget > 1000
    ) {
      this.showNotice('Choose an odd player limit from 5–15 and 1–1000 points.');
      return;
    }
    const config = createRoomConfig(maxPlayers, pointsTarget, audio === true);
    const envelope = await this.publishRoom(config);
    if (!envelope) return;
    this.modal = null;
    this.joinRoom(config.roomId, true);
  }

  private async publishRoom(config: RoomConfig): Promise<Envelope | null> {
    return this.sendGame({
      kind: 'room',
      roomId: config.roomId,
      maxPlayers: config.maxPlayers,
      pointsTarget: config.pointsTarget,
      audio: config.audio === true,
    }, true);
  }

  private async sealWord(input: string): Promise<void> {
    // Enter and a Send tap can both fire while the first seal is still being
    // hashed. Two seals with different nonces would leave peers holding the
    // first commitment and this browser revealing the second, so the word
    // could never score.
    if (this.sealing) return;
    this.sealing = true;
    try {
      await this.sealWordOnce(input);
    } finally {
      this.sealing = false;
    }
  }

  private async sealWordOnce(input: string): Promise<void> {
    const room = this.active;
    const game = room?.game;
    if (!room || !game || room.dead) return;
    if (game.phase !== 'think') {
      this.showNotice("Time's up for this round. Your word wasn't sent.");
      return;
    }
    if (!game.roundPlayers.includes(this.mask!.humanId)) {
      this.showNotice('You join the next round.');
      return;
    }
    if (game.localSeal) {
      this.showNotice("You've already sent a word this round.");
      return;
    }
    if (game.seals.has(this.mask!.humanId)) {
      this.showNotice('Your word is sealed, but this browser lost its reveal on reload. This round cannot score.');
      return;
    }
    const word = normalizeWord(input);
    if (!word) {
      this.showNotice('Use one word of 1–32 characters: letters, numbers, apostrophe, or hyphen.');
      return;
    }
    const nonce = randomNonceLocal();
    const round = game.round;
    const commitment = await commitmentFor(
      room.config.roomId,
      game.gameId,
      round,
      word,
      nonce,
    );
    // Hashing is async: the round may have ended or been rebuilt meanwhile.
    if (this.active !== room || room.game !== game || game.round !== round || game.phase !== 'think') {
      this.showNotice("Time's up for this round. Your word wasn't sent.");
      return;
    }
    if (game.localSeal) return;
    game.localSeal = { word, nonce, commitment };
    if (this.mask) {
      writeSavedSeal({
        humanId: this.mask.humanId,
        roomId: room.config.roomId,
        gameId: game.gameId,
        round: game.round,
        word,
        nonce,
        commitment,
      });
    }
    const envelope = await this.sendGame({
      kind: 'seal',
      roomId: room.config.roomId,
      gameId: game.gameId,
      round: game.round,
      commitment,
    }, false);
    if (envelope) {
      game.localSealEnvelope = envelope;
      this.handleSeal(envelope, {
        kind: 'seal',
        roomId: room.config.roomId,
        gameId: game.gameId,
        round: game.round,
        commitment,
      });
    }
    this.dirty = true;
    this.render();
  }

  /**
   * A tab-local seal lets a refresh still reveal in the same round. The word
   * never leaves the browser early; only the commitment is published.
   */
  private restoreSavedSeal(room: ActiveRoomState, game: LiveGame): void {
    if (!this.mask) return;
    const saved = readSavedSeal();
    if (!saved) return;
    if (
      saved.humanId !== this.mask.humanId ||
      saved.roomId !== room.config.roomId ||
      saved.gameId !== game.gameId ||
      saved.round !== game.round ||
      !game.roundPlayers.includes(this.mask.humanId)
    ) {
      return;
    }
    game.localSeal = { word: saved.word, nonce: saved.nonce, commitment: saved.commitment };
    if (game.phase !== 'think' || game.seals.has(this.mask.humanId)) return;
    // The original seal envelope may be older than the replay cache. Republish
    // the same commitment so room-mates can still verify this reveal.
    void this.sendGame(
      {
        kind: 'seal',
        roomId: room.config.roomId,
        gameId: game.gameId,
        round: game.round,
        commitment: saved.commitment,
      },
      true,
    ).then((envelope) => {
      if (envelope && !game.localSealEnvelope) game.localSealEnvelope = envelope;
    });
  }

  private clearSavedSealForGame(game: LiveGame): void {
    if (!this.mask || !this.active) return;
    const saved = readSavedSeal();
    if (!saved) return;
    if (
      saved.humanId === this.mask.humanId &&
      saved.roomId === this.active.config.roomId &&
      saved.gameId === game.gameId &&
      saved.round === game.round
    ) {
      clearSavedSeal();
    }
  }

  private beingLabel(id: string): string {
    const verification = this.verifications.get(id);
    const base = displayBeing(id);
    if (verification?.verifiedAt && verification.nickname) {
      return `✓ ${verification.nickname} · ${base}`;
    }
    if (verification?.verifiedAt) return `✓ ${base}`;
    return base;
  }

  private debugLog(...values: unknown[]): void {
    if (new URLSearchParams(window.location.search).has('debug')) {
      console.debug('[mmmm]', ...values);
    }
  }

  private showNotice(text: string): void {
    this.notices.push({ id: crypto.randomUUID(), text, at: Date.now() });
    if (this.notices.length > MAX_NOTICES) this.notices.shift();
    this.dirty = true;
    this.render();
  }

  private render(): void {
    if (!this.initialRender) {
      this.initialRender = true;
    }
    if (!this.root.querySelector('.mmmm-app')) return;
    this.renderHeader();
    const app = this.root.querySelector<HTMLElement>('.mmmm-app');
    const main = this.root.querySelector<HTMLElement>('.mmmm-main');
    const landing = this.root.querySelector<HTMLElement>('[data-region="landing"]');
    const room = this.root.querySelector<HTMLElement>('[data-region="room"]');
    const drawerTab = this.root.querySelector<HTMLButtonElement>('[data-region="drawer-tab"]');
    const practicing = Boolean(this.practice) && !this.active;
    const playing = Boolean(this.active) || practicing;
    const minimized = playing && this.roomMinimized;
    app?.classList.toggle('is-playing', playing);
    main?.classList.toggle('is-playing', playing);
    main?.classList.toggle('is-room-minimized', minimized);
    // On wide screens the world map is the persistent surface. The room opens
    // as a drawer over it and can collapse to a rail. Narrow screens show only
    // the room while it is open; leaving restores the map.
    if (landing) {
      landing.hidden = playing && !this.roomMinimized;
      landing.dataset.view = this.lobbyView();
    }
    app?.classList.toggle('is-room-history', playing && this.roomPage === 'history');
    if (room) room.hidden = !playing;
    if (drawerTab) {
      drawerTab.hidden = !playing || practicing;
      drawerTab.setAttribute('aria-expanded', String(playing && !this.roomMinimized));
      drawerTab.setAttribute(
        'aria-label',
        this.roomMinimized ? 'expand room drawer' : 'minimize room drawer',
      );
      const label = drawerTab.querySelector<HTMLElement>('[data-region="drawer-tab-label"]');
      if (label) label.textContent = this.roomMinimized ? 'back to my room' : 'lobby';
    }
    this.graph?.setVisible(this.mapVisible());
    const focus = captureFocus();
    const roomScroll = room?.scrollTop ?? 0;
    if (practicing) this.renderPractice(room);
    else if (playing) this.renderRoom(room);
    this.renderLanding();
    if (room) room.hidden = !playing || this.roomMinimized;
    if (playing && room) {
      room.scrollTop = roomScroll;
    }
    this.renderNotices();
    if (this.graphDirty) {
      this.graphDirty = false;
      this.updateGraph();
    }
    this.renderDialog();
    restoreFocus(focus);
    this.dirty = false;
  }

  private renderHeader(): void {
    const header = this.root.querySelector<HTMLElement>('.mmmm-topbar');
    if (!header) return;
    const status =
      this.status === 'online' ? 'live' : this.status === 'connecting' ? 'connecting' : 'off';
    const live = header.querySelector<HTMLElement>('.mmmm-live');
    if (live) {
      live.textContent = `${status} · ${this.openRooms().length} open`;
      live.classList.toggle('is-live', this.status === 'online');
    }
  }

  private renderLanding(): void {
    const landing = this.root.querySelector<HTMLElement>('[data-region="landing"]');
    if (!landing) return;
    const side = landing.querySelector<HTMLElement>('[data-region="side"]');
    // While a room is open the landing is compact and the room panel owns the
    // room list. Leaving the room repopulates the side panel for the open map.
    if (side) setHtml(side, this.active ? '' : this.renderSide());
  }

  private renderSide(): string {
    const open = this.openRooms();
    const rooms = [...this.rooms.values()]
      .filter(
        (room) =>
          !this.deadRooms.has(room.roomId) &&
          this.now - room.createdAt <= ROOM_ANNOUNCEMENT_TTL_MS &&
          this.roomPlayerCount(room.roomId) > 0,
      )
      .sort((left, right) => right.createdAt - left.createdAt);
    const dead = this.knownDeadRooms().sort((left, right) => right.deadAt - left.deadAt);
    const online = this.onlineBeingCount();
    const seedRoute = this.mesh?.routeFor('seed') ?? null;
    const hour = new Date(this.now).getHours();
    const greeting = hour < 5 ? 'Good evening!' : hour < 12 ? 'Good morning!' : hour < 18 ? 'Good afternoon!' : 'Good evening!';
    void seedRoute;
    return `
      <div class="mmmm-home-head">
        <div>
          <h2 class="mmmm-home-title">${greeting}</h2>
          <p class="mmmm-online" role="status" aria-live="polite">${online > 1 ? `<strong>${online - 1}</strong> ${online === 2 ? 'player' : 'players'} online now` : 'No one else online yet'}</p>
        </div>
        <button class="mmmm-home-avatar" type="button" data-action="open-being" data-id="${escapeAttr(this.mask!.humanId)}" aria-label="your card" title="Your card">${this.renderAvatar(this.mask!.humanId, 'is-medium')}</button>
      </div>
      <section class="mmmm-play-card" aria-labelledby="mmmm-play-title">
        <h2 id="mmmm-play-title">Play now</h2>
        <p>We'll drop you into a room with other players. You'll be in a game in seconds.</p>
        <button class="mmmm-play-button" type="button" data-action="play-now">${icon('play')}Find a game</button>
      </section>
      <section class="mmmm-home-section is-events" aria-labelledby="mmmm-events-title">
        <h2 id="mmmm-events-title">Scheduled games</h2>
        ${this.renderEvents()}
      </section>
      <section class="mmmm-home-section is-rooms" aria-labelledby="mmmm-rooms-title">
        <div class="mmmm-home-section-head">
          <h2 id="mmmm-rooms-title">Open rooms</h2>
          <span class="mmmm-side-note">${open.length}</span>
        </div>
        <div class="mmmm-room-list">
          ${rooms.length === 0 ? '<p class="mmmm-empty-card">No open rooms right now. Start one and others will find you.</p>' : ''}
          ${rooms.map((room) => this.renderRoomRow(room)).join('')}
          ${dead.slice(0, this.listLimit('home-dead')).map((room) => this.renderDeadRoomRow(room)).join('')}
        </div>
        ${this.renderShowMore('home-dead', dead.length)}
      </section>
      <div class="mmmm-home-actions">
        <button class="mmmm-home-action" type="button" data-action="create-room">${icon('plus')}New room</button>
        <button class="mmmm-home-action" type="button" data-action="show-map">${icon('map')}Player map</button>
      </div>
    `;
  }

  private renderEvents(): string {
    if (!this.mesh?.seedConnected) {
      return '<p class="mmmm-muted">The event list is unavailable right now. Check back in a minute.</p>';
    }
    const events = (this.events?.events ?? []).filter((event) => event.endsAt > this.now);
    if (events.length === 0) return '<p class="mmmm-empty-card">Nothing scheduled yet. Check back later.</p>';
    return `<div class="mmmm-event-list">${events
      .map((event) => this.renderEvent(event))
      .join('')}</div>`;
  }

  private renderEvent(event: GameEvent): string {
    const live = isEventLive(event, this.now);
    const when = live
      ? `ends in ${formatEventCountdown(event.endsAt, this.now)}`
      : `starts in ${formatEventCountdown(event.startsAt, this.now)}`;
    const registered = this.registrations.has(event.id);
    const start = new Date(event.startsAt);
    const time = start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dayDiff = Math.round(
      (new Date(start).setHours(0, 0, 0, 0) - new Date(this.now).setHours(0, 0, 0, 0)) / 86_400_000,
    );
    const day = live ? 'live' : dayDiff === 0 ? 'today' : dayDiff === 1 ? 'tomorrow' : start.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `
      <article class="mmmm-event ${live ? 'is-live' : ''}">
        <div class="mmmm-event-date" aria-hidden="true"><b>${escapeHtml(time)}</b><span>${escapeHtml(day)}</span></div>
        <div class="mmmm-event-copy">
          <h3>${escapeHtml(event.title)}</h3>
          ${event.description ? `<p>${escapeHtml(event.description)}</p>` : ''}
          <span class="mmmm-event-countdown" data-event-countdown="${escapeAttr(event.id)}">${escapeHtml(when)}</span>
          <span class="mmmm-event-state">${live ? 'live now' : 'coming up'}</span>
        </div>
        <button class="mmmm-event-remind ${registered ? 'is-on' : ''}" type="button" data-action="toggle-event" data-id="${escapeAttr(event.id)}" aria-pressed="${registered ? 'true' : 'false'}" aria-label="${registered ? 'registered' : 'remind me'}" title="${registered ? "We'll remind you" : 'Remind me'}">
          ${icon('bell')}
        </button>
      </article>
    `;
  }

  private renderRoomRow(room: RoomAnnouncement): string {
    const roomClaims = this.claims.get(room.roomId);
    const claims = this.roomPlayerCount(room.roomId);
    const active = this.active?.config.roomId === room.roomId;
    const full = claims >= room.maxPlayers;
    const inGame = [...(roomClaims?.values() ?? [])].some((entry) => entry.claim.gameId !== null);
    const state = active
      ? this.active?.game
        ? 'in game'
        : 'waiting'
      : full
        ? 'full'
        : inGame || claims >= 2
          ? inGame
            ? 'in game'
            : 'active'
          : 'waiting';
    const people = [...(roomClaims?.keys() ?? [])].slice(0, 5);
    return `
      <button class="mmmm-room-row" type="button" data-action="select-room" data-id="${escapeAttr(room.roomId)}">
        <span class="mmmm-room-label">${renderRoomBadge(room.roomId)}<span>${escapeHtml(roomName(room.roomId))}</span></span>
        <span class="mmmm-room-meta"><span class="mmmm-room-state is-${escapeAttr(state.replace(/\s+/g, '-'))}">${escapeHtml(roomStateLabel(state))}</span></span>
        <span class="mmmm-room-people"><span class="mmmm-room-avatars" aria-hidden="true">${people.map((id) => this.renderAvatar(id, 'is-small')).join('')}</span><span class="mmmm-room-count">${claims} of ${room.maxPlayers}</span></span>
        <span class="mmmm-room-points">first to ${room.pointsTarget}${room.audio ? ' · voice chat' : ''}</span>
      </button>
    `;
  }

  private renderDeadRoomRow(room: DeadRoomRecord): string {
    return `
      <button class="mmmm-room-row is-dead" type="button" data-action="select-room" data-id="${escapeAttr(room.roomId)}">
        <span class="mmmm-room-label">${renderRoomBadge(room.roomId)}<span>${escapeHtml(roomName(room.roomId))}</span></span>
        <span class="mmmm-room-meta"><span class="mmmm-room-state is-dead">finished</span></span>
        <span class="mmmm-room-people"><span class="mmmm-room-count">see the results</span></span>
      </button>
    `;
  }

  private renderRoom(container: HTMLElement | null): void {
    if (!container || !this.active) return;
    const room = this.active;
    const game = room.game;
    // Voice has its own pill in the header, so the subtitle stays on one line.
    const rules = `${room.config.pointsTarget} to win`;
    // Patch in place: the room re-renders on every roster beat, and replacing
    // it wholesale wiped a half-typed word and swallowed a Send tap that
    // landed mid-render.
    morphHtml(container, `
      <div class="mmmm-room-head" data-room-id="${escapeAttr(room.config.roomId)}">
        <button class="mmmm-back" type="button" data-action="leave-room" aria-label="leave room">${icon('chevron-left')}</button>
        ${renderRoomBadge(room.config.roomId, 'is-head')}
        <div class="mmmm-room-head-copy">
          <p class="mmmm-eyebrow mmmm-sr-only">${room.dead ? 'dead room' : game ? 'game in progress' : 'waiting room'}</p>
          <h1>${escapeHtml(roomName(room.config.roomId))}</h1>
          <p class="mmmm-room-sub"><span>${icon('trophy')}${escapeHtml(rules)}</span><span>${icon('users')}${room.confirmed.length}/${room.config.maxPlayers} players</span></p>
        </div>
        ${this.renderAudioPill(room)}
      </div>
      ${
        this.roomPage === 'history'
          ? this.renderRoomHistoryPage(room)
          : room.dead
            ? `${this.renderDeadRoom(room)}
             <button class="mmmm-more-link" type="button" data-action="open-room-history"><span>Round history &amp; past games</span>${icon('chevron-right')}</button>`
            : this.renderLiveRoom(room)
      }
    `);
  }

  private renderScoreBox(room: ActiveRoomState): string {
    const target = room.config.pointsTarget;
    const score = room.game?.totals.get(this.mask!.humanId) ?? 0;
    return `
      <aside class="mmmm-score-box" aria-label="${escapeAttr(`your points: ${score} of ${target}`)}">
        <span class="mmmm-score-box-label">your points</span>
        <strong class="mmmm-score-box-value">${score}</strong>
        <span class="mmmm-score-box-target">of ${target} to win</span>
      </aside>
    `;
  }

  private renderLiveRoom(room: ActiveRoomState): string {
    const audio = this.renderAudio(room);
    if (!room.game) {
      const copy = this.waitingRoomCopy(room);
      const self = this.mask!.humanId;
      const seats = room.confirmed.filter((player) => !this.isBanned(player)).slice(0, 6);
      const empty = room.confirmed.length < 2 ? 1 : 0;
      return `
        <div class="mmmm-room-layout is-waiting">
        <div class="mmmm-room-stage">
        <div class="mmmm-waiting">
          <div class="mmmm-seats">
            ${seats.map((player) => `<div class="mmmm-seat">${this.renderAvatar(player, 'is-seat')}<span>${player === self ? 'You' : escapeHtml(this.shortName(player))}</span></div>`).join('')}
            ${empty ? '<div class="mmmm-seat is-empty"><span class="mmmm-avatar is-seat is-empty" aria-hidden="true">+</span><span>waiting</span></div>' : ''}
          </div>
          <h2>${copy.headline}</h2>
          <p class="mmmm-muted">${copy.detail}</p>
          <div class="mmmm-waiting-actions">
            <button class="mmmm-button" type="button" data-action="invite">${icon('share-2')}Invite a friend</button>
            <button class="mmmm-button is-ghost" type="button" data-action="toggle-room-drawer">${icon('search')}See other rooms</button>
          </div>
          ${room.confirmed.length < 2 ? `<button class="mmmm-text-link" type="button" data-action="practice-start">🤖 Nobody here yet? Warm up with practice bots ›</button>` : ''}
        </div>
        ${audio}
        </div>
        <aside class="mmmm-room-aside">
          ${this.renderPlayers(room.confirmed, new Map(), room.config.pointsTarget)}
          ${MORE_LINK()}
        </aside>
        </div>
      `;
    }
    const game = room.game;
    const timer = this.phaseTimer(game);
    const phase = this.phaseStack(game);
    const heading = this.roundHeading(game);
    const sealedBy = game.phase === 'think' ? game.seals : null;
    return `
      <div class="mmmm-room-layout is-${game.phase}">
      <div class="mmmm-room-stage">
      <div class="mmmm-round-head is-${game.phase}">
        ${game.phase === 'final' ? '' : `<span class="mmmm-timer ${timer <= 5 ? 'is-urgent' : ''}" data-room-timer data-digits="${String(timer).length}">${timer}<small>s</small></span>`}
        <div class="mmmm-round-copy">
          <p class="mmmm-eyebrow">round ${game.round || 1} · first to ${room.config.pointsTarget}</p>
          <h2>${escapeHtml(heading.title)}</h2>
          <p class="mmmm-round-sub">${escapeHtml(heading.sub)}</p>
          <div class="mmmm-phase-stack mmmm-sr-only">
            ${phase.previous ? `<p class="mmmm-phase is-prev">${escapeHtml(phase.previous)}</p>` : ''}
            <p class="mmmm-phase is-current">${escapeHtml(phase.current)}</p>
            ${phase.next ? `<p class="mmmm-phase is-next">next: ${escapeHtml(phase.next)}</p>` : ''}
          </div>
        </div>
      </div>
      ${this.renderRoundBody(room, game)}
      ${audio}
      </div>
      <aside class="mmmm-room-aside">
        <div class="mmmm-game-meta is-${game.phase}">
          ${this.renderPlayers(game.players, game.totals, room.config.pointsTarget, sealedBy)}
        </div>
        ${MORE_LINK()}
      </aside>
      </div>
    `;
  }

  private renderRoomHistoryPage(room: ActiveRoomState): string {
    const game = room.game;
    const records = this.renderRoomRecords(room.config.roomId);
    return `
      <div class="mmmm-subpage-head">
        <button class="mmmm-back" type="button" data-action="close-room-history" aria-label="back to the game">${icon('chevron-left')}</button>
        <h2>Round history &amp; past games</h2>
      </div>
      ${game ? this.renderRoundHistory(game) : ''}
      ${records}
      ${!game && !records ? '<p class="mmmm-muted">Nothing here yet. Finished rounds and games will show up here.</p>' : ''}
    `;
  }

  private roundHeading(game: LiveGame): { title: string; sub: string } {
    if (game.phase === 'think') {
      // The same words as the warm-up, so a player meets one voice throughout.
      return {
        title: 'Write one word',
        sub: game.round > 1
          ? 'A new word that links the last round. Where will minds meet?'
          : 'Any word. Same word as someone? You both score.',
      };
    }
    if (game.phase === 'reveal') return { title: 'The words are in', sub: "Here's what everyone wrote" };
    if (game.phase === 'result') return { title: `Round ${game.round || 1} results`, sub: 'Points are added up' };
    if (game.phase === 'final') return { title: 'Game over', sub: 'Final scores' };
    return { title: 'Get ready', sub: 'The first round starts in a moment' };
  }

  /**
   * Share a link that leads to this player, wherever they are playing when
   * the friend opens it. Inviting from a room also keeps a lone player there
   * instead of moving them after a few seconds.
   */
  private async inviteFriend(): Promise<void> {
    if (!this.mask) return;
    const room = this.active && !this.active.dead ? this.active.config.roomId : null;
    if (room) {
      this.inviteHoldRoomId = room;
      this.dirty = true;
    }
    const link = new URL('/mmmm/', window.location.origin);
    link.searchParams.set(INVITE_PARAM, this.mask.humanId);
    const url = link.toString();
    // The link rides inside the text, on its own line. Passing it as a
    // separate `url` lets some share targets glue the two together into one
    // broken address.
    const invite = `Come play a quick word game with me! Tap the link to join my room:\n${url}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Join my room', text: invite });
        return;
      }
      await navigator.clipboard.writeText(invite);
      this.showNotice('Invite copied. Paste it to a friend!');
    } catch (error) {
      // Closing the share sheet is not a failure worth a notice.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.showNotice(`Send your friend this link: ${url}`);
    }
  }

  /** Two title-cased words, without the emoji, for tight places such as seats. */
  private shortName(id: string): string {
    const verification = this.verifications.get(id);
    if (verification?.verifiedAt && verification.nickname) return verification.nickname;
    try {
      return avatarName(id);
    } catch {
      return id.slice(0, 6);
    }
  }

  /** The previous round's words, so players can see where the room's mind is. */
  private renderLastRound(game: LiveGame): string {
    const last = game.rounds[game.rounds.length - 1];
    if (!last || last.reveals.length === 0) return '';
    const self = this.mask!.humanId;
    return `
      <section class="mmmm-last-round" aria-label="last round">
        <p class="mmmm-section-label">Last round</p>
        <ul class="mmmm-last-list">
          ${last.reveals
            .filter((reveal) => !this.isBanned(reveal.author))
            .map((reveal) => ({
              reveal,
              points: last.scores.find((score) => score.beingId === reveal.author)?.points ?? 0,
            }))
            .sort(
              (left, right) =>
                Number(right.reveal.author === self) - Number(left.reveal.author === self) ||
                right.points - left.points ||
                left.reveal.word.localeCompare(right.reveal.word),
            )
            .map(({ reveal, points }) => `
              <li class="${points > 0 ? 'is-match' : ''}">
                ${this.renderAvatar(reveal.author, 'is-small')}
                <span class="mmmm-last-copy">
                  <span class="mmmm-last-name">${reveal.author === self ? 'You' : escapeHtml(this.shortName(reveal.author))}</span>
                  <bdi class="mmmm-last-word">${escapeHtml(reveal.word)}</bdi>
                </span>
                ${points > 0 ? `<b class="mmmm-last-points">+${points}</b>` : ''}
              </li>`)
            .join('')}
        </ul>
        <p class="mmmm-last-hint">${icon('lightbulb')}<span>Everyone can see these words. Use them to guess what the others will write.</span></p>
      </section>
    `;
  }

  private waitingRoomCopy(room: ActiveRoomState): { headline: string; detail: string } {
    if (room.confirmed.length < 2 && this.inviteHoldRoomId === room.config.roomId) {
      return {
        headline: 'Waiting for your friend',
        detail: 'Your link brings them to you. You stay here until they arrive.',
      };
    }
    if (room.confirmed.length < 2) {
      return {
        headline: 'Waiting for one more player',
        detail:
          "The game starts as soon as someone joins. If nobody shows up soon, we'll move you to a room with people in it.",
      };
    }
    if (this.liveRemoteGames(room.config.roomId, room.confirmed).size > 0) {
      return {
        headline: 'A game is already under way',
        detail: "You'll join from the next round, starting at 0 points.",
      };
    }
    return {
      headline: 'Getting the game ready…',
      detail: 'It starts by itself in a moment. Anyone who joins later plays from the next round.',
    };
  }

  /** Voice lives in the room header as one pill, like the mockup. */
  private renderAudio(_room: ActiveRoomState): string {
    return '';
  }

  private renderAudioPill(room: ActiveRoomState): string {
    if (!room.config.audio || room.dead || !this.audio) return '';
    const state = this.audio.getState();
    if (!state.enabled) {
      return `
        <div class="mmmm-audio mmmm-mic" aria-label="room audio">
          <span class="mmmm-sr-only">${state.starting ? 'starting audio…' : 'audio off'}</span>
          <button class="mmmm-mic-pill" type="button" data-action="enable-audio" aria-label="enable audio" title="Turn on voice chat" ${state.starting ? 'disabled' : ''}>
            ${icon('mic-off')}<span>${state.starting ? 'Connecting…' : 'Voice'}</span>
          </button>
        </div>
      `;
    }
    const status = this.audioStateLabel(state);
    return `
      <div class="mmmm-audio mmmm-mic is-on" aria-label="room audio">
        <span class="mmmm-sr-only">${state.muted ? 'audio on · muted' : 'audio on'} · ${escapeHtml(status)}</span>
        <button class="mmmm-mic-pill ${state.muted ? 'is-muted' : 'is-live'}" type="button" data-action="toggle-mute" aria-label="${state.muted ? 'unmute' : 'mute'}" aria-pressed="${state.muted ? 'true' : 'false'}" title="${escapeAttr(status)}">
          ${icon(state.muted ? 'mic-off' : 'mic')}<span>${state.muted ? 'Mic off' : 'Mic on'}</span>
        </button>
        <button class="mmmm-mic-close" type="button" data-action="disable-audio" aria-label="turn off" title="Leave voice chat">${icon('plus')}</button>
      </div>
    `;
  }

  private audioStateLabel(state: AudioChannelState): string {
    const live = state.live.length;
    const heard = state.heard.length;
    if (live > 0) return `${live} audio ${live === 1 ? 'peer' : 'peers'} connected${state.muted ? ' · you are muted' : ''}`;
    if (heard > 0) return `${heard} ${heard === 1 ? 'player has' : 'players have'} audio on · connecting`;
    return 'Waiting for another player to enable audio.';
  }

  private renderRoundBody(room: ActiveRoomState, game: LiveGame): string {
    if (game.phase === 'waiting') {
      return '<p class="mmmm-muted">The starting word is being selected. The first round begins in a moment.</p>';
    }
    if (game.phase === 'think') {
      const sealed = game.roundPlayers.filter((player) => game.seals.has(player)).length;
      const self = this.mask!.humanId;
      const selfSealed = game.seals.has(self);
      const canSeal = game.roundPlayers.includes(self) && !game.localSeal && !selfSealed;
      const waiting = this.waitingForSecondSeal(game);
      const waitNote = waiting
        ? `<p class="mmmm-timeout-note">${icon('timer')}<span>${selfSealed ? 'Waiting for one more word. A round needs at least two to count.' : 'A round needs at least two words. Send yours to keep the game going.'} If nobody answers within <span data-room-countdown="timeout">${Math.max(0, Math.ceil((roundTimeoutAt(game.roundStartedAt) - this.now) / 1000))}s</span>, the room closes.</span></p>`
        : '';
      const status = `
        <div class="mmmm-round-status">
          ${this.renderSealedCount(sealed, game.roundPlayers.length)}
          <span>Hidden until the reveal</span>
        </div>`;
      if (!game.roundPlayers.includes(self)) {
        return `
          <div class="mmmm-answer-slot is-watching"><p class="mmmm-muted">You are watching this round. You'll play from the next one, starting at 0 points.</p></div>
          ${status}
          ${waitNote}
          ${this.renderLastRound(game)}
        `;
      }
      let slot: string;
      if (game.localSeal) {
        slot = `
          <div class="mmmm-answer-slot mmmm-sealed">
            <span class="mmmm-sealed-label">Your word</span>
            <bdi class="mmmm-sealed-word ${game.localSeal.word.length > 10 ? 'is-long' : ''}">${escapeHtml(game.localSeal.word)}</bdi>
            <strong>${icon('check')}Word sent</strong>
          </div>`;
      } else if (selfSealed) {
        slot = `
          <div class="mmmm-answer-slot mmmm-sealed">
            <strong>${icon('check')}Word sent</strong>
            <span>The page reloaded and lost your word, so this round won't score for you.</span>
          </div>`;
      } else {
        slot = `
          <form class="mmmm-answer-slot mmmm-seal-form" data-form="seal-word">
            <label class="mmmm-sr-only" for="mmmm-word">Write one word</label>
            <div class="mmmm-seal-row">
              <input id="mmmm-word" name="word" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="your word" ${canSeal ? '' : 'disabled'} />
              <button class="mmmm-button" type="submit" ${canSeal ? '' : 'disabled'}>${icon('send')}Send</button>
            </div>
          </form>`;
      }
      return `
        ${slot}
        ${status}
        ${waitNote}
        ${this.renderLastRound(game)}
      `;
    }
    if (game.phase === 'reveal') {
      const nextRound = Math.max(0, Math.ceil((game.revealEnd - this.now) / 1000));
      const groupedResult = SHOW_REVEAL_GROUPED_RESULT
        ? game.reveals.size > 0
          ? this.renderRoundResult(this.previewRoundResult(game), game.totals)
          : '<p class="mmmm-muted">Waiting for the first word to verify.</p>'
        : '';
      const preview = this.previewRoundResult(game);
      return `
        ${this.renderMatchBanner(preview)}
        ${this.renderWordBoard(game, preview, false)}
        ${groupedResult}
        ${this.renderRoundTip(game, preview)}
        <p class="mmmm-next-note">${icon('timer')}${game.reveals.size < game.roundPlayers.length ? `${game.reveals.size} of ${game.roundPlayers.length} words in · ` : ''}Next round in <span data-room-countdown="reveal">${nextRound}s</span></p>
      `;
    }
    if (game.phase === 'result' && game.roundResult) {
      const left = Math.max(0, Math.ceil((game.resultUntil - this.now) / 1000));
      return `
        ${this.renderMatchBanner(game.roundResult)}
        ${this.renderWordBoard(game, game.roundResult, true)}
        ${this.renderRoundTip(game, game.roundResult)}
        <p class="mmmm-next-note">${icon('timer')}${left === 0 ? 'The next round is starting…' : `Next round in <span data-room-countdown="result">${left}s</span>`}</p>
      `;
    }
    if (game.phase === 'final' && game.final) {
      const splits = game.splitPending && canSplitRoom(room.config.maxPlayers, room.confirmed.length);
      const final = game.final;
      const target = room.config.pointsTarget;
      const board = final.totals.filter((entry) => !this.isBanned(entry.beingId));
      const winnerTotal = final.winner ? board.find((entry) => entry.beingId === final.winner)?.total ?? 0 : 0;
      const title = final.winner
        ? `${final.winner === this.mask!.humanId ? 'You win!' : `${this.shortName(final.winner)} wins!`}`
        : final.reason === 'abandoned'
          ? 'Game over'
          : "It's a draw!";
      const note = room.dead
        ? 'This room is closed. Its results stay on the player map.'
        : final.reason === 'abandoned'
          ? 'Too few players were left, so the room has closed.'
          : splits
            ? 'This room was full, so it splits into two new rooms in'
            : 'A new game starts by itself in';
      return `
        <div class="mmmm-final">
          <div class="mmmm-winner">
            <span class="mmmm-trophy">${icon('trophy')}</span>
            ${final.winner ? this.renderAvatar(final.winner, 'is-hero') : ''}
            <h2>${escapeHtml(title)}</h2>
            ${final.winner ? `<p>${winnerTotal} points · target was ${target}</p>` : ''}
            <p class="mmmm-sr-only">${final.winner ? `${escapeHtml(this.beingLabel(final.winner))} won` : final.reason === 'abandoned' ? 'game abandoned' : 'draw'}</p>
          </div>
          <p class="mmmm-section-label">Final scores</p>
          <ol class="mmmm-score-list">
            ${board
              .map((entry, index) => `<li class="${entry.beingId === final.winner ? 'is-winner' : ''}"><span class="mmmm-rank">${index + 1}</span>${this.renderAvatar(entry.beingId)}<span class="mmmm-score-name">${entry.beingId === this.mask!.humanId ? 'You' : escapeHtml(this.shortName(entry.beingId))}</span><strong>${entry.total}</strong></li>`)
              .join('')}
          </ol>
          <p class="mmmm-final-note">${icon('refresh-cw')}<span>${note}${room.dead || final.reason === 'abandoned' ? '' : ` <span data-room-countdown="final">${Math.max(0, Math.ceil((game.finalUntil - this.now) / 1000))}s</span>. Scores go back to zero.`}</span></p>
          ${room.dead ? '' : `<button class="mmmm-button is-ghost" type="button" data-action="leave-room-final">${icon('log-out')}Leave room</button>`}
          ${game.record ? `<button class="mmmm-text-link" type="button" data-action="open-record" data-id="${escapeAttr(game.record.digest)}">See how the game went ›</button>` : ''}
        </div>
      `;
    }
    return '<p class="mmmm-muted">Waiting for the next round.</p>';
  }

  /** The round's headline: the local player's match if there is one, else the biggest match. */
  private renderMatchBanner(result: RoundResult): string {
    const self = this.mask!.humanId;
    const groups = [...result.groups].filter((group) => group.players.length > 1);
    // Nobody matched: no banner, the one-line tip under the words says it.
    if (groups.length === 0) return '';
    groups.sort((left, right) => right.pointsEach - left.pointsEach);
    const mine = groups.find((group) => group.players.includes(self));
    const group = mine ?? groups[0];
    if (!group) return '';
    const others = group.players.filter((player) => player !== self).map((player) => this.shortName(player));
    const who = mine
      ? `You and ${listNames(others)} both wrote`
      : `${listNames(group.players.map((player) => this.shortName(player)))} matched on`;
    const perLetter = group.players.length - 1;
    return `
      <div class="mmmm-match-banner ${mine ? 'is-mine' : ''}">
        <p class="mmmm-match-kicker">${mine ? "It's a match!" : 'A match!'}</p>
        <p class="mmmm-match-who">${escapeHtml(who)}</p>
        ${this.renderLetterTiles(group.word, perLetter)}
        <p class="mmmm-match-score"><b>+${group.pointsEach}</b><span>points each<small>${perLetter === 1 ? 'one point' : `${perLetter} points`} per letter</small></span></p>
      </div>
    `;
  }

  /** One line under the words, worded as in the warm-up. */
  private renderRoundTip(game: LiveGame, result: RoundResult): string {
    const self = this.mask!.humanId;
    if (!game.roundPlayers.includes(self)) return '';
    const mine = result.groups.find((group) => group.players.includes(self));
    let tip: string;
    if (!mine && !game.reveals.has(self)) {
      tip = game.localSeal || game.seals.has(self) ? '' : 'You didn’t send a word this round.';
    } else if (mine && mine.players.length > 1) {
      tip = `+${mine.pointsEach}! Longer words score more.`;
    } else if (result.groups.some((group) => group.players.length > 1)) {
      tip = 'They matched, you didn’t. Next round, write a new word that links these.';
    } else {
      tip = 'No match. Next round, write a new word that links these.';
    }
    return tip ? `<p class="mmmm-practice-tip">${escapeHtml(tip)}</p>` : '';
  }

  private renderLetterTiles(word: string, perLetter: number): string {
    const letters = [...word];
    return `<div class="mmmm-letter-tiles" aria-label="${escapeAttr(word)}">${letters
      .map((letter) => `<span aria-hidden="true">${escapeHtml(letter.toUpperCase())}<small>+${perLetter}</small></span>`)
      .join('')}</div>`;
  }

  private renderSealedCount(sealed: number, total: number): string {
    return `<p class="mmmm-sealed-count">${sealed} of ${total} answers in</p>`;
  }

  /** Everyone's word with the points it earned; the same board for the reveal and the result. */
  private renderWordBoard(game: LiveGame, result: RoundResult, scored: boolean): string {
    const pointsFor = new Map<string, number>();
    const wordFor = new Map<string, string>();
    for (const group of result.groups) {
      for (const player of group.players) {
        pointsFor.set(player, group.pointsEach);
        wordFor.set(player, group.word);
      }
    }
    // As in the warm-up: the words, and "+N" only where a word matched. The
    // running totals stay in the players list beside or below the board.
    void scored;
    return `
      <div class="mmmm-reveal-grid">
        ${game.roundPlayers.map((player) => {
          const word = game.reveals.get(player)?.word ?? wordFor.get(player);
          const points = pointsFor.get(player) ?? 0;
          return `
            <article class="mmmm-reveal ${word ? '' : 'is-missing'} ${points > 0 ? 'is-match' : ''}">
              ${this.renderAvatar(player)}
              <div class="mmmm-reveal-copy">
                <span class="mmmm-reveal-who">${player === this.mask!.humanId ? 'You' : escapeHtml(this.shortName(player))}</span>
                <strong>${word ? `<bdi>${escapeHtml(word)}</bdi>` : 'lost in thought'}</strong>
              </div>
              <span class="mmmm-reveal-points">${points > 0 ? `<b>+${points}</b>` : ''}</span>
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  private renderRoundResult(result: RoundResult, totals: Map<string, number>): string {
    return `
      <div class="mmmm-result">
        ${result.groups.map((group) => `
          <div class="mmmm-group ${group.players.length > 1 ? 'is-match' : ''}">
            <div class="mmmm-group-word"><bdi>${escapeHtml(group.word)}</bdi></div>
            <div class="mmmm-group-meta">${group.players.length} ${group.players.length === 1 ? 'player' : 'players'} · ${group.characters} letters · ${group.pointsEach > 0 ? `+${group.pointsEach} each` : 'no points'}</div>
            <div class="mmmm-group-players">${group.players.map((player) => escapeHtml(this.beingLabel(player))).join(' · ')}</div>
          </div>
        `).join('')}
        ${result.groups.length === 0 ? '<p class="mmmm-muted">Nobody revealed a word, so nobody scored this round.</p>' : ''}
      </div>
      <p class="mmmm-muted">${totals.size} ${totals.size === 1 ? 'player' : 'players'} · first to ${this.active?.config.pointsTarget ?? DEFAULT_POINTS_TARGET} points</p>
    `;
  }

  private previewRoundResult(game: LiveGame): RoundResult {
    const words = new Map<string, string>();
    for (const [author, reveal] of game.reveals) words.set(author, reveal.word);
    return scoreReveals(words);
  }

  private renderRoundHistory(game: LiveGame): string {
    const rounds = game.rounds;
    const currentRound = game.round || 1;
    const roundInProgress =
      game.phase !== 'final' && !rounds.some((round) => round.round === game.round);
    if (this.historyGameId !== game.gameId) {
      this.historyGameId = game.gameId;
      this.historyExpanded = false;
    }
    const newestFirst = [...rounds].reverse();
    const recent = newestFirst.slice(0, HISTORY_RECENT_ROUNDS);
    const older = newestFirst.slice(HISTORY_RECENT_ROUNDS);
    return `
      <section class="mmmm-round-history" aria-labelledby="mmmm-round-history-title">
        <div class="mmmm-side-head">
          <div class="mmmm-side-title">
            <h2 id="mmmm-round-history-title">round history</h2>
            <p class="mmmm-side-sub">this game · newest first</p>
          </div>
          <span class="mmmm-side-note">${rounds.length}</span>
        </div>
        <ol class="mmmm-history-list">
          ${
            roundInProgress
              ? `
                <li class="mmmm-history-round is-current">
                  <div class="mmmm-history-head">
                    <h3>round ${currentRound}</h3>
                    <span>${escapeHtml(this.historyRoundState(game))}</span>
                  </div>
                  <p class="mmmm-history-note">${escapeHtml(this.historyRoundNote(game))}</p>
                </li>
              `
              : ''
          }
          ${recent.map((round) => this.renderHistoryRound(round)).join('')}
        </ol>
        ${
          older.length > 0
            ? `
              <details class="mmmm-history-more"${this.historyExpanded ? ' open' : ''}>
                <summary>${older.length} earlier ${older.length === 1 ? 'round' : 'rounds'}</summary>
                <ol class="mmmm-history-older">
                  ${older.map((round) => this.renderHistoryRound(round)).join('')}
                </ol>
              </details>
            `
            : ''
        }
        ${
          rounds.length === 0 && !roundInProgress
            ? '<p class="mmmm-muted">No rounds were completed in this game.</p>'
            : ''
        }
      </section>
    `;
  }

  private renderHistoryRound(round: RoundRecord): string {
    const scoredWords = new Map<string, RoundRecord['scores'][number]>();
    for (const score of round.scores) {
      if (score.points <= 0 || scoredWords.has(score.word)) continue;
      scoredWords.set(score.word, score);
    }
    const calculations = [...scoredWords.values()].sort(
      (left, right) => right.points - left.points || left.word.localeCompare(right.word),
    );
    return `
      <li class="mmmm-history-round">
        <div class="mmmm-history-head">
          <h3>round ${round.round}</h3>
          <span>${round.scores.reduce((sum, score) => sum + score.points, 0)} points</span>
        </div>
        <div class="mmmm-history-words">
          ${round.scores.map((score) => `
            <div class="mmmm-history-word">
              <span>${escapeHtml(this.beingLabel(score.beingId))}</span>
              <span class="mmmm-history-word-value"><bdi>${escapeHtml(score.word || 'lost in thought')}</bdi><strong>${score.points}</strong></span>
            </div>
          `).join('')}
        </div>
        ${
          calculations.length > 0
            ? `
              <div class="mmmm-history-calc">
                ${calculations.map((score) => `
                  <span class="mmmm-history-calc-line">
                    <bdi>${escapeHtml(score.word)}</bdi>
                    <span>${score.matches} ${score.matches === 1 ? 'match' : 'matches'} × ${score.characters} ${score.characters === 1 ? 'letter' : 'letters'} = <strong>${score.points}</strong> each</span>
                  </span>
                `).join('')}
              </div>
            `
            : ''
        }
      </li>
    `;
  }

  private historyRoundState(game: LiveGame): string {
    if (game.phase === 'waiting') return 'starting';
    if (game.phase === 'think') return 'thinking';
    if (game.phase === 'reveal') return 'revealing';
    if (game.phase === 'result') return 'result';
    return 'in progress';
  }

  private historyRoundNote(game: LiveGame): string {
    if (game.phase === 'waiting') return 'The first round is starting.';
    if (game.phase === 'think') {
      return `${game.seals.size} of ${game.roundPlayers.length} answers in.`;
    }
    if (game.phase === 'reveal') {
      return `${game.reveals.size} of ${game.roundPlayers.length} ${
        game.roundPlayers.length === 1 ? 'word' : 'words'
      } revealed.`;
    }
    return 'The round is in progress.';
  }

  private renderTarget(target: number): string {
    return `
      <p class="mmmm-target" role="note" aria-label="${escapeAttr(
        `${target} points to win`,
      )}">
        <strong>${target}</strong>
        <span class="mmmm-target-copy"><b>points to win</b><span>The first being to reach the target ends the game.</span></span>
      </p>
    `;
  }

  private renderTargetDenominator(target: number): string {
    return `<span class="mmmm-target-denominator"> / ${target}</span>`;
  }

  private renderPlayers(
    players: string[],
    totals: Map<string, number>,
    target: number,
    sealedBy: ReadonlyMap<string, unknown> | null = null,
  ): string {
    const sorted = [...players]
      .filter((player) => !this.isBanned(player))
      .sort((left, right) => {
        const totalLeft = totals.get(left) ?? 0;
        const totalRight = totals.get(right) ?? 0;
        return totalRight - totalLeft || left.localeCompare(right);
      });
    const self = this.mask!.humanId;
    const directPeers = new Set(this.mesh?.livePeerIds() ?? []);
    return `
      <section class="mmmm-players" aria-labelledby="mmmm-players-title">
        <div class="mmmm-side-head">
          <div class="mmmm-side-title">
            <h2 id="mmmm-players-title">Players</h2>
          </div>
          <span class="mmmm-side-note">${sorted.length}</span>
        </div>
        <div class="mmmm-player-list">
          ${sorted.map((player) => {
            const direct = player !== self && directPeers.has(player);
            const route = direct ? this.mesh?.routeFor(player) ?? null : null;
            return `
            <div class="mmmm-player">
              ${this.renderAvatar(player)}
              <span class="mmmm-player-main">
              <button class="mmmm-player-id mmmm-player-link" type="button" data-action="open-being" data-id="${escapeAttr(player)}">${escapeHtml(this.shortName(player))}${player === self ? ' (you)' : ''}</button>
              ${sealedBy ? `<span class="mmmm-player-status ${sealedBy.has(player) ? 'is-sent' : ''}">${sealedBy.has(player) ? `${icon('check')}sent` : `${icon('loader')}thinking…`}</span>` : ''}
              </span>
              ${player === self ? '' : this.renderPlayerConnection(player, direct, route)}
              <strong class="mmmm-player-score">${totals.get(player) ?? 0}${this.renderTargetDenominator(target)}</strong>
            </div>
          `;
          }).join('')}
        </div>
      </section>
    `;
  }

  private renderPlayerConnection(
    player: string,
    direct: boolean,
    route: PeerRoute | null,
  ): string {
    if (direct) {
      const detail = route ? this.routeTitle(route) : 'connected directly';
      const family = route ? ` · ${this.routeLabel(route)}` : '';
      return `<span class="mmmm-route is-direct" title="${escapeAttr(detail)}" aria-label="${escapeAttr(detail)}">direct${family}</span>`;
    }
    const trace = this.mesh?.pathTraceFor(player);
    const shortest = trace?.paths[0];
    if (!trace || !shortest || shortest.length === 0) {
      return '<span class="mmmm-route is-relay" title="connected through relay" aria-label="connected through relay">relay</span>';
    }
    const visible = shortest.slice(0, 3).map((id) => this.pathPeerLabel(id));
    const more = shortest.length - visible.length;
    const summary = `relay · via ${visible.join(' · ')}${more > 0 ? ` +${more}` : ''}`;
    const detail = `relayed ${this.pathFullLabel(shortest, player)}${
      trace.paths.length > 1 ? ` · ${trace.paths.length} paths observed` : ''
    }`;
    const lines = trace.paths
      .map((path) => `<span class="mmmm-path-line">${escapeHtml(this.pathFullLabel(path, player))}</span>`)
      .join('');
    return `
      <details class="mmmm-path">
        <summary class="mmmm-route is-relay is-path" title="${escapeAttr(detail)}">${escapeHtml(summary)}</summary>
        <span class="mmmm-path-list">
          ${lines}
          <span class="mmmm-path-note">Shortest first. Inbound observations from this player's messages; best effort, not routing.</span>
        </span>
      </details>
    `;
  }

  private pathPeerLabel(beingId: string): string {
    if (beingId === this.mesh?.seedBeingId) return 'seed';
    const verification = this.verifications.get(beingId);
    if (verification?.nickname) return verification.nickname;
    return formatWords(shortWords(idToWords(beingId), 1));
  }

  private pathPeerFullLabel(beingId: string): string {
    if (beingId === this.mesh?.seedBeingId) return 'seed';
    const words = formatWords(idToWords(beingId));
    const verification = this.verifications.get(beingId);
    return verification?.nickname ? `${verification.nickname} (${words})` : words;
  }

  private pathFullLabel(path: readonly string[], targetId: string): string {
    return [
      this.pathPeerFullLabel(targetId),
      ...path.map((id) => this.pathPeerFullLabel(id)),
      'you',
    ].join(' → ');
  }

  private routeLabel(route: PeerRoute): string {
    if (route.family === 'ipv4') return 'v4';
    if (route.family === 'ipv6') return 'v6';
    return 'hidden';
  }

  private routeTitle(route: PeerRoute): string {
    const family =
      route.family === 'ipv4'
        ? 'IPv4'
        : route.family === 'ipv6'
          ? 'IPv6'
          : route.hiddenByMdns
            ? 'address family hidden by mDNS'
            : 'address family unavailable';
    return `connected directly · ${family}`;
  }

  private renderDeadRoom(room: ActiveRoomState): string {
    const records = this.records.filter((record) => record.roomId === room.config.roomId);
    return `
      <div class="mmmm-final">
        <p class="mmmm-eyebrow">dead room</p>
        <h2>This room is read-only.</h2>
        <p class="mmmm-muted">A room dies when it has had a game and fewer than two players remain. Its records stay here.</p>
        ${records.length === 0 ? '<p class="mmmm-muted">No local record is available.</p>' : ''}
        <div class="mmmm-record-list">
          ${records.map((record) => `
            <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
              <span>${new Date(record.endedAt).toLocaleString()}</span>
              <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(this.beingLabel(record.winner))} won` : 'draw'}</span>
              <span>${witnessLabel(record.signatures.length)}</span>
            </button>
          `).join('')}
        </div>
      </div>
    `;
  }

  private listLimit(key: string): number {
    return this.listLimits.get(key) ?? LIST_PAGE;
  }

  private renderShowMore(key: string, total: number): string {
    const shown = this.listLimit(key);
    if (total <= shown) return '';
    const left = total - shown;
    return `<button class="mmmm-show-more" type="button" data-action="show-more" data-id="${escapeAttr(key)}">Show ${Math.min(left, LIST_PAGE)} more <span>${left} left</span></button>`;
  }

  private renderRoomRecords(roomId: string): string {
    const records = this.records.filter((record) => record.roomId === roomId);
    if (records.length === 0) return '';
    return `
      <section class="mmmm-room-records">
        <div class="mmmm-side-head"><h2>Past games</h2><span class="mmmm-side-note">${records.length}</span></div>
        <div class="mmmm-record-list">
          ${records.slice(0, this.listLimit(`room:${roomId}`)).map((record) => `
            <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
              <span>${new Date(record.endedAt).toLocaleString()}</span>
              <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(this.beingLabel(record.winner))} won` : 'draw'}</span>
              <span>${witnessLabel(record.signatures.length)}</span>
            </button>
          `).join('')}
        </div>
        ${this.renderShowMore(`room:${roomId}`, records.length)}
      </section>
    `;
  }

  private renderNotices(): void {
    const container = this.root.querySelector<HTMLElement>('[data-region="notices"]');
    if (!container) return;
    container.innerHTML = this.notices
      .map((notice) => `<div class="mmmm-notice" role="status">${escapeHtml(notice.text)}</div>`)
      .join('');
  }

  /**
   * The "?" sheet: one screen, no steps. Rules, a button straight into a
   * warm-up, and the example clips folded away for whoever wants them.
   */
  private renderWelcomeDialog(): string {
    return `
      <div class="mmmm-dialog-backdrop mmmm-welcome-backdrop" data-action="dismiss-welcome">
        <section class="mmmm-dialog mmmm-welcome is-sheet" role="dialog" aria-modal="true" aria-labelledby="mmmm-welcome-title" aria-describedby="mmmm-welcome-lead">
          <div class="mmmm-welcome-top">
            <h2 class="mmmm-welcome-sheet-title" id="mmmm-welcome-title">How to play</h2>
            <button class="mmmm-welcome-skip" type="button" data-action="dismiss-welcome" aria-label="close">Close</button>
          </div>
          <div class="mmmm-welcome-body">
            <p class="mmmm-welcome-lead" id="mmmm-welcome-lead">Everyone writes one word at the same time. Match someone and you both score.</p>
            <ol class="mmmm-welcome-steps">
              <li><span class="mmmm-step-badge is-sky">${icon('pencil')}</span><div><strong>Write one word</strong><span>Anything. 20 seconds.</span></div></li>
              <li><span class="mmmm-step-badge is-gold">${icon('eye')}</span><div><strong>Reveal, then link</strong><span>All words appear. Next, write what links them.</span></div></li>
              <li><span class="mmmm-step-badge is-accent">${icon('sparkles')}</span><div><strong>Match to score</strong><span>A point per letter for each match.</span></div></li>
            </ol>
            <details class="mmmm-welcome-clips">
              <summary>${icon('play')}Watch people play <small>2 short clips</small></summary>
              <div class="mmmm-video-grid">
                ${WELCOME_SHORTS.map((short, index) => this.renderWelcomeShort(short, index)).join('')}
              </div>
            </details>
          </div>
          <div class="mmmm-welcome-bottom">
            <button class="mmmm-button mmmm-welcome-cta" type="button" data-action="welcome-practice">${icon('play')}Try it now</button>
            <p class="mmmm-welcome-small">A warm-up with 2 bots. No sign-up.</p>
          </div>
        </section>
      </div>
    `;
  }

  /** A round, colored badge for a being: its first emoji on a hue derived from its ID. */
  private renderAvatar(id: string, size = ''): string {
    let symbol = '?';
    try {
      symbol = avatarEmoji(id);
    } catch {
      // Keep the placeholder.
    }
    return `<span class="mmmm-avatar ${size}" style="--hue: ${beingHue(id)}; --avatar-bg: ${avatarColor(id)}" aria-hidden="true"><span class="mmmm-avatar-glyph">${escapeHtml(symbol)}</span></span>`;
  }

  private renderWelcomeShort(short: { id: string; label: string }, index: number): string {
    const poster = `https://i.ytimg.com/vi/${short.id}/oar2.jpg`;
    const youtube = `https://youtube.com/shorts/${short.id}`;
    return `
      <figure class="mmmm-video">
        <div class="mmmm-video-frame">
          <button class="mmmm-video-button" type="button" data-action="play-short" data-id="${escapeAttr(short.id)}" aria-label="Play ${escapeAttr(short.label)}" style="background-image: url('${poster}')">
            <span class="mmmm-video-index">0${index + 1}</span>
            <span class="mmmm-video-play" aria-hidden="true">▶</span>
          </button>
        </div>
        <figcaption class="mmmm-video-meta">
          <span>${escapeHtml(short.label)}</span>
          <a href="${youtube}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeAttr(short.label)} on YouTube">YouTube ↗</a>
        </figcaption>
      </figure>
    `;
  }

  private renderDialog(): void {
    const container = this.root.querySelector<HTMLElement>('[data-region="dialog"]');
    if (!container) return;
    const pairStats =
      this.modal === 'connection' && this.selectedPair
        ? this.worldHistory.pairs.get(pairKey(this.selectedPair.a, this.selectedPair.b))
        : undefined;
    const selectedRoomRecord =
      this.modal === 'room' && this.selectedRoomId
        ? this.records.find((record) => record.roomId === this.selectedRoomId)
        : undefined;
    const baseKey = !this.modal
      ? ''
      : this.modal === 'welcome'
        ? 'welcome'
        : this.modal === 'record'
          ? `record:${this.recordView?.digest ?? ''}`
          : this.modal === 'being'
            ? `being:${this.selectedBeingId ?? ''}:${this.worldOnline.has(this.selectedBeingId ?? '') ? 1 : 0}:${this.worldHistory.beings.get(this.selectedBeingId ?? '')?.games ?? 0}:${this.isBanned(this.selectedBeingId ?? '') ? 1 : 0}:${[...this.bans.keys()].join(',')}`
            : this.modal === 'connection' && this.selectedPair
              ? `connection:${this.selectedPair.a}|${this.selectedPair.b}:${pairStats?.games ?? 0}:${pairStats?.points ?? 0}:${pairStats?.rounds ?? 0}:${pairStats?.words.size ?? 0}`
              : this.modal === 'bot-connection'
                ? `bot-connection:${this.selectedBot ?? ''}:${this.practiceGames.length}`
              : this.modal === 'warmup'
                ? `warmup:${this.selectedWarmup ?? ''}`
              : this.modal === 'ban'
                ? `ban:${this.selectedBeingId ?? ''}`
                : this.modal === 'room'
                  ? `room:${this.selectedRoomId ?? ''}:${this.knownDeadRoom(this.selectedRoomId ?? '') ? 1 : 0}:${this.claims.get(this.selectedRoomId ?? '')?.size ?? 0}:${selectedRoomRecord?.digest ?? ''}:${selectedRoomRecord?.signatures.length ?? 0}`
                  : 'create';
    // "Show more" grows a list without changing anything else, so the limits are part of the key.
    const limits = [...this.listLimits].map(([list, shown]) => `${list}=${shown}`).join(',');
    const key = baseKey && limits ? `${baseKey}|${limits}` : baseKey;
    if (key === this.dialogKey && (key !== '' || container.innerHTML === '')) return;
    this.dialogKey = key;
    if (!this.modal) {
      container.innerHTML = '';
      return;
    }
    if (this.modal === 'welcome') {
      container.innerHTML = this.renderWelcomeDialog();
    } else if (this.modal === 'create') {
      container.innerHTML = `
        <div class="mmmm-dialog-backdrop" data-action="dismiss-create">
          <form class="mmmm-dialog mmmm-create" data-form="create-room" data-auto-points-target="${DEFAULT_POINTS_TARGET}" role="dialog" aria-modal="true" aria-labelledby="mmmm-create-title">
            <div class="mmmm-create-head">
              <h2 id="mmmm-create-title">New room</h2>
              <button class="mmmm-create-close" type="button" data-action="dismiss-create" aria-label="close">${icon('plus')}</button>
            </div>
            <p class="mmmm-create-lead">The game starts as soon as two people are in. You can't change these settings later.</p>
            <div class="mmmm-create-field">
              <label for="mmmm-create-players"><strong>Players</strong><span>Room size</span></label>
              <div class="mmmm-stepper">
                <button type="button" data-action="step-field" data-field="maxPlayers" data-delta="-2" aria-label="fewer players">−</button>
                <input id="mmmm-create-players" name="maxPlayers" type="number" inputmode="numeric" min="5" max="15" step="2" value="${DEFAULT_MAX_PLAYERS}" required />
                <button type="button" data-action="step-field" data-field="maxPlayers" data-delta="2" aria-label="more players">+</button>
              </div>
            </div>
            <div class="mmmm-create-field">
              <label for="mmmm-create-points"><strong>Points to win</strong><span>First to reach it wins</span></label>
              <div class="mmmm-stepper">
                <button type="button" data-action="step-field" data-field="pointsTarget" data-delta="-5" aria-label="fewer points">−</button>
                <input id="mmmm-create-points" name="pointsTarget" type="number" inputmode="numeric" min="1" max="1000" value="${DEFAULT_POINTS_TARGET}" required />
                <button type="button" data-action="step-field" data-field="pointsTarget" data-delta="5" aria-label="more points">+</button>
              </div>
            </div>
            <label class="mmmm-create-field mmmm-create-toggle">
              <span class="mmmm-create-toggle-icon">${icon('mic')}</span>
              <span class="mmmm-create-toggle-copy"><strong>Voice chat</strong><span>Talk while you play. Nothing is recorded.</span></span>
              <input name="audio" type="checkbox" role="switch" checked />
            </label>
            <div class="mmmm-create-actions">
              <button class="mmmm-button" type="submit">${icon('plus')}Create room</button>
              <button class="mmmm-button is-ghost" type="button" data-action="dismiss-create">Cancel</button>
            </div>
          </form>
        </div>
      `;
    } else if (this.modal === 'room') {
      const roomId = this.selectedRoomId;
      if (!roomId) return;
      const room = this.rooms.get(roomId);
      const dead = this.knownDeadRoom(roomId);
      const claims = this.roomPlayerCount(roomId);
      const full = room ? claims >= room.maxPlayers : false;
      container.innerHTML = `
        <div class="mmmm-dialog-backdrop" data-action="close-dialog">
          <section class="mmmm-dialog ${dead ? 'mmmm-record-dialog' : ''}" role="dialog" aria-modal="true" aria-labelledby="mmmm-room-title">
            <button class="mmmm-dialog-close" type="button" data-action="close-dialog" aria-label="close">×</button>
            <p class="mmmm-eyebrow">${dead ? 'dead room' : 'room'}</p>
            <h2 id="mmmm-room-title">${escapeHtml(roomLabel(roomId))}</h2>
            <p class="mmmm-muted">${dead ? `Read-only record. This room cannot be joined. ${dead.config.maxPlayers} players max · ${dead.config.pointsTarget} ${dead.config.pointsTarget === 1 ? 'point' : 'points'}${dead.config.audio ? ' · live audio' : ''}.` : room ? `${claims}/${room.maxPlayers} players · ${room.pointsTarget} points · ${room.audio ? 'live audio' : 'text only'}` : 'This room is no longer announced.'}</p>
            ${room?.audio && !dead ? '<p class="mmmm-audio-note">Audio stays off until you enable it. Enabling uses your microphone; mute keeps you listening.</p>' : ''}
            ${room && !dead && !full ? `<button class="mmmm-button" type="button" data-action="join-room" data-id="${escapeAttr(roomId)}">join room</button>` : ''}
            ${full && !dead ? '<p class="mmmm-notice-inline">This room is full. Honest peers will not add another player.</p>' : ''}
            ${dead ? this.renderDeadRoomDialogRecords(roomId) : room ? this.renderDialogRecords(roomId) : ''}
          </section>
        </div>
      `;
    } else if (this.modal === 'being' && this.selectedBeingId) {
      container.innerHTML = this.renderBeingDialog(this.selectedBeingId);
    } else if (this.modal === 'connection' && this.selectedPair) {
      container.innerHTML = this.renderConnectionDialog(this.selectedPair);
    } else if (this.modal === 'bot-connection' && this.selectedBot) {
      container.innerHTML = this.renderBotConnectionDialog(this.selectedBot);
    } else if (this.modal === 'warmup' && this.selectedWarmup !== null) {
      container.innerHTML = this.renderWarmupDialog(this.selectedWarmup);
    } else if (this.modal === 'ban' && this.selectedBeingId) {
      const beingId = this.selectedBeingId;
      container.innerHTML = `
        <div class="mmmm-dialog-backdrop" data-action="close-dialog">
          <section class="mmmm-dialog mmmm-card-dialog mmmm-mute-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-ban-title">
            <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
            <header class="mmmm-card-hero">
              ${this.renderAvatar(beingId, 'is-large')}
              <h2 id="mmmm-ban-title">Mute ${escapeHtml(this.shortName(beingId))}?</h2>
            </header>
            <ul class="mmmm-mute-facts">
              <li>You won't see or hear them, and you won't play with them.</li>
              <li>If they're in your room now, they drop out of your game. You stay.</li>
              <li>They aren't told, and they can still see your card.</li>
              <li>You can unmute them any time from your own card.</li>
            </ul>
            <div class="mmmm-mute-actions">
              <button class="mmmm-button" type="button" data-action="confirm-ban">${icon('ban')}Mute player</button>
              <button class="mmmm-button is-ghost" type="button" data-action="close-dialog">Cancel</button>
            </div>
          </section>
        </div>
      `;
    } else if (this.modal === 'record' && this.recordView) {
      container.innerHTML = `
        <div class="mmmm-dialog-backdrop" data-action="close-dialog">
          <section class="mmmm-dialog mmmm-record-dialog mmmm-card-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-record-title">
            <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
            <header class="mmmm-card-hero">
              ${renderRoomBadge(this.recordView.roomId, 'is-head')}
              <h2 id="mmmm-record-title">${escapeHtml(roomName(this.recordView.roomId))}</h2>
              <p class="mmmm-card-status">${escapeHtml(new Date(this.recordView.endedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</p>
            </header>
            ${this.renderRecordDetail(this.recordView)}
          </section>
        </div>
      `;
    }
    if (this.focusDialog) {
      this.focusDialog = false;
      const focusable = container.querySelector<HTMLElement>('input, button, [href]');
      focusable?.focus({ preventScroll: true });
    }
  }

  private renderConnectionDialog(pair: { a: string; b: string }): string {
    const stats = this.worldHistory.pairs.get(pairKey(pair.a, pair.b));
    const records = this.records.filter((record) => {
      const participants = recordParticipants(record);
      return participants.includes(pair.a) && participants.includes(pair.b);
    });
    const self = this.mask?.humanId;
    const nameOf = (beingId: string): string => (beingId === self ? 'You' : this.shortName(beingId));
    const renderEnd = (beingId: string): string => `
        <button class="mmmm-connection-end" type="button" data-action="open-being" data-id="${escapeAttr(beingId)}">
          ${this.renderAvatar(beingId, 'is-large')}
          <span class="mmmm-sr-only">${escapeHtml(nameOf(beingId))}</span>
        </button>`;
    const lastPlayed = stats?.lastPlayed
      ? `Last played together ${new Date(stats.lastPlayed).toLocaleDateString()}`
      : 'No finished game together yet';
    const sharedWords = [...(stats?.words ?? [])].sort(
      ([leftWord, left], [rightWord, right]) =>
        right.rounds - left.rounds ||
        right.lastPlayed - left.lastPlayed ||
        leftWord.localeCompare(rightWord),
    );
    const tile = (value: number, label: string): string =>
      `<div class="mmmm-stat-tile"><strong>${value}</strong><span>${label}</span></div>`;
    return `
      <div class="mmmm-dialog-backdrop" data-action="close-dialog">
        <section class="mmmm-dialog mmmm-being-dialog mmmm-connection-dialog mmmm-card-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-connection-title">
          <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
          <header class="mmmm-card-hero">
            <div class="mmmm-connection-ends">
              ${renderEnd(pair.a)}
              <span class="mmmm-connection-link" aria-hidden="true">${icon('sparkles')}</span>
              ${renderEnd(pair.b)}
            </div>
            <h2 class="mmmm-connection-title" id="mmmm-connection-title">${escapeHtml(nameOf(pair.a))} &amp; ${escapeHtml(nameOf(pair.b))}</h2>
            <p class="mmmm-card-status">${escapeHtml(lastPlayed)}</p>
          </header>
          <div class="mmmm-stat-tiles">
            ${tile(stats?.games ?? 0, 'games together')}${tile(stats?.rounds ?? 0, 'matched rounds')}${tile(stats?.points ?? 0, 'shared points')}
          </div>
          <section class="mmmm-card-section">
            <h3 class="mmmm-card-label">shared words <span>${sharedWords.length}</span></h3>
            ${
              sharedWords.length === 0
                ? '<p class="mmmm-empty-card">Words you both wrote in the same round will show up here.</p>'
                : `<ul class="mmmm-shared-words">${sharedWords
                    .slice(0, 12)
                    .map(
                      ([word, shared]) => `
                        <li class="mmmm-shared-word">
                          <bdi>${escapeHtml(word)}</bdi>
                          <span class="mmmm-shared-word-count">${shared.rounds} ${shared.rounds === 1 ? 'round' : 'rounds'}</span>
                        </li>`,
                    )
                    .join('')}</ul>`
            }
          </section>
          <section class="mmmm-card-section">
            <h3 class="mmmm-card-label">games together <span>${records.length}</span></h3>
            ${
              records.length === 0
                ? "<p class=\"mmmm-empty-card\">You haven't finished a game together yet.</p>"
                : `<div class="mmmm-record-list">${records
                    .slice(0, this.listLimit('pair-records'))
                    .map(
                      (record) => `
                        <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
                          <span>${escapeHtml(roomName(record.roomId))} · ${new Date(record.endedAt).toLocaleDateString()}</span>
                          <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(nameOf(record.winner))} won` : 'draw'}</span>
                        </button>`,
                    )
                    .join('')}</div>${this.renderShowMore('pair-records', records.length)}`
            }
          </section>
        </section>
      </div>
    `;
  }

  private renderBeingDialog(beingId: string): string {
    if (this.isBanned(beingId)) return this.renderMutedDialog(beingId);
    const self = this.mask?.humanId;
    const isSelf = beingId === self;
    const online = isSelf || this.worldOnline.has(beingId);
    const stats = this.worldHistory.beings.get(beingId);
    const pair = self ? this.worldHistory.pairs.get(pairKey(self, beingId)) : undefined;
    const roomId = this.worldMemberships.get(beingId);
    const room = roomId ? this.worldRooms.get(roomId) : undefined;
    const records = this.records.filter((record) =>
      recordParticipants(record).includes(beingId),
    );
    const connections = [...this.worldHistory.pairs.entries()]
      .map(([key, pair]) => {
        const [left, right] = key.split('\u0000');
        if (!left || !right) return null;
        const other = left === beingId ? right : right === beingId ? left : null;
        if (!other || other === beingId || pair.points <= 0) return null;
        if (
          this.untrustable.has(other) ||
          this.isBanned(other) ||
          other === this.mesh?.seedBeingId
        ) {
          return null;
        }
        return { other, pair };
      })
      .filter((entry): entry is { other: string; pair: PairHistory } => entry !== null)
      .sort(
        (left, right) =>
          right.pair.points - left.pair.points ||
          right.pair.lastPlayed - left.pair.lastPlayed,
      );
    const verification = this.verifications.get(beingId);
    // Your own card counts warm-ups with the bots too; they live only in this browser.
    const warmups = isSelf ? this.practiceStats : null;
    const games = (stats?.games ?? 0) + (warmups?.games ?? 0);
    const points = (stats?.points ?? 0) + (warmups?.points ?? 0);
    const rooms = stats?.rooms.size ?? 0;
    const connectionRows = [
      ...connections.map(({ other, pair }) => ({
        points: pair.points,
        last: pair.lastPlayed,
        html: `
                           <button class="mmmm-connection-row" type="button" data-action="open-connection" data-id="${escapeAttr(`${beingId}|${other}`)}">
                             ${this.renderAvatar(other, 'is-small')}
                             <span class="mmmm-connection-row-name">${escapeHtml(this.shortName(other))}</span>
                             <span class="mmmm-connection-row-meta">${pair.points} pts · ${pair.rounds} ${pair.rounds === 1 ? 'round' : 'rounds'}</span>
                           </button>`,
      })),
      ...[...(warmups?.bots ?? new Map<string, { games: number; rounds: number; points: number }>())]
        .filter(([, shared]) => shared.points > 0)
        .map(([bot, shared]) => ({
          points: shared.points,
          last: 0,
          html: `
                           <button class="mmmm-connection-row" type="button" data-action="open-bot-connection" data-id="${escapeAttr(bot)}">
                             ${this.renderPracticeAvatar(bot, 'is-small')}
                             <span class="mmmm-connection-row-name">${escapeHtml(this.practiceName(bot))}<small class="mmmm-bot-tag"> · bot</small></span>
                             <span class="mmmm-connection-row-meta">${shared.points} pts · ${shared.rounds} ${shared.rounds === 1 ? 'round' : 'rounds'}</span>
                           </button>`,
        })),
    ].sort((left, right) => right.points - left.points || right.last - left.last);
    const gameRows = [
      ...records.map((record) => ({
        at: record.endedAt,
        html: `
                        <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
                          <span>${escapeHtml(roomName(record.roomId))} · ${new Date(record.endedAt).toLocaleDateString()}</span>
                          <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(record.winner === self ? 'You' : this.shortName(record.winner))} won` : 'draw'}</span>
                        </button>`,
      })),
      ...(isSelf ? this.practiceGames : []).map((log) => ({
        at: log.endedAt,
        html: this.renderWarmupRow(log),
      })),
    ].sort((left, right) => right.at - left.at);
    const name = this.shortName(beingId);
    const status = isSelf ? "That's you" : online ? 'Online now' : 'Offline';
    const canBan =
      !isSelf &&
      !this.localMaskIds.has(beingId) &&
      beingId !== this.mesh?.seedBeingId &&
      !this.isBanned(beingId);
    const tile = (value: number, label: string): string =>
      `<div class="mmmm-stat-tile"><strong>${value}</strong><span>${label}</span></div>`;
    return `
      <div class="mmmm-dialog-backdrop" data-action="close-dialog">
        <section class="mmmm-dialog mmmm-being-dialog mmmm-card-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-being-title">
          <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
          <header class="mmmm-card-hero">
            ${this.renderAvatar(beingId, 'is-large')}
            <h2 id="mmmm-being-title">${escapeHtml(name)}</h2>
            <p class="mmmm-card-status ${online ? 'is-online' : ''}">${escapeHtml(status)}${verification?.verifiedAt ? ' · verified' : ''}</p>
          </header>
          ${
            room
              ? `<button class="mmmm-card-room" type="button" data-action="select-room" data-id="${escapeAttr(room.id)}">
                   ${renderRoomBadge(room.id)}
                   <span><small>${isSelf ? 'You are in' : 'Playing in'}</small><strong>${escapeHtml(roomName(room.id))}</strong></span>
                   ${icon('chevron-right')}
                 </button>`
              : ''
          }
          <div class="mmmm-stat-tiles">
            ${
              isSelf
                ? `${tile(games, 'games')}${tile(points, 'points')}${tile(rooms, rooms === 1 ? 'room' : 'rooms')}`
                : `${tile(pair?.games ?? 0, 'games together')}${tile(pair?.points ?? 0, 'shared points')}${tile(pair?.rounds ?? 0, 'matched rounds')}`
            }
          </div>
          ${
            connectionRows.length === 0
              ? ''
              : `<section class="mmmm-card-section">
                   <h3 class="mmmm-card-label">connections <span>${connectionRows.length}</span></h3>
                   <div class="mmmm-connection-list">
                     ${connectionRows
                       .slice(0, this.listLimit('connections'))
                       .map((row) => row.html)
                       .join('')}
                   </div>
                   ${this.renderShowMore('connections', connectionRows.length)}
                 </section>`
          }
          <section class="mmmm-card-section">
            <h3 class="mmmm-card-label">${isSelf ? 'your games' : 'games together'} <span>${gameRows.length}</span></h3>
            ${
              gameRows.length === 0
                ? `<p class="mmmm-empty-card">${isSelf ? 'Your finished games will show up here.' : "You haven't finished a game together yet."}</p>`
                : `<div class="mmmm-record-list">${gameRows
                    .slice(0, this.listLimit('being-records'))
                    .map((row) => row.html)
                    .join('')}</div>${this.renderShowMore('being-records', gameRows.length)}`
            }
            ${isSelf ? `<button class="mmmm-button is-ghost mmmm-card-warmup" type="button" data-action="practice-start">${icon('play')}Warm up with bots</button>` : ''}
          </section>
          ${beingId === this.mesh?.seedBeingId ? '' : this.renderTechDetails(beingId, isSelf, room?.id)}
          ${isSelf ? this.renderMutedList() : ''}
          ${
            canBan
              ? `<button class="mmmm-chip mmmm-player-ban" type="button" data-action="ban-being" data-id="${escapeAttr(beingId)}">${icon('ban')}Mute this player</button>`
              : ''
          }
        </section>
      </div>
    `;
  }

  /** A muted player's card: who they are, and the way back. Nothing else. */
  private renderMutedDialog(beingId: string): string {
    const ban = this.bans.get(beingId);
    const since = ban ? ` since ${new Date(ban.bannedAt).toLocaleDateString()}` : '';
    return `
      <div class="mmmm-dialog-backdrop" data-action="close-dialog">
        <section class="mmmm-dialog mmmm-being-dialog mmmm-card-dialog" role="dialog" aria-modal="true" aria-labelledby="mmmm-being-title">
          <button class="mmmm-card-close" type="button" data-action="close-dialog" aria-label="close">${icon('plus')}</button>
          <header class="mmmm-card-hero is-muted">
            ${this.renderAvatar(beingId, 'is-large')}
            <h2 id="mmmm-being-title">${escapeHtml(this.shortName(beingId))}</h2>
            <p class="mmmm-card-status">${icon('ban')}Muted${escapeHtml(since)}</p>
          </header>
          <p class="mmmm-muted mmmm-muted-note">You don't see or hear this player, and you don't play with them. They were not told.</p>
          <button class="mmmm-button" type="button" data-action="unban-being" data-id="${escapeAttr(beingId)}">Unmute</button>
        </section>
      </div>
    `;
  }

  /**
   * Muted players live in your own card, folded like Technical details,
   * newest first, each with Unmute. The fold remembers being open, so an
   * Unmute (which re-renders the card) does not snap it shut.
   */
  private renderMutedList(): string {
    if (this.bans.size === 0) return '';
    const bans = [...this.bans.values()].sort((left, right) => right.bannedAt - left.bannedAt);
    return `
      <details class="mmmm-card-tech mmmm-card-muted"${this.mutedExpanded ? ' open' : ''}>
        <summary><span>Muted players <span class="mmmm-card-muted-count">${bans.length}</span></span>${icon('chevron-right')}</summary>
        <div class="mmmm-muted-list">
          ${bans
            .map(
              (ban) => `
                <div class="mmmm-muted-row">
                  ${this.renderAvatar(ban.humanId, 'is-small')}
                  <span class="mmmm-muted-name">${escapeHtml(this.shortName(ban.humanId))}<small>muted ${escapeHtml(new Date(ban.bannedAt).toLocaleDateString())}</small></span>
                  <button class="mmmm-chip" type="button" data-action="unban-being" data-id="${escapeAttr(ban.humanId)}">Unmute</button>
                </div>`,
            )
            .join('')}
        </div>
        <p>Only you see this list. Muted players aren't told.</p>
      </details>
    `;
  }

  private renderTechDetails(beingId: string, isSelf: boolean, roomId?: string): string {
    let words = '';
    try {
      words = idToWords(beingId).join(' ');
    } catch {
      words = '';
    }
    const row = (label: string, value: string, mono = false): string =>
      `<div class="mmmm-tech-row"><dt>${label}</dt><dd${mono ? ' class="is-mono"' : ''}>${escapeHtml(value)}</dd></div>`;
    return `
      <details class="mmmm-card-tech">
        <summary>Technical details ${icon('chevron-right')}</summary>
        <dl>
          ${words ? row(isSelf ? 'Your 8 words' : 'Their 8 words', words) : ''}
          ${row('Player key', beingId, true)}
          ${isSelf && roomId ? row('Room code', roomId, true) : ''}
          ${isSelf ? row('App version', `v${version}`) : ''}
          ${isSelf ? row('Saved', 'Only in this browser') : ''}
        </dl>
        <p>${
          isSelf
            ? "Anyone can see these words, but only you can play with them. Read them to a friend on a call: if their screen shows the same 8 words in your card, they know it's really you."
            : "Anyone can see these words, but only this player can play with them. To check it's really your friend, ask them to read their 8 words on a call. If they match, it's them."
        }</p>
      </details>`;
  }

  private renderRecordDetail(record: GameRecord): string {
    const self = this.mask?.humanId;
    const nameOf = (beingId: string): string => (beingId === self ? 'You' : this.shortName(beingId));
    const outcome =
      record.reason === 'abandoned'
        ? `<div class="mmmm-record-outcome is-abandoned">${icon('timer')}<span><strong>The game ended early</strong><small>Not enough players kept going.</small></span></div>`
        : record.winner
          ? `<div class="mmmm-record-outcome">${this.renderAvatar(record.winner, 'is-medium')}<span><strong>${escapeHtml(nameOf(record.winner))} won</strong><small>${icon('trophy')}${record.scores.find((entry) => entry.beingId === record.winner)?.total ?? 0} points</small></span></div>`
          : `<div class="mmmm-record-outcome">${icon('trophy')}<span><strong>It was a draw</strong><small>Nobody pulled ahead.</small></span></div>`;
    const board = [...record.scores].sort((left, right) => right.total - left.total);
    const tile = (value: string | number, label: string): string =>
      `<div class="mmmm-stat-tile"><strong>${value}</strong><span>${label}</span></div>`;
    return `
      ${outcome}
      <div class="mmmm-stat-tiles">
        ${tile(record.rounds.length, record.rounds.length === 1 ? 'round' : 'rounds')}${tile(record.config.pointsTarget, 'points to win')}${tile(record.scores.length, record.scores.length === 1 ? 'player' : 'players')}
      </div>
      ${
        board.length === 0
          ? ''
          : `<section class="mmmm-card-section">
               <h3 class="mmmm-card-label">final scores</h3>
               <ol class="mmmm-score-list">
                 ${board
                   .map((entry, index) => `<li class="${entry.beingId === record.winner ? 'is-winner' : ''}"><span class="mmmm-rank">${index + 1}</span>${this.renderAvatar(entry.beingId)}<button class="mmmm-score-name mmmm-player-link" type="button" data-action="open-being" data-id="${escapeAttr(entry.beingId)}">${escapeHtml(nameOf(entry.beingId))}</button><strong>${entry.total}</strong></li>`)
                   .join('')}
               </ol>
             </section>`
      }
      <section class="mmmm-card-section">
        <h3 class="mmmm-card-label">rounds <span>${record.rounds.length}</span></h3>
        ${
          record.rounds.length === 0
            ? '<p class="mmmm-empty-card">No round finished in this game.</p>'
            : `<div class="mmmm-record-rounds">${record.rounds
                .map((round) => {
                  const pointsFor = new Map(round.scores.map((score) => [score.beingId, score.points]));
                  return `
                    <div class="mmmm-record-round">
                      <span class="mmmm-record-round-label">Round ${round.round}</span>
                      <div class="mmmm-record-words">
                        ${
                          round.reveals.length === 0
                            ? '<span class="mmmm-muted">No words</span>'
                            : round.reveals
                                .map((reveal) => {
                                  const points = pointsFor.get(reveal.author) ?? 0;
                                  return `<span class="mmmm-record-word ${points > 0 ? 'is-match' : ''}" title="${escapeAttr(nameOf(reveal.author))}">${this.renderAvatar(reveal.author, 'is-small')}<bdi>${escapeHtml(reveal.word)}</bdi>${points > 0 ? `<b>+${points}</b>` : ''}</span>`;
                                })
                                .join('')
                        }
                      </div>
                    </div>`;
                })
                .join('')}</div>`
        }
      </section>
      <p class="mmmm-record-witness">${icon('shield-check')}<span>${record.signatures.length === 0 ? 'Not confirmed by other players yet.' : `Confirmed by ${record.signatures.length} ${record.signatures.length === 1 ? 'player' : 'players'}`}</span></p>
    `;
  }

  private renderDeadRoomDialogRecords(roomId: string): string {
    const records = this.records.filter((record) => record.roomId === roomId);
    if (records.length === 0) {
      return '<p class="mmmm-muted">No game record is held locally for this room.</p>';
    }
    const [latest, ...earlier] = records;
    return `
      <div class="mmmm-side-head">
        <h3>${earlier.length === 0 ? 'game record' : 'latest game'}</h3>
        <span class="mmmm-side-note">${earlier.length === 0 ? '1 game' : `1 of ${records.length} games`}</span>
      </div>
      ${latest ? this.renderRecordDetail(latest) : ''}
      ${
        earlier.length === 0
          ? ''
          : `<div class="mmmm-side-head">
               <h3>earlier games</h3>
               <span class="mmmm-side-note">${earlier.length}</span>
             </div>
             <div class="mmmm-record-list">
               ${earlier.map((record) => `
                 <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
                   <span>${new Date(record.endedAt).toLocaleString()}</span>
                   <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(this.beingLabel(record.winner))} won` : 'draw'}</span>
                   <span>${witnessLabel(record.signatures.length)}</span>
                 </button>
               `).join('')}
             </div>`
      }
    `;
  }

  private renderDialogRecords(roomId: string): string {
    const records = this.records.filter((record) => record.roomId === roomId);
    if (records.length === 0) return '';
    return `<div class="mmmm-record-list">${records.map((record) => `
      <button class="mmmm-record-row" type="button" data-action="open-record" data-id="${escapeAttr(record.digest)}">
        <span>${new Date(record.endedAt).toLocaleString()}</span>
        <span>${record.reason === 'abandoned' ? 'abandoned' : record.winner ? `${escapeHtml(this.beingLabel(record.winner))} won` : 'draw'}</span>
      </button>
    `).join('')}</div>`;
  }

  private updateGraph(): void {
    if (!this.graph) return;
    if (this.historyDirty) {
      this.worldHistory = buildWorldHistory(this.records, this.roundReceipts);
      this.historyDirty = false;
    }
    const history = this.worldHistory;
    const selfId = this.mask?.humanId ?? null;
    const seedId = this.mesh?.seedBeingId ?? null;
    const excluded = (beingId: string): boolean =>
      beingId === seedId || this.isHiddenBeing(beingId);
    const online = (beingId: string): boolean => {
      if (beingId === selfId) return true;
      const seenAt = this.presence.get(beingId);
      return seenAt !== undefined && seenAt + PRESENCE_MS > this.now;
    };

    const liveRooms: RoomAnnouncement[] = [];
    if (
      this.active &&
      !this.active.dead &&
      !this.deadRooms.has(this.active.config.roomId) &&
      this.now - this.active.config.createdAt <= ROOM_ANNOUNCEMENT_TTL_MS
    ) {
      liveRooms.push(this.active.config);
    }
    for (const room of this.rooms.values()) {
      if (liveRooms.some((entry) => entry.roomId === room.roomId)) continue;
      if (this.deadRooms.has(room.roomId)) continue;
      if (this.now - room.createdAt > ROOM_ANNOUNCEMENT_TTL_MS) continue;
      liveRooms.push(room);
    }

    const beingIds = new Set<string>();
    if (selfId) beingIds.add(selfId);
    for (const [beingId, seenAt] of this.presence) {
      if (seenAt + PRESENCE_MS > this.now) beingIds.add(beingId);
    }
    for (const beingId of history.beings.keys()) beingIds.add(beingId);

    const rooms: WorldRoom[] = [];
    const memberships = new Map<string, string>();
    for (const room of liveRooms) {
      const members = this.liveRoomMembers(room.roomId).filter(
        (beingId) => !excluded(beingId),
      );
      members.sort();
      // A room with no beings is dead. It leaves the canvas even when its
      // signed announcement is still cached, and whether or not it hosted a
      // game; concluded games survive through record-backed beings and links.
      if (members.length === 0) continue;
      for (const beingId of members) {
        beingIds.add(beingId);
        if (!memberships.has(beingId)) memberships.set(beingId, room.roomId);
      }
      const inGame =
        (this.active?.config.roomId === room.roomId &&
          Boolean(this.active.game) &&
          !this.active.dead) ||
        [...(this.claims.get(room.roomId)?.values() ?? [])].some(
          (entry) => entry.claim.gameId !== null,
        );
      const players = members.length;
      const state: WorldRoomState =
        players >= room.maxPlayers
          ? 'full'
          : inGame || players >= 2
            ? 'active'
            : 'waiting';
      const round =
        this.active?.config.roomId === room.roomId ? this.active.game?.round ?? 0 : 0;
      rooms.push({
        id: room.roomId,
        label: roomLabel(room.roomId),
        detail: `${players}/${room.maxPlayers}${round > 0 ? ` · round ${round}` : ''}`,
        state,
        players,
        capacity: room.maxPlayers,
        members,
      });
    }

    const beings: WorldBeing[] = [];
    for (const beingId of beingIds) {
      if (!beingId || excluded(beingId)) continue;
      beings.push({
        id: beingId,
        label: this.worldLabel(beingId),
        online: online(beingId) || memberships.has(beingId),
        self: beingId === selfId,
      });
    }

    const links: WorldLink[] = [];
    for (const [key, pair] of history.pairs) {
      if (pair.points <= 0) continue;
      const [left, right] = key.split('\u0000');
      if (!left || !right) continue;
      if (!beingIds.has(left) || !beingIds.has(right)) continue;
      if (excluded(left) || excluded(right)) continue;
      links.push({ a: left, b: right, points: pair.points });
    }

    this.worldOnline = new Set(beings.filter((being) => being.online).map((being) => being.id));
    this.worldRooms = new Map(rooms.map((room) => [room.id, room]));
    this.worldMemberships = memberships;
    this.graph.setData({ beings, rooms, links });
    this.graph.setSelected({
      being: this.selectedBeingId,
      room: this.selectedRoomId,
      link: this.selectedPair,
    });
  }

  /** Confirmed members of a live room, including this client when active. */
  private liveRoomMembers(roomId: string): string[] {
    if (this.active && this.active.config.roomId === roomId && !this.active.dead) {
      return [...this.active.confirmed];
    }
    const roomClaims = this.claims.get(roomId);
    if (!roomClaims) return [];
    const live = new Set(
      relayLivePeers(roomClaims, this.now, 0, ROSTER_LIVE_MS, ROSTER_INTERVAL_MS),
    );
    return mutualRoster(
      new Map(
        [...roomClaims]
          .filter(([beingId]) => live.has(beingId))
          .map(([beingId, state]) => [beingId, state.claim]),
      ),
    );
  }

  private worldLabel(beingId: string): string {
    if (beingId === this.mask?.humanId) return 'you';
    const verification = this.verifications.get(beingId);
    if (verification?.nickname) return verification.nickname;
    return displayBeing(beingId);
  }

  private waitingForSecondSeal(game: LiveGame): boolean {
    return (
      game.phase === 'think' &&
      !roundHasMinimumSeals(game.seals.size) &&
      this.now >= game.thinkEnd
    );
  }

  private phaseTimer(game: LiveGame): number {
    const until = this.waitingForSecondSeal(game)
      ? roundTimeoutAt(game.roundStartedAt)
      : game.phase === 'think'
        ? game.thinkEnd
        : game.phase === 'reveal'
          ? game.revealEnd
          : game.phase === 'result'
            ? game.resultUntil
            : game.phase === 'final'
              ? game.finalUntil
              : this.now;
    return Math.max(0, Math.ceil((until - this.now) / 1000));
  }

  private phaseLabel(game: LiveGame): string {
    if (game.phase === 'think') return 'thinking phase';
    if (game.phase === 'reveal') return 'reveal phase';
    if (game.phase === 'result') return 'result phase';
    if (game.phase === 'final') return 'final phase';
    return 'waiting phase';
  }

  /** The current phase with the one behind and the one ahead, for the header wheel. */
  private phaseStack(game: LiveGame): {
    previous: string | null;
    current: string;
    next: string | null;
  } {
    const current = this.phaseLabel(game);
    if (game.phase === 'think') {
      return {
        previous: game.round > 1 ? 'result phase' : 'waiting phase',
        current,
        next: 'reveal phase',
      };
    }
    if (game.phase === 'reveal') {
      return { previous: 'thinking phase', current, next: 'result phase' };
    }
    if (game.phase === 'result') {
      return { previous: 'reveal phase', current, next: 'thinking phase' };
    }
    if (game.phase === 'final') {
      return {
        previous: game.final?.reason === 'target' ? 'reveal phase' : 'thinking phase',
        current,
        next: null,
      };
    }
    return { previous: null, current, next: 'thinking phase' };
  }
}

function readWelcomeSeen(): boolean {
  try {
    return window.localStorage.getItem(WELCOME_SEEN_KEY) === '1';
  } catch {
    // Private modes may deny storage. Showing the welcome for this load is safe.
    return false;
  }
}

const PRACTICE_GAMES_KEY = 'mmmm-practice-games-v1';
const PRACTICE_GAMES_KEPT = 200;

/** This browser's warm-ups, summed up. Kept apart from signed game records. */
interface PracticeStats {
  games: number;
  wins: number;
  best: number;
  points: number;
  /** Bot id → warm-ups together, matched rounds and shared points. */
  bots: Map<string, { games: number; rounds: number; points: number }>;
}

function practiceStatsOf(logs: readonly PracticeGameLog[]): PracticeStats {
  const stats: PracticeStats = { games: 0, wins: 0, best: 0, points: 0, bots: new Map() };
  for (const log of logs) {
    stats.games += 1;
    if (log.winner === PRACTICE_SELF) stats.wins += 1;
    stats.best = Math.max(stats.best, log.points);
    stats.points += log.points;
    for (const [bot, shared] of Object.entries(log.bots)) {
      const entry = stats.bots.get(bot) ?? { games: 0, rounds: 0, points: 0 };
      entry.games += 1;
      entry.rounds += shared.rounds;
      entry.points += shared.points;
      stats.bots.set(bot, entry);
    }
  }
  return stats;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function readPracticeGames(): PracticeGameLog[] {
  const count = (value: unknown): number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  try {
    const value = JSON.parse(window.localStorage.getItem(PRACTICE_GAMES_KEY) ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    const bots = new Set(PRACTICE_BOTS.map((bot) => bot.id));
    return value.flatMap((entry): PracticeGameLog[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const log = entry as Record<string, unknown>;
      const winner = typeof log.winner === 'string' && (log.winner === PRACTICE_SELF || bots.has(log.winner)) ? log.winner : null;
      const shared: PracticeGameLog['bots'] = {};
      for (const bot of bots) {
        const raw = (log.bots as Record<string, Record<string, unknown>> | undefined)?.[bot];
        shared[bot] = { rounds: count(raw?.rounds), points: count(raw?.points) };
      }
      const finished = log.finished !== false;
      const word = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 32) : '');
      const history = Array.isArray(log.history)
        ? log.history.slice(0, 30).flatMap((round: unknown) => {
            if (typeof round !== 'object' || round === null) return [];
            const entry = round as Record<string, unknown>;
            return [{ you: word(entry.you) || null, pip: word(entry.pip), juno: word(entry.juno) }];
          })
        : [];
      return [{ endedAt: count(log.endedAt), rounds: count(log.rounds), points: count(log.points), winner: finished ? winner : null, finished, bots: shared, history }];
    });
  } catch {
    return [];
  }
}

function savePracticeGame(log: PracticeGameLog): PracticeGameLog[] {
  const logs = [...readPracticeGames(), log].slice(-PRACTICE_GAMES_KEPT);
  try {
    window.localStorage.setItem(PRACTICE_GAMES_KEY, JSON.stringify(logs));
  } catch {
    // A denied write only loses this warm-up from the card.
  }
  return logs;
}

function rememberWelcomeSeen(): void {
  try {
    window.localStorage.setItem(WELCOME_SEEN_KEY, '1');
  } catch {
    // A denied write only means the welcome appears again next load.
  }
}

/**
 * Friendly, widely recognised emoji for player and room pictures. The pick is a
 * pure function of the ID, so every client shows the same picture for the same
 * player without any new message. The full identity emoji stay in the ID itself.
 */
/** Avatar pictures and the names that go with them: "Brave Fox" wears 🦊. */
const AVATARS: readonly (readonly [string, string])[] = [
  ['🦊', 'Fox'], ['🐼', 'Panda'], ['🐯', 'Tiger'], ['🦁', 'Lion'], ['🐻', 'Bear'], ['🐨', 'Koala'],
  ['🐸', 'Frog'], ['🐵', 'Monkey'], ['🐰', 'Bunny'], ['🐱', 'Cat'], ['🐶', 'Puppy'], ['🐷', 'Piglet'],
  ['🐮', 'Cow'], ['🐔', 'Hen'], ['🐧', 'Penguin'], ['🦉', 'Owl'], ['🐙', 'Octopus'], ['🐳', 'Whale'],
  ['🐬', 'Dolphin'], ['🦋', 'Butterfly'], ['🐝', 'Bee'], ['🐞', 'Ladybug'], ['🐢', 'Turtle'], ['🦄', 'Unicorn'],
  ['🦒', 'Giraffe'], ['🦓', 'Zebra'], ['🐘', 'Elephant'], ['🦔', 'Hedgehog'], ['🦦', 'Otter'], ['🦝', 'Raccoon'],
  ['🦩', 'Flamingo'], ['🐠', 'Goldfish'], ['🍎', 'Apple'], ['🍊', 'Orange'], ['🍋', 'Lemon'], ['🍉', 'Melon'],
  ['🍓', 'Berry'], ['🍒', 'Cherry'], ['🍑', 'Peach'], ['🍍', 'Pineapple'], ['🥝', 'Kiwi'], ['🥑', 'Avocado'],
  ['🥕', 'Carrot'], ['🌻', 'Sunflower'], ['🌸', 'Blossom'], ['🌵', 'Cactus'], ['🍀', 'Clover'], ['🍄', 'Mushroom'],
  ['🐹', 'Hamster'], ['🐭', 'Mouse'], ['🦘', 'Kangaroo'], ['🦥', 'Sloth'], ['🦜', 'Parrot'], ['🐥', 'Chick'],
  ['🦆', 'Duck'], ['🦭', 'Seal'], ['🐌', 'Snail'], ['🦀', 'Crab'], ['🦙', 'Llama'], ['🦛', 'Hippo'],
  ['🦌', 'Deer'], ['🐑', 'Lamb'], ['🍐', 'Pear'], ['🍇', 'Grape'],
];
const AVATAR_ADJECTIVES = [
  'Brave', 'Clever', 'Cheerful', 'Gentle', 'Happy', 'Kind', 'Lucky', 'Merry',
  'Quiet', 'Sunny', 'Swift', 'Witty', 'Bold', 'Calm', 'Curious', 'Daring',
  'Eager', 'Friendly', 'Jolly', 'Lively', 'Noble', 'Playful', 'Proud', 'Bright',
  'Sparkly', 'Wise', 'Zesty', 'Cozy', 'Snappy', 'Dreamy', 'Mighty', 'Sleepy',
  'Bouncy', 'Breezy', 'Bubbly', 'Charming', 'Chirpy', 'Classy', 'Cuddly', 'Dapper',
  'Dashing', 'Dazzling', 'Fancy', 'Fearless', 'Feisty', 'Fluffy', 'Frosty', 'Funky',
  'Fuzzy', 'Giggly', 'Glowing', 'Golden', 'Graceful', 'Groovy', 'Handy', 'Hearty',
  'Honest', 'Humble', 'Jazzy', 'Joyful', 'Keen', 'Lovely', 'Loyal', 'Magic',
  'Mellow', 'Minty', 'Modest', 'Nimble', 'Peppy', 'Perky', 'Plucky', 'Polite',
  'Quick', 'Quirky', 'Radiant', 'Rosy', 'Royal', 'Rustic', 'Sassy', 'Savvy',
  'Silly', 'Smiley', 'Snug', 'Speedy', 'Spry', 'Steady', 'Sturdy', 'Sweet',
  'Tidy', 'Tiny', 'Toasty', 'Trusty', 'Upbeat', 'Velvet', 'Vivid', 'Warm',
  'Wiggly', 'Zippy', 'Agile', 'Artful', 'Blissful', 'Brainy', 'Brisk', 'Candid',
  'Chipper', 'Crafty', 'Crisp', 'Dandy', 'Elegant', 'Epic', 'Zany', 'Festive',
  'Fresh', 'Gallant', 'Gleeful', 'Grand', 'Hopeful', 'Jaunty', 'Marvelous', 'Nifty',
  'Patient', 'Pleasant', 'Peaceful', 'Rapid', 'Serene', 'Shiny', 'Spirited', 'Stellar',
];
/** Room pictures and the place names that go with them: "Cozy Campfire" shows 🔥. */
const ROOMS: readonly (readonly [string, string])[] = [
  ['🌊', 'Bay'], ['🌙', 'Moon'], ['🔥', 'Campfire'], ['🌈', 'Rainbow'], ['🌋', 'Volcano'], ['🌴', 'Island'],
  ['🗻', 'Mountain'], ['🌲', 'Forest'], ['🌵', 'Desert'], ['🌻', 'Garden'], ['🍀', 'Meadow'], ['🎈', 'Party'],
  ['🎨', 'Studio'], ['🎸', 'Jam'], ['🎲', 'Table'], ['🎯', 'Arcade'], ['🚀', 'Rocket'], ['⛵', 'Harbor'],
  ['🎪', 'Circus'], ['🎡', 'Fair'], ['🏰', 'Castle'], ['🗽', 'City'], ['🌍', 'Planet'], ['🪐', 'Galaxy'],
  ['⚡', 'Storm'], ['🍭', 'Candy Shop'], ['🍩', 'Bakery'], ['🧁', 'Café'], ['🍕', 'Pizzeria'], ['🍿', 'Cinema'],
  ['🎁', 'Workshop'], ['🔔', 'Tower'],
];
const ROOM_ADJECTIVES = [
  'Cozy', 'Sunny', 'Golden', 'Quiet', 'Lucky', 'Happy', 'Merry', 'Bright',
  'Gentle', 'Friendly', 'Jolly', 'Breezy', 'Starry', 'Velvet', 'Silver', 'Hidden',
  'Peaceful', 'Sparkly', 'Snug', 'Rosy', 'Amber', 'Misty', 'Crystal', 'Secret',
  'Little', 'Grand', 'Lively', 'Mellow', 'Sunlit', 'Twinkling', 'Cheerful', 'Magic',
];

const LIST_PAGE = 5;

const MORE_LINK = (): string =>
  `<button class="mmmm-more-link" type="button" data-action="open-room-history"><span>Round history &amp; past games</span>${icon('chevron-right')}</button>`;

function idHash(id: string, seed: number): number {
  let hash = seed;
  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 2654435761) >>> 0;
  }
  return hash;
}

/** Avatar backgrounds from the Game Night palette, as in the mockups. */
const AVATAR_COLORS = [
  '#ff5a36', '#ffc24b', '#3ddc97', '#5aa9ff', '#b98bff', '#ff7ab6', '#3ccfcf', '#ff9a6b',
];

function avatarColor(id: string, seed = 5): string {
  return AVATAR_COLORS[idHash(id, seed) % AVATAR_COLORS.length]!;
}

function avatarEmoji(id: string): string {
  return AVATARS[idHash(id, 7) % AVATARS.length]![0];
}

/** A friendly name that matches the avatar, the same on every device. */
function avatarName(id: string): string {
  const adjective = AVATAR_ADJECTIVES[idHash(id, 13) % AVATAR_ADJECTIVES.length]!;
  return `${adjective} ${AVATARS[idHash(id, 7) % AVATARS.length]![1]}`;
}

function roomEmoji(id: string): string {
  return ROOMS[idHash(id, 11) % ROOMS.length]![0];
}

function displayBeing(id: string): string {
  try {
    return `${avatarEmoji(id)} ${avatarName(id)}`;
  } catch {
    return id;
  }
}

const renderedHtml = new WeakMap<Element, string>();

/**
 * Bring `target`'s children in line with `html` by patching the existing DOM
 * instead of replacing it. Nodes keep their identity where the markup keeps
 * their shape, so inputs keep what the player typed, focus and the on-screen
 * keyboard stay, and a click that started on a button still lands on it.
 * Input `value` properties are never touched; only attributes are synced.
 */
function morphHtml(target: Element, html: string): void {
  if (renderedHtml.get(target) === html) return;
  renderedHtml.set(target, html);
  const template = document.createElement('template');
  template.innerHTML = html;
  morphChildren(target, template.content);
}

function morphChildren(target: Node, source: Node): void {
  const incoming = [...source.childNodes];
  let current = target.firstChild;
  for (const next of incoming) {
    if (!current) {
      target.appendChild(next);
      continue;
    }
    const following = current.nextSibling;
    if (sameNodeShape(current, next)) morphNode(current, next);
    else target.replaceChild(next, current);
    current = following;
  }
  while (current) {
    const following = current.nextSibling;
    target.removeChild(current);
    current = following;
  }
}

/** Reuse a node only for the same tag and the same identity markers. */
function sameNodeShape(current: Node, next: Node): boolean {
  if (current.nodeType !== next.nodeType) return false;
  if (!(current instanceof Element) || !(next instanceof Element)) return true;
  return (
    current.tagName === next.tagName &&
    current.id === next.id &&
    current.getAttribute('name') === next.getAttribute('name') &&
    current.getAttribute('data-form') === next.getAttribute('data-form')
  );
}

function morphNode(current: Node, next: Node): void {
  if (!(current instanceof Element) || !(next instanceof Element)) {
    if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    return;
  }
  for (const attribute of [...current.attributes]) {
    if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
  }
  for (const attribute of [...next.attributes]) {
    if (current.getAttribute(attribute.name) !== attribute.value) {
      current.setAttribute(attribute.name, attribute.value);
    }
  }
  morphChildren(current, next);
}

/** Replaces an element's markup only when it changed, so idle pages stay idle. */
function setHtml(element: Element, html: string): void {
  if (renderedHtml.get(element) === html) return;
  renderedHtml.set(element, html);
  element.innerHTML = html;
}

/** A room's two-word name, without its emoji. */
function roomName(id: string): string {
  try {
    const adjective = ROOM_ADJECTIVES[idHash(id, 17) % ROOM_ADJECTIVES.length]!;
    return `${adjective} ${ROOMS[idHash(id, 11) % ROOMS.length]![1]}`;
  } catch {
    return id;
  }
}

/** A room's emoji as a rounded picture, coloured from its ID like a player avatar. */
function renderRoomBadge(id: string, size = ''): string {
  let symbol = '?';
  try {
    symbol = roomEmoji(id);
  } catch {
    // Keep the placeholder.
  }
  return `<span class="mmmm-room-badge ${size}" style="--avatar-bg: ${avatarColor(id, 3)}" aria-hidden="true"><span class="mmmm-avatar-glyph">${escapeHtml(symbol)}</span></span>`;
}

function roomLabel(id: string): string {
  try {
    return `${roomEmoji(id)} ${roomName(id)}`;
  } catch {
    return id;
  }
}

/** A stable hue (0–359) for a being, so the same player keeps the same color everywhere. */
function beingHue(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  return hash % 360;
}

function roomStateLabel(state: string): string {
  if (state === 'waiting') return 'needs players';
  if (state === 'in game') return 'playing';
  return state;
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function titleWords(words: readonly string[]): string {
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function shortId(id: string): string {
  return id.slice(0, 5);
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

interface FocusSnapshot {
  id: string;
  value: string;
  start: number | null;
  end: number | null;
}

function captureFocus(): FocusSnapshot | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || !active.id) return null;
  return {
    id: active.id,
    value: active.value,
    start: active.selectionStart,
    end: active.selectionEnd,
  };
}

function restoreFocus(snapshot: FocusSnapshot | null): void {
  if (!snapshot) return;
  const input = document.getElementById(snapshot.id);
  if (!(input instanceof HTMLInputElement)) return;
  input.value = snapshot.value;
  input.focus({ preventScroll: true });
  if (snapshot.start !== null && snapshot.end !== null) {
    input.setSelectionRange(snapshot.start, snapshot.end);
  }
}

function dedupeEnvelopes(envelopes: Envelope[]): Envelope[] {
  const seen = new Set<string>();
  const result: Envelope[] = [];
  for (const envelope of envelopes) {
    const key = `${envelope.author}:${envelope.createdAt}:${envelope.payload.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(envelope);
  }
  return result;
}

function sameEnvelope(left: Envelope, right: Envelope): boolean {
  return (
    left.author === right.author &&
    left.createdAt === right.createdAt &&
    left.signature === right.signature
  );
}

type ReplayableGamePayload = Extract<
  MmmmGamePayload,
  { kind: 'game-start' | 'round-start' | 'seal' | 'reveal' | 'game-end' }
>;

function isReplayableGamePayload(game: MmmmGamePayload): game is ReplayableGamePayload {
  return (
    game.kind === 'game-start' ||
    game.kind === 'round-start' ||
    game.kind === 'seal' ||
    game.kind === 'reveal' ||
    game.kind === 'game-end'
  );
}

function randomNonceLocal(): string {
  return bytesToBase64UrlLocal(crypto.getRandomValues(new Uint8Array(16)));
}

function bytesToBase64UrlLocal(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function base64UrlToBytesLocal(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function isRecordRecord(value: unknown): value is Omit<GameRecord, 'digest' | 'signatures'> {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<GameRecord>;
  return (
    (record as { version?: number }).version === 1 &&
    typeof record.roomId === 'string' &&
    typeof record.gameId === 'string' &&
    typeof record.startedAt === 'number' &&
    typeof record.endedAt === 'number' &&
    Array.isArray(record.players) &&
    Array.isArray(record.rounds) &&
    Array.isArray(record.scores) &&
    Array.isArray(record.envelopes) &&
    (record.winner === null || typeof record.winner === 'string') &&
    (record.reason === 'target' || record.reason === 'abandoned') &&
    Boolean(record.config)
  );
}

async function signRecordDigest(mask: MaskRecord, digest: string): Promise<string> {
  const { signText } = await import('../internet/crypto');
  return signText(mask.privateKey, recordSignatureBody(digest));
}

function recordSignatureBody(digest: string): string {
  return `mmmm-record:v1\n${digest}`;
}

function hasGameEnd(record: GameRecord): boolean {
  return record.envelopes.some(
    (envelope) =>
      envelope.payload.type === 'MMMM' &&
      typeof envelope.payload.game.kind === 'string' &&
      envelope.payload.game.kind === 'game-end',
  );
}

function preferIncomingRecord(existing: GameRecord, incoming: GameRecord): boolean {
  if (incoming.rounds.length !== existing.rounds.length) {
    return incoming.rounds.length > existing.rounds.length;
  }
  const existingEnd = hasGameEnd(existing) ? 1 : 0;
  const incomingEnd = hasGameEnd(incoming) ? 1 : 0;
  if (incomingEnd !== existingEnd) return incomingEnd > existingEnd;
  if (incoming.envelopes.length !== existing.envelopes.length) {
    return incoming.envelopes.length > existing.envelopes.length;
  }
  return incoming.digest.localeCompare(existing.digest) < 0;
}

function witnessLabel(count: number): string {
  return `${count} ${count === 1 ? 'witness' : 'witnesses'}`;
}
