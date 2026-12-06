import { readBlobArrayBuffer } from './blob';
import { ConnectionBudget } from './connection-budget';
import { randomTransferId } from './ids';
import { AUDIO_LIMIT_MS } from './state';
import { hasOnlyKeys, isRecord } from './validation';
import type {
  AudioSession,
  Envelope,
  BeingId,
  ImageTransferProgress,
  IncomingAudioRequest,
  IncomingImageOffer,
  RendezvousId,
  SignalKind,
  SignalPayload,
  StoredIdentity,
} from './types';

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
]);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
// 16 KiB is below the conservative 64 KiB SCTP message-size default and keeps
// mobile browsers from aborting a data channel on a large user message.
const CHUNK_SIZE = 16 * 1024;
const MAX_BUFFERED_SEND_BYTES = 256 * 1024;
const IMAGE_SEND_WINDOW_BYTES = 256 * 1024;
const IMAGE_WINDOW_ACK_BYTES = 64 * 1024;
const FLOW_CONTROL_READY_TIMEOUT_MS = 1_500;
// Older recipients do not send receive-window updates. Keep their fallback
// deliberately paced instead of trusting bufferedAmount, which older WebKit
// versions only update asynchronously.
const LEGACY_SEND_BYTES_PER_MS = 512;
const MAX_PENDING_ICE = 100;
// A verified peer can send requests faster than a human can answer them. The
// maps are session-only, so bounding them is a memory/UI guard, not a protocol
// limit on well-behaved clients.
const MAX_PENDING_IMAGE_OFFERS = 16;
const MAX_PENDING_AUDIO_REQUESTS = 16;
const MAX_IMAGE_CONTROL_BYTES = 4 * 1024;
const OFFER_TIMEOUT_MS = 120_000;
const IMAGE_CONNECT_TIMEOUT_MS = 30_000;
const IMAGE_TRANSFER_TIMEOUT_MS = 120_000;
const IMAGE_TRANSFER_IDLE_MS = 30_000;
const AUDIO_RESPONSE_TIMEOUT_MS = 2 * 60_000;
const AUDIO_CONNECT_TIMEOUT_MS = 30_000;
// Keep the receiving transport alive briefly after the ack so the final SCTP
// packet is not discarded with the peer connection.
const ACK_FLUSH_MS = 1_000;
// The receiver signs and relays its failure reason just before closing the
// transport, and the close reaches the sender first. Wait briefly for that
// reason so the sender reports the real cause instead of a generic close.
const CLOSE_REASON_GRACE_MS = 1_500;

export interface RtcOptions {
  /**
   * Maximum live-voice duration in milliseconds. `null` (the default) keeps a
   * call live until either participant ends it.
   */
  audioLimitMs?: number | null;
}

interface RtcDeps {
  sendSignal: (
    target: BeingId,
    channelId: RendezvousId,
    signal: SignalKind,
    transferId: string,
    data?: unknown,
  ) => void;
  isVerified: (humanId: BeingId) => boolean;
  canAcceptChannel: (
    humanId: BeingId,
    channelId: RendezvousId,
    direct: boolean,
  ) => boolean;
  onImageOffer: (offer: IncomingImageOffer) => void;
  onImageProgress: (progress: ImageTransferProgress) => void;
  onImageComplete: (transferId: string, blob: Blob, mime: string) => void;
  onImageFailed: (transferId: string, message: string) => void;
  onAudioRequest: (request: IncomingAudioRequest) => void;
  onAudioState: (session: AudioSession | null) => void;
  onAudioNotice: (message: string) => void;
}

/**
 * ICE candidates can arrive before the SDP that makes the remote description
 * known. They are held here until the connection can apply them; dropping them
 * leaves some NAT pairs permanently stuck in connecting.
 */
interface NegotiatedPeer {
  pc: RTCPeerConnection | null;
  remoteReady: boolean;
  pendingIce: RTCIceCandidateInit[];
}

interface OutgoingImage extends NegotiatedPeer {
  transferId: string;
  target: BeingId;
  channelId: RendezvousId;
  file: File;
  // Start reading in the selection gesture, while Android's provider-backed
  // File permission is still fresh, rather than waiting for peer consent.
  readPromise: Promise<ArrayBuffer>;
  channel: RTCDataChannel | null;
  timeout: number;
  sendTimer: number;
  flowTimer: number;
  closePending: boolean;
  done: boolean;
}

interface IncomingImage extends NegotiatedPeer {
  transferId: string;
  sender: BeingId;
  channelId: RendezvousId;
  offer: IncomingImageOffer;
  channel: RTCDataChannel | null;
  chunks: Uint8Array[];
  chunkChain: Promise<void>;
  received: number;
  expected: number;
  mime: string;
  accepted: boolean;
  flowControl: boolean;
  windowAcknowledged: number;
  offerTimer: number;
  connectTimer: number;
  idleTimer: number;
  closeTimer: number;
  closePending: boolean;
}

interface OutgoingAudio extends NegotiatedPeer {
  transferId: string;
  target: BeingId;
  channelId: RendezvousId;
  stream: MediaStream | null;
  timer: number;
  ticker: number;
  startedAt: number | null;
  muted: boolean;
  remoteStream: MediaStream | null;
  negotiating: boolean;
}

interface IncomingAudio extends NegotiatedPeer {
  transferId: string;
  sender: BeingId;
  channelId: RendezvousId;
  stream: MediaStream | null;
  accepted: boolean;
  timer: number;
  ticker: number;
  offerTimer: number;
  startedAt: number | null;
  muted: boolean;
  remoteStream: MediaStream | null;
}

function isDirectRequestSignal(payload: SignalPayload): boolean {
  if (payload.channelId !== '') return false;
  const data = payload.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { direct?: unknown }).direct === true
  );
}

export class RtcManager {
  private outgoingImage: OutgoingImage | null = null;
  private incomingImages = new Map<string, IncomingImage>();
  private outgoingAudio: OutgoingAudio | null = null;
  private incomingAudio = new Map<string, IncomingAudio>();
  private audioSession: AudioSession | null = null;
  private readonly connections: ConnectionBudget;
  private readonly audioLimitValue: number | null;
  private stopped = false;

  constructor(
    private readonly identity: StoredIdentity,
    private readonly deps: RtcDeps,
    connections?: ConnectionBudget,
    options: RtcOptions = {},
  ) {
    this.connections = connections ?? new ConnectionBudget();
    this.audioLimitValue =
      options.audioLimitMs === undefined ? AUDIO_LIMIT_MS : options.audioLimitMs;
  }

  /** Current live-voice cap. `null` means a conversation has no time limit. */
  get audioLimitMs(): number | null {
    return this.audioLimitValue;
  }

  stop(): void {
    this.stopped = true;
    this.closeOutgoingImage();
    for (const transfer of [...this.incomingImages.values()]) {
      this.dropIncomingImage(transfer.transferId);
    }
    this.closeAudio(false);
  }

  get liveConnectionCount(): number {
    return this.connections.size;
  }

  /** Beings with an active or pending photo or voice session. */
  busyPeers(): Set<BeingId> {
    const peers = new Set<BeingId>();
    if (this.outgoingImage) peers.add(this.outgoingImage.target);
    for (const transfer of this.incomingImages.values()) peers.add(transfer.sender);
    if (this.outgoingAudio) peers.add(this.outgoingAudio.target);
    for (const transfer of this.incomingAudio.values()) peers.add(transfer.sender);
    return peers;
  }

