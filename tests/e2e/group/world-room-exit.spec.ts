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

  // The map is still on screen, beside the room panel rather than hidden behind it.
  const canvas = page.locator('#mmmm-graph');
  const roomView = page.locator('[data-region="room"]');
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
  await expect(canvas).toBeVisible();
  await expect(roomView).toBeVisible();

  if (browserName === 'chromium') {
    const graphBox = await page.locator('.mmmm-graph-wrap').boundingBox();
    const roomBox = await roomView.boundingBox();
    expect(graphBox).not.toBeNull();
    expect(roomBox).not.toBeNull();
    expect(roomBox!.x).toBeGreaterThan(graphBox!.x + graphBox!.width - 2);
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
