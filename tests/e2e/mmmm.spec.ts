import { test, expect, devices, type Page } from '@playwright/test';
import { markWelcomeSeen } from './welcome';

async function leaveRoom(page: Page): Promise<void> {
  await page.locator('[data-action="leave-room"]').click();
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
}

async function waitForAutoRoom(page: Page): Promise<void> {
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({
    timeout: 10_000,
  });
}

test('MMMM creates and joins a five-player room when no room is open', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/?seed=off');
  await expect(page.locator('.mmmm-graph-head h1')).toContainText('Every being');
  await waitForAutoRoom(page);
  await expect(page.locator('.mmmm-room-sub')).toContainText('5 players');
  await expect(page.locator('.mmmm-room-sub')).toContainText('15 to win');
  await expect(page.locator('.mmmm-room-sub')).toContainText('1/5 players');
  await expect(page.locator('form[data-form="create-room"]')).toHaveCount(0);
  await leaveRoom(page);
  await expect(page.locator('[data-action="create-room"]').first()).toBeVisible();
  await expect(page.locator('[data-region="side"]')).toContainText(/event list is unavailable/i);
});

test('a solo room survives a page reload', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/');
  await waitForAutoRoom(page);
  const roomId = await page.locator('.mmmm-room-head[data-room-id]').getAttribute('data-room-id');
  expect(roomId).toBeTruthy();

  await page.reload();
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toHaveAttribute(
    'data-room-id',
    roomId!,
    { timeout: 15_000 },
  );
  await expect(page.locator('.mmmm-room-sub')).toContainText('1/5 players', {
    timeout: 15_000,
  });
});

test('the create dialog suggests the doubling target for each capacity', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/?seed=off');
  await waitForAutoRoom(page);
  await leaveRoom(page);

  await page.locator('[data-action="create-room"]').first().click();
  const form = page.locator('form[data-form="create-room"]');
  const players = form.locator('input[name="maxPlayers"]');
  const points = form.locator('input[name="pointsTarget"]');
  await expect(points).toHaveValue('15');

  await players.fill('7');
  await expect(points).toHaveValue('30');
  await players.fill('9');
  await expect(points).toHaveValue('60');

  await points.fill('25');
  await players.fill('11');
  await expect(points).toHaveValue('25');
});

test('online being count sits above the seed events panel', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/');
  await waitForAutoRoom(page);
  await leaveRoom(page);
  const side = page.locator('[data-region="side"]');
  // The count leaves this player out: alone, it says so instead of "1 online".
  await expect(side.locator('.mmmm-online')).toHaveText(
    /^(\d+ players? online now|No one else online yet)$/,
    { timeout: 15_000 },
  );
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
  await markWelcomeSeen(context);
  const page = await context.newPage();
  await page.goto('/mmmm/?seed=off');
  await expect(page.locator('.mmmm-graph-head h1')).toContainText('Every being');
  await waitForAutoRoom(page);
  await page.getByRole('button', { name: 'leave room' }).click();
  await expect(page.locator('[data-region="landing"]')).toBeVisible();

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

test('a phone shows only the room while a room is open', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
    userAgent: devices['iPhone 13'].userAgent,
  });
  await markWelcomeSeen(context);
  const page = await context.newPage();
  await page.goto('/mmmm/?seed=off');
  await waitForAutoRoom(page);

  const measure = () =>
    page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
        };
      };
      const room = document.querySelector<HTMLElement>('[data-region="room"]');
      return {
        main: rect('.mmmm-main'),
        room: rect('[data-region="room"]'),
        roomScrollTop: room?.scrollTop ?? 0,
        roomScrollHeight: room?.scrollHeight ?? 0,
        roomClientHeight: room?.clientHeight ?? 0,
        pageHeight: document.documentElement.scrollHeight,
        viewportHeight: window.innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        pageScrollY: window.scrollY,
        playing: document.querySelector('.mmmm-app')?.classList.contains('is-playing') ?? false,
      };
    });

  // The map does not share the screen with an open room on a phone.
  await expect(page.locator('[data-region="landing"]')).toBeHidden();
  await expect(page.locator('#mmmm-graph')).toBeHidden();
  await expect(page.locator('[data-region="room"]')).toBeVisible();

  const portrait = await measure();
  expect(portrait.playing).toBe(true);
  expect(portrait.main).not.toBeNull();
  expect(portrait.room).not.toBeNull();
  expect(portrait.room!.top).toBeCloseTo(portrait.main!.top, 0);
  expect(portrait.room!.height).toBeCloseTo(portrait.main!.height, 0);
  expect(portrait.roomScrollHeight).toBeGreaterThan(portrait.roomClientHeight);
  expect(portrait.pageHeight).toBeLessThanOrEqual(portrait.viewportHeight + 1);
  expect(portrait.scrollWidth).toBeLessThanOrEqual(portrait.clientWidth);

  // The room owns the scroll. The page must not move behind it.
  await page.locator('[data-region="room"]').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.waitForTimeout(100);
  const scrolled = await measure();
  expect(scrolled.roomScrollTop).toBeGreaterThan(0);
  expect(scrolled.pageScrollY).toBe(0);
  expect(scrolled.pageHeight).toBeLessThanOrEqual(scrolled.viewportHeight + 1);

  // A short landscape screen also gives the room the whole viewport.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(100);
  await expect(page.locator('[data-region="landing"]')).toBeHidden();
  await expect(page.locator('[data-region="room"]')).toBeVisible();
  const landscape = await measure();
  expect(landscape.main).not.toBeNull();
  expect(landscape.room!.left).toBeCloseTo(landscape.main!.left, 0);
  expect(landscape.room!.width).toBeCloseTo(landscape.main!.width, 0);
  expect(landscape.pageHeight).toBeLessThanOrEqual(landscape.viewportHeight + 1);

  // Leaving the room restores the world map.
  await page.locator('[data-action="leave-room"]').click();
  await expect(page.locator('[data-region="room"]')).toBeHidden();
  await expect(page.locator('[data-region="landing"]')).toBeVisible();
  await expect(page.locator('#mmmm-graph')).toBeVisible();
  await context.close();
});