  /** Called after the local user accepts an incoming image offer. */
  async acceptImage(transferId: string): Promise<void> {
    const transfer = this.incomingImages.get(transferId);
    if (!transfer || transfer.accepted) return;
    if (Date.now() - transfer.offer.receivedAt > OFFER_TIMEOUT_MS) {
      this.deps.sendSignal(transfer.sender, transfer.channelId, 'image-decline', transferId, {
        reason: 'The image offer expired.',
      });
      this.dropIncomingImage(transferId);
      this.deps.onImageFailed(transferId, 'The image offer expired.');
      return;
    }
    transfer.accepted = true;
    window.clearTimeout(transfer.offerTimer);
    transfer.offerTimer = 0;
    this.deps.sendSignal(
      transfer.sender,
      transfer.channelId,
      'image-accept',
      transfer.transferId,
    );
    transfer.connectTimer = window.setTimeout(() => {
      if (this.incomingImages.get(transferId) === transfer && transfer.expected === 0) {
        this.failIncomingImage(transfer, 'The direct connection timed out.');
      }
    }, IMAGE_CONNECT_TIMEOUT_MS);
    this.deps.onImageProgress({
      transferId,
      direction: 'incoming',
      peer: transfer.sender,
      name: 'image',
      size: Math.round(transfer.offer.sizeMb * 1024 * 1024),
      phase: 'connecting',
      transferred: 0,
      error: null,
    });
  }

  declineImage(transferId: string): void {
    const transfer = this.incomingImages.get(transferId);
    if (!transfer) return;
    this.deps.sendSignal(transfer.sender, transfer.channelId, 'image-decline', transferId);
    this.dropIncomingImage(transferId);
  }

  /**
   * Cancel an outgoing or accepted incoming transfer. The signed decline tells
   * the other side why the transfer disappeared; local cancellation is not
   * reported as a failure.
   */
  cancelImage(transferId: string): boolean {
    const outgoing = this.outgoingImage;
    if (outgoing?.transferId === transferId) {
      this.deps.sendSignal(outgoing.target, outgoing.channelId, 'image-decline', transferId, {
        reason: 'The sender cancelled the transfer.',
      });
      this.deps.onImageProgress({
        transferId,
        direction: 'outgoing',
        peer: outgoing.target,
        name: 'image',
        size: outgoing.file.size,
        phase: 'cancelled',
        transferred: 0,
        error: null,
      });
      this.closeOutgoingImage();
      return true;
    }

    const incoming = this.incomingImages.get(transferId);
    if (incoming) {
      this.deps.sendSignal(incoming.sender, incoming.channelId, 'image-decline', transferId, {
        reason: 'The recipient cancelled the transfer.',
      });
      this.deps.onImageProgress({
        transferId,
        direction: 'incoming',
        peer: incoming.sender,
        name: 'image',
        size: incoming.expected || Math.round(incoming.offer.sizeMb * 1024 * 1024),
        phase: 'cancelled',
        transferred: incoming.received,
        error: null,
      });
      this.dropIncomingImage(transferId);
      return true;
    }

    return false;
  }

  closeIncomingImage(transferId: string): void {
    this.dropIncomingImage(transferId);
  }

