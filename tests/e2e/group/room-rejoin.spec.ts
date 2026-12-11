import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { closeContexts } from '../close-contexts';
import { markWelcomeSeen } from '../welcome';

const PLAYERS = 5;

async function newMmmmContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext();
  await markWelcomeSeen(context);
  return context;
}

async function createRoom(page: Page, maxPlayers = PLAYERS, pointsTarget = 25): Promise<string> {
  const roomHead = page.locator('.mmmm-room-head[data-room-id]');
  await expect(page.locator('.mmmm-graph-head')).toBeVisible();
  const form = page.locator('form[data-form="create-room"]');
  if (!(await form.isVisible().catch(() => false))) {
    await page.locator('[data-action="create-room"]').first().click();
  }
  await expect(form).toBeVisible();
  await form.locator('input[name="maxPlayers"]').fill(String(maxPlayers));
  await form.locator('input[name="pointsTarget"]').fill(String(pointsTarget));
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
    await row.click({ timeout: 3_000 });
    await expect(page.locator('.mmmm-dialog')).toContainText('join room');
    await page.getByRole('button', { name: 'join room' }).click();
    await expect(roomHead).toHaveAttribute('data-room-id', roomId);
    return;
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

test('a refresh mid-game rebuilds the earlier round and its score', async ({ browser }) => {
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
    const roomId = await createRoom(aPage, PLAYERS, 25);
    await bPage.goto('mmmm/?noauto');
    await joinRoom(bPage, roomId);

    await waitForWordField(aPage);
    await waitForWordField(bPage);
    await Promise.all([seal(aPage, 'a'), seal(bPage, 'a')]);

    const historyA = aPage.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
    await expect(historyA).toContainText('2 points', { timeout: 30_000 });
    await waitForWordField(bPage);

    const gameLine = bPage.locator('.mmmm-round-head .mmmm-eyebrow');
    const gameLabel = ((await gameLine.textContent()) ?? '').trim();
    const gameToken = gameLabel.replace(/^round \d+ · /u, '');
    expect(gameToken).toMatch(/^game /u);

    await bPage.reload();
    await expect(bPage.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      roomId,
      { timeout: 20_000 },
    );
    await expect(bPage.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText(gameToken, {
      timeout: 20_000,
    });
    const selfRow = bPage.locator('.mmmm-player').filter({ hasText: '(you)' });
    await expect(selfRow).toContainText('1 / 25', { timeout: 20_000 });

    const historyB = bPage.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
    await expect(historyB).toContainText('2 points');
    await expect(historyB.locator('.mmmm-history-word-value bdi').first()).toHaveText('a');

    expect(errors).toEqual([]);
  } finally {
    await closeContexts([a, b]);
  }
});

test('a refresh rejoins the same full room', async ({ browser }) => {
  const contexts = await Promise.all(
    Array.from({ length: PLAYERS }, () => newMmmmContext(browser)),
  );
  const errors: string[] = [];
  const pages = await Promise.all(
    contexts.map(async (context) => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      return page;
    }),
  );

  try {
    await pages[0]!.goto('mmmm/?noauto');
    const roomId = await createRoom(pages[0]!, PLAYERS, 25);
    expect(roomId).not.toBe('');

    await Promise.all(pages.slice(1).map((page) => page.goto('mmmm/?noauto')));
    await Promise.all(pages.slice(1).map((page) => joinRoom(page, roomId)));
    for (const page of pages) {
      await expect(page.locator('.mmmm-room-sub')).toContainText(`${PLAYERS}/${PLAYERS} players`, {
        timeout: 40_000,
      });
    }

    // The room is full. The reloaded being already owns a seat, so the room
    // must accept it back instead of falling through to automatic entry.
    const reloaded = pages[1]!;
    await reloaded.reload();
    await expect(reloaded.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      roomId,
      { timeout: 20_000 },
    );
    await expect(reloaded.locator('.mmmm-room-sub')).toContainText(`${PLAYERS}/${PLAYERS} players`, {
      timeout: 20_000,
    });
    await expect(reloaded.locator('.mmmm-notices')).toContainText('Rejoined your room.', {
      timeout: 10_000,
    });
    expect(errors).toEqual([]);
  } finally {
    await closeContexts(contexts);
  }
});

test('a sealed word survives a refresh before the reveal', async ({ browser }) => {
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
    const roomId = await createRoom(aPage, PLAYERS, 25);
    await bPage.goto('mmmm/?noauto');
    await joinRoom(bPage, roomId);
    await waitForWordField(aPage);
    await waitForWordField(bPage);

    // Only one being seals. The round stays open across the reload.
    await seal(bPage, 'a');
    await expect(bPage.locator('.mmmm-sealed')).toContainText('Word sent');

    await bPage.reload();
    await expect(bPage.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      roomId,
      { timeout: 20_000 },
    );
    await expect(bPage.locator('.mmmm-sealed')).toContainText('Word sent', {
      timeout: 20_000,
    });

    await seal(aPage, 'a');
    const history = bPage.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
    await expect(history).toContainText('2 points', { timeout: 30_000 });
    await expect(history.locator('.mmmm-history-word-value bdi').first()).toHaveText('a');
    expect(errors).toEqual([]);
  } finally {
    await closeContexts([a, b]);
  }
});
