import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { closeContexts } from '../close-contexts';
import { markWelcomeSeen } from '../welcome';

async function newMmmmContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  await markWelcomeSeen(context);
  return context;
}

async function createRoom(
  page: Page,
  audio = false,
  maxPlayers = 5,
  pointsTarget = 1,
): Promise<string> {
  const roomHead = page.locator('.mmmm-room-head[data-room-id]');
  if (await roomHead.isVisible().catch(() => false)) {
    await page.locator('[data-action="leave-room"]').click();
    await expect(page.locator('[data-region="landing"]')).toBeVisible();
  }
  await expect(page.locator('.mmmm-graph-head')).toBeVisible();
  const form = page.locator('form[data-form="create-room"]');
  if (!(await form.isVisible().catch(() => false))) {
    await page.locator('[data-action="create-room"]').first().click();
  }
  await expect(form).toBeVisible();
  await form.locator('input[name="maxPlayers"]').fill(String(maxPlayers));
  await form.locator('input[name="pointsTarget"]').fill(String(pointsTarget));
  await form.locator('input[name="audio"]').setChecked(audio);
  await form.locator('button[type="submit"]').click();
  await expect(roomHead).toBeVisible();
  return (await roomHead.getAttribute('data-room-id')) ?? '';
}

async function joinRoom(page: Page, roomId: string): Promise<void> {
  const roomHead = page.locator('.mmmm-room-head[data-room-id]');
  const row = page.locator(`.mmmm-room-row[data-id="${roomId}"]`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let state: 'waiting' | 'row' | 'joined' | 'other' = 'waiting';
    await expect
      .poll(
        async () => {
          if (await roomHead.isVisible().catch(() => false)) {
            return (await roomHead.getAttribute('data-room-id')) === roomId ? 'joined' : 'other';
          }
          return (await row.isVisible().catch(() => false)) ? 'row' : 'waiting';
        },
        { timeout: 20_000 },
      )
      .not.toBe('waiting');
    if (await roomHead.isVisible().catch(() => false)) {
      state = (await roomHead.getAttribute('data-room-id')) === roomId ? 'joined' : 'other';
    } else if (await row.isVisible().catch(() => false)) {
      state = 'row';
    }
    if (state === 'joined') return;
    if (state === 'other') {
      await page.locator('[data-action="leave-room"]').click();
      await expect(page.locator('[data-region="landing"]')).toBeVisible();
      continue;
    }
    if (state === 'row') {
      try {
        await row.click({ timeout: 3_000 });
      } catch {
        continue;
      }
      await expect(page.locator('.mmmm-dialog')).toContainText('join room');
      await page.getByRole('button', { name: 'join room' }).click();
      await expect(roomHead).toHaveAttribute('data-room-id', roomId);
      return;
    }
  }
  throw new Error(`The room ${roomId} was not reachable.`);
}

async function waitForWordField(page: Page): Promise<void> {
  await expect(page.locator('#mmmm-word')).toBeVisible({ timeout: 30_000 });
}

async function seal(page: Page, word: string): Promise<void> {
  await page.locator('#mmmm-word').fill(word);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

function disableDirectPeers(): void {
  const Native = window.RTCPeerConnection;
  let created = 0;
  window.RTCPeerConnection = class extends Native {
    constructor(...args: ConstructorParameters<typeof Native>) {
      super(...args);
      created += 1;
      // The first connection is the seed bootstrap. Every later connection
      // is a direct room peer, so make its negotiation fail.
      if (created > 1) {
        this.createOffer = async () => {
          throw new Error('direct peer link disabled for test');
        };
        this.createAnswer = async () => {
          throw new Error('direct peer link disabled for test');
        };
      }
    }
  };
}

async function openGroup(browser: Browser, count: number): Promise<{
  contexts: Awaited<ReturnType<Browser['newContext']>>[];
  pages: Page[];
  errors: string[];
}> {
  const contexts = await Promise.all(
    Array.from({ length: count }, () => newMmmmContext(browser)),
  );
  const errors: string[] = [];
  const pages = await Promise.all(
    contexts.map(async (context) => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      return page;
    }),
  );
  return { contexts, pages, errors };
}