test('seed events are visible and registration survives a reload', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/');
  await waitForAutoRoom(page);
  await leaveRoom(page);
  const event = page.locator('.mmmm-event').filter({ hasText: 'Fixture flash mob' }).first();
  await expect(event).toBeVisible({ timeout: 15_000 });
  const register = event.getByRole('button', { name: 'remind me' });
  await register.click();
  await expect(event.getByRole('button', { name: 'registered' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.reload();
  await waitForAutoRoom(page);
  await leaveRoom(page);
  const reloaded = page.locator('.mmmm-event').filter({ hasText: 'Fixture flash mob' }).first();
  await expect(reloaded).toBeVisible({ timeout: 15_000 });
  await expect(reloaded.getByRole('button', { name: 'registered' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a first visit warms up with practice bots, then joins a real room', async ({ page }) => {
  await page.goto('/mmmm/?seed=off');
  await expect(page.locator('.mmmm-welcome')).toHaveCount(0);
  const practice = page.locator('[data-region="room"]');
  await expect(practice.locator('.mmmm-room-head[data-practice] h1')).toHaveText('Warm-up');
  // No real room is joined while practice runs.
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toHaveCount(0);

  for (const word of ['love', 'sun']) {
    await practice.locator('#mmmm-practice-word').fill(word);
    await practice.locator('#mmmm-practice-word').press('Enter');
    await expect(practice.getByText('Word sent')).toBeVisible();
    await expect(practice.getByText('The words are in')).toBeVisible({ timeout: 10_000 });
    await expect(practice.locator('.mmmm-reveal')).toHaveCount(3);
    if (word === 'love') await practice.locator('[data-action="practice-next"]').click();
  }
  // The page's goal is real play: invite a friend, or join a room now.
  await expect(practice.locator('[data-action="practice-invite"]')).toBeVisible();
  await practice.locator('[data-action="practice-play-real"]').click();
  await waitForAutoRoom(page);

  // Practice is a first-visit thing: the next visit goes straight to play.
  await page.reload();
  await expect(page.locator('.mmmm-room-head[data-practice]')).toHaveCount(0);
  await expect(page.locator('.mmmm-welcome')).toHaveCount(0);
});

test('the ? sheet explains the game on one screen and leads into a warm-up', async ({ page }) => {
  await page.goto('/mmmm/?seed=off');
  // A first visit opens practice; the explainer waits behind the lobby's ? button.
  await page.locator('[data-action="leave-practice"]').click();
  await page.locator('[data-action="open-welcome"]').click();
  const welcome = page.locator('.mmmm-welcome');
  await expect(welcome).toBeVisible();
  await expect(welcome.locator('#mmmm-welcome-title')).toHaveText('How to play');
  await expect(welcome.locator('#mmmm-welcome-lead')).toContainText('one word at the same time');
  await expect(welcome.locator('.mmmm-welcome-steps > li')).toHaveCount(3);
  const stepLefts = await welcome
    .locator('.mmmm-welcome-steps > li')
    .evaluateAll((steps) => steps.map((step) => Math.round(step.getBoundingClientRect().left)));
  expect(new Set(stepLefts).size).toBe(1);

  // The clips stay folded, and a short loads only after a click.
  await expect(welcome.locator('.mmmm-video-frame iframe')).toHaveCount(0);
  await welcome.getByText('Watch people play').click();
  await expect(welcome.locator('.mmmm-video-button[style*="i.ytimg.com"]')).toHaveCount(2);
  await welcome.locator('[data-action="play-short"]').first().click();
  await expect(welcome.locator('iframe[src*="WsLqI-i7wmU"]')).toHaveCount(1);

  await welcome.getByRole('button', { name: 'close' }).click();
  await expect(welcome).toHaveCount(0);
  await page.locator('[data-action="open-welcome"]').click();
  await page.keyboard.press('Escape');
  await expect(welcome).toHaveCount(0);

  // "Try it now" goes straight into a warm-up.
  await page.locator('[data-action="open-welcome"]').click();
  await page.getByRole('button', { name: 'Try it now' }).click();
  await expect(page.locator('.mmmm-welcome')).toHaveCount(0);
  await expect(page.locator('.mmmm-room-head[data-practice] h1')).toHaveText('Warm-up');
});
