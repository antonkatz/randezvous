import { test, expect, type Browser, type Page } from '@playwright/test';

async function dismissAutoDialog(page: Page): Promise<void> {
  const dialog = page.locator('form[data-form="create-room"]');
  if (await dialog.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'not now' }).click();
    await expect(dialog).toBeHidden();
  }
}

async function waitForRoomRow(page: Page, roomId: string): Promise<void> {
  const row = page.locator(`.mmmm-room-row[data-id="${roomId}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
}

async function createRoom(
  page: Page,
  audio = false,
  maxPlayers = 2,
  pointsTarget = 1,
): Promise<string> {
  await expect(page.locator('.mmmm-graph-head')).toBeVisible();
  const form = page.locator('form[data-form="create-room"]');
  if (!(await form.isVisible().catch(() => false))) {
    await page.locator('[data-action="create-room"]').first().click();
  }
  await expect(form).toBeVisible();
  await form.locator('input[name="maxPlayers"]').fill(String(maxPlayers));
  await form.locator('input[name="pointsTarget"]').fill(String(pointsTarget));
  if (audio) await form.locator('input[name="audio"]').check();
  await form.locator('button[type="submit"]').click();
  const room = page.locator('.mmmm-room-head[data-room-id]');
  await expect(room).toBeVisible();
  return (await room.getAttribute('data-room-id')) ?? '';
}

async function joinRoom(page: Page, roomId: string): Promise<void> {
  await waitForRoomRow(page, roomId);
  await dismissAutoDialog(page);
  await page.locator(`.mmmm-room-row[data-id="${roomId}"]`).click();
  await expect(page.locator('.mmmm-dialog')).toContainText('join room');
  await page.getByRole('button', { name: 'join room' }).click();
}

async function waitForWordField(page: Page): Promise<void> {
  await expect(page.locator('#mmmm-word')).toBeVisible({ timeout: 30_000 });
}

async function seal(page: Page, word: string): Promise<void> {
  await page.locator('#mmmm-word').fill(word);
  await page.getByRole('button', { name: 'seal', exact: true }).click();
}

async function openGroup(browser: Browser, count: number): Promise<{
  contexts: Awaited<ReturnType<Browser['newContext']>>[];
  pages: Page[];
  errors: string[];
}> {
  const contexts = await Promise.all(
    Array.from({ length: count }, () => browser.newContext()),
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
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  await aPage.goto('mmmm/');
  const roomId = await createRoom(aPage, true);
  const audioA = aPage.locator('.mmmm-audio');
  await expect(audioA).toContainText('audio off');
  await expect(aPage.locator('audio[data-audio-peer]')).toHaveCount(0);

  await bPage.goto('mmmm/');
  await dismissAutoDialog(bPage);
  await waitForRoomRow(bPage, roomId);
  await bPage.locator(`.mmmm-room-row[data-id="${roomId}"]`).click();
  await expect(bPage.locator('.mmmm-dialog')).toContainText('live audio');
  await bPage.getByRole('button', { name: 'join room' }).click();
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

  await aPage.getByRole('button', { name: '← leave room' }).click();
  await expect(aPage.locator('[data-region="landing"]')).toBeVisible();
  expect(errors).toEqual([]);
  await a.close();
  await b.close();
});

test('two beings play a game to the target and witness the record', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  await aPage.goto('mmmm/');
  const roomId = await createRoom(aPage);
  expect(roomId).not.toBe('');

  await bPage.goto('mmmm/');
  await dismissAutoDialog(bPage);
  await waitForRoomRow(bPage, roomId);
  await bPage.locator(`.mmmm-room-row[data-id="${roomId}"]`).click();
  await expect(bPage.locator('.mmmm-dialog')).toContainText('join room');
  await bPage.getByRole('button', { name: 'join room' }).click();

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

  await bPage.getByRole('button', { name: '← leave room' }).click();
  await b.close();
  await expect(aPage.locator('[data-region="room"]')).toContainText(/dead room|read-only/i, {
    timeout: 20_000,
  });
  expect(errors).toEqual([]);
  await a.close();
});

test('four beings fill a room and mind-meld as a group', async ({ browser }) => {
  const { contexts, pages, errors } = await openGroup(browser, 4);

  try {
    await Promise.all(pages.map((page) => page.goto('mmmm/')));
    await Promise.all(pages.slice(1).map(dismissAutoDialog));

    const roomId = await createRoom(pages[0], false, 4, 1);
    await Promise.all(pages.slice(1).map((page) => joinRoom(page, roomId)));

    for (const page of pages) {
      await expect(page.locator('.mmmm-room-sub')).toContainText('4/4 confirmed', {
        timeout: 20_000,
      });
    }

    await Promise.all(pages.map(waitForWordField));
    for (const page of pages) {
      await expect(page.locator('.mmmm-player')).toHaveCount(4);
      await expect(page.locator('.mmmm-sealed-count')).toContainText('0 of 4 minds sealed');
    }

    // Four four-letter minds count three matches each: (4 - 1) * 4 = 12 points.
    await Promise.all(pages.map((page) => seal(page, 'meld')));

    for (const page of pages) {
      const final = page.locator('.mmmm-final');
      await expect(final).toBeVisible({ timeout: 30_000 });
      await expect(final.locator('.mmmm-score-list > div')).toHaveCount(4);
      const scores = await final.locator('.mmmm-score-list strong').allTextContents();
      expect(scores.map((score) => score.trim())).toEqual(['12', '12', '12', '12']);
    }

    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('a finished game auto-rematches with zero scores', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  await aPage.goto('mmmm/');
  const roomId = await createRoom(aPage);
  await bPage.goto('mmmm/');
  await dismissAutoDialog(bPage);
  await waitForRoomRow(bPage, roomId);
  await bPage.locator(`.mmmm-room-row[data-id="${roomId}"]`).click();
  await bPage.getByRole('button', { name: 'join room' }).click();
  await waitForWordField(aPage);
  await waitForWordField(bPage);
  await seal(aPage, 'a');
  await seal(bPage, 'a');
  await expect(aPage.locator('.mmmm-final')).toBeVisible({ timeout: 30_000 });
  await waitForWordField(aPage);
  await waitForWordField(bPage);
  for (const page of [aPage, bPage]) {
    const direct = page.locator('.mmmm-player .mmmm-route.is-direct');
    await expect(direct).toHaveCount(1, { timeout: 20_000 });
    await expect(direct).toHaveText(/^direct(?: · (?:v4|v6|hidden))?$/);
    await expect(direct).toHaveAttribute('title', /^connected directly/);
  }
  const scores = await aPage.locator('.mmmm-player strong').allTextContents();
  expect(scores.every((score) => score.trim() === '0')).toBe(true);
  await a.close();
  await b.close();
});

test('relay-only peers confirm through the seed when direct links fail', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const disableDirectPeers = () => {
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
  };

  await aPage.addInitScript(disableDirectPeers);
  await bPage.addInitScript(disableDirectPeers);
  await aPage.goto('mmmm/');
  const roomId = await createRoom(aPage);
  await bPage.goto('mmmm/');
  await dismissAutoDialog(bPage);
  await waitForRoomRow(bPage, roomId);
  await bPage.locator(`.mmmm-room-row[data-id="${roomId}"]`).click();
  await bPage.getByRole('button', { name: 'join room' }).click();

  // Direct WebRTC never opens, but the seed relays both roster claims.
  await expect(aPage.locator('.mmmm-room-sub')).toContainText('2/2 confirmed', {
    timeout: 20_000,
  });
  await expect(bPage.locator('.mmmm-room-sub')).toContainText('2/2 confirmed', {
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

  await a.close();
  await b.close();
});
