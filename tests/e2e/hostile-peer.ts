import { WebSocket } from 'ws';
import { RTCPeerConnection } from 'werift';
import { createIdentity, signText } from '../../src/internet/crypto';
import { meshHelloBody } from '../../src/internet/mesh-control';
import type { Envelope, StoredIdentity } from '../../src/internet/types';

const SEED_PORT = process.env.E2E_PORT ?? '8799';

/**
 * A real headless WebRTC peer that behaves like any other participant. It is
 * used to publish hostile but correctly signed envelopes through the seed,
 * exactly as an anonymous attendee could.
 */
export interface HostilePeer {
  identity: StoredIdentity;
  send: (value: unknown) => void;
  close: () => void;
}

function looksLikeEnvelope(value: unknown): value is Envelope {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    record.v === 1 &&
    typeof record.type === 'string' &&
    typeof record.author === 'string' &&
    typeof record.publicKey === 'string' &&
    typeof record.createdAt === 'number' &&
    typeof record.signature === 'string' &&
    Boolean(record.payload) &&
    typeof record.payload === 'object'
  );
}

/**
 * Connects a signed peer to the seed. The optional callback sees every
 * envelope the seed relays to this peer, which lets a test capture the live
 * game ID and roster an honest browser published.
 */
export async function connectHostilePeer(
  onEnvelope?: (envelope: Envelope) => void,
): Promise<HostilePeer> {
  const identity = await createIdentity();
  const socket = new WebSocket(`ws://127.0.0.1:${SEED_PORT}/signal`);
  const pc = new RTCPeerConnection({ iceServers: [] });
  const channel = pc.createDataChannel('rdz');
  const welcomed = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('hostile peer bootstrap timed out')), 30_000);
    channel.onMessage.subscribe(async (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      let message: unknown;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (looksLikeEnvelope(message)) {
        onEnvelope?.(message);
        return;
      }
      if (!message || typeof message !== 'object') return;
      const record = message as {
        type?: string;
        nonce?: string;
        sdp?: unknown;
        candidate?: unknown;
      };
      if (record.type === 'mesh-challenge' && record.nonce) {
        const signature = await signText(identity.privateKey, meshHelloBody(record.nonce));
        channel.send(
          JSON.stringify({
            type: 'mesh-hello',
            humanId: identity.humanId,
            publicKey: identity.publicKey,
            nonce: record.nonce,
            signature,
          }),
        );
      } else if (record.type === 'mesh-welcome') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  socket.on('message', async (raw) => {
    let message: { type?: string; sdp?: unknown; candidate?: unknown };
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.type === 'bootstrap-answer' && message.sdp) {
      await pc.setRemoteDescription(message.sdp).catch(() => undefined);
    } else if (message.type === 'bootstrap-ice' && message.candidate) {
      await pc.addIceCandidate(message.candidate).catch(() => undefined);
    }
  });
  pc.onIceCandidate.subscribe((candidate) => {
    if (!candidate || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'bootstrap-ice', candidate: candidate.toJSON() }));
  });
  await new Promise<void>((resolve, reject) => {
    socket.on('open', resolve);
    socket.on('error', reject);
  });
  await pc.setLocalDescription(await pc.createOffer());
  socket.send(JSON.stringify({ type: 'bootstrap-offer', sdp: pc.localDescription }));
  await welcomed;
  return {
    identity,
    send: (value) => channel.send(JSON.stringify(value)),
    close: () => {
      try {
        pc.close();
      } catch {
        // Ignore.
      }
      socket.close();
    },
  };
}
