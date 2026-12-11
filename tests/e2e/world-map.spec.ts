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
  await page.goto('/mmmm/?seed=off#map');
  await waitForAutoRoom(page);
  await leaveRoom(page);

  const canvas = page.locator('#mmmm-graph');
  await expect(canvas).toBeVisible();
  const legend = page.locator('.mmmm-map-legend');
  await expect(legend).toBeVisible();
  await expect(legend).toContainText('online');
  await expect(legend).toContainText('waiting room');
  await expect(legend).toContainText('active room');
  await expect(legend).toContainText('full room');
  await expect(legend).toContainText('shared matches');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;

  await page.locator('[data-action="recenter-world"]').click();
  await page.mouse.click(centerX, centerY);
  const card = page.locator('.mmmm-being-dialog');
  await expect(card).toContainText("That's you");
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

test.describe('on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test('the world map recenters on you after leaving a room', async ({ page }) => {
    await markWelcomeSeen(page.context());
    await page.goto('/mmmm/?seed=off&noauto#map');

    const canvas = page.locator('#mmmm-graph');
    await expect(canvas).toBeVisible();
    const firstBox = await canvas.boundingBox();
    expect(firstBox).not.toBeNull();
    const firstCenterX = firstBox!.x + firstBox!.width / 2;
    const firstCenterY = firstBox!.y + firstBox!.height / 2;

    await page.mouse.move(firstCenterX, firstCenterY);
    await page.mouse.down();
    await page.mouse.move(firstCenterX + 130, firstCenterY + 80, { steps: 6 });
    await page.mouse.up();

    await page.locator('[data-action="create-room"]').first().click();
    const form = page.locator('form[data-form="create-room"]');
    await expect(form).toBeVisible();
    await form.locator('button[type="submit"]').click();
    await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
      timeout: 15_000,
    });

    await page.locator('[data-action="leave-room"]').click();
    await expect(page.locator('[data-region="landing"]')).toBeVisible();

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(page.locator('.mmmm-being-dialog')).toContainText('you');
  });

  test('the world map recenters on you after losing and regaining focus', async ({
    page,
  }) => {
    await markWelcomeSeen(page.context());
    await page.goto('/mmmm/?seed=off&noauto#map');

    const canvas = page.locator('#mmmm-graph');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const centerX = box!.x + box!.width / 2;
    const centerY = box!.y + box!.height / 2;

    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX + 130, centerY + 80, { steps: 6 });
    await page.mouse.up();

    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });

    await page.mouse.click(centerX, centerY);
    await expect(page.locator('.mmmm-being-dialog')).toContainText('you');
  });
});
