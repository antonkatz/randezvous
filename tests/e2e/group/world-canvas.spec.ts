import { test, expect, type Page } from '@playwright/test';
import { statSync } from 'node:fs';
import { closeContexts } from '../close-contexts';
import { markWelcomeSeen } from '../welcome';

async function leaveRoom(page: Page): Promise<void> {
  await page.locator('[data-action="leave-room"]').click();
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
}

async function createRoom(page: Page, maxPlayers: number, pointsTarget: number): Promise<string> {
  const roomHead = page.locator('.mmmm-room-head[data-room-id]');
  if (await roomHead.isVisible().catch(() => false)) await leaveRoom(page);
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
    let state: 'waiting' | 'row' | 'joined' | 'other' = 'waiting';
    if (await roomHead.isVisible().catch(() => false)) {
      state = (await roomHead.getAttribute('data-room-id')) === roomId ? 'joined' : 'other';
    } else if (await row.isVisible().catch(() => false)) {
      state = 'row';
    }
    if (state === 'joined') return;
    if (state === 'other') {
      await leaveRoom(page);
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
  await page.getByRole('button', { name: 'seal', exact: true }).click();
}

async function roundReceipts(
  page: Page,
  roomId: string,
): Promise<Array<{ roomId: string; round: number; reveals: unknown[] }>> {
  const rows = (await page.evaluate(async () => {
    return await new Promise<unknown[]>((resolve, reject) => {
      const open = indexedDB.open('mmmm');
      open.onerror = () => reject(open.error ?? new Error('Could not open mmmm storage.'));
      open.onsuccess = () => {
        const request = open.result
          .transaction('roundReceipts', 'readonly')
          .objectStore('roundReceipts')
          .getAll();
        request.onsuccess = () => resolve(request.result as unknown[]);
        request.onerror = () =>
          reject(request.error ?? new Error('Could not read round receipts.'));
      };
    });
  })) as Array<{ roomId: string; round: number; reveals: unknown[] }>;
  return rows
    .filter((receipt) => receipt.roomId === roomId)
    .sort((left, right) => left.round - right.round);
}

test('two rounds play out and the world canvas is captured', async ({ browser }, testInfo) => {
  const contexts = await Promise.all(
    Array.from({ length: 3 }, () => browser.newContext()),
  );
  await Promise.all(contexts.map((context) => markWelcomeSeen(context)));
  const errors: string[] = [];
  const pages = await Promise.all(
    contexts.map(async (context) => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      return page;
    }),
  );
  const [aPage, bPage, worldPage] = pages as [Page, Page, Page];

  try {
    // A settled graph makes the screenshot deterministic.
    await worldPage.emulateMedia({ reducedMotion: 'reduce' });
    await Promise.all(pages.map((page) => page.goto('mmmm/')));

    // The observer leaves its automatic room and stays on the landing.
    await expect(worldPage.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
      timeout: 10_000,
    });
    await leaveRoom(worldPage);

    // Five seats keep the room open for the observer while two beings play.
    const roomId = await createRoom(aPage, 5, 100);
    await joinRoom(bPage, roomId);
    await Promise.all([waitForWordField(aPage), waitForWordField(bPage)]);
    await expect(aPage.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 1');

    await Promise.all([seal(aPage, 'meld'), seal(bPage, 'meld')]);
    await expect(aPage.locator('.mmmm-round-head .mmmm-eyebrow')).toContainText('round 2', {
      timeout: 45_000,
    });
    await Promise.all([waitForWordField(aPage), waitForWordField(bPage)]);

    await Promise.all([seal(aPage, 'meld'), seal(bPage, 'meld')]);
    for (const page of [aPage, bPage]) {
      await expect(page.locator('.mmmm-result')).toContainText('2 beings · 4 characters · 4 each', {
        timeout: 30_000,
      });
    }

    // Both completed rounds are persisted before the game record exists.
    await expect
      .poll(
        async () => (await roundReceipts(aPage, roomId)).map((receipt) => receipt.round),
        { timeout: 10_000 },
      )
      .toEqual([1, 2]);
    const firstRound = (await roundReceipts(aPage, roomId)).find(
      (receipt) => receipt.round === 1,
    );
    expect(firstRound?.reveals).toHaveLength(2);

    // The observer stayed on the landing, so its force graph is the live world view.
    const roomRow = worldPage.locator(`.mmmm-room-row[data-id="${roomId}"]`);
    await expect(roomRow).toBeVisible({ timeout: 20_000 });

    const canvas = worldPage.locator('#mmmm-graph');
    await expect(canvas).toBeVisible();
    await expect
      .poll(() =>
        canvas.evaluate((element) => {
          const node = element as HTMLCanvasElement;
          return node.width > 1 && node.height > 1;
        }),
      )
      .toBe(true);
    await worldPage.waitForTimeout(1_200);

    const path = testInfo.outputPath('world-canvas.png');
    await canvas.screenshot({ path });
    await testInfo.attach('world-canvas', { path, contentType: 'image/png' });
    expect(statSync(path).size).toBeGreaterThan(1_000);
    console.log(`world canvas screenshot: ${path}`);

    expect(errors).toEqual([]);
  } finally {
    await closeContexts(contexts);
  }
});
