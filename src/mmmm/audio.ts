import { randomTransferId } from '../internet/ids';
import type { IceCandidateData, SdpDescription } from '../internet/validation';
import {
  AUDIO_CONNECT_TIMEOUT_MS,
  AUDIO_STATE_HEARTBEAT_MS,
  AUDIO_STATE_STALE_MS,
  type AudioSignalPayload,
  type AudioStatePayload,
} from './protocol';

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const MAX_PENDING_ICE = 64;
const OFFER_RETRY_MS = 5_000;

export interface AudioChannelState {
  enabled: boolean;
  starting: boolean;
  muted: boolean;
  hasMicrophone: boolean;
  /** Players whose signed audio state is enabled and fresh. */
  heard: string[];
  /** Players with a connected audio peer connection. */
  live: string[];
}

export interface AudioChannelDeps {
  roomId: () => string | null;
  isAudioRoom: () => boolean;
  roster: () => readonly string[];
  sendState: (roomId: string, enabled: boolean, muted: boolean) => void;
  sendSignal: (payload: AudioSignalPayload) => void;
  onChange: () => void;
  onNotice: (message: string) => void;
}

interface AudioPeer {
  id: string;
  pc: RTCPeerConnection | null;
  transferId: string;
  remoteReady: boolean;
  pendingIce: RTCIceCandidateInit[];
  element: HTMLAudioElement | null;
  enabled: boolean;
  muted: boolean;
  stateAt: number;
  seenAt: number;
  live: boolean;
  lastOfferAt: number;
  timeout: number;
}

function emptyPeer(id: string): AudioPeer {
  return {
    id,
    pc: null,
    transferId: '',
    remoteReady: false,
    pendingIce: [],
    element: null,
    enabled: false,
    muted: false,
    stateAt: 0,
    seenAt: 0,
    live: false,
    lastOfferAt: 0,
    timeout: 0,
  };
}

/**
 * A room-scoped, opt-in live audio mesh. It is created disabled and never
 * captures or plays anything until `enable()` is called from a user gesture.
 */
export class AudioChannel {
  private localStream: MediaStream | null = null;
  private enabled = false;
  private starting = false;
  private muted = false;
  private generation = 0;
  private lastStateAt = 0;
  private lastEmit = '';
  private playbackNoticeShown = false;
  private readonly peers = new Map<string, AudioPeer>();
  private readonly offering = new Set<string>();

  constructor(
    private readonly selfId: string,
    private readonly deps: AudioChannelDeps,
  ) {}

  getState(): AudioChannelState {
    const now = Date.now();
    const heard: string[] = [];
    const live: string[] = [];
    for (const peer of this.peers.values()) {
      if (peer.enabled && now - peer.seenAt <= AUDIO_STATE_STALE_MS) heard.push(peer.id);
      if (peer.live) live.push(peer.id);
    }
    return {
      enabled: this.enabled,
      starting: this.starting,
      muted: this.muted,
      hasMicrophone: Boolean(this.localStream),
      heard: heard.sort(),
      live: live.sort(),
    };
  }

  async enable(): Promise<void> {
    if (this.enabled || this.starting) return;
    if (!this.deps.isAudioRoom()) {
      this.deps.onNotice('This room does not offer an audio channel.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.deps.onNotice('This browser cannot start an audio channel.');
      return;
    }
    const generation = ++this.generation;
    this.starting = true;
    this.emit();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      if (generation !== this.generation) return;
      this.starting = false;
      this.emit();
      this.deps.onNotice(microphoneErrorMessage(error));
      return;
    }
    if (generation !== this.generation || !this.deps.isAudioRoom()) {
      stopStream(stream);
      this.starting = false;
      this.emit();
      return;
    }
    this.localStream = stream;
    this.starting = false;
    this.enabled = true;
    this.muted = false;
    this.playbackNoticeShown = false;
    this.applyMute();
    this.publishState();
    for (const peer of this.peers.values()) {
      if (peer.enabled && this.selfId < peer.id) void this.offer(peer);
    }
    this.emit();
  }

