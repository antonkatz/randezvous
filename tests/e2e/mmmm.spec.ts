import { test, expect, devices, type Page } from '@playwright/test';

async function dismissAutoDialog(page: Page): Promise<void> {
  const dialog = page.locator('form[data-form="create-room"]');
  if (await dialog.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'not now' }).click();
    await expect(dialog).toBeHidden();
  }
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

test('online being count sits above the seed events panel', async ({ page }) => {
  await page.goto('/mmmm/');
  await dismissAutoDialog(page);
  const side = page.locator('[data-region="side"]');
  await expect(side.locator('.mmmm-online')).toHaveText(/^\d+ beings? online$/, {
    timeout: 15_000,
  });
  const count = await side.locator('.mmmm-online strong').textContent();
  expect(Number(count)).toBeGreaterThanOrEqual(1);
  const above = await side.evaluate((element) => {
    const online = element.querySelector('.mmmm-online');
    const events = element.querySelector('section[aria-labelledby="mmmm-events-title"]');
    return Boolean(
      online &&
        events &&
        online.compareDocumentPosition(events) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
  expect(above).toBe(true);
});

test('the landing page stays within a phone viewport and scrolls to the footer', async ({
  browser,
}) => {
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  await page.goto('/mmmm/?seed=off');
  await expect(page.locator('.mmmm-graph-head h1')).toContainText('Every room');
  await expect(page.locator('form[data-form="create-room"]')).toBeVisible({ timeout: 8_000 });
  await page.getByRole('button', { name: 'not now' }).click();

  const measure = () =>
    page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      canvasWidth: document.querySelector('#mmmm-graph')?.getBoundingClientRect().width ?? 0,
      wrapWidth: document.querySelector('.mmmm-graph-wrap')?.getBoundingClientRect().width ?? 0,
      wrapHeight: document.querySelector('.mmmm-graph-wrap')?.getBoundingClientRect().height ?? 0,
    }));
  const before = await measure();
  expect(before.scrollWidth).toBeLessThanOrEqual(before.clientWidth);
  expect(before.canvasWidth).toBeLessThanOrEqual(before.wrapWidth + 1);

  // The canvas used to feed its own measured size back into the layout, so the
  // page kept growing and the footer could never be reached on a phone.
  await page.waitForTimeout(1_000);
  const after = await measure();
  expect(after.scrollWidth).toBeLessThanOrEqual(after.clientWidth);
  expect(after.canvasWidth).toBeLessThanOrEqual(after.wrapWidth + 1);
  expect(after.wrapHeight).toBeCloseTo(before.wrapHeight, 0);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect
    .poll(() =>
      page.evaluate(() => {
        const footer = document.querySelector('.mmmm-footer')?.getBoundingClientRect();
        return Boolean(footer && footer.bottom <= window.innerHeight + 1);
      }),
    )
    .toBe(true);
  await context.close();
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
