export type BeingId = string;
export type RendezvousId = string;

export interface Being {
  id: BeingId;
  publicKey: string;
  words: string[];
  emoji: string[];
  lastSeen: number;
  verified: boolean;
  /** The peer declared itself untrustable in a signed PING. */
  untrustable?: boolean;
}

export interface PingPayload {
  type: 'PING';
  /** Self-declaration that this peer is not a social being. */
  untrustable?: true;
}

export interface GoingPayload {
  type: 'GOING';
  rendezvousId: RendezvousId;
  scheduledAt: number;
}

export type SignalKind =
  | 'mesh-offer'
  | 'mesh-answer'
  | 'mesh-ice'
  | 'offer'
  | 'answer'
  | 'ice'
  | 'image-offer'
  | 'image-accept'
  | 'image-decline'
  | 'audio-request'
  | 'audio-accepting'
  | 'audio-accept'
  | 'audio-decline'
  | 'audio-end'
  | 'audio-mute';

export interface SignalPayload {
  type: 'SIGNAL';
  target: BeingId;
  channelId: RendezvousId;
  signal: SignalKind;
  transferId: string;
  data?: unknown;
}

/**
 * Opaque game traffic. The base relay verifies the envelope signature and
 * relays the signed body, but the game owns the strict shape of `game`.
 */
export interface MmmmPayload {
  type: 'MMMM';
  game: Record<string, unknown>;
}

/**
 * One relay's signed receipt for a forwarded envelope. The signature covers
 * the original envelope ID, this relay, and the hash of the previous receipt,
 * forming an append-only chain. Receipts are evidence, never routing state.
 */
export interface RelayReceipt {
  relay: BeingId;
  publicKey: string;
  /** Hash of the previous receipt, or an empty string for the first hop. */
  previous: string;
  signature: string;
}

export type EnvelopePayload = PingPayload | GoingPayload | SignalPayload | MmmmPayload;
export type EnvelopeType = EnvelopePayload['type'];

export interface Envelope<T extends EnvelopePayload = EnvelopePayload> {
  v: 1;
  type: T['type'];
  author: BeingId;
  publicKey: string;
  createdAt: number;
  payload: T;
  signature: string;
  /**
   * Append-only hop receipts for relayed PING, GOING, and MMMM envelopes. The
   * author signature covers the rest of the envelope; each receipt signs the
   * prior receipt hash. SIGNAL is never receipted.
   */
  receipts?: RelayReceipt[];
}

export interface StoredIdentity {
  privateKey: CryptoKey;
  publicKey: string;
  humanId: BeingId;
}

export interface MaskRecord extends StoredIdentity {
  id: string;
  createdAt: number;
  /** Limit direct mesh links and SIGNAL traffic to locally verified beings. */
  verifiedOnlySignalling: boolean;
}

export interface MaskState {
  masks: MaskRecord[];
  activeMaskId: string;
}

export interface MaskVerificationRecord extends VerificationRecord {
  id: string;
  maskId: string;
}

export interface VerificationRecord {
  humanId: BeingId;
  publicKey: string;
  verifiedAt: number | null;
  /** Local, per-mask display nickname. Hidden while unverified; never shared. */
  nickname?: string;
}

export interface MeshPeerInfo {
  humanId: BeingId;
  publicKey: string;
}

export interface PinRecord {
  channelId: RendezvousId;
  label: string;
  createdAt: number;
}

export interface PeerRecord {
  humanId: BeingId;
  publicKey: string;
  lastSeen: number;
}

export interface BanRecord {
  humanId: BeingId;
  publicKey: string;
  bannedAt: number;
}

export interface GoingAnnouncement {
  envelopeId: string;
  author: BeingId;
  publicKey: string;
  channelId: RendezvousId;
  scheduledAt: number;
  createdAt: number;
}

export interface ChannelView {
  id: RendezvousId;
  announcements: GoingAnnouncement[];
  nextAt: number;
  pinnedLabel: string | null;
}

export interface IncomingImageOffer {
  transferId: string;
  channelId: RendezvousId;
  sender: BeingId;
  senderWords: string[];
  senderEmoji: string[];
  verified: boolean;
  /** Opened from the sender's being panel rather than a rendezvous channel. */
  direct: boolean;
  sizeMb: number;
  receivedAt: number;
}

export interface IncomingAudioRequest {
  transferId: string;
  channelId: RendezvousId;
  sender: BeingId;
  senderWords: string[];
  senderEmoji: string[];
  verified: boolean;
  /** Opened from the sender's being panel rather than a rendezvous channel. */
  direct: boolean;
  receivedAt: number;
}

export interface ImageTransferProgress {
  transferId: string;
  direction: 'outgoing' | 'incoming';
  peer: BeingId;
  name: string;
  size: number;
  phase: 'offer' | 'waiting' | 'connecting' | 'transferring' | 'done' | 'failed' | 'declined' | 'cancelled';
  transferred: number;
  error: string | null;
}

export interface AudioSession {
  transferId: string;
  peer: BeingId;
  phase: 'requesting' | 'incoming' | 'connecting' | 'live' | 'ended' | 'failed';
  startedAt: number | null;
  muted: boolean;
  remoteStream: MediaStream | null;
  error: string | null;
}