test('an audio room stays silent until each player enables audio', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  await aPage.goto('mmmm/?noauto');
  const roomId = await createRoom(aPage, true);
  const audioA = aPage.locator('.mmmm-audio');
  await expect(audioA).toContainText('audio off');
  await expect(aPage.locator('audio[data-audio-peer]')).toHaveCount(0);

  await bPage.goto('mmmm/?noauto');
  await joinRoom(bPage, roomId);
  await expect(bPage.locator('.mmmm-dialog')).toHaveCount(0);
  await expect(bPage.locator('.mmmm-audio')).toContainText('audio off');

  await aPage.getByRole('button', { name: 'enable audio' }).click();
  await expect(audioA).toContainText('audio on');
  await bPage.getByRole('button', { name: 'enable audio' }).click();
  await expect(bPage.locator('.mmmm-audio')).toContainText('audio on');

  await expect(aPage.locator('audio[data-audio-peer]')).toHaveCount(1, { timeout: 30_000 });
  await expect(bPage.locator('audio[data-audio-peer]')).toHaveCount(1, { timeout: 30_000 });

  await aPage.getByRole('button', { name: 'mute', exact: true }).click();
  await expect(audioA).toContainText('audio on · muted');
  await expect(aPage.getByRole('button', { name: 'unmute', exact: true })).toBeVisible();
  await aPage.getByRole('button', { name: 'turn off' }).click();
  await expect(audioA).toContainText('audio off');
  await expect(aPage.locator('audio[data-audio-peer]')).toHaveCount(0);

  await aPage.getByRole('button', { name: 'leave room' }).click();
  await expect(aPage.locator('[data-region="landing"]')).toBeVisible();
  expect(errors).toEqual([]);
  await closeContexts([a, b]);
});

test('two beings play a game to the target and witness the record', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  await aPage.goto('mmmm/?noauto');
  const roomId = await createRoom(aPage);
  expect(roomId).not.toBe('');

  await bPage.goto('mmmm/?noauto');
  await joinRoom(bPage, roomId);

  await waitForWordField(aPage);
  await waitForWordField(bPage);
  await seal(aPage, 'a');
  await seal(bPage, 'a');

  await expect(aPage.locator('.mmmm-final')).toBeVisible({ timeout: 30_000 });
  await expect(bPage.locator('.mmmm-final')).toBeVisible({ timeout: 30_000 });
  await expect(aPage.locator('.mmmm-final')).toContainText(/wins|draw/);
  await expect(bPage.locator('.mmmm-final')).toContainText(/wins|draw/);

  const record = aPage.locator('.mmmm-record-row').first();
  await expect(record).toBeVisible();
  await expect(record).toContainText(/witness/, { timeout: 15_000 });
  await expect(record).toContainText(/[1-9][0-9]* witness(?:es)?/);

  await bPage.getByRole('button', { name: 'leave room' }).click();
  await b.close();
  // The lost game seat keeps its thirty-second exit grace before the room dies.
  await expect(aPage.locator('[data-region="room"]')).toContainText(/dead room|read-only/i, {
    timeout: 45_000,
  });
  expect(errors).toEqual([]);
  await closeContexts([a]);
});

test('a recorded pair opens a connection card from a being card', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  try {
    await aPage.goto('mmmm/?noauto');
    const roomId = await createRoom(aPage);
    await bPage.goto('mmmm/?noauto');
    await joinRoom(bPage, roomId);
    await waitForWordField(aPage);
    await waitForWordField(bPage);
    await Promise.all([seal(aPage, 'meld'), seal(bPage, 'meld')]);

    await expect(aPage.locator('.mmmm-final')).toBeVisible({ timeout: 30_000 });
    await expect(aPage.locator('.mmmm-record-row').first()).toBeVisible();

    const opponent = aPage.locator('.mmmm-player-link').filter({ hasNotText: '(you)' }).first();
    await opponent.click();
    const beingCard = aPage.locator('.mmmm-being-dialog');
    await expect(beingCard).toContainText('connections');
    const connection = beingCard.locator('.mmmm-connection-row').first();
    await expect(connection).toContainText('8 pts');
    await expect(connection).toContainText('1 round');
    await connection.click();

    const connectionCard = aPage.locator('.mmmm-connection-dialog');
    await expect(connectionCard).toContainText('games together');
    await expect(connectionCard).toContainText('matched rounds');
    await expect(connectionCard).toContainText('shared points');
    await expect(connectionCard).toContainText('shared words');
    await expect(connectionCard.locator('.mmmm-shared-word').first()).toContainText('meld');
    await expect(connectionCard).toContainText('games together');
    await expect(connectionCard.locator('.mmmm-record-row').first()).toContainText(/won|draw/);
    await aPage.keyboard.press('Escape');
    await expect(connectionCard).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await closeContexts([a, b]);
  }
});

