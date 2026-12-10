import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { canonicalJson } from '../../src/internet/bytes';
import { createEnvelope, createIdentity, signText } from '../../src/internet/crypto';
import { randomRendezvousId } from '../../src/internet/ids';
import type { Envelope, StoredIdentity } from '../../src/internet/types';
import {
  commitmentFor,
  type GameStartPayload,
  type MmmmGamePayload,
} from '../../src/mmmm/protocol';
import { closeContexts } from './close-contexts';
import { connectHostilePeer, type HostilePeer } from './hostile-peer';
import { markWelcomeSeen } from './welcome';

const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA';

interface Victim {
  context: BrowserContext;
  page: Page;
  errors: string[];
}

async function openVictim(browser: Browser): Promise<Victim> {
  const context = await browser.newContext();
  await markWelcomeSeen(context);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors };
}

async function createRoom(page: Page, pointsTarget: number): Promise<string> {
  await page.goto('mmmm/?noauto');
  await expect(page.locator('.mmmm-graph-head')).toBeVisible();
  const form = page.locator('form[data-form="create-room"]');
  if (!(await form.isVisible().catch(() => false))) {
    await page.locator('[data-action="create-room"]').first().click();
  }
  await expect(form).toBeVisible();
  await form.locator('input[name="maxPlayers"]').fill('5');
  await form.locator('input[name="pointsTarget"]').fill(String(pointsTarget));
  await form.locator('button[type="submit"]').click();
  const head = page.locator('.mmmm-room-head[data-room-id]');
  await expect(head).toBeVisible();
  return (await head.getAttribute('data-room-id')) ?? '';
}

async function readSelfId(page: Page): Promise<string> {
  const id = await page
    .locator('.mmmm-player')
    .filter({ hasText: '· me' })
    .locator('.mmmm-player-id')
    .getAttribute('data-id');
  expect(id).toBeTruthy();
  return id!;
}

function payloadOf(envelope: Envelope): unknown {
  if (envelope.payload.type !== 'MMMM') return null;
  return envelope.payload.game;
}

function findGameStart(events: readonly Envelope[], roomId: string): GameStartPayload | null {
  for (const envelope of events) {
    const game = payloadOf(envelope) as { kind?: string; roomId?: string } | null;
    if (game?.kind === 'game-start' && game.roomId === roomId) {
      return game as unknown as GameStartPayload;
    }
  }
  return null;
}

async function sendGame(peer: HostilePeer, game: MmmmGamePayload): Promise<void> {
  peer.send(await createEnvelope(peer.identity, { type: 'MMMM', game }));
}

/** Sign a game envelope with a chosen timestamp so ordering is deterministic. */
async function signGameAt(
  identity: StoredIdentity,
  game: MmmmGamePayload,
  createdAt: number,
): Promise<Envelope> {
  const body = {
    v: 1 as const,
    type: 'MMMM' as const,
    author: identity.humanId,
    publicKey: identity.publicKey,
    createdAt,
    payload: { type: 'MMMM' as const, game },
  };
  const signature = await signText(identity.privateKey, canonicalJson(body));
  return { ...body, signature };
}

/**
 * Keep the hostile peer's roster claim live. The app only treats a relayed
 * claimant as connected after one heartbeat interval, so this repeats just
 * slower than the protocol's 2-second claim cadence.
 */