  sendImage(target: BeingId, channelId: RendezvousId, file: File, direct = false): void {
    if (this.outgoingImage) throw new Error('Only one image can be sent at a time.');
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) throw new Error('Only PNG, JPEG, WebP, GIF, or AVIF images are allowed.');
    if (file.size <= 0) throw new Error('That image is empty.');
    if (file.size > MAX_IMAGE_BYTES) throw new Error('Images must be 25 MB or smaller.');
    const transferId = randomTransferId();
    const transfer: OutgoingImage = {
      transferId,
      target,
      channelId: direct ? '' : channelId,
      file,
      readPromise: readBlobArrayBuffer(file),
      pc: null,
      remoteReady: false,
      pendingIce: [],
      channel: null,
      timeout: window.setTimeout(() => this.failOutgoingImage('No answer from the recipient.'), OFFER_TIMEOUT_MS),
      sendTimer: 0,
      flowTimer: 0,
      closePending: false,
      done: false,
    };
    this.outgoingImage = transfer;
    void transfer.readPromise.catch(() => {
      if (this.outgoingImage === transfer && !transfer.done) {
        this.failOutgoingImage(
          'The photo could not be read from this device. Try choosing it again.',
        );
      }
    });
    this.deps.sendSignal(target, transfer.channelId, 'image-offer', transferId, {
      sizeMb: file.size / (1024 * 1024),
      ...(direct ? { direct: true } : {}),
    });
    this.deps.onImageProgress({
      transferId,
      direction: 'outgoing',
      peer: target,
      name: 'image',
      size: file.size,
      phase: 'waiting',
      transferred: 0,
      error: null,
    });
  }

  get isSendingImage(): boolean {
    return this.outgoingImage !== null;
  }

  async requestAudio(target: BeingId, channelId: RendezvousId, direct = false): Promise<void> {
    if (this.outgoingAudio) return;
    const transferId = randomTransferId();
    const signalChannelId = direct ? '' : channelId;
    this.outgoingAudio = {
      transferId,
      target,
      channelId: signalChannelId,
      pc: null,
      remoteReady: false,
      pendingIce: [],
      stream: null,
      timer: 0,
      ticker: 0,
      startedAt: null,
      muted: false,
      remoteStream: null,
      negotiating: false,
    };
    this.setAudio({
      transferId,
      peer: target,
      phase: 'requesting',
      startedAt: null,
      muted: false,
      remoteStream: null,
      error: null,
    });
    // Wait for the recipient to respond. Once they press accept they send an
    // interim "accepting" signal, so this timer never runs during their
    // microphone permission prompt.
    this.outgoingAudio.timer = window.setTimeout(() => {
      if (this.outgoingAudio?.transferId === transferId && !this.outgoingAudio.startedAt) {
        this.deps.sendSignal(target, signalChannelId, 'audio-decline', transferId);
        this.deps.onAudioNotice('No answer to the voice request.');
        this.closeAudio(false);
      }
    }, AUDIO_RESPONSE_TIMEOUT_MS);
    this.deps.sendSignal(
      target,
      signalChannelId,
      'audio-request',
      transferId,
      direct ? { direct: true } : undefined,
    );
  }

  async acceptAudio(transferId: string): Promise<void> {
    const request = this.incomingAudio.get(transferId);
    if (!request) {
      this.deps.onAudioNotice('That voice request is no longer available.');
      return;
    }
    if (request.accepted) return;
    request.accepted = true;
    window.clearTimeout(request.offerTimer);
    request.offerTimer = 0;
    // Tell the initiator we saw the request before the browser prompt opens.
    // This stops their no-answer timer while permission is pending.
    this.deps.sendSignal(request.sender, request.channelId, 'audio-accepting', transferId);
    this.setAudio({
      transferId,
      peer: request.sender,
      phase: 'connecting',
      startedAt: null,
      muted: false,
      remoteStream: null,
      error: null,
    });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (this.incomingAudio.get(transferId) === request) {
        this.deps.sendSignal(request.sender, request.channelId, 'audio-decline', transferId);
        this.dropIncomingAudio(transferId);
        this.deps.onAudioNotice(microphoneErrorMessage(error));
      }
      return;
    }
    if (this.stopped || this.incomingAudio.get(transferId) !== request) {
      stopStream(stream);
      return;
    }
    request.stream = stream;
    this.deps.sendSignal(request.sender, request.channelId, 'audio-accept', transferId);
    request.timer = window.setTimeout(() => {
      if (this.incomingAudio.get(transferId) === request && !request.startedAt) {
        this.deps.sendSignal(request.sender, request.channelId, 'audio-decline', transferId);
        this.deps.onAudioNotice('The other person did not start the voice connection.');
        this.dropIncomingAudio(transferId);
      }
    }, AUDIO_RESPONSE_TIMEOUT_MS);
  }

  declineAudio(transferId: string): void {
    const request = this.incomingAudio.get(transferId);
    if (!request) {
      this.deps.onAudioNotice('That voice request is no longer available.');
      return;
    }
    this.deps.sendSignal(request.sender, request.channelId, 'audio-decline', transferId);
    this.dropIncomingAudio(transferId);
  }

  toggleMute(): void {
    if (this.outgoingAudio?.stream) {
      this.outgoingAudio.muted = !this.outgoingAudio.muted;
      for (const track of this.outgoingAudio.stream.getAudioTracks()) {
        track.enabled = !this.outgoingAudio.muted;
      }
      this.deps.sendSignal(
        this.outgoingAudio.target,
        this.outgoingAudio.channelId,
        'audio-mute',
        this.outgoingAudio.transferId,
        { muted: this.outgoingAudio.muted },
      );
      this.publishAudio();
    }
    if (this.incomingAudio.size > 0) {
      const [session] = [...this.incomingAudio.values()];
      if (session?.stream) {
        session.muted = !session.muted;
        for (const track of session.stream.getAudioTracks()) track.enabled = !session.muted;
        this.deps.sendSignal(session.sender, session.channelId, 'audio-mute', session.transferId, {
          muted: session.muted,
        });
        this.publishAudio();
      }
    }
  }

  endAudio(): void {
    this.closeAudio(true);
  }

  private transferMatches(
    author: BeingId,
    channelId: RendezvousId,
    transferId: string,
  ): boolean {
    const match = (peer: BeingId, channel: RendezvousId) =>
      peer === author && channel === channelId;
    if (
      this.outgoingImage?.transferId === transferId &&
      match(this.outgoingImage.target, this.outgoingImage.channelId)
    ) {
      return true;
    }
    const incomingImage = this.incomingImages.get(transferId);
    if (incomingImage && match(incomingImage.sender, incomingImage.channelId)) return true;
    if (
      this.outgoingAudio?.transferId === transferId &&
      match(this.outgoingAudio.target, this.outgoingAudio.channelId)
    ) {
      return true;
    }
    const incomingAudio = this.incomingAudio.get(transferId);
    if (incomingAudio && match(incomingAudio.sender, incomingAudio.channelId)) return true;
    return false;
  }

  /** Close only the outgoing half, leaving unrelated incoming sessions alone. */
  private dropOutgoingAudio(transferId: string): boolean {
    const outgoing = this.outgoingAudio;
    if (!outgoing || outgoing.transferId !== transferId) return false;
    window.clearTimeout(outgoing.timer);
    window.clearInterval(outgoing.ticker);
    stopStream(outgoing.stream);
    closePeer(outgoing.pc);
    this.connections.release(`audio:out:${outgoing.transferId}`);
    this.outgoingAudio = null;
    if (this.audioSession?.transferId === transferId) this.setAudio(null);
    return true;
  }

  async handleSignal(envelope: Envelope): Promise<void> {
    if (envelope.payload.type !== 'SIGNAL') return;
    const payload = envelope.payload;
    if (payload.target !== this.identity.humanId) return;
    if (!this.deps.isVerified(envelope.author)) return;
    const transferId = payload.transferId;
    const isRequest = payload.signal === 'image-offer' || payload.signal === 'audio-request';

    // Every follow-up must come from the counterparty of the transfer it
    // names. A relay or another verified being may see the transfer id, but it
    // must not be able to answer, cancel, end, or mute someone else's session.
    if (!isRequest && !this.transferMatches(envelope.author, payload.channelId, transferId)) {
      return;
    }

    const direct = isDirectRequestSignal(payload);
    if (
      (payload.signal === 'image-offer' || payload.signal === 'audio-request') &&
      !this.deps.canAcceptChannel(envelope.author, payload.channelId, direct)
    ) {
      return;
    }

    if (payload.signal === 'image-offer') {
      const data = payload.data as { sizeMb?: unknown } | undefined;
      if (
        !data ||
        typeof data.sizeMb !== 'number' ||
        !Number.isFinite(data.sizeMb) ||
        data.sizeMb <= 0 ||
        data.sizeMb > 25
      ) {
        return;
      }
      if (this.incomingImages.has(transferId)) return;
      if (this.incomingImages.size >= MAX_PENDING_IMAGE_OFFERS) return;
      const offer: IncomingImageOffer = {
        transferId,
        channelId: payload.channelId,
        sender: envelope.author,
        senderWords: [],
        senderEmoji: [],
        verified: true,
        direct,
        sizeMb: data.sizeMb,
        receivedAt: Date.now(),
      };
      this.incomingImages.set(transferId, {
        transferId,
        sender: envelope.author,
        channelId: payload.channelId,
        offer,
        pc: null,
        remoteReady: false,
        pendingIce: [],
        channel: null,
        chunks: [],
        chunkChain: Promise.resolve(),
        received: 0,
        expected: 0,
        mime: '',
        accepted: false,
        flowControl: false,
        windowAcknowledged: 0,
        offerTimer: 0,
        connectTimer: 0,
        idleTimer: 0,
        closeTimer: 0,
        closePending: false,
      });
      const created = this.incomingImages.get(transferId);
      if (created) {
        created.offerTimer = window.setTimeout(() => {
          if (
            this.incomingImages.get(transferId) === created &&
            !created.accepted
          ) {
            this.dropIncomingImage(transferId);
            this.deps.onImageFailed(transferId, 'The image offer expired.');
          }
        }, OFFER_TIMEOUT_MS);
      }
      this.deps.onImageOffer(offer);
      return;
    }

    if (payload.signal === 'image-accept') {
      const transfer = this.outgoingImage;
      if (
        !transfer ||
        transfer.transferId !== transferId ||
        transfer.target !== envelope.author ||
        transfer.channelId !== payload.channelId
      ) {
        return;
      }
      await this.startImageOffer(transfer);
      return;
    }

    if (payload.signal === 'image-decline') {
      const data = payload.data as { reason?: unknown } | undefined;
      const reason = typeof data?.reason === 'string' ? data.reason.slice(0, 200) : '';
      if (
        this.outgoingImage?.transferId === transferId &&
        this.outgoingImage.target === envelope.author &&
        this.outgoingImage.channelId === payload.channelId
      ) {
        const transfer = this.outgoingImage;
        this.deps.onImageProgress({
          transferId,
          direction: 'outgoing',
          peer: transfer.target,
          name: 'image',
          size: transfer.file.size,
          phase: reason ? 'failed' : 'declined',
          transferred: 0,
          error: reason || null,
        });
        this.closeOutgoingImage();
      }
      const incoming = this.incomingImages.get(transferId);
      if (
        incoming &&
        incoming.sender === envelope.author &&
        incoming.channelId === payload.channelId
      ) {
        const accepted = incoming.accepted;
        this.dropIncomingImage(transferId);
        if (accepted || reason) {
          this.deps.onImageFailed(
            transferId,
            reason || 'The image was withdrawn before it was received.',
          );
        }
      }
      return;
    }

    if (payload.signal === 'offer' || payload.signal === 'answer' || payload.signal === 'ice') {
      await this.handleWebRtcSignal(payload, envelope.author);
      return;
    }

    if (payload.signal === 'audio-request') {
      if (this.incomingAudio.has(transferId)) return;
      if (this.incomingAudio.size >= MAX_PENDING_AUDIO_REQUESTS) return;
      const request: IncomingAudioRequest = {
        transferId,
        channelId: payload.channelId,
        sender: envelope.author,
        senderWords: [],
        senderEmoji: [],
        verified: true,
        direct,
        receivedAt: Date.now(),
      };
      this.incomingAudio.set(transferId, {
        transferId,
        sender: envelope.author,
        channelId: payload.channelId,
        pc: null,
        remoteReady: false,
        pendingIce: [],
        stream: null,
        accepted: false,
        timer: 0,
        ticker: 0,
        offerTimer: 0,
        startedAt: null,
        muted: false,
        remoteStream: null,
      });
      const created = this.incomingAudio.get(transferId);
      if (created) {
        created.offerTimer = window.setTimeout(() => {
          if (
            this.incomingAudio.get(transferId) === created &&
            !created.accepted
          ) {
            this.dropIncomingAudio(transferId);
            this.deps.onAudioNotice('The voice request expired.');
          }
        }, OFFER_TIMEOUT_MS);
      }
      this.deps.onAudioRequest(request);
      return;
    }

    if (payload.signal === 'audio-accepting') {
      const outgoing = this.outgoingAudio?.transferId === transferId ? this.outgoingAudio : null;
      if (
        !outgoing ||
        outgoing.target !== envelope.author ||
        outgoing.channelId !== payload.channelId
      ) {
        return;
      }
      window.clearTimeout(outgoing.timer);
      if (this.audioSession?.transferId === transferId) {
        this.setAudio({ ...this.audioSession, phase: 'connecting' });
      }
      outgoing.timer = window.setTimeout(() => {
        if (this.outgoingAudio === outgoing && !outgoing.startedAt) {
          this.deps.sendSignal(
            outgoing.target,
            outgoing.channelId,
            'audio-decline',
            outgoing.transferId,
          );
          this.deps.onAudioNotice('The other person did not finish starting their microphone.');
          this.closeAudio(false);
        }
      }, AUDIO_RESPONSE_TIMEOUT_MS);
      return;
    }

    if (payload.signal === 'audio-accept') {
      const outgoing = this.outgoingAudio;
      if (
        outgoing?.transferId === transferId &&
        outgoing.target === envelope.author &&
        outgoing.channelId === payload.channelId
      ) {
        await this.startAudioOffer(outgoing);
      }
      return;
    }

    if (payload.signal === 'audio-decline') {
      const outgoing = this.outgoingAudio;
      if (
        outgoing?.transferId === transferId &&
        outgoing.target === envelope.author &&
        outgoing.channelId === payload.channelId
      ) {
        this.deps.onAudioNotice('The voice request was declined.');
        this.dropOutgoingAudio(transferId);
        return;
      }
      const incoming = this.incomingAudio.get(transferId);
      if (
        incoming &&
        incoming.sender === envelope.author &&
        incoming.channelId === payload.channelId
      ) {
        this.deps.onAudioNotice('The voice request was cancelled.');
        this.dropIncomingAudio(transferId);
      }
      return;
    }

    if (payload.signal === 'audio-end') {
      const outgoing = this.outgoingAudio;
      const outgoingMatch =
        outgoing?.transferId === transferId &&
        outgoing.target === envelope.author &&
        outgoing.channelId === payload.channelId;
      const incoming = this.incomingAudio.get(transferId);
      const incomingMatch =
        incoming?.sender === envelope.author &&
        incoming.channelId === payload.channelId;
      if (outgoingMatch || incomingMatch) {
        const live = Boolean(
          (outgoingMatch && outgoing?.startedAt) || (incomingMatch && incoming?.startedAt),
        );
        this.deps.onAudioNotice(
          live ? 'The other person ended the voice conversation.' : 'The voice request ended.',
        );
      }
      if (outgoingMatch) this.dropOutgoingAudio(transferId);
      if (incomingMatch) this.dropIncomingAudio(transferId);
      return;
    }

    if (payload.signal === 'audio-mute') {
      const data = payload.data as { muted?: unknown } | undefined;
      if (typeof data?.muted !== 'boolean') return;
      const outgoing = this.outgoingAudio;
      const incoming = this.incomingAudio.get(transferId);
      const outgoingMatch =
        outgoing?.transferId === transferId &&
        outgoing.target === envelope.author &&
        outgoing.channelId === payload.channelId;
      const incomingMatch =
        incoming?.sender === envelope.author &&
        incoming.channelId === payload.channelId;
      if (
        (outgoingMatch || incomingMatch) &&
        this.audioSession?.transferId === transferId &&
        this.audioSession.peer === envelope.author
      ) {
        this.setAudio({ ...this.audioSession, muted: data.muted });
      }
    }
  }

  private async startImageOffer(transfer: OutgoingImage): Promise<void> {
    // A duplicate accept must not replace the live connection; the answerer
    // path has the same guard.
    if (transfer.pc) return;
    window.clearTimeout(transfer.timeout);
    if (!this.connections.tryAcquire(`image:out:${transfer.transferId}`)) {
      this.failOutgoingImage(`At most ${this.connections.size} live peer connections are allowed.`);
      return;
    }
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    transfer.pc = pc;
    const channel = pc.createDataChannel('image', { ordered: true });
    transfer.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = MAX_BUFFERED_SEND_BYTES / 2;
    channel.addEventListener('open', () => {
      window.clearTimeout(transfer.timeout);
      transfer.timeout = window.setTimeout(() => {
        if (this.outgoingImage === transfer && !transfer.done) {
          this.failOutgoingImage('The image transfer timed out.');
        }
      }, IMAGE_TRANSFER_TIMEOUT_MS);
      void this.sendImageBytes(transfer);
    });
    channel.addEventListener('error', () => {
      this.reportOutgoingClose(transfer);
    });
    channel.addEventListener('close', () => {
      this.reportOutgoingClose(transfer);
    });
    this.wireIce(pc, transfer.target, transfer.channelId, transfer.transferId);
    transfer.timeout = window.setTimeout(() => {
      if (this.outgoingImage === transfer && transfer.channel?.readyState !== 'open') {
        this.failOutgoingImage('The direct connection timed out.');
      }
    }, IMAGE_CONNECT_TIMEOUT_MS);
    pc.addEventListener('connectionstatechange', () => {
      if (
        (pc.connectionState === 'failed' || pc.connectionState === 'closed') &&
        this.outgoingImage === transfer &&
        !transfer.done
      ) {
        this.failOutgoingImage('The direct connection could not be made.');
      }
    });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (this.outgoingImage !== transfer) return;
    this.deps.sendSignal(transfer.target, transfer.channelId, 'offer', transfer.transferId, {
      sdp: plainSdp(pc.localDescription),
    });
    this.deps.onImageProgress({
      transferId: transfer.transferId,
      direction: 'outgoing',
      peer: transfer.target,
      name: 'image',
      size: transfer.file.size,
      phase: 'connecting',
      transferred: 0,
      error: null,
    });
  }

  private async sendImageBytes(transfer: OutgoingImage): Promise<void> {
    const channel = transfer.channel;
    if (!channel || channel.readyState !== 'open') {
      // Never leave the transfer silently stalled; surface the close.
      this.reportOutgoingClose(transfer);
      return;
    }

    let buffer: Uint8Array | null = null;
    let offset = 0;
    let reported = 0;
    let acknowledgedOffset = 0;
    let flowControl: 'pending' | 'active' | 'unsupported' = 'pending';
    let nextLegacySendAt = 0;

    const reportProgress = (): void => {
      if (offset <= reported) return;
      reported = offset;
      this.deps.onImageProgress({
        transferId: transfer.transferId,
        direction: 'outgoing',
        peer: transfer.target,
        name: 'image',
        size: transfer.file.size,
        phase: 'transferring',
        transferred: offset,
        error: null,
      });
    };

    const scheduleSend = (delay = 0): void => {
      if (this.outgoingImage !== transfer || transfer.done) return;
      window.clearTimeout(transfer.sendTimer);
      transfer.sendTimer = window.setTimeout(sendNext, delay);
    };

    const sendNext = (): void => {
      transfer.sendTimer = 0;
      if (transfer.done || this.outgoingImage !== transfer) return;
      if (channel.readyState !== 'open') {
        this.reportOutgoingClose(transfer);
        return;
      }
      if (!buffer || flowControl === 'pending' || offset >= buffer.length) return;

      if (flowControl === 'unsupported') {
        if (channel.bufferedAmount >= MAX_BUFFERED_SEND_BYTES) {
          scheduleSend(50);
          return;
        }
        const now = Date.now();
        if (now < nextLegacySendAt) {
          scheduleSend(Math.ceil(nextLegacySendAt - now));
          return;
        }
        const start = offset;
        const end = Math.min(buffer.length, offset + CHUNK_SIZE);
        try {
          channel.send(buffer.slice(offset, end));
        } catch {
          this.failOutgoingImage('The image could not be sent over the direct connection.');
          return;
        }
        offset = end;
        nextLegacySendAt = Date.now() + Math.ceil((offset - start) / LEGACY_SEND_BYTES_PER_MS);
        reportProgress();
        if (offset < buffer.length) {
          scheduleSend(Math.max(0, Math.ceil(nextLegacySendAt - Date.now())));
        }
        return;
      }

      // A receiver-issued window is the authoritative limit. Unlike
      // bufferedAmount, it cannot under-report queued bytes on older WebKit.
      if (offset - acknowledgedOffset >= IMAGE_SEND_WINDOW_BYTES) return;
      try {
        while (
          offset < buffer.length &&
          offset - acknowledgedOffset < IMAGE_SEND_WINDOW_BYTES &&
          channel.bufferedAmount < MAX_BUFFERED_SEND_BYTES
        ) {
          const end = Math.min(
            buffer.length,
            offset + CHUNK_SIZE,
            acknowledgedOffset + IMAGE_SEND_WINDOW_BYTES,
          );
          if (channel.bufferedAmount + (end - offset) > MAX_BUFFERED_SEND_BYTES) break;
          channel.send(buffer.slice(offset, end));
          offset = end;
        }
      } catch {
        this.failOutgoingImage('The image could not be sent over the direct connection.');
        return;
      }
      reportProgress();
      if (offset >= buffer.length || offset - acknowledgedOffset >= IMAGE_SEND_WINDOW_BYTES) return;
      scheduleSend(channel.bufferedAmount + CHUNK_SIZE > MAX_BUFFERED_SEND_BYTES ? 50 : 0);
    };

    channel.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      if (event.data.length > MAX_IMAGE_CONTROL_BYTES) return;
      try {
        const message: unknown = JSON.parse(event.data);
        if (!isRecord(message)) return;
        if (message.type === 'window') {
          if (!hasOnlyKeys(message, ['type', 'received'])) return;
          if (this.outgoingImage !== transfer || transfer.done) return;
          const received = message.received;
          if (
            typeof received !== 'number' ||
            !Number.isSafeInteger(received) ||
            received < acknowledgedOffset ||
            received > offset
          ) {
            return;
          }
          acknowledgedOffset = received;
          if (flowControl !== 'active') {
            flowControl = 'active';
            window.clearTimeout(transfer.flowTimer);
            transfer.flowTimer = 0;
          }
          scheduleSend(0);
          return;
        }
        if (message.type === 'ack') {
          if (!hasOnlyKeys(message, ['type'])) return;
          if (this.outgoingImage !== transfer || transfer.done) return;
          transfer.done = true;
          window.clearTimeout(transfer.timeout);
          window.clearTimeout(transfer.sendTimer);
          window.clearTimeout(transfer.flowTimer);
          transfer.sendTimer = 0;
          transfer.flowTimer = 0;
          this.deps.onImageProgress({
            transferId: transfer.transferId,
            direction: 'outgoing',
            peer: transfer.target,
            name: 'image',
            size: transfer.file.size,
            phase: 'done',
            transferred: transfer.file.size,
            error: null,
          });
          this.closeOutgoingImage();
        }
      } catch {
        // Ignore non-control messages.
      }
    });
    channel.addEventListener('bufferedamountlow', () => scheduleSend(0));

    try {
      channel.send(
        JSON.stringify({
          type: 'meta',
          size: transfer.file.size,
          mime: transfer.file.type,
          flowControl: true,
        }),
      );
    } catch {
      this.failOutgoingImage('The image could not be sent over the direct connection.');
      return;
    }
    transfer.flowTimer = window.setTimeout(() => {
      transfer.flowTimer = 0;
      if (this.outgoingImage !== transfer || transfer.done || flowControl !== 'pending') return;
      flowControl = 'unsupported';
      scheduleSend(0);
    }, FLOW_CONTROL_READY_TIMEOUT_MS);

    try {
      buffer = new Uint8Array(await transfer.readPromise);
    } catch {
      if (this.outgoingImage === transfer && !transfer.done) {
        this.failOutgoingImage(
          'The photo could not be read from this device. Try choosing it again.',
        );
      }
      return;
    }
    if (this.outgoingImage !== transfer || transfer.done) return;
    if (buffer.length === 0) {
      this.failOutgoingImage('That image is empty.');
      return;
    }
    scheduleSend(0);
  }

  private async handleWebRtcSignal(payload: SignalPayload, author: BeingId): Promise<void> {
    const data = payload.data as
      | { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }
      | undefined;
    const incomingImage = this.incomingImages.get(payload.transferId);
    const incoming =
      incomingImage &&
      incomingImage.sender === author &&
      incomingImage.channelId === payload.channelId
        ? incomingImage
        : null;
    const outgoingImage = this.outgoingImage;
    const outgoing =
      outgoingImage?.transferId === payload.transferId &&
      outgoingImage.target === author &&
      outgoingImage.channelId === payload.channelId
        ? outgoingImage
        : null;
    const incomingAudioEntry = this.incomingAudio.get(payload.transferId);
    const incomingAudio =
      incomingAudioEntry &&
      incomingAudioEntry.sender === author &&
      incomingAudioEntry.channelId === payload.channelId
        ? incomingAudioEntry
        : null;
    const outgoingAudioEntry = this.outgoingAudio;
    const outgoingAudio =
      outgoingAudioEntry?.transferId === payload.transferId &&
      outgoingAudioEntry.target === author &&
      outgoingAudioEntry.channelId === payload.channelId
        ? outgoingAudioEntry
        : null;
    const target = incoming ?? outgoing ?? incomingAudio ?? outgoingAudio ?? null;

    if (payload.signal === 'offer' && data?.sdp) {
      if (incoming && incoming.accepted) {
        if (incoming.pc) return;
        if (!this.connections.tryAcquire(`image:in:${incoming.transferId}`)) {
          this.failIncomingImage(incoming, 'Too many live connections are open right now.');
          return;
        }
        const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        incoming.pc = peer;
        peer.addEventListener('datachannel', (event) => {
          incoming.channel = event.channel;
          event.channel.binaryType = 'arraybuffer';
          event.channel.addEventListener('message', (message) => this.receiveImageChunk(incoming, message));
          event.channel.addEventListener('close', () => {
            if (this.incomingImages.get(incoming.transferId) === incoming) {
              this.reportIncomingClose(incoming, 'The direct connection closed during the transfer.');
            }
          });
        });
        peer.addEventListener('connectionstatechange', () => {
          if (
            (peer.connectionState === 'failed' || peer.connectionState === 'closed') &&
            this.incomingImages.get(incoming.transferId) === incoming
          ) {
            this.reportIncomingClose(incoming, 'The direct connection could not be made.');
          }
        });
        this.wireIce(peer, incoming.sender, incoming.channelId, incoming.transferId);
        try {
          await peer.setRemoteDescription(data.sdp);
        } catch {
          this.failIncomingImage(incoming, 'The direct connection could not be made.');
          return;
        }
        incoming.remoteReady = true;
        await this.flushPendingIce(incoming);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        if (this.incomingImages.get(incoming.transferId) !== incoming) return;
        this.deps.sendSignal(incoming.sender, incoming.channelId, 'answer', incoming.transferId, {
          sdp: plainSdp(peer.localDescription),
        });
        return;
      }
      if (incomingAudio?.accepted) {
        if (incomingAudio.pc) return;
        if (!this.connections.tryAcquire(`audio:in:${incomingAudio.transferId}`)) {
          this.deps.sendSignal(incomingAudio.sender, incomingAudio.channelId, 'audio-decline', incomingAudio.transferId);
          this.deps.onAudioNotice('Too many live connections are open right now.');
          this.dropIncomingAudio(incomingAudio.transferId);
          return;
        }
        const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        incomingAudio.pc = peer;
        peer.addEventListener('track', (event) => {
          incomingAudio.remoteStream = event.streams[0] ?? null;
          this.startIncomingAudio(incomingAudio);
        });
        peer.addEventListener('connectionstatechange', () => {
          if (
            (peer.connectionState === 'failed' || peer.connectionState === 'closed') &&
            this.incomingAudio.get(incomingAudio.transferId) === incomingAudio
          ) {
            this.deps.onAudioNotice('The voice connection was lost.');
            this.dropIncomingAudio(incomingAudio.transferId);
          }
        });
        if (incomingAudio.stream) {
          for (const track of incomingAudio.stream.getTracks()) peer.addTrack(track, incomingAudio.stream);
        }
        this.wireIce(peer, incomingAudio.sender, incomingAudio.channelId, incomingAudio.transferId);
        try {
          await peer.setRemoteDescription(data.sdp);
        } catch {
          this.deps.sendSignal(incomingAudio.sender, incomingAudio.channelId, 'audio-decline', incomingAudio.transferId);
          this.deps.onAudioNotice('The voice connection could not be made.');
          this.dropIncomingAudio(incomingAudio.transferId);
          return;
        }
        incomingAudio.remoteReady = true;
        await this.flushPendingIce(incomingAudio);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        if (this.incomingAudio.get(incomingAudio.transferId) !== incomingAudio) return;
        this.deps.sendSignal(incomingAudio.sender, incomingAudio.channelId, 'answer', incomingAudio.transferId, {
          sdp: plainSdp(peer.localDescription),
        });
        // The caller only sends an offer after its own microphone is ready, so
        // it is safe to time out the remaining connection setup now.
        window.clearTimeout(incomingAudio.timer);
        incomingAudio.timer = window.setTimeout(() => {
          if (
            this.incomingAudio.get(incomingAudio.transferId) === incomingAudio &&
            !incomingAudio.startedAt
          ) {
            this.deps.sendSignal(
              incomingAudio.sender,
              incomingAudio.channelId,
              'audio-end',
              incomingAudio.transferId,
            );
            this.deps.onAudioNotice('The voice connection timed out.');
            this.dropIncomingAudio(incomingAudio.transferId);
          }
        }, AUDIO_CONNECT_TIMEOUT_MS);
      }
      return;
    }

    if (payload.signal === 'answer' && data?.sdp) {
      const answerTarget = outgoing ?? outgoingAudio ?? null;
      if (!answerTarget?.pc) return;
      if (answerTarget.remoteReady) return;
      try {
        await answerTarget.pc.setRemoteDescription(data.sdp);
      } catch {
        // A concurrent duplicate answer may already have been applied; that
        // is benign and must not fail the live transfer.
        if (answerTarget.remoteReady) return;
        if (outgoing) {
          this.failOutgoingImage('The direct connection could not be made.');
        } else if (outgoingAudio) {
          this.deps.onAudioNotice('The voice connection could not be made.');
          this.dropOutgoingAudio(outgoingAudio.transferId);
        }
        return;
      }
      answerTarget.remoteReady = true;
      await this.flushPendingIce(answerTarget);
      if (outgoingAudio && answerTarget === outgoingAudio) this.startOutgoingAudio(outgoingAudio);
      return;
    }

    if (payload.signal === 'ice' && data?.candidate && target) {
      const candidate = data.candidate;
      if (!target.remoteReady || !target.pc) {
        if (target.pendingIce.length < MAX_PENDING_ICE) target.pendingIce.push(candidate);
        return;
      }
      await target.pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }

  private async flushPendingIce(target: NegotiatedPeer): Promise<void> {
    const pc = target.pc;
    if (!pc) return;
    const candidates = target.pendingIce.splice(0);
    for (const candidate of candidates) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }

  private failIncomingImage(transfer: IncomingImage, message: string): void {
    if (this.incomingImages.get(transfer.transferId) !== transfer) return;
    if (transfer.accepted) {
      this.deps.sendSignal(transfer.sender, transfer.channelId, 'image-decline', transfer.transferId, {
        reason: message,
      });
    }
    this.deps.onImageFailed(transfer.transferId, message);
    this.dropIncomingImage(transfer.transferId);
  }

  /** Wait briefly for the peer's signed close reason before reporting a generic failure. */
  private reportIncomingClose(transfer: IncomingImage, message: string): void {
    if (this.incomingImages.get(transfer.transferId) !== transfer || transfer.closePending) return;
    transfer.closePending = true;
    window.clearTimeout(transfer.idleTimer);
    transfer.idleTimer = 0;
    transfer.closeTimer = window.setTimeout(() => {
      if (this.incomingImages.get(transfer.transferId) === transfer) {
        this.failIncomingImage(transfer, message);
      }
    }, CLOSE_REASON_GRACE_MS);
  }

  private dropIncomingImage(transferId: string): void {
    const transfer = this.incomingImages.get(transferId);
    if (!transfer) return;
    this.incomingImages.delete(transferId);
    window.clearTimeout(transfer.offerTimer);
    window.clearTimeout(transfer.connectTimer);
    window.clearTimeout(transfer.idleTimer);
    window.clearTimeout(transfer.closeTimer);
    closePeer(transfer.pc);
    this.connections.release(`image:in:${transferId}`);
  }

  private receiveImageChunk(transfer: IncomingImage, event: MessageEvent): void {
    if (this.incomingImages.get(transfer.transferId) !== transfer) return;
    if (typeof event.data === 'string') {
      if (event.data.length > MAX_IMAGE_CONTROL_BYTES) {
        this.failIncomingImage(transfer, 'The image control message was too large.');
        return;
      }
      try {
        const message: unknown = JSON.parse(event.data);
        if (!isRecord(message)) return;
        if (message.type === 'meta') {
          if (!hasOnlyKeys(message, ['type', 'size', 'mime', 'flowControl'])) {
            this.failIncomingImage(transfer, 'Unsupported or oversized image.');
            return;
          }
          if (transfer.expected > 0) return;
          if (
            typeof message.size !== 'number' ||
            !Number.isSafeInteger(message.size) ||
            message.size <= 0 ||
            message.size > MAX_IMAGE_BYTES ||
            typeof message.mime !== 'string' ||
            !ALLOWED_IMAGE_TYPES.has(message.mime) ||
            (message.flowControl !== undefined && typeof message.flowControl !== 'boolean')
          ) {
            this.failIncomingImage(transfer, 'Unsupported or oversized image.');
            return;
          }
          transfer.expected = message.size;
          transfer.mime = message.mime;
          transfer.flowControl = message.flowControl === true;
          transfer.windowAcknowledged = 0;
          window.clearTimeout(transfer.connectTimer);
          transfer.connectTimer = 0;
          this.resetIncomingIdleTimer(transfer);
          this.deps.onImageProgress({
            transferId: transfer.transferId,
            direction: 'incoming',
            peer: transfer.sender,
            name: 'image',
            size: transfer.expected,
            phase: 'transferring',
            transferred: 0,
            error: null,
          });
          if (transfer.flowControl) this.sendImageWindow(transfer);
        }
      } catch {
        // Ignore malformed control messages.
      }
      return;
    }
    transfer.chunkChain = transfer.chunkChain
      .then(async () => {
        if (this.incomingImages.get(transfer.transferId) !== transfer) return;
        const chunk =
          event.data instanceof Blob
            ? new Uint8Array(await readBlobArrayBuffer(event.data))
            : new Uint8Array(event.data as ArrayBuffer);
        this.appendIncomingChunk(transfer, chunk);
      })
      .catch(() => {
        this.failIncomingImage(transfer, 'The image could not be received.');
      });
  }

  private appendIncomingChunk(transfer: IncomingImage, chunk: Uint8Array): void {
    if (this.incomingImages.get(transfer.transferId) !== transfer) return;
    if (transfer.expected === 0) {
      this.failIncomingImage(transfer, 'The image metadata was not received.');
      return;
    }
    if (transfer.received + chunk.length > transfer.expected) {
      this.failIncomingImage(transfer, 'The image transfer was incomplete.');
      return;
    }
    transfer.chunks.push(chunk);
    transfer.received += chunk.length;
    this.resetIncomingIdleTimer(transfer);
    this.deps.onImageProgress({
      transferId: transfer.transferId,
      direction: 'incoming',
      peer: transfer.sender,
      name: 'image',
      size: transfer.expected,
      phase: 'transferring',
      transferred: transfer.received,
      error: null,
    });
    if (
      transfer.flowControl &&
      transfer.received - transfer.windowAcknowledged >= IMAGE_WINDOW_ACK_BYTES
    ) {
      this.sendImageWindow(transfer);
    }
    if (transfer.received === transfer.expected) this.finishIncomingImage(transfer);
  }

  private sendImageWindow(transfer: IncomingImage): void {
    if (!transfer.flowControl || !transfer.channel || transfer.channel.readyState !== 'open') return;
    transfer.windowAcknowledged = transfer.received;
    try {
      transfer.channel.send(JSON.stringify({ type: 'window', received: transfer.received }));
    } catch {
      this.failIncomingImage(transfer, 'The image transfer could not be acknowledged.');
    }
  }

  private resetIncomingIdleTimer(transfer: IncomingImage): void {
    window.clearTimeout(transfer.idleTimer);
    transfer.idleTimer = window.setTimeout(() => {
      if (this.incomingImages.get(transfer.transferId) === transfer) {
        this.failIncomingImage(transfer, 'The image transfer timed out.');
      }
    }, IMAGE_TRANSFER_IDLE_MS);
  }

  private finishIncomingImage(transfer: IncomingImage): void {
    if (this.incomingImages.get(transfer.transferId) !== transfer) return;
    const blob = new Blob(transfer.chunks as unknown as BlobPart[], {
      type: transfer.mime || 'application/octet-stream',
    });
    this.incomingImages.delete(transfer.transferId);
    window.clearTimeout(transfer.connectTimer);
    window.clearTimeout(transfer.idleTimer);
    this.connections.release(`image:in:${transfer.transferId}`);
    try {
      transfer.channel?.send(JSON.stringify({ type: 'ack' }));
    } catch {
      // The image is complete locally even if the ack cannot be queued.
    }
    this.deps.onImageComplete(transfer.transferId, blob, transfer.mime);
    // Keep the transport alive briefly so the ack is actually flushed before
    // closing the peer connection.
    window.setTimeout(() => closePeer(transfer.pc), ACK_FLUSH_MS);
  }

  /**
   * The transport closed before the transfer finished. The peer usually sends
   * an image-decline carrying the real reason a moment before its close lands
   * here, so give that signal a short grace period before falling back to the
   * generic close message.
   */
  private reportOutgoingClose(transfer: OutgoingImage): void {
    if (this.outgoingImage !== transfer || transfer.done || transfer.closePending) return;
    transfer.closePending = true;
    window.clearTimeout(transfer.sendTimer);
    window.clearTimeout(transfer.flowTimer);
    transfer.sendTimer = 0;
    transfer.flowTimer = 0;
    window.clearTimeout(transfer.timeout);
    transfer.timeout = window.setTimeout(() => {
      if (this.outgoingImage === transfer && !transfer.done) {
        this.failOutgoingImage('The direct connection closed during the transfer.');
      }
    }, CLOSE_REASON_GRACE_MS);
  }

  private failOutgoingImage(message: string): void {
    const transfer = this.outgoingImage;
    if (!transfer || transfer.done) return;
    this.deps.sendSignal(transfer.target, transfer.channelId, 'image-decline', transfer.transferId, {
      reason: message,
    });
    this.deps.onImageProgress({
      transferId: transfer.transferId,
      direction: 'outgoing',
      peer: transfer.target,
      name: 'image',
      size: transfer.file.size,
      phase: 'failed',
      transferred: 0,
      error: message,
    });
    this.closeOutgoingImage();
  }

  private closeOutgoingImage(): void {
    const transfer = this.outgoingImage;
    if (!transfer) return;
    this.outgoingImage = null;
    window.clearTimeout(transfer.timeout);
    window.clearTimeout(transfer.sendTimer);
    window.clearTimeout(transfer.flowTimer);
    transfer.sendTimer = 0;
    transfer.flowTimer = 0;
    closePeer(transfer.pc);
    this.connections.release(`image:out:${transfer.transferId}`);
  }

  private async startAudioOffer(outgoing: OutgoingAudio): Promise<void> {
    if (this.outgoingAudio !== outgoing || outgoing.negotiating) return;
    // Set synchronously: getUserMedia below yields before the pc exists.
    outgoing.negotiating = true;
    window.clearTimeout(outgoing.timer);
    outgoing.timer = 0;
    if (!this.connections.tryAcquire(`audio:out:${outgoing.transferId}`)) {
      this.deps.sendSignal(outgoing.target, outgoing.channelId, 'audio-decline', outgoing.transferId);
      this.deps.onAudioNotice('Too many live connections are open right now.');
      this.closeAudio(false);
      return;
    }
    if (this.audioSession?.transferId === outgoing.transferId) {
      this.setAudio({ ...this.audioSession, phase: 'connecting' });
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (this.outgoingAudio === outgoing) {
        this.deps.sendSignal(outgoing.target, outgoing.channelId, 'audio-decline', outgoing.transferId);
        this.deps.onAudioNotice(microphoneErrorMessage(error));
        this.closeAudio(false);
      }
      return;
    }
    if (this.stopped || this.outgoingAudio !== outgoing) {
      stopStream(stream);
      return;
    }
    outgoing.stream = stream;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    outgoing.pc = pc;
    for (const track of outgoing.stream.getTracks()) pc.addTrack(track, outgoing.stream);
    pc.addEventListener('track', (event) => {
      outgoing.remoteStream = event.streams[0] ?? null;
      this.startOutgoingAudio(outgoing);
    });
    pc.addEventListener('connectionstatechange', () => {
      if (
        (pc.connectionState === 'failed' || pc.connectionState === 'closed') &&
        this.outgoingAudio?.transferId === outgoing.transferId
      ) {
        this.deps.onAudioNotice('The voice connection was lost.');
        this.closeAudio(false);
      }
    });
    this.wireIce(pc, outgoing.target, outgoing.channelId, outgoing.transferId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (this.outgoingAudio !== outgoing) return;
    this.deps.sendSignal(outgoing.target, outgoing.channelId, 'offer', outgoing.transferId, {
      sdp: plainSdp(pc.localDescription),
    });
    // Start counting only after the microphone is ready and the offer is out;
    // the earlier wait belongs to the recipient, not to the connection.
    window.clearTimeout(outgoing.timer);
    outgoing.timer = window.setTimeout(() => {
      if (this.outgoingAudio === outgoing && !outgoing.startedAt) {
        this.deps.onAudioNotice('The voice connection timed out.');
        this.closeAudio(true);
      }
    }, AUDIO_CONNECT_TIMEOUT_MS);
  }

  private armAudioLimit(target: { timer: number }): void {
    window.clearTimeout(target.timer);
    target.timer = 0;
    if (this.audioLimitValue === null) return;
    target.timer = window.setTimeout(() => this.endAudio(), this.audioLimitValue);
  }

  private startOutgoingAudio(outgoing: OutgoingAudio): void {
    if (outgoing.startedAt) return;
    outgoing.startedAt = Date.now();
    this.setAudio({
      transferId: outgoing.transferId,
      peer: outgoing.target,
      phase: 'live',
      startedAt: outgoing.startedAt,
      muted: outgoing.muted,
      remoteStream: outgoing.remoteStream,
      error: null,
    });
    this.armAudioLimit(outgoing);
    outgoing.ticker = window.setInterval(() => this.publishAudio(), 250);
  }

  private startIncomingAudio(incoming: IncomingAudio): void {
    if (incoming.startedAt) return;
    incoming.startedAt = Date.now();
    this.setAudio({
      transferId: incoming.transferId,
      peer: incoming.sender,
      phase: 'live',
      startedAt: incoming.startedAt,
      muted: incoming.muted,
      remoteStream: incoming.remoteStream,
      error: null,
    });
    this.armAudioLimit(incoming);
    incoming.ticker = window.setInterval(() => this.publishAudio(), 250);
  }

  private closeAudio(notify: boolean): void {
    const outgoing = this.outgoingAudio;
    const incoming = [...this.incomingAudio.values()];
    if (notify) {
      if (outgoing) {
        this.deps.sendSignal(outgoing.target, outgoing.channelId, 'audio-end', outgoing.transferId);
      }
      for (const session of incoming) {
        this.deps.sendSignal(session.sender, session.channelId, 'audio-end', session.transferId);
      }
    }
    if (outgoing) {
      window.clearTimeout(outgoing.timer);
      window.clearInterval(outgoing.ticker);
      for (const track of outgoing.stream?.getTracks() ?? []) track.stop();
      closePeer(outgoing.pc);
      this.connections.release(`audio:out:${outgoing.transferId}`);
    }
    for (const session of incoming) {
      window.clearTimeout(session.offerTimer);
      window.clearTimeout(session.timer);
      window.clearInterval(session.ticker);
      for (const track of session.stream?.getTracks() ?? []) track.stop();
      closePeer(session.pc);
      this.connections.release(`audio:in:${session.transferId}`);
    }
    this.outgoingAudio = null;
    this.incomingAudio.clear();
    this.audioSession = null;
    this.deps.onAudioState(null);
  }

  private dropIncomingAudio(transferId: string): void {
    const incoming = this.incomingAudio.get(transferId);
    if (!incoming) return;
    window.clearTimeout(incoming.offerTimer);
    window.clearTimeout(incoming.timer);
    window.clearInterval(incoming.ticker);
    stopStream(incoming.stream);
    closePeer(incoming.pc);
    this.connections.release(`audio:in:${transferId}`);
    this.incomingAudio.delete(transferId);
    if (this.audioSession?.transferId === transferId) this.setAudio(null);
  }

  private setAudio(session: AudioSession | null): void {
    this.audioSession = session;
    this.deps.onAudioState(session);
  }

  private publishAudio(): void {
    const outgoing = this.outgoingAudio;
    if (outgoing && this.audioSession?.transferId === outgoing.transferId) {
      this.setAudio({
        ...this.audioSession,
        muted: outgoing.muted,
        remoteStream: outgoing.remoteStream,
        phase: 'live',
      });
      return;
    }
    const incoming = [...this.incomingAudio.values()][0];
    if (incoming && this.audioSession?.transferId === incoming.transferId) {
      this.setAudio({
        ...this.audioSession,
        muted: incoming.muted,
        remoteStream: incoming.remoteStream,
        phase: 'live',
      });
    }
  }

  private wireIce(
    pc: RTCPeerConnection,
    target: BeingId,
    channelId: RendezvousId,
    transferId: string,
  ): void {
    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate) {
        this.deps.sendSignal(target, channelId, 'ice', transferId, {
          candidate: event.candidate.toJSON(),
        });
      }
    });
  }
}

function plainSdp(description: RTCSessionDescription | null): { type: RTCSdpType; sdp: string } | null {
  if (!description) return null;
  return { type: description.type, sdp: description.sdp };
}

function closePeer(pc: RTCPeerConnection | null): void {
  if (!pc) return;
  try {
    pc.close();
  } catch {
    // Ignore.
  }
}

function stopStream(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

function microphoneErrorMessage(error: unknown): string {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name)
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone access was not allowed.';
    case 'NotFoundError':
      return 'No microphone was found.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is unavailable.';
    default:
      return 'Could not start the microphone.';
  }
}