test('five beings fill a room, finish a game, and split into two rooms', async ({ browser }) => {
  const { contexts, pages, errors } = await openGroup(browser, 5);

  try {
    await pages[0]!.goto('mmmm/?noauto');
    const parentRoomId = await createRoom(pages[0]!, false, 5, 1);
    await Promise.all(pages.slice(1).map((page) => page.goto('mmmm/?noauto')));
    await Promise.all(pages.slice(1).map((page) => joinRoom(page, parentRoomId)));

    for (const page of pages) {
      await expect(page.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
        'data-room-id',
        parentRoomId,
      );
      await expect(page.locator('.mmmm-room-sub')).toContainText('5/5 players', {
        timeout: 40_000,
      });
    }

    await Promise.all(pages.map(waitForWordField));
    for (const page of pages) {
      await expect(page.locator('.mmmm-player')).toHaveCount(5);
      await expect(page.locator('.mmmm-sealed-count')).toContainText('0 of 5 answers in');
    }

    // Five four-letter beings count four matches each: (5 - 1) * 4 = 16 points.
    await Promise.all(pages.map((page) => seal(page, 'meld')));

    for (const page of pages) {
      const final = page.locator('.mmmm-final');
      await expect(final).toBeVisible({ timeout: 30_000 });
      await expect(final.locator('.mmmm-score-list > div')).toHaveCount(5);
      const scores = await final.locator('.mmmm-score-list strong').allTextContents();
      expect(scores.map((score) => score.trim())).toEqual(['16 / 1', '16 / 1', '16 / 1', '16 / 1', '16 / 1']);
    }

    const childRoomIds = await Promise.all(
      pages.map(async (page) => {
        await expect(page.locator('.mmmm-room-sub')).toContainText('2 to win', {
          timeout: 30_000,
        });
        return page.locator('.mmmm-room-head[data-room-id]').getAttribute('data-room-id');
      }),
    );
    expect(new Set(childRoomIds).size).toBe(2);
    expect(childRoomIds.every((roomId) => roomId && roomId !== parentRoomId)).toBe(true);

    await expect
      .poll(
        async () => {
          const confirmed = await Promise.all(
            pages.map(async (page) => {
              const text = (await page.locator('.mmmm-room-sub').textContent()) ?? '';
              return Number(text.match(/(\d+)\/7 players/u)?.[1] ?? 0);
            }),
          );
          return confirmed.sort().join(',');
        },
        { timeout: 30_000 },
      )
      .toBe('2,2,3,3,3');
    expect(errors).toEqual([]);
  } finally {
    await closeContexts(contexts);
  }
});

