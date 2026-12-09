import { test, expect, type Page } from '@playwright/test';
import { markWelcomeSeen } from './welcome';

async function leaveRoom(page: Page): Promise<void> {
  await page.locator('[data-action="leave-room"]').click();
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
}

async function waitForAutoRoom(page: Page): Promise<void> {
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
    timeout: 15_000,
  });
}

test('world map pans, recenters on you, and opens your being card', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/?seed=off');
  await waitForAutoRoom(page);
  await leaveRoom(page);

  const canvas = page.locator('#mmmm-graph');
  await expect(canvas).toBeVisible();
  const legend = page.locator('.mmmm-map-legend');
  await expect(legend).toBeVisible();
  await expect(legend).toContainText('online');
  await expect(legend).toContainText('shared matches');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;

  await page.locator('[data-action="recenter-world"]').click();
  await page.mouse.click(centerX, centerY);
  const card = page.locator('.mmmm-being-dialog');
  await expect(card).toContainText('being card');
  await expect(card).toContainText('you');
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 120, centerY + 70, { steps: 6 });
  await page.mouse.up();
  await expect(card).toBeHidden();

  await page.locator('[data-action="recenter-world"]').click();
  await page.mouse.click(centerX, centerY);
  await expect(card).toContainText('you');
});
