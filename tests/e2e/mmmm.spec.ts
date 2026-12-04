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

async function createRoom(page: Page, audio = false): Promise<string> {
  await expect(page.locator('.mmmm-graph-head')).toBeVisible();
  const form = page.locator('form[data-form="create-room"]');
  if (!(await form.isVisible().catch(() => false))) {
    await page.locator('[data-action="create-room"]').first().click();
  }
  await expect(form).toBeVisible();
  await form.locator('input[name="maxPlayers"]').fill('2');
  await form.locator('input[name="pointsTarget"]').fill('1');
  if (audio) await form.locator('input[name="audio"]').check();
  await form.locator('button[type="submit"]').click();
  const room = page.locator('.mmmm-room-head[data-room-id]');
  await expect(room).toBeVisible();
  return (await room.getAttribute('data-room-id')) ?? '';
}

async function waitForWordField(page: Page): Promise<void> {
  await expect(page.locator('#mmmm-word')).toBeVisible({ timeout: 30_000 });
}

async function seal(page: Page, word: string): Promise<void> {
  await page.locator('#mmmm-word').fill(word);
  await page.getByRole('button', { name: 'seal', exact: true }).click();
}

test('MMMM auto-opens the create-room dialog when no room is open', async ({ page }) => {
  await page.goto('/mmmm/?seed=off');
  await expect(page.locator('.mmmm-graph-head h1')).toContainText('Every room');
  await expect(page.locator('form[data-form="create-room"]')).toBeVisible({ timeout: 8_000 });
  await page.getByRole('button', { name: 'not now' }).click();
  await expect(page.locator('form[data-form="create-room"]')).toBeHidden();
  await expect(page.locator('[data-action="create-room"]').first()).toBeVisible();
  await expect(page.locator('[data-region="side"]')).toContainText(/event list is unavailable/i);
});

test('seed events are visible and registration survives a reload', async ({ page }) => {
  await page.goto('/mmmm/');
  const event = page.locator('.mmmm-event').filter({ hasText: 'Fixture flash mob' }).first();
  await expect(event).toBeVisible({ timeout: 15_000 });
  await dismissAutoDialog(page);
  const register = event.getByRole('button', { name: 'register' });
  await register.click();
  await expect(event.getByRole('button', { name: 'registered' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.reload();
  const reloaded = page.locator('.mmmm-event').filter({ hasText: 'Fixture flash mob' }).first();
  await expect(reloaded).toBeVisible({ timeout: 15_000 });
  await dismissAutoDialog(page);
  await expect(reloaded.getByRole('button', { name: 'registered' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('an audio room stays silent until each player enables audio', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  const errors: string[] = [];
  for (const page of [aPage, bPage]) {
    page.on('pageerror', (error) => errors.push(error.message));
  }

  await aPage.goto('/mmmm/');
  const roomId = await createRoom(aPage, true);
  const audioA = aPage.locator('.mmmm-audio');
  await expect(audioA).toContainText('audio off');
  await expect(aPage.locator('audio[data-audio-peer]')).toHaveCount(0);

  await bPage.goto('/mmmm/');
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

  await aPage.goto('/mmmm/');
  const roomId = await createRoom(aPage);
  expect(roomId).not.toBe('');

  await bPage.goto('/mmmm/');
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

test('a finished game auto-rematches with zero scores', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const aPage = await a.newPage();
  const bPage = await b.newPage();
  await aPage.goto('/mmmm/');
  const roomId = await createRoom(aPage);
  await bPage.goto('/mmmm/');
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
  const scores = await aPage.locator('.mmmm-player strong').allTextContents();
  expect(scores.every((score) => score.trim() === '0')).toBe(true);
  await a.close();
  await b.close();
});
