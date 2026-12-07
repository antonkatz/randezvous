import { describe, expect, it } from 'vitest';
import { bytesToBase64Url } from '../../src/internet/bytes';
import { createIdentity } from '../../src/internet/crypto';
import { randomRendezvousId } from '../../src/internet/ids';
import type { MaskRecord } from '../../src/internet/types';
import { commitmentFor, createGameEnvelope } from '../../src/mmmm/protocol';
import { verifyRecordBody, type RecordBody } from '../../src/mmmm/record';

async function mask(): Promise<MaskRecord> {
  const identity = await createIdentity();
  return {
    ...identity,
    id: identity.humanId,
    createdAt: 1,
    verifiedOnlySignalling: false,
  };
}

async function validRecord(): Promise<RecordBody> {
  const a = await mask();
  const b = await mask();
  const roomId = randomRendezvousId();
  const gameId = randomRendezvousId();
  const playerIds = [a.humanId, b.humanId];
  const nonceA = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const nonceB = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const word = 'meld';
  const commitmentA = await commitmentFor(roomId, gameId, 1, word, nonceA);
  const commitmentB = await commitmentFor(roomId, gameId, 1, word, nonceB);
  const startedAt = Date.now() - 10_000;

  const gameStart = await createGameEnvelope(a, {
    kind: 'game-start',
    roomId,
    gameId,
    players: playerIds,
    startedAt,
  });
  const roundStart = await createGameEnvelope(a, {
    kind: 'round-start',
    roomId,
    gameId,
    round: 1,
    players: playerIds,
  });
  const sealA = await createGameEnvelope(a, {
    kind: 'seal',
    roomId,
    gameId,
    round: 1,
    commitment: commitmentA,
  });
  const sealB = await createGameEnvelope(b, {
    kind: 'seal',
    roomId,
    gameId,
    round: 1,
    commitment: commitmentB,
  });
  const revealA = await createGameEnvelope(a, {
    kind: 'reveal',
    roomId,
    gameId,
    round: 1,
    word,
    nonce: nonceA,
  });
  const revealB = await createGameEnvelope(b, {
    kind: 'reveal',
    roomId,
    gameId,
    round: 1,
    word,
    nonce: nonceB,
  });
  const gameEnd = await createGameEnvelope(a, {
    kind: 'game-end',
    roomId,
    gameId,
    reason: 'target',
    scores: [
      { beingId: a.humanId, total: 4 },
      { beingId: b.humanId, total: 4 },
    ],
    winner: null,
  });

  return {
    version: 1,
    roomId,
    gameId,
    config: { roomId, maxPlayers: 4, pointsTarget: 1, audio: false },
    startedAt,
    endedAt: Date.now(),
    players: playerIds,
    rounds: [
      {
        round: 1,
        startedAt: roundStart.createdAt,
        players: playerIds,
        seals: [
          { author: a.humanId, commitment: commitmentA, createdAt: sealA.createdAt },
          { author: b.humanId, commitment: commitmentB, createdAt: sealB.createdAt },
        ],
        reveals: [
          { author: a.humanId, word, nonce: nonceA, createdAt: revealA.createdAt },
          { author: b.humanId, word, nonce: nonceB, createdAt: revealB.createdAt },
        ],
        scores: playerIds.map((beingId) => ({
          beingId,
          word,
          matches: 1,
          characters: 4,
          points: 4,
        })),
      },
    ],
    scores: [
      { beingId: a.humanId, total: 4 },
      { beingId: b.humanId, total: 4 },
    ],
    winner: null,
    reason: 'target',
    envelopes: [gameStart, roundStart, sealA, sealB, revealA, revealB, gameEnd],
  };
}

describe('record body verification', () => {
  it('accepts a record whose seals and reveals match its envelopes', async () => {
    const body = await validRecord();
    await expect(verifyRecordBody(body)).resolves.toEqual({ ok: true });
  });

  it('rejects a body word that is not normalized', async () => {
    const body = await validRecord();
    const round = body.rounds[0]!;
    const reveal = round.reveals[0]!;
    const invalidWord = reveal.word.toUpperCase();
    reveal.word = invalidWord;
    const seal = round.seals.find((entry) => entry.author === reveal.author)!;
    seal.commitment = await commitmentFor(
      body.roomId,
      body.gameId,
      round.round,
      invalidWord,
      reveal.nonce,
    );
    for (const score of round.scores) score.word = invalidWord;

    await expect(verifyRecordBody(body)).resolves.toEqual({
      ok: false,
      reason: 'A reveal word is not normalized.',
    });
  });

  it('rejects rewritten seals and reveals that no longer match the signed envelopes', async () => {
    const body = await validRecord();
    const round = body.rounds[0]!;
    const reveal = round.reveals[0]!;
    const seal = round.seals.find((entry) => entry.author === reveal.author)!;
    const rewritten = 'mind';
    reveal.word = rewritten;
    seal.commitment = await commitmentFor(
      body.roomId,
      body.gameId,
      round.round,
      rewritten,
      reveal.nonce,
    );
    for (const score of round.scores) score.word = rewritten;

    await expect(verifyRecordBody(body)).resolves.toEqual({
      ok: false,
      reason: 'A seal does not match its signed envelope.',
    });
  });

  it('rejects duplicate round numbers', async () => {
    const body = await validRecord();
    body.rounds.push(structuredClone(body.rounds[0]!));
    await expect(verifyRecordBody(body)).resolves.toEqual({
      ok: false,
      reason: 'A record has more than one round with the same number.',
    });
  });

  it('rejects a signed round omitted from the record body', async () => {
    const body = await validRecord();
    body.rounds = [];
    await expect(verifyRecordBody(body)).resolves.toEqual({
      ok: false,
      reason: 'A signed round is missing from the record.',
    });
  });
});
