import { test, expect, type Page } from '@playwright/test';
import { markWelcomeSeen } from '../welcome';

async function waitForRoom(page: Page): Promise<string> {
  const head = page.locator('.mmmm-room-head[data-room-id]');
  await expect(head).toBeVisible({ timeout: 15_000 });
  return (await head.getAttribute('data-room-id')) ?? '';
}

test('the world map stays live in a room, and leaving does not auto-rejoin', async ({
  page,
  browserName,
}) => {
  await markWelcomeSeen(page.context());
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('mmmm/?seed=off');
  const firstRoomId = await waitForRoom(page);
  expect(firstRoomId).not.toBe('');

  // The world map stays live behind the room drawer, which covers the right
  // two thirds of the map and leaves the world visible on the left.
  const canvas = page.locator('#mmmm-graph');
  const roomView = page.locator('[data-region="room"]');
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
  await expect(canvas).toBeVisible();
  await expect(roomView).toBeVisible();

  if (browserName === 'chromium') {
    const mainBox = await page.locator('.mmmm-main').boundingBox();
    const graphBox = await page.locator('.mmmm-graph-wrap').boundingBox();
    expect(mainBox).not.toBeNull();
    expect(graphBox).not.toBeNull();
    // The drawer slides in, so let its right edge settle against the main box.
    await expect
      .poll(async () => {
        const box = await roomView.boundingBox();
        if (!box) return Number.POSITIVE_INFINITY;
        return Math.abs(box.x + box.width - (mainBox!.x + mainBox!.width));
      })
      .toBeLessThan(1);
    const roomBox = await roomView.boundingBox();
    expect(roomBox).not.toBeNull();
    expect(roomBox!.width / mainBox!.width).toBeCloseTo(2 / 3, 1);
    expect(roomBox!.x + roomBox!.width).toBeCloseTo(mainBox!.x + mainBox!.width, 0);
    expect(roomBox!.x).toBeLessThan(graphBox!.x + graphBox!.width);
    expect(roomBox!.x).toBeGreaterThan(graphBox!.x);

    // Minimizing leaves the drawer a 300px rail and gives the rest to the map.
    await page.getByRole('button', { name: 'minimize room drawer' }).click();
    await expect(page.getByRole('button', { name: 'expand room drawer' })).toBeVisible();
    await expect
      .poll(() => roomView.evaluate((element) => element.getBoundingClientRect().width))
      .toBeCloseTo(300, 0);
    await page.getByRole('button', { name: 'expand room drawer' }).click();
    await expect
      .poll(() => roomView.evaluate((element) => element.getBoundingClientRect().width))
      .toBeCloseTo(roomBox!.width, 0);
  }

  // Creating a room from the map exits the current room and opens the new one.
  await page.locator('[data-action="create-room"]').first().click();
  const form = page.locator('form[data-form="create-room"]');
  await expect(form).toBeVisible();
  await form.locator('button[type="submit"]').click();
  await expect
    .poll(async () => page.locator('.mmmm-room-head[data-room-id]').getAttribute('data-room-id'))
    .not.toBe(firstRoomId);
  const secondRoomId = await waitForRoom(page);
  expect(secondRoomId).not.toBe(firstRoomId);

  // Leaving closes the panel and returns to the open map. It must not immediately
  // auto-join another room.
  await page.locator('[data-action="leave-room"]').click();
  await expect(roomView).toBeHidden();
  await expect(page.locator('[data-action="create-room"]').first()).toBeVisible();
  await page.waitForTimeout(4_000);
  await expect(roomView).toBeHidden();

  expect(errors).toEqual([]);
});
