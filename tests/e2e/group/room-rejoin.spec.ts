import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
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
  await page.getByRole('button', { name: 'seal', exact: true }).click();
}

test('a refresh rejoins the same full room and restores the local seal', async ({ browser }) => {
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
    await pages[0]!.goto('mmmm/');
    const roomId = await createRoom(pages[0]!, PLAYERS, 25);
    expect(roomId).not.toBe('');

    await Promise.all(pages.slice(1).map((page) => page.goto('mmmm/')));
    await Promise.all(pages.slice(1).map((page) => joinRoom(page, roomId)));
    for (const page of pages) {
      await expect(page.locator('.mmmm-room-sub')).toContainText(`${PLAYERS}/${PLAYERS} confirmed`, {
        timeout: 40_000,
      });
    }

    const reloaded = pages[1]!;
    await waitForWordField(reloaded);
    const gameLine = reloaded.locator('.mmmm-round-head .mmmm-eyebrow');
    await expect(gameLine).toContainText(/game/u);
    const gameLabel = ((await gameLine.textContent()) ?? '').trim();
    expect(gameLabel).not.toBe('');

    // The room is full. The reloaded being already owns a seat, so the room
    // must accept it back instead of falling through to automatic entry.
    await seal(reloaded, 'meld');
    await expect(reloaded.locator('.mmmm-sealed')).toContainText('sealed');

    await reloaded.reload();
    await expect(reloaded.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
      'data-room-id',
      roomId,
      { timeout: 20_000 },
    );
    await expect(reloaded.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText(
      gameLabel.replace(/^round \d+ · /u, ''),
      { timeout: 20_000 },
    );
    await expect(reloaded.locator('.mmmm-sealed')).toContainText('sealed', {
      timeout: 20_000,
    });
    await expect(reloaded.locator('.mmmm-room-sub')).toContainText(`${PLAYERS}/${PLAYERS} confirmed`, {
      timeout: 20_000,
    });

    for (const page of pages) {
      if (page === reloaded) continue;
      await waitForWordField(page);
      await seal(page, 'meld');
    }

    // Five matching four-letter words score (5 - 1) * 4 = 16 each. If the
    // reloaded seal had been lost, the group would have four players and 12
    // points each instead.
    for (const page of pages) {
      const round = page.locator('.mmmm-history-round').filter({ hasText: 'round 1' });
      await expect(round).toContainText('meld', { timeout: 30_000 });
      await expect(round).toContainText('80 points');
      await expect(round).toContainText('16');
    }

    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