  disable(notify = true): void {
    const roomId = this.deps.roomId();
    const audioRoom = this.deps.isAudioRoom();
    this.generation += 1;
    this.enabled = false;
    this.starting = false;
    this.muted = false;
    this.lastStateAt = 0;
    stopStream(this.localStream);
    this.localStream = null;
    for (const peer of this.peers.values()) this.closePeer(peer, false);
    this.peers.clear();
    if (notify && roomId && audioRoom) this.deps.sendState(roomId, false, false);
    this.emit();
  }

  toggleMute(): void {
    if (!this.enabled) return;
    this.muted = !this.muted;
    this.applyMute();
    this.publishState();
    this.resumePlayback();
    this.emit();
  }

  handleState(author: string, payload: AudioStatePayload, createdAt: number): void {
    const roomId = this.deps.roomId();
    if (
      !roomId ||
      !this.deps.isAudioRoom() ||
      payload.roomId !== roomId ||
      author === this.selfId ||
      !this.deps.roster().includes(author)
    ) {
      return;
    }
    const peer = this.peer(author);
    if (createdAt <= peer.stateAt) return;
    peer.stateAt = createdAt;
    peer.seenAt = Date.now();
    peer.enabled = payload.enabled;
    peer.muted = payload.muted;
    if (!payload.enabled) {
      this.closePeer(peer, false);
      this.emit();
      return;
    }
    if (this.enabled && this.selfId < author) void this.offer(peer);
    this.emit();
  }

  handleSignal(author: string, payload: AudioSignalPayload): void {
    const roomId = this.deps.roomId();
    if (
      !this.enabled ||
      !roomId ||
      !this.deps.isAudioRoom() ||
      payload.roomId !== roomId ||
      payload.target !== this.selfId ||
      author === this.selfId ||
      !this.deps.roster().includes(author)
    ) {
      return;
    }
    const peer = this.peer(author);
    if (payload.signal === 'offer') {
      if (!payload.sdp || payload.sdp.type !== 'offer') return;
      // A live offer proves the sender enabled audio even if its state was lost.
      peer.enabled = true;
      peer.seenAt = Date.now();
      void this.acceptOffer(peer, payload.sdp, payload.transferId);
      return;
    }
    if (!peer.pc || peer.transferId !== payload.transferId) return;
    if (payload.signal === 'answer') {
      if (!payload.sdp || payload.sdp.type !== 'answer' || peer.remoteReady) return;
      void this.acceptAnswer(peer, payload.sdp);
      return;
    }
    if (payload.signal === 'ice' && payload.candidate) {
      this.acceptCandidate(peer, payload.candidate);
    }
  }

  setRoster(players: readonly string[]): void {
    const roster = new Set(players);
    for (const peer of [...this.peers.values()]) {
      if (!roster.has(peer.id)) this.removePeer(peer.id);
    }
  }

  tick(): void {
    if (!this.enabled) return;
    const now = Date.now();
    if (now - this.lastStateAt >= AUDIO_STATE_HEARTBEAT_MS) this.publishState();
    for (const peer of [...this.peers.values()]) {
      if (now - peer.seenAt > AUDIO_STATE_STALE_MS) {
        peer.enabled = false;
        if (!peer.live) this.closePeer(peer, false);
      } else if (
        this.selfId < peer.id &&
        peer.enabled &&
        !peer.pc &&
        now - peer.lastOfferAt >= OFFER_RETRY_MS
      ) {
        void this.offer(peer);
      }
    }
    this.emit();
  }

  private peer(id: string): AudioPeer {
    let peer = this.peers.get(id);
    if (!peer) {
      peer = emptyPeer(id);
      this.peers.set(id, peer);
    }
    return peer;
  }