test('a finished game auto-rematches with zero scores', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  await aPage.goto('mmmm/?noauto');
  const roomId = await createRoom(aPage);
  await bPage.goto('mmmm/?noauto');
  await joinRoom(bPage, roomId);
  await waitForWordField(aPage);
  await waitForWordField(bPage);
  await expect(aPage.locator('.mmmm-round-history')).toContainText('round 1');
  await expect(aPage.locator('.mmmm-history-round.is-current')).toContainText('thinking');
  await expect(aPage.locator('.mmmm-phase.is-current')).toHaveText('thinking phase');
  await expect(aPage.locator('.mmmm-phase.is-prev')).toHaveText('waiting phase');
  await expect(aPage.locator('.mmmm-phase.is-next')).toHaveText('next: reveal phase');
  const historyAbovePlayers = await aPage.evaluate(() => {
    const history = document
      .querySelector('.mmmm-game-meta > .mmmm-round-history')
      ?.getBoundingClientRect();
    const players = document
      .querySelector('.mmmm-game-meta > .mmmm-players')
      ?.getBoundingClientRect();
    return Boolean(history && players && history.top < players.top);
  });
  expect(historyAbovePlayers).toBe(true);
  await seal(aPage, 'a');
  await seal(bPage, 'a');
  await expect(aPage.locator('.mmmm-final')).toBeVisible({ timeout: 30_000 });
  await expect(aPage.locator('.mmmm-round-history')).toContainText('round 1');
  await expect(aPage.locator('.mmmm-history-calc')).toContainText(
    '1 match × 1 character = 1 each',
  );
  await waitForWordField(aPage);
  await waitForWordField(bPage);
  for (const page of [aPage, bPage]) {
    const direct = page.locator('.mmmm-player .mmmm-route.is-direct');
    await expect(direct).toHaveCount(1, { timeout: 20_000 });
    await expect(direct).toHaveText(/^direct(?: · (?:v4|v6|hidden))?$/);
    await expect(direct).toHaveAttribute('title', /^connected directly/);
  }
  const scores = await aPage.locator('.mmmm-player strong').allTextContents();
  expect(scores.every((score) => score.trim() === '0 / 1')).toBe(true);
  await expect(aPage.locator('.mmmm-players .mmmm-target')).toContainText('1');
  await expect(aPage.locator('.mmmm-players .mmmm-side-sub')).toContainText(
    'one being is one browser identity',
  );
  await closeContexts([a, b]);
});

test('relay-only peers confirm through the seed when direct links fail', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();

  await aPage.addInitScript(disableDirectPeers);
  await bPage.addInitScript(disableDirectPeers);
  await aPage.goto('mmmm/?noauto');
  const roomId = await createRoom(aPage);
  await bPage.goto('mmmm/?noauto');
  await joinRoom(bPage, roomId);

  // Direct WebRTC never opens, but the seed relays both roster claims.
  await expect(aPage.locator('.mmmm-room-sub')).toContainText('2/5 players', {
    timeout: 20_000,
  });
  await expect(bPage.locator('.mmmm-room-sub')).toContainText('2/5 players', {
    timeout: 20_000,
  });
  await waitForWordField(aPage);
  await waitForWordField(bPage);

  for (const page of [aPage, bPage]) {
    const relay = page.locator('.mmmm-player .mmmm-route.is-relay');
    await expect(relay).toHaveCount(1);
    await expect(relay).toHaveText(/relay · via seed/, { timeout: 20_000 });
    await expect(relay).toHaveAttribute('title', /relayed .+ → seed → you/);
  }

  await closeContexts([a, b]);
});

test('a relay-only joiner replays an in-progress game', async ({ browser }) => {
  const contexts = await Promise.all(
    Array.from({ length: 3 }, () => newMmmmContext(browser)),
  );
  const [aPage, bPage, cPage] = await Promise.all(contexts.map((context) => context.newPage()));
  const errors: string[] = [];
  for (const page of [aPage!, bPage!, cPage!]) {
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(disableDirectPeers);
  }

  try {
    await aPage!.goto('mmmm/?noauto');
    const roomId = await createRoom(aPage!, false, 5, 25);
    await bPage!.goto('mmmm/?noauto');
    await joinRoom(bPage!, roomId);
    await waitForWordField(aPage!);
    await waitForWordField(bPage!);

    // C loads while the room is already playing. The seed replay happens
    // before C joins, so only the client-side room buffer can supply the
    // game-start and round-start that were already broadcast.
    await cPage!.goto('mmmm/?noauto');
    const cRow = cPage!.locator(`.mmmm-room-row[data-id="${roomId}"]`);
    await expect(cRow).toContainText('2/5', { timeout: 20_000 });
    await joinRoom(cPage!, roomId);

    await expect(cPage!.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 1', {
      timeout: 10_000,
    });
    await expect(cPage!.locator('.mmmm-muted')).toContainText('You are watching this round.');

    for (const page of [aPage!, bPage!, cPage!]) {
      await expect(page.locator('.mmmm-room-sub')).toContainText('3/5 players', {
        timeout: 20_000,
      });
    }

    // Finishing the open round must put the late joiner into the next one.
    await Promise.all([seal(aPage!, 'a'), seal(bPage!, 'a')]);
    await waitForWordField(cPage!);
    expect(errors).toEqual([]);
  } finally {
    await closeContexts(contexts);
  }
});