function startRosterHeartbeat(
  peer: HostilePeer,
  roomId: string,
  players: readonly string[],
): () => void {
  let stopped = false;
  const claim = async (): Promise<void> => {
    if (stopped) return;
    await sendGame(peer, {
      kind: 'roster',
      roomId,
      gameId: null,
      round: null,
      players: [...players],
      observedAt: Date.now(),
    });
  };
  void claim();
  const timer = setInterval(() => void claim(), 2_200);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * Wait for the honest browser to start a game naturally, then ask the hostile
 * peer to publish round 1 so the test does not wait for the fallback timer.
 */
async function waitForGame(
  page: Page,
  hostile: HostilePeer,
  roomId: string,
  events: Envelope[],
): Promise<GameStartPayload> {
  await expect(page.locator('.mmmm-room-sub')).toContainText('2/5 confirmed', {
    timeout: 20_000,
  });
  await expect
    .poll(() => findGameStart(events, roomId) !== null, { timeout: 20_000 })
    .toBe(true);
  const start = findGameStart(events, roomId);
  expect(start).not.toBeNull();
  await sendGame(hostile, {
    kind: 'round-start',
    roomId,
    gameId: start!.gameId,
    round: 1,
    players: start!.players,
  });
  await expect(page.locator('#mmmm-word')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText(
    `game ${start!.gameId.slice(0, 5)}`,
  );
  return start!;
}

async function seal(page: Page, word: string): Promise<void> {
  await page.locator('#mmmm-word').fill(word);
  await page.getByRole('button', { name: 'seal', exact: true }).click();
}

test('an outsider cannot forge a seal or open it with a reveal', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 100);
    const victimId = await readSelfId(victim.page);
    const events: Envelope[] = [];
    const hostile = await connectHostilePeer((envelope) => events.push(envelope));
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    const game = await waitForGame(victim.page, hostile, roomId, events);

    // The attacker is not in the round roster and has no room claim.
    const attacker = await connectHostilePeer();
    peers.push(attacker);
    const word = 'forged';
    const commitment = await commitmentFor(roomId, game.gameId, 1, word, NONCE);
    attacker.send(
      await signGameAt(
        attacker.identity,
        { kind: 'seal', roomId, gameId: game.gameId, round: 1, commitment },
        Date.now(),
      ),
    );

    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('0 of 2 beings sealed');
    await victim.page.waitForTimeout(500);
    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('0 of 2 beings sealed');

    const reveal = await signGameAt(
      attacker.identity,
      {
        kind: 'reveal',
        roomId,
        gameId: game.gameId,
        round: 1,
        word,
        nonce: NONCE,
      },
      Date.now(),
    );
    attacker.send(reveal);
    await victim.page.waitForTimeout(500);
    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('0 of 2 beings sealed');
    await expect(victim.page.locator('.mmmm-reveal-grid')).toHaveCount(0);
    await expect(victim.page.locator('#mmmm-word')).toBeVisible();
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('a replayed or equivocating seal cannot replace the first commitment', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 1);
    const victimId = await readSelfId(victim.page);
    const events: Envelope[] = [];
    const hostile = await connectHostilePeer((envelope) => events.push(envelope));
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    const game = await waitForGame(victim.page, hostile, roomId, events);

    const first = await signGameAt(
      hostile.identity,
      {
        kind: 'seal',
        roomId,
        gameId: game.gameId,
        round: 1,
        commitment: await commitmentFor(roomId, game.gameId, 1, 'meld', NONCE),
      },
      Date.now(),
    );
    const second = await signGameAt(
      hostile.identity,
      {
        kind: 'seal',
        roomId,
        gameId: game.gameId,
        round: 1,
        commitment: await commitmentFor(roomId, game.gameId, 1, 'other', NONCE),
      },
      Date.now() + 25,
    );

    hostile.send(first);
    hostile.send(second);
    hostile.send(first);
    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('1 of 2 beings sealed');

    await seal(victim.page, 'meld');
    await expect(victim.page.locator('.mmmm-reveal-grid')).toBeVisible({ timeout: 15_000 });

    // The second seal was rejected, so its reveal must not open anything.
    hostile.send(
      await signGameAt(
        hostile.identity,
        { kind: 'reveal', roomId, gameId: game.gameId, round: 1, word: 'other', nonce: NONCE },
        Date.now(),
      ),
    );
    hostile.send(
      await signGameAt(
        hostile.identity,
        { kind: 'reveal', roomId, gameId: game.gameId, round: 1, word: 'meld', nonce: NONCE },
        Date.now() + 10,
      ),
    );

    await expect(victim.page.locator('.mmmm-reveal strong bdi')).toHaveCount(2);
    const words = (await victim.page.locator('.mmmm-reveal strong bdi').allTextContents()).map(
      (word) => word.trim(),
    );
    expect(words.sort()).toEqual(['meld', 'meld']);

    await expect(victim.page.locator('.mmmm-final')).toBeVisible({ timeout: 15_000 });
    const scores = await victim.page.locator('.mmmm-final .mmmm-score-list strong').allTextContents();
    expect(scores.map((score) => score.trim())).toEqual(['4 / 1', '4 / 1']);
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('a late reveal cannot reopen a finished round', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 100);
    const victimId = await readSelfId(victim.page);
    const events: Envelope[] = [];
    const hostile = await connectHostilePeer((envelope) => events.push(envelope));
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    const game = await waitForGame(victim.page, hostile, roomId, events);

    await sendGame(hostile, {
      kind: 'seal',
      roomId,
      gameId: game.gameId,
      round: 1,
      commitment: await commitmentFor(roomId, game.gameId, 1, 'lateword', NONCE),
    });
    await seal(victim.page, 'meld');

    // The hostile peer withholds its reveal. The round closes and round 2 starts.
    await expect(victim.page.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 2', {
      timeout: 25_000,
    });
    const history = victim.page.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
    await expect(history).toContainText('lost in thought');

    // Both a late reveal and a late seal for round 1 must be dropped.
    hostile.send(
      await signGameAt(
        hostile.identity,
        { kind: 'reveal', roomId, gameId: game.gameId, round: 1, word: 'lateword', nonce: NONCE },
        Date.now(),
      ),
    );
    hostile.send(
      await signGameAt(
        hostile.identity,
        {
          kind: 'seal',
          roomId,
          gameId: game.gameId,
          round: 1,
          commitment: await commitmentFor(roomId, game.gameId, 1, 'lateword', NONCE),
        },
        Date.now(),
      ),
    );
    await victim.page.waitForTimeout(750);

    await expect(history).toContainText('lost in thought');
    await expect(history).not.toContainText('lateword');
    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('0 of 2 beings sealed');
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('an outsider cannot start a game in an open room', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  try {
    const roomId = await createRoom(victim.page, 25);
    const victimId = await readSelfId(victim.page);
    const attacker = await connectHostilePeer();
    peers.push(attacker);

    attacker.send(
      await signGameAt(
        attacker.identity,
        {
          kind: 'game-start',
          roomId,
          gameId: randomRendezvousId(),
          players: [victimId, attacker.identity.humanId],
          startedAt: Date.now(),
        },
        Date.now(),
      ),
    );
    await victim.page.waitForTimeout(750);

    await expect(victim.page.locator('.mmmm-round-head')).toHaveCount(0);
    await expect(victim.page.locator('#mmmm-word')).toHaveCount(0);
    await expect(victim.page.locator('.mmmm-waiting')).toContainText(
      'Waiting for at least one more being.',
    );
    expect(victim.errors).toEqual([]);
  } finally {
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('an outsider cannot advance a round, inject a player, or end a game', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 100);
    const victimId = await readSelfId(victim.page);
    const events: Envelope[] = [];
    const hostile = await connectHostilePeer((envelope) => events.push(envelope));
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    const game = await waitForGame(victim.page, hostile, roomId, events);

    const attacker = await connectHostilePeer();
    peers.push(attacker);
    attacker.send(
      await signGameAt(
        attacker.identity,
        {
          kind: 'round-start',
          roomId,
          gameId: game.gameId,
          round: 2,
          players: [victimId, hostile.identity.humanId, attacker.identity.humanId],
        },
        Date.now(),
      ),
    );
    attacker.send(
      await signGameAt(
        attacker.identity,
        {
          kind: 'game-end',
          roomId,
          gameId: game.gameId,
          reason: 'target',
          scores: [
            { beingId: attacker.identity.humanId, total: 100 },
            { beingId: victimId, total: 0 },
          ],
          winner: attacker.identity.humanId,
        },
        Date.now() + 10,
      ),
    );
    await victim.page.waitForTimeout(750);

    await expect(victim.page.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 1');
    await expect(victim.page.locator('.mmmm-player')).toHaveCount(2);
    const playerIds = await victim.page
      .locator('.mmmm-player-id')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-id')));
    expect(playerIds).not.toContain(attacker.identity.humanId);
    await expect(victim.page.locator('.mmmm-final')).toHaveCount(0);
    await expect(victim.page.locator('#mmmm-word')).toBeVisible();
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('churning roster claims cannot inject an outsider or a fake being', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 25);
    const victimId = await readSelfId(victim.page);
    const hostile = await connectHostilePeer();
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    await expect(victim.page.locator('.mmmm-room-sub')).toContainText('2/5 confirmed', {
      timeout: 20_000,
    });

    // The attacker claims sets that omit itself. No set can become mutual, so
    // the stable pair must survive even when the fake IDs change every tick.
    const attacker = await connectHostilePeer();
    peers.push(attacker);
    for (let index = 0; index < 4; index += 1) {
      const fake = randomRendezvousId();
      await sendGame(attacker, {
        kind: 'roster',
        roomId,
        gameId: null,
        round: null,
        players: [victimId, fake],
        observedAt: Date.now() - 4_000 + index,
      });
      await victim.page.waitForTimeout(600);
      await sendGame(attacker, {
        kind: 'roster',
        roomId,
        gameId: null,
        round: null,
        players: [victimId, hostile.identity.humanId, fake],
        observedAt: Date.now() - 4_000 + index,
      });
      await victim.page.waitForTimeout(600);
    }

    await expect(victim.page.locator('.mmmm-room-sub')).toContainText('2/5 confirmed');
    await expect(victim.page.locator('.mmmm-player')).toHaveCount(2);
    const playerIds = await victim.page
      .locator('.mmmm-player-id')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-id')));
    expect(playerIds).not.toContain(attacker.identity.humanId);
    expect(playerIds.sort()).toEqual([victimId, hostile.identity.humanId].sort());
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});

test('a reveal that arrives before its seal is dropped, not buffered', async ({ browser }) => {
  const victim = await openVictim(browser);
  const peers: HostilePeer[] = [];
  let stopRoster: (() => void) | undefined;
  try {
    const roomId = await createRoom(victim.page, 100);
    const victimId = await readSelfId(victim.page);
    const events: Envelope[] = [];
    const hostile = await connectHostilePeer((envelope) => events.push(envelope));
    peers.push(hostile);
    stopRoster = startRosterHeartbeat(hostile, roomId, [victimId, hostile.identity.humanId]);
    const game = await waitForGame(victim.page, hostile, roomId, events);

    const commitment = await commitmentFor(roomId, game.gameId, 1, 'early', NONCE);
    hostile.send(
      await signGameAt(
        hostile.identity,
        { kind: 'reveal', roomId, gameId: game.gameId, round: 1, word: 'early', nonce: NONCE },
        Date.now(),
      ),
    );
    await victim.page.waitForTimeout(500);
    hostile.send(
      await signGameAt(
        hostile.identity,
        { kind: 'seal', roomId, gameId: game.gameId, round: 1, commitment },
        Date.now(),
      ),
    );
    await expect(victim.page.locator('.mmmm-sealed-count')).toHaveText('1 of 2 beings sealed');

    await seal(victim.page, 'meld');
    await expect(victim.page.locator('.mmmm-reveal-grid')).toBeVisible({ timeout: 15_000 });

    // The early reveal was discarded, not held for the seal that followed it.
    await expect(victim.page.locator('.mmmm-reveal strong bdi')).toHaveCount(1);
    const words = (await victim.page.locator('.mmmm-reveal strong bdi').allTextContents()).map(
      (word) => word.trim(),
    );
    expect(words).toEqual(['meld']);
    await expect(victim.page.locator('.mmmm-reveal-grid')).toContainText('lost in thought');

    await expect(victim.page.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 2', {
      timeout: 20_000,
    });
    const history = victim.page.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
    await expect(history).toContainText('lost in thought');
    await expect(history).not.toContainText('early');
    expect(victim.errors).toEqual([]);
  } finally {
    stopRoster?.();
    for (const peer of peers) peer.close();
    await closeContexts([victim.context]);
  }
});