  private publishState(): void {
    const roomId = this.deps.roomId();
    if (!roomId || !this.deps.isAudioRoom()) return;
    this.lastStateAt = Date.now();
    this.deps.sendState(roomId, this.enabled, this.muted);
  }

  private applyMute(): void {
    for (const track of this.localStream?.getAudioTracks() ?? []) {
      track.enabled = !this.muted;
    }
  }

  private async offer(peer: AudioPeer): Promise<void> {
    if (
      !this.enabled ||
      !peer.enabled ||
      peer.pc ||
      this.offering.has(peer.id) ||
      this.selfId >= peer.id
    ) {
      return;
    }
    this.offering.add(peer.id);
    peer.lastOfferAt = Date.now();
    const transferId = randomTransferId();
    try {
      const pc = this.createPeerConnection(peer, transferId);
      if (this.localStream) {
        for (const track of this.localStream.getTracks()) {
          pc.addTrack(track, this.localStream);
        }
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const description = pc.localDescription;
      if (peer.pc !== pc || !this.enabled) return;
      this.sendDescription(peer, 'offer', description?.sdp);
    } catch {
      if (peer.pc) this.closePeer(peer, false);
    } finally {
      this.offering.delete(peer.id);
    }
  }

  private async acceptOffer(
    peer: AudioPeer,
    sdp: SdpDescription,
    transferId: string,
  ): Promise<void> {
    if (!this.enabled) return;
    if (peer.pc && peer.remoteReady && peer.transferId === transferId) return;
    if (peer.pc) this.closePeer(peer, false);
    try {
      const pc = this.createPeerConnection(peer, transferId);
      await pc.setRemoteDescription(sdp);
      peer.remoteReady = true;
      await this.flushIce(peer);
      const track = this.localStream?.getAudioTracks()[0];
      if (track && this.localStream) {
        const transceiver = pc.getTransceivers()[0];
        if (transceiver) {
          await transceiver.sender.replaceTrack(track);
          transceiver.direction = 'sendrecv';
        } else {
          pc.addTrack(track, this.localStream);
        }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const description = pc.localDescription;
      if (peer.pc !== pc || !this.enabled) return;
      this.sendDescription(peer, 'answer', description?.sdp);
    } catch {
      if (peer.pc) this.closePeer(peer, false);
    }
  }

  private async acceptAnswer(peer: AudioPeer, sdp: SdpDescription): Promise<void> {
    const pc = peer.pc;
    if (!pc) return;
    try {
      await pc.setRemoteDescription(sdp);
      if (peer.pc !== pc) return;
      peer.remoteReady = true;
      await this.flushIce(peer);
    } catch {
      if (peer.pc === pc) this.closePeer(peer, false);
    }
  }

  private acceptCandidate(peer: AudioPeer, candidate: IceCandidateData): void {
    const pc = peer.pc;
    if (!pc) return;
    if (!peer.remoteReady) {
      if (peer.pendingIce.length < MAX_PENDING_ICE) peer.pendingIce.push(candidate);
      return;
    }
    void pc.addIceCandidate(candidate).catch(() => undefined);
  }

  private async flushIce(peer: AudioPeer): Promise<void> {
    const pc = peer.pc;
    if (!pc) return;
    const pending = peer.pendingIce;
    peer.pendingIce = [];
    for (const candidate of pending) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  }

  private createPeerConnection(peer: AudioPeer, transferId: string): RTCPeerConnection {
    this.closePeer(peer, false);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    peer.pc = pc;
    peer.transferId = transferId;
    peer.remoteReady = false;
    peer.pendingIce = [];
    peer.live = false;
    pc.addEventListener('icecandidate', (event) => {
      if (peer.pc !== pc || !event.candidate) return;
      const json = event.candidate.toJSON();
      if (!json.candidate) return;
      this.sendSignal(peer, 'ice', {
        candidate: {
          candidate: json.candidate,
          sdpMid: json.sdpMid ?? null,
          sdpMLineIndex: json.sdpMLineIndex ?? null,
          usernameFragment: json.usernameFragment ?? null,
        },
      });
    });
    pc.addEventListener('track', (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.attachRemote(peer, stream);
    });
    pc.addEventListener('connectionstatechange', () => {
      if (peer.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        window.clearTimeout(peer.timeout);
        peer.timeout = 0;
        peer.live = true;
        this.emit();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        const wasLive = peer.live;
        this.closePeer(peer, false);
        if (wasLive) this.deps.onNotice('The room audio connection was lost.');
        this.emit();
      }
    });
    peer.timeout = window.setTimeout(() => {
      if (peer.pc !== pc || peer.live) return;
      this.closePeer(peer, false);
      if (this.enabled) this.deps.onNotice('The room audio connection timed out.');
      this.emit();
    }, AUDIO_CONNECT_TIMEOUT_MS);
    return pc;
  }

  private sendDescription(
    peer: AudioPeer,
    signal: 'offer' | 'answer',
    sdp: string | undefined,
  ): void {
    if (!sdp) return;
    this.sendSignal(peer, signal, {
      sdp: { type: signal, sdp },
    });
  }

  private sendSignal(
    peer: AudioPeer,
    signal: 'offer' | 'answer' | 'ice',
    data: { sdp: SdpDescription } | { candidate: IceCandidateData },
  ): void {
    const roomId = this.deps.roomId();
    if (!roomId || !peer.transferId) return;
    const payload: AudioSignalPayload = {
      kind: 'audio-signal',
      roomId,
      target: peer.id,
      transferId: peer.transferId,
      signal,
      ...data,
    };
    this.deps.sendSignal(payload);
  }

  private attachRemote(peer: AudioPeer, stream: MediaStream): void {
    let element = peer.element;
    if (!element) {
      element = document.createElement('audio');
      element.autoplay = true;
      element.setAttribute('playsinline', '');
      element.hidden = true;
      element.dataset.audioPeer = peer.id;
      document.body.append(element);
      peer.element = element;
    }
    element.srcObject = stream;
    this.resumeElement(element);
  }

  private resumePlayback(): void {
    for (const peer of this.peers.values()) {
      if (peer.element) this.resumeElement(peer.element);
    }
  }

  private resumeElement(element: HTMLAudioElement): void {
    void element.play().catch(() => {
      if (this.playbackNoticeShown) return;
      this.playbackNoticeShown = true;
      this.deps.onNotice('The browser blocked room audio. Press mute to allow playback.');
    });
  }

  private closePeer(peer: AudioPeer, remove: boolean): void {
    window.clearTimeout(peer.timeout);
    peer.timeout = 0;
    const pc = peer.pc;
    peer.pc = null;
    peer.transferId = '';
    peer.remoteReady = false;
    peer.pendingIce = [];
    peer.live = false;
    if (pc) {
      try {
        pc.close();
      } catch {
        // Ignore.
      }
    }
    if (peer.element) {
      peer.element.pause();
      if (peer.element.srcObject instanceof MediaStream) {
        stopStream(peer.element.srcObject);
      }
      peer.element.srcObject = null;
      peer.element.remove();
      peer.element = null;
    }
    if (remove) this.peers.delete(peer.id);
  }

  private removePeer(id: string): void {
    const peer = this.peers.get(id);
    if (peer) this.closePeer(peer, true);
  }

  private emit(): void {
    const state = this.getState();
    const key = JSON.stringify(state);
    if (key === this.lastEmit) return;
    this.lastEmit = key;
    this.deps.onChange();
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
      return 'Microphone access was not allowed. Room audio stays off.';
    case 'NotFoundError':
      return 'No microphone was found. Room audio stays off.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is unavailable. Room audio stays off.';
    default:
      return 'Could not start room audio.';
  }
}