test('revealed words are direction-isolated and wrap inside the reveal grid', async ({
  browser,
}) => {
  const { contexts, pages, errors } = await openGroup(browser, 2);
  try {
    await pages[0]!.goto('mmmm/?noauto');
    const roomId = await createRoom(pages[0]!, false, 5, 25);
    await pages[1]!.goto('mmmm/?noauto');
    await joinRoom(pages[1]!, roomId);
    await Promise.all(pages.map(waitForWordField));

    await Promise.all(pages.map((page) => seal(page, 'שלום')));

    // Check both reveal boards while they are up. The history assertions below
    // wait for the round to settle, which would outlive the reveal window if
    // they ran between the two pages' style checks.
    await Promise.all(
      pages.map(async (page) => {
        const word = page.locator('.mmmm-reveal strong bdi').first();
        await expect(word).toHaveText('שלום', { timeout: 30_000 });
        // The live reveal re-renders while the round settles. Poll the computed
        // style so a snapshot taken mid-render cannot read an empty value.
        await expect
          .poll(() => word.evaluate((element) => getComputedStyle(element).unicodeBidi))
          .toBe('isolate');
        await expect
          .poll(() =>
            word.evaluate((element) => getComputedStyle(element.parentElement!).overflowWrap),
          )
          .toBe('anywhere');
      }),
    );

    for (const page of pages) {
      await expect(page.locator('.mmmm-round-history')).toContainText('round 1', {
        timeout: 20_000,
      });
      await expect(page.locator('.mmmm-history-word').first()).toContainText('שלום');
    }

    expect(errors).toEqual([]);
  } finally {
    await closeContexts(contexts);
  }
});

test('two lone rooms merge into the lower-ID room without swapping', async ({ browser }) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  try {
    await aPage.goto('mmmm/?noauto');
    const roomA = await createRoom(aPage);
    await bPage.goto('mmmm/?noauto');
    const roomB = await createRoom(bPage);
    expect(roomA).not.toBe('');
    expect(roomB).not.toBe('');
    expect(roomA).not.toBe(roomB);

    const [lowerPage, higherPage] = roomA < roomB ? [aPage, bPage] : [bPage, aPage];
    const lowerRoomId = roomA < roomB ? roomA : roomB;

    await expect(higherPage.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      lowerRoomId,
      { timeout: 40_000 },
    );
    await expect(lowerPage.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      lowerRoomId,
    );
    for (const page of [lowerPage, higherPage]) {
      await expect(page.locator('.mmmm-room-sub')).toContainText('2/5 players', {
        timeout: 30_000,
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await closeContexts([a, b]);
  }
});

test('muting a room-mate keeps you in the room, and your card can unmute them', async ({
  browser,
}) => {
  const a = await newMmmmContext(browser);
  const b = await newMmmmContext(browser);
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) page.on('pageerror', (error) => errors.push(error.message));

  try {
    await aPage.goto('mmmm/');
    await expect(aPage.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
      timeout: 30_000,
    });
    await bPage.goto('mmmm/');
    await expect(bPage.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(aPage.locator('.mmmm-player')).toHaveCount(2, { timeout: 30_000 });

    const other = aPage.locator('.mmmm-player').filter({ hasNotText: '(you)' }).first();
    await other.locator('.mmmm-player-id').click();
    await aPage.locator('.mmmm-dialog .mmmm-player-ban').click();
    await aPage
      .locator('.mmmm-dialog')
      .getByRole('button', { name: 'Mute player', exact: true })
      .click();

    await expect(aPage.locator('[data-region="room"]')).toBeVisible();
    await expect(bPage.locator('.mmmm-room-head[data-room-id]')).toBeVisible();

    // The muted list lives in your own card, not in the top bar.
    const self = aPage.locator('.mmmm-player').filter({ hasText: '(you)' }).first();
    await self.locator('.mmmm-player-id').click();
    const card = aPage.locator('.mmmm-dialog');
    await card.locator('.mmmm-card-muted summary').click();
    await card.getByRole('button', { name: 'Unmute', exact: true }).click();
    await expect(aPage.locator('[data-region="notices"]')).toContainText('Unmuted');
    await expect(card.locator('.mmmm-card-muted')).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await closeContexts([a, b]);
  }
});
