import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

const VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
  'base64',
);

const LANDSCAPE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAgAAAAEACAIAAABK8lkwAAADn0lEQVR4nO3VQQEAEADAQCQURxxRxfDYXYL9Ns++A4Ce9TsAgD8MACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiDAAgygAAogwAIMoAAKIMACDKAACiHj8fA2hw3SSwAAAAAElFTkSuQmCC',
  'base64',
);

const PORTRAIT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAYAAACk7+45AAAAFElEQVR4AWK64aX/H4SZGKAAkwEAAAD//119s44AAAAGSURBVAMAki4EqVie9+MAAAAASUVORK5CYII=',
  'base64',
);

const ANDROID_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function futureTime(): string {
  const date = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

async function openPage(
  browser: Browser,
  query = '',
  viewport?: { width: number; height: number },
): Promise<{ context: Awaited<ReturnType<Browser['newContext']>>; page: Page; errors: string[] }> {
  const context = await browser.newContext(
    viewport
      ? { viewport, hasTouch: true, isMobile: true, userAgent: ANDROID_USER_AGENT }
      : {},
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`/internet/${query}`);
  await expect(page.locator('.live')).toHaveText(/live|off/);
  return { context, page, errors };
}

async function expectLive(page: Page): Promise<void> {
  await expect(page.locator('.live')).toHaveText('live');
}

async function identityWords(page: Page): Promise<string> {
  return (await page.locator('.topbar .identity-words').innerText()).trim();
}

async function createChannel(page: Page, time: string): Promise<string> {
  await page.getByRole('button', { name: 'Set a rendezvous' }).click();
  await page.locator('input[name=time]').fill(time);
  await page.getByRole('button', { name: 'create & go' }).click();
  await expect(page.locator('.channel-title')).toBeVisible();
  return (await page.locator('.channel-title .mono').innerText()).trim();
}

async function openChannel(page: Page, fullWords: string): Promise<void> {
  const short = fullWords.split(' ').slice(0, 4).join(' ');
  const card = page.locator('.channel-card').filter({ hasText: short }).first();
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator('.channel-title')).toBeVisible();
}

async function announce(page: Page, time: string): Promise<void> {
  await page.getByRole('button', { name: 'set rendezvous', exact: true }).click();
  await page.locator('input[name=time]').fill(time);
  await page.getByRole('button', { name: 'announce time' }).click();
  await expect(page.locator('.time-group').first()).toBeVisible();
}

function beingRow(page: Page, shortWords: string) {
  return page.locator('.being-row').filter({ hasText: shortWords }).first();
}

async function expectPortraitPhoto(page: Page, requireDataUrl = true): Promise<void> {
  const image = page.locator('img.received-image');
  await expect(image).toBeVisible({ timeout: 30_000 });
  if (requireDataUrl) {
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.currentSrc.startsWith('data:image/')))
      .toBe(true);
  } else {
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
  }
  const dimensions = await image.evaluate((element: HTMLImageElement) => ({
    width: element.naturalWidth,
    height: element.naturalHeight,
  }));
  expect(dimensions.width).toBeGreaterThan(0);
  expect(dimensions.width / dimensions.height).toBeCloseTo(0.5, 2);
}

async function orbitProgress(page: Page): Promise<number> {
  return page.locator('.hero .orbit').evaluate((orbit) => {
    const distance = getComputedStyle(orbit, '::after').offsetDistance;
    return Number.parseFloat(distance);
  });
}

async function verify(page: Page, shortWords: string): Promise<void> {
  const row = beingRow(page, shortWords);
  await row.locator('.being-main').click();
  await page.getByRole('button', { name: 'mark as verified' }).click();
  await expect(page.locator('.modal')).toHaveCount(0);
}

async function saveNickname(page: Page, shortWords: string, nickname: string): Promise<void> {
  await beingRow(page, shortWords).locator('.being-main').click();
  const form = page.locator('form[data-form="nickname"]');
  await form.locator('input[name="nickname"]').fill(nickname);
  await form.getByRole('button', { name: 'save nickname' }).click();
}

async function closeModal(page: Page): Promise<void> {
  await page.locator('.modal-actions [data-action="close-modal"]').click();
}

async function setupPair(browser: Browser, phoneFirst = false): Promise<{
  a: Awaited<ReturnType<typeof openPage>>;
  b: Awaited<ReturnType<typeof openPage>>;
  aWords: string;
  bWords: string;
  channel: string;
}> {
  const time = futureTime();
  const a = await openPage(browser, '', phoneFirst ? { width: 390, height: 844 } : undefined);
  const b = await openPage(browser);
  await expectLive(a.page);
  await expectLive(b.page);
  const aWords = await identityWords(a.page);
  const bWords = await identityWords(b.page);
  const channel = await createChannel(a.page, time);
  await openChannel(b.page, channel);
  await announce(b.page, time);
  await expect(beingRow(a.page, bWords)).toBeVisible();
  await verify(a.page, bWords);
  await verify(b.page, aWords);
  await expect(beingRow(a.page, bWords).getByRole('button', { name: 'send photo' })).toBeVisible();
  return { a, b, aWords, bWords, channel };
}

async function setupDirectPair(browser: Browser): Promise<{
  a: Awaited<ReturnType<typeof openPage>>;
  b: Awaited<ReturnType<typeof openPage>>;
  aWords: string;
  bWords: string;
}> {
  const a = await openPage(browser);
  const b = await openPage(browser);
  await expectLive(a.page);
  await expectLive(b.page);
  const aWords = await identityWords(a.page);
  const bWords = await identityWords(b.page);
  await expect(beingRow(a.page, bWords)).toBeVisible();
  await expect(beingRow(b.page, aWords)).toBeVisible();
  await verify(a.page, bWords);
  await verify(b.page, aWords);
  return { a, b, aWords, bWords };
}

test('the landing traffic stream opens the full network page', async ({ browser }) => {
  const a = await openPage(browser);

  const stream = a.page.locator('.traffic-stream');
  await expect(stream).toBeVisible();
  await expect(stream).toContainText('network traffic');
  await stream.click();

  await expect(a.page.locator('.traffic-page h1')).toHaveText('Network traffic');
  await expect(a.page.locator('.traffic-stat.is-coming')).toContainText('inbound');
  await expect(a.page.locator('.traffic-stat.is-going')).toContainText('outbound');
  const first = a.page.locator('.traffic-entry').first();
  await expect(first).toBeVisible();
  const firstId = await first.getAttribute('data-id');
  const entry = a.page.locator(`.traffic-entry[data-id="${firstId}"]`);
  await entry.click();
  await expect(entry).toHaveAttribute('aria-expanded', 'true');
  await expect(entry.locator('.traffic-detail')).toContainText('author');
  await expect(entry.locator('.traffic-detail')).toContainText('created');

  const nav = a.page.getByRole('navigation', { name: 'Traffic navigation' });
  const back = nav.getByRole('button', { name: /back/i });
  await expect(nav).toBeVisible();
  await expect(back).toBeVisible();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await a.page.setViewportSize(viewport);
    const layout = await a.page.evaluate(() => {
      const page = document.querySelector('.traffic-page')!.getBoundingClientRect();
      const nav = document.querySelector('.traffic-nav')!.getBoundingClientRect();
      const head = document.querySelector('.traffic-page-head')!.getBoundingClientRect();
      const back = document.querySelector('.traffic-nav .back')!.getBoundingClientRect();
      return {
        contentLeft: page.left,
        backLeft: back.left,
        navBottom: nav.bottom,
        headTop: head.top,
        backHeight: back.height,
      };
    });
    expect(layout.navBottom).toBeLessThanOrEqual(layout.headTop);
    expect(Math.abs(layout.backLeft - layout.contentLeft)).toBeLessThanOrEqual(1);
    expect(layout.backHeight).toBeGreaterThanOrEqual(viewport.width <= 820 ? 44 : 36);
  }

  await back.click();
  await expect(stream).toBeVisible();

  await a.context.close();
});

test('connection details check public IPv4 and IPv6 only on request', async ({ browser }) => {
  const a = await openPage(browser);
  const requests: string[] = [];
  await a.page.route(/icanhazip\.com/u, async (route) => {
    const url = route.request().url();
    requests.push(url);
    const ip = url.includes('ipv6.') ? '2001:db8::7' : '203.0.113.7';
    await route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': '*', 'content-type': 'text/plain' },
      body: `${ip}\n`,
    });
  });

  await a.page.locator('.live').click();
  const modal = a.page.locator('.modal');
  await expect(modal).toContainText('Connection');
  await expect(modal).toContainText('not checked');
  expect(requests).toHaveLength(0);

  await modal.getByRole('button', { name: 'check addresses' }).click();
  await expect(modal.locator('.address-row').filter({ hasText: 'IPv4' })).toContainText(
    '203.0.113.7',
  );
  await expect(modal.locator('.address-row').filter({ hasText: 'IPv6' })).toContainText(
    '2001:db8::7',
  );
  expect(requests).toHaveLength(2);

  await modal.getByRole('button', { name: 'check again' }).click();
  await expect.poll(() => requests.length).toBe(4);

  await modal.locator('.modal-actions').getByRole('button', { name: 'close' }).click();
  await expect(modal).toHaveCount(0);
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('the empty rendezvous panel offers a set-one button', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  const action = a.page.locator('[data-region="channels-panel"] [data-action="new-rendezvous"]');

  await expect(action).toBeVisible();
  await expect(action).toHaveRole('button');
  await expect(action).toContainText('No live rendezvous. Set one.');
  await expect(action.locator('.empty-link')).toHaveCSS('text-decoration-line', 'underline');

  await action.click();
  await expect(a.page.getByRole('heading', { name: 'Set a rendezvous' })).toBeVisible();
  await expect(a.page.locator('input[name=time]')).toBeVisible();

  await a.context.close();
});

test('the version stamp is faded in the top right corner', async ({ browser }) => {
  const a = await openPage(browser);
  const stamp = a.page.locator('.version-stamp');

  await expect(stamp).toBeVisible();
  await expect(stamp).toHaveText(`v${VERSION}`);
  await expect(stamp).toHaveCSS('position', 'fixed');
  await expect(stamp).toHaveCSS('pointer-events', 'none');

  const box = await stamp.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      top: rect.top,
      right: window.innerWidth - rect.right,
      opacity: Number(getComputedStyle(node).opacity),
    };
  });

  expect(box.top).toBeLessThan(24);
  expect(box.right).toBeLessThan(24);
  // Faded, but still legible.
  expect(box.opacity).toBeGreaterThan(0.2);
  expect(box.opacity).toBeLessThan(1);

  // The stamp lives in the shell, so it survives moving to another view.
  await a.page.locator('.traffic-stream').click();
  await expect(a.page.locator('.traffic-page h1')).toHaveText('Network traffic');
  await expect(stamp).toHaveText(`v${VERSION}`);

  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('first load introduces the active mask between the hero and the filter', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  const intro = a.page.locator('.mask-intro');

  await expect(intro).toBeVisible();
  await expect(intro.locator('.mask-intro-title')).toContainText('Your mask');
  await expect(intro.locator('.mask-intro-title')).toContainText('is:');
  await expect(intro.locator('.mask-intro-title .mask-intro-icon')).toBeVisible();
  await expect(intro).toContainText('mini-tutorial');
  await expect(intro).toContainText('This is your identity.');
  await expect(intro).toContainText('Verify out loud.');
  await expect(intro).toContainText('Set a rendezvous.');
  await expect(intro).toContainText('photo or live voice');
  await expect(intro).toContainText('must accept before anything is shared');

  const fullWords = (await intro.locator('.mask-intro-words').innerText()).trim();
  expect(fullWords.split(/\s+/)).toHaveLength(8);
  expect(fullWords.startsWith(await identityWords(a.page))).toBe(true);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  expect([
    ...segmenter.segment((await intro.locator('.mask-intro-emoji').innerText()).trim()),
  ]).toHaveLength(11);

  const layout = await a.page.evaluate(() => {
    const hero = document.querySelector<HTMLElement>('.hero')!.getBoundingClientRect();
    const card = document.querySelector<HTMLElement>('.mask-intro')!.getBoundingClientRect();
    const filter = document.querySelector<HTMLElement>('.filter-row')!.getBoundingClientRect();
    return {
      heroBottom: hero.bottom,
      cardTop: card.top,
      cardBottom: card.bottom,
      filterTop: filter.top,
    };
  });
  expect(layout.cardTop).toBeGreaterThanOrEqual(layout.heroBottom - 1);
  expect(layout.cardBottom).toBeLessThanOrEqual(layout.filterTop + 1);

  await a.page.locator('.traffic-stream').click();
  await expect(a.page.locator('.mask-intro')).toHaveCount(0);
  await a.page.getByRole('button', { name: /back/i }).click();
  await expect(intro).toBeVisible();

  await intro.getByRole('button', { name: 'got it' }).click();
  await expect(intro).toHaveCount(0);
  await expect(a.page.locator('#filter')).toBeFocused();

  await a.page.reload();
  await expect(a.page.locator('.live')).toHaveText(/live|off/);
  await expect(a.page.locator('.mask-intro')).toHaveCount(0);
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('the footer credits HFX ai guy with a linked avatar', async ({ browser }) => {
  const a = await openPage(browser);
  const footer = a.page.locator('.site-footer');
  const link = footer.getByRole('link', { name: /Designed by HFX ai guy/ });
  const avatar = footer.locator('img.site-footer-avatar');

  await expect(footer).toBeVisible();
  await expect(footer).toHaveCSS('position', 'static');
  await expect(link).toHaveAttribute('href', 'https://hfxaiguy.com');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toContainText('Designed by HFX ai guy');
  await expect(avatar).toBeVisible();
  await expect
    .poll(() => avatar.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(128);
  await expect(avatar).toHaveCSS('border-radius', '50%');

  // The footer is part of the shell, so it also appears on the traffic page.
  await a.page.locator('.traffic-stream').click();
  await expect(a.page.locator('.traffic-page h1')).toHaveText('Network traffic');
  await expect(footer).toBeVisible();

  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('verified-only signalling is styled, keyboard accessible, persistent, and mask-local', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  const first = await identityWords(a.page);
  const toggle = a.page.locator('.traffic-signalling .signal-toggle');
  const track = toggle.locator('.switch-track');
  const thumb = toggle.locator('.switch-thumb');

  await expect(toggle).toHaveAttribute('role', 'switch');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(toggle).toHaveAttribute('aria-label', 'Rely only on verified beings for signalling');
  await expect(track).toHaveCSS('border-radius', '999px');
  await expect(toggle).toHaveCSS('min-height', '36px');
  await expect(toggle).toHaveCSS('border-top-width', '0px');
  await expect(toggle).toHaveCSS('box-shadow', 'none');
  await expect(a.page.locator('.topbar .signal-toggle')).toHaveCount(0);
  await expect(a.page.locator('.signal-policy-note')).toContainText(
    'We encourage you to keep your public relay on to help the network stay connected and strong',
  );
  await expect(a.page.locator('.signal-policy-note')).toContainText(
    'but we understand if you turn it off.',
  );
  const why = a.page.getByRole('button', { name: 'read why?' });
  await expect(why).toHaveAttribute('aria-expanded', 'false');
  await why.click();
  await expect(why).toHaveAttribute('aria-expanded', 'true');
  await expect(a.page.locator('.signal-explainer')).toBeVisible();
  await expect(a.page.locator('.signal-explainer')).toContainText(
    'Every peer you connect with helps other beings find a route to one another',
  );
  await expect(a.page.locator('.signal-explainer')).toContainText(
    'No personal data passes through your browser',
  );
  await expect(a.page.locator('.signal-explainer')).toContainText(
    'photographs and voice travel only between the beings sending and receiving them',
  );
  await expect(a.page.locator('.signal-explainer')).toContainText('broader reachability');
  await why.click();
  await expect(why).toHaveAttribute('aria-expanded', 'false');
  await expect(a.page.locator('.signal-explainer')).toBeHidden();
  const offTransform = await thumb.evaluate((node) => getComputedStyle(node).transform);

  await toggle.focus();
  await a.page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(toggle).toHaveClass(/is-on/);
  await expect(track).toHaveCSS('background-color', 'rgb(111, 104, 92)');
  await expect(a.page.locator('.toast')).toContainText('Verified-only signalling on.');
  const onTransform = await thumb.evaluate((node) => getComputedStyle(node).transform);
  expect(onTransform).not.toBe(offTransform);

  await a.page.locator('.identity-chip').click();
  const modalToggle = a.page.locator('.modal .signal-toggle');
  await expect(modalToggle).toHaveAttribute('aria-checked', 'true');
  await expect(a.page.locator('.signal-policy')).toContainText('Public presence and rendezvous discovery stay open.');
  await modalToggle.click();
  await expect(modalToggle).toHaveAttribute('aria-checked', 'false');
  await a.page.locator('.modal-actions [data-action="close-modal"]').click();

  await a.page.reload();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(a.page.locator('.toast')).toContainText('Verified-only signalling on.');
  await a.page.reload();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  await a.page.locator('.identity-chip').click();
  await a.page.getByRole('button', { name: 'new mask' }).click();
  await expect.poll(async () => identityWords(a.page)).not.toBe(first);
  await expect(a.page.locator('.traffic-signalling .signal-toggle')).toHaveAttribute('aria-checked', 'false');

  const firstRow = a.page
    .locator('.mask-row')
    .filter({ hasText: first.split(' ').slice(0, 4).join(' ') });
  await firstRow.getByRole('button', { name: 'switch' }).click();
  await expect.poll(async () => identityWords(a.page)).toBe(first);
  await expect(a.page.locator('.traffic-signalling .signal-toggle')).toHaveAttribute('aria-checked', 'true');

  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('presence, channel, verification, and the unverified gate', async ({ browser }) => {
  const time = futureTime();
  const a = await openPage(browser);
  const b = await openPage(browser);
  await expectLive(a.page);
  await expectLive(b.page);
  const aWords = await identityWords(a.page);
  const bWords = await identityWords(b.page);

  await expect(beingRow(a.page, bWords)).toBeVisible();
  await expect(beingRow(b.page, aWords)).toBeVisible();

  for (const [page, words] of [
    [a.page, bWords],
    [b.page, aWords],
  ] as const) {
    const route = beingRow(page, words).locator('.being-route');
    await expect(route).toHaveText(/^(?:direct(?: · (?:v4|v6|hidden))?|relay)$/);
    await expect(route).toHaveAttribute('title', /^connected (?:directly|through relay)/);
  }

  const channel = await createChannel(a.page, time);
  await openChannel(b.page, channel);
  await expect(beingRow(b.page, aWords)).toBeVisible();
  const headerActions = b.page.locator('.channel-actions');
  await expect(headerActions.getByRole('button', { name: 'join now', exact: true })).toBeVisible();
  await expect(headerActions.getByRole('button', { name: 'set rendezvous', exact: true })).toBeVisible();
  await announce(b.page, time);
  await expect(headerActions.getByRole('button', { name: 'join now', exact: true })).toHaveCount(0);

  await expect(beingRow(a.page, bWords)).toBeVisible();
  await expect(beingRow(a.page, bWords).getByRole('button', { name: 'send photo' })).toHaveCount(0);
  await expect(beingRow(a.page, bWords).getByRole('button', { name: 'verify' })).toBeVisible();

  await verify(a.page, bWords);
  await verify(b.page, aWords);

  const sendPhoto = beingRow(a.page, bWords).getByRole('button', { name: 'send photo' });
  const openVoice = beingRow(a.page, bWords).getByRole('button', { name: 'open voice' });
  await expect(sendPhoto).toBeVisible();
  await expect(openVoice).toBeVisible();
  await expect(sendPhoto).toHaveClass('small ghost');
  await expect(openVoice).toHaveClass('small ghost');
  await expect(sendPhoto).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(openVoice).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(beingRow(a.page, bWords)).toContainText('✓ verified');

  await a.context.close();
  await b.context.close();
});

test('join now appears at the top until the active mask announces a time', async ({ browser }) => {
  const a = await openPage(browser);
  const b = await openPage(browser);
  await expectLive(a.page);
  await expectLive(b.page);
  const channel = await createChannel(a.page, futureTime());
  await openChannel(b.page, channel);
  const headerActions = b.page.locator('.channel-actions');
  const join = headerActions.getByRole('button', { name: 'join now', exact: true });
  const setRendezvous = headerActions.getByRole('button', { name: 'set rendezvous', exact: true });
  await expect(join).toBeVisible();
  await expect(join).toHaveCSS('text-decoration-line', 'underline');
  await expect(setRendezvous).toBeVisible();

  const currentTime = await b.page.evaluate(() => {
    const date = new Date();
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  });
  await join.click();
  await expect(b.page.locator('.modal')).toHaveCount(0);
  await expect(b.page.locator('.own-announcements')).toContainText(currentTime);
  await expect(join).toHaveCount(0);
  await expect(setRendezvous).toBeVisible();

  await setRendezvous.click();
  await expect(b.page.getByRole('heading', { name: 'Set a time here' })).toBeVisible();
  await b.page.getByRole('button', { name: 'cancel' }).click();
  await a.context.close();
  await b.context.close();
});

test('channel actions explain setting a rendezvous and pinning a gathering circle', async ({ browser }) => {
  const a = await openPage(browser);
  await createChannel(a.page, futureTime());
  const headerActions = a.page.locator('.channel-actions');
  const setRendezvous = headerActions.getByRole('button', { name: 'set rendezvous', exact: true });
  const timeInfo = headerActions.getByRole('button', { name: 'About set rendezvous' });
  const timeNote = a.page.locator('#channel-info-time');
  const pin = headerActions.getByRole('button', { name: 'pin to gathering circle', exact: true });
  const pinInfo = headerActions.getByRole('button', { name: 'About pin to gathering circle' });
  const pinNote = a.page.locator('#channel-info-pin');

  await expect(setRendezvous).toHaveCSS('text-decoration-line', 'underline');
  await expect(timeInfo).toHaveAttribute('aria-expanded', 'false');
  await expect(timeNote).toBeHidden();
  await expect(pin).toBeVisible();
  await expect(pinInfo).toHaveAttribute('aria-expanded', 'false');
  await expect(pinNote).toBeHidden();

  await setRendezvous.hover();
  await expect(timeNote).toBeVisible();
  await expect(timeNote).toContainText('three minutes after that time');
  await a.page.mouse.move(0, 0);
  await expect(timeNote).toBeHidden();

  await timeInfo.click();
  await expect(timeInfo).toHaveAttribute('aria-expanded', 'true');
  await expect(timeNote).toBeVisible();
  await expect(timeNote).toContainText('You can set more than one.');
  await expect(a.page.locator('.modal')).toHaveCount(0);
  await timeInfo.click();
  await expect(timeInfo).toHaveAttribute('aria-expanded', 'false');
  await expect(timeNote).toBeHidden();

  await pin.hover();
  await expect(pinNote).toBeVisible();
  await expect(timeNote).toBeHidden();
  await a.page.mouse.move(0, 0);
  await expect(pinNote).toBeHidden();

  await pinInfo.click();
  await expect(pinInfo).toHaveAttribute('aria-expanded', 'true');
  await expect(pinNote).toBeVisible();
  await expect(pinNote).toContainText('A gathering circle is a channel you keep close.');
  await expect(pinNote).toContainText('Its label stays in this browser.');
  await expect(timeNote).toBeHidden();
  await expect(a.page.locator('.modal')).toHaveCount(0);

  await a.page.locator('.channel-title h1').click();
  await expect(pinNote).toBeHidden();
  await expect(pinInfo).toHaveAttribute('aria-expanded', 'false');

  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('channel navigation is a separate, clear row aligned to the content edge', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  await createChannel(a.page, futureTime());

  const nav = a.page.getByRole('navigation', { name: 'Rendezvous navigation' });
  const back = nav.getByRole('button', { name: 'back to landing' });
  await expect(nav).toBeVisible();
  await expect(back).toBeVisible();
  await expect(a.page.locator('.channel-head .back')).toHaveCount(0);
  await expect(a.page.locator('.channel-head .channel-actions')).toBeVisible();

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await a.page.setViewportSize(viewport);
    await expect(back).toHaveCSS('color', 'rgb(75, 70, 61)');

    const layout = await a.page.evaluate(() => {
      const channel = document.querySelector('.channel')!.getBoundingClientRect();
      const nav = document.querySelector('.channel-nav')!.getBoundingClientRect();
      const head = document.querySelector('.channel-head')!.getBoundingClientRect();
      const back = document.querySelector('.channel-nav .back')!;
      const backBox = back.getBoundingClientRect();
      return {
        contentLeft: channel.left,
        backLeft: backBox.left,
        navBottom: nav.bottom,
        headTop: head.top,
        backHeight: backBox.height,
      };
    });

    expect(layout.navBottom).toBeLessThanOrEqual(layout.headTop);
    expect(Math.abs(layout.backLeft - layout.contentLeft)).toBeLessThanOrEqual(1);
    expect(layout.backHeight).toBeGreaterThanOrEqual(viewport.width <= 820 ? 44 : 36);
  }

  await back.click();
  await expect(a.page.locator('.landing')).toBeVisible();

  await a.context.close();
});

test('relay counters show persisted all-time, today, and daily totals', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  await a.page.evaluate(async () => {
    const request = indexedDB.open('rdz');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const key = (value: Date): string =>
      `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('relayCounter', 'readwrite');
      tx.objectStore('relayCounter').put({
        id: 'browser',
        total: 42,
        days: { [key(today)]: 7, [key(yesterday)]: 35 },
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await a.page.reload();
  await expect(a.page.locator('.live')).toHaveText('off');
  await expect(a.page.locator('.traffic-stream-alltime strong')).toHaveText('42');

  await a.page.locator('.traffic-stream').click();
  const breakdown = a.page.locator('.relay-breakdown');
  const peer = breakdown
    .locator('.relay-card')
    .filter({ has: a.page.getByRole('heading', { name: 'this peer' }) });
  await expect(peer.locator('.relay-total strong')).toHaveText('42');
  await expect(peer.locator('.relay-today strong')).toHaveText('7');
  await expect(peer.locator('.relay-day-name')).toHaveCount(2);
  await expect(peer.locator('.relay-day-name').nth(0)).toHaveText('today');
  await expect(peer.locator('.relay-day-name').nth(1)).toHaveText('yesterday');
  await expect(peer.locator('.relay-day-count').nth(0)).toHaveText('7');
  await expect(peer.locator('.relay-day-count').nth(1)).toHaveText('35');

  const seed = breakdown.locator('.relay-card.is-seed');
  await expect(seed).toContainText('not connected');
  await expect(seed).toContainText('headless relay');
  await expect(seed.locator('.relay-total strong')).toHaveCount(0);

  await a.page.getByRole('button', { name: 'clear' }).click();
  await expect(peer.locator('.relay-total strong')).toHaveText('42');
  await a.page.reload();
  await expect(a.page.locator('.traffic-stream-alltime strong')).toHaveText('42');
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('the traffic page shows the connected seed peer counters', async ({ browser }) => {
  const a = await openPage(browser);
  await expectLive(a.page);
  await a.page.locator('.traffic-stream').click();
  const seed = a.page.locator('.relay-card.is-seed');
  await expect(seed).toContainText('seed peer');
  await expect(seed).toContainText('headless relay');
  await expect(seed.locator('.relay-total strong')).toBeVisible({ timeout: 30_000 });
  await expect(seed).toContainText('all time');
  await expect(seed).toContainText('today');
  await expect(seed).toContainText('observed');
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('browser back and forward follow channel and traffic navigation', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  await createChannel(a.page, futureTime());

  await a.page.goBack();
  await expect(a.page.locator('.landing')).toBeVisible();
  await expect(a.page.locator('.channel')).toHaveCount(0);

  await a.page.goForward();
  await expect(a.page.locator('.channel-title')).toBeVisible();

  await a.page.getByRole('button', { name: 'back to landing' }).click();
  await expect(a.page.locator('.landing')).toBeVisible();

  await a.page.goForward();
  await expect(a.page.locator('.channel-title')).toBeVisible();

  await a.page.getByRole('navigation', { name: 'Rendezvous navigation' }).getByRole('button', { name: 'back to landing' }).click();
  await expect(a.page.locator('.landing')).toBeVisible();

  await a.page.locator('.traffic-stream').click();
  await expect(a.page.locator('.traffic-page')).toBeVisible();

  await a.page.goBack();
  await expect(a.page.locator('.landing')).toBeVisible();

  await a.page.goForward();
  await expect(a.page.locator('.traffic-page')).toBeVisible();

  await a.page.getByRole('navigation', { name: 'Traffic navigation' }).getByRole('button', { name: /back/i }).click();
  await expect(a.page.locator('.landing')).toBeVisible();
  await expect(a.page.locator('.traffic-page')).toHaveCount(0);

  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('image consent, direct transfer, save, dismiss, reuse, and decline', async ({ browser }, testInfo) => {
  const { a, b, aWords, bWords } = await setupPair(browser);
  const file = testInfo.outputPath('one.png');
  writeFileSync(file, PNG);
  const senderEmoji = (await beingRow(b.page, aWords).locator('.being-emoji').innerText()).trim();

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);

  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  const offer = b.page.locator('.offer');
  const offerSize = offer.locator('.offer-size');
  await expect(offerSize).toHaveText(/^\d+(\.\d+)? (B|KB|MB)$/);
  await expect(offerSize).not.toContainText('verified');
  await expect(offer.locator('.offer-emoji')).toContainText(senderEmoji);
  await expect(offer.locator('.offer-being')).toContainText('✓ verified');
  await expect(offer.locator('.offer-verification .verified-check')).toHaveText('✓');
  const senderLayout = await offer.evaluate((row) => {
    const being = row.querySelector<HTMLElement>('.offer-being')!;
    const words = being.querySelector<HTMLElement>('strong')!;
    const verification = being.querySelector<HTMLElement>('.offer-verification')!;
    const size = row.querySelector<HTMLElement>('.offer-size')!;
    const wordsBox = words.getBoundingClientRect();
    const verificationBox = verification.getBoundingClientRect();
    const sizeBox = size.getBoundingClientRect();
    return {
      sameLine: Math.abs(wordsBox.top - verificationBox.top) < 2,
      verificationAfterWords: verificationBox.left >= wordsBox.right - 1,
      sizeBelowBeing: sizeBox.top >= being.getBoundingClientRect().bottom - 1,
    };
  });
  expect(senderLayout).toEqual({
    sameLine: true,
    verificationAfterWords: true,
    sizeBelowBeing: true,
  });
  await expect(b.page.locator('.offer img')).toHaveCount(0);
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  const receivedImage = b.page.locator('img.received-image');
  await expect(receivedImage).toBeVisible();
  await expect(b.page.getByRole('heading', { name: 'photo preview' })).toBeVisible();
  await expect(receivedImage).toHaveClass(/is-blurred/);
  await expect(receivedImage).toHaveCSS('filter', /blur\(/);
  await expect(b.page.locator('a[download]')).toHaveCount(0);
  await b.page.getByRole('button', { name: 'remove blur' }).click();
  await expect(receivedImage).not.toHaveClass(/is-blurred/);
  await expect(receivedImage).toHaveCSS('filter', 'none');
  await expect(b.page.getByRole('heading', { name: 'image', exact: true })).toBeVisible();
  await expect(b.page.locator('a[download]')).toBeVisible();
  await b.page.getByRole('button', { name: 'dismiss', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toHaveCount(0);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await expect(a.page.getByRole('button', { name: /reuse last image/ })).toBeVisible();
  await a.page.getByRole('button', { name: /reuse last image/ }).click();
  await expect(b.page.getByRole('button', { name: 'decline', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'decline', exact: true }).click();
  await expect(a.page.getByText('The image was declined.')).toBeVisible();

  await a.context.close();
  await b.context.close();
});

test('direct photo and voice work from a verified being without a channel', async ({ browser }, testInfo) => {
  const { a, b, aWords, bWords } = await setupDirectPair(browser);
  const file = testInfo.outputPath('direct.png');
  writeFileSync(file, PNG);
  const aEmoji = (await beingRow(b.page, aWords).locator('.being-emoji').innerText()).trim();

  await beingRow(a.page, bWords).locator('.being-main').click();
  await expect(a.page.locator('.modal')).toContainText('✓ Verified being');
  await a.page.getByRole('button', { name: 'send photo' }).click();
  await expect(a.page.getByText('A direct photo request. No rendezvous is involved.')).toBeVisible();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);

  await expect(b.page.locator('.request-toast')).toContainText('photo request');
  await expect(b.page.locator('.request-toast')).toContainText('direct');
  await expect(b.page.locator('.request-toast')).toContainText(aEmoji);
  await expect(b.page.locator('.pending-requests')).toHaveAttribute(
    'aria-label',
    '1 pending request',
  );
  await b.page.locator('.pending-requests').click();
  const request = b.page.locator('.request-row');
  await expect(request).toHaveCount(1);
  await expect(request).toContainText('direct');
  await expect(request).toContainText(aWords.split(' ').slice(0, 4).join(' '));
  await request.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toBeVisible();
  await expect(b.page.locator('.pending-requests')).toHaveCount(0);
  await b.page.getByRole('button', { name: 'dismiss', exact: true }).click();

  await beingRow(a.page, bWords).locator('.being-main').click();
  await a.page.getByRole('button', { name: 'open voice' }).click();
  await expect(b.page.locator('.request-toast')).toContainText('voice request');
  await expect(b.page.locator('.pending-requests')).toHaveAttribute(
    'aria-label',
    '1 pending request',
  );
  await b.page.locator('.pending-requests').click();
  await expect(b.page.locator('.request-row')).toContainText('voice · no time limit');
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(a.page.locator('.audio-panel')).toBeVisible();
  await expect(b.page.locator('.audio-panel')).toBeVisible();
  await a.page.getByRole('button', { name: 'end', exact: true }).click();
  await expect(a.page.locator('.audio-panel')).toHaveCount(0);

  await a.context.close();
  await b.context.close();
});

test('a pinned channel request is listed from the landing page by its circle label', async ({ browser }, testInfo) => {
  const { a, b, bWords } = await setupPair(browser);
  const file = testInfo.outputPath('pinned.png');
  writeFileSync(file, PNG);

  await b.page.getByRole('button', { name: 'pin to gathering circle', exact: true }).click();
  await b.page.locator('form[data-form="pin"] input[name="label"]').fill('Gym');
  await b.page.getByRole('button', { name: 'pin', exact: true }).click();
  await expect(b.page.locator('.dock-item[title="Gym"]')).toBeVisible();

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);
  await expect(b.page.locator('.request-toast')).toContainText('photo request');

  await b.page.getByRole('button', { name: /back to landing/i }).click();
  await expect(b.page.locator('.pending-requests')).toHaveAttribute(
    'aria-label',
    '1 pending request',
  );
  await b.page.locator('.pending-requests').click();
  const request = b.page.locator('.request-row');
  await expect(request).toContainText('Gym');
  await expect(request.locator('.request-origin')).toContainText('Gym');
  await request.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toBeVisible();

  await a.context.close();
  await b.context.close();
});

test('a photo transfer can be cancelled by either side', async ({ browser }, testInfo) => {
  const { a, b, bWords } = await setupPair(browser);
  const file = testInfo.outputPath('cancel.png');
  const body = Buffer.alloc(4 * 1024 * 1024);
  PNG.copy(body);
  writeFileSync(file, body);

  // Sender cancels while the offer is waiting.
  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await expect(a.page.locator('.progress-panel').getByRole('button', { name: 'cancel' })).toBeVisible();
  await a.page.locator('.progress-panel').getByRole('button', { name: 'cancel' }).click();
  await expect(a.page.locator('.toast')).toContainText('Image transfer cancelled.');
  await expect(b.page.locator('.toast')).toContainText('The sender cancelled the transfer.');
  await expect(b.page.locator('.offer')).toHaveCount(0);

  // Recipient cancels after accepting, while the direct connection is starting.
  // Hold binary chunks in the sender so the progress row stays active long
  // enough to exercise the recipient's cancel control deterministically.
  await a.page.evaluate(() => {
    const originalSend = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: string | ArrayBuffer | ArrayBufferView) {
      if (typeof data !== 'string') return;
      originalSend.call(this, data);
    };
  });
  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: /reuse last image/ }).click();
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('.progress-panel').getByRole('button', { name: 'cancel' })).toBeVisible();
  await b.page.locator('.progress-panel').getByRole('button', { name: 'cancel' }).click();
  await expect(b.page.locator('.toast')).toContainText('Image transfer cancelled.');
  await expect(a.page.locator('.toast')).toContainText('The recipient cancelled the transfer.');
  await expect(a.page.locator('.progress-panel')).toHaveCount(0);
  await expect(b.page.locator('.progress-panel')).toHaveCount(0);

  await a.context.close();
  await b.context.close();
});

test('a wide coarse-pointer screen keeps the scrollable received-photo dialog', async ({ browser }, testInfo) => {
  const a = await openPage(browser);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  const b = { context, page: await context.newPage(), errors: [] as string[] };
  b.page.on('pageerror', (error) => b.errors.push(error.message));
  await b.page.goto('/internet/');
  await expectLive(a.page);
  await expectLive(b.page);
  expect(await b.page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(false);
  const aWords = await identityWords(a.page);
  const bWords = await identityWords(b.page);
  const time = futureTime();
  const channel = await createChannel(a.page, time);
  await openChannel(b.page, channel);
  await announce(b.page, time);
  await expect(beingRow(a.page, bWords)).toBeVisible();
  await verify(a.page, bWords);
  await verify(b.page, aWords);

  const file = testInfo.outputPath('wide-touch.png');
  writeFileSync(file, PNG);
  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toBeVisible();
  await expect(b.page.locator('.image-viewer-backdrop.desktop')).toHaveCount(0);
  await expect(b.page.locator('.image-viewer .modal-actions')).toBeInViewport();
  expect(
    await b.page.evaluate(() => getComputedStyle(document.documentElement).overflow),
  ).toBe('visible');
  expect(b.errors).toEqual([]);

  await a.context.close();
  await b.context.close();
});

test('a received landscape photo fits every desktop viewport with its actions visible', async ({ browser }, testInfo) => {
  const { a, b, aWords, bWords } = await setupPair(browser);
  expect(await b.page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true);
  const file = testInfo.outputPath('desktop-landscape.png');
  writeFileSync(file, LANDSCAPE_PNG);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toBeVisible();
  await expect(b.page.locator('.image-viewer-backdrop.desktop')).toBeVisible();
  await expect
    .poll(() =>
      b.page.locator('.received-image').evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);

  await b.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const scrollPosition = await b.page.evaluate(() => window.scrollY);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 600 },
    { width: 821, height: 500 },
    { width: 821, height: 320 },
  ]) {
    await b.page.setViewportSize(viewport);
    await expect
      .poll(() =>
        b.page.locator('.received-image').evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);

    const layout = await b.page.evaluate(() => {
      const image = document.querySelector<HTMLImageElement>('.received-image')!;
      const viewport = document.querySelector<HTMLElement>('.received-image-viewport')!;
      const dialog = document.querySelector<HTMLElement>('.image-viewer')!;
      const masthead = document.querySelector<HTMLElement>('.masthead')!;
      const imageBox = image.getBoundingClientRect();
      const viewportBox = viewport.getBoundingClientRect();
      const actions = [...dialog.querySelectorAll<HTMLElement>('.modal-actions a, .modal-actions button')].map(
        (element) => {
          const box = element.getBoundingClientRect();
          return {
            left: box.left,
            top: box.top,
            right: box.right,
            bottom: box.bottom,
          };
        },
      );
      return {
        rootOverflow: getComputedStyle(document.documentElement).overflow,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        verticalOverflow: document.documentElement.scrollHeight > window.innerHeight + 1,
        dialogOverflow: getComputedStyle(dialog).overflow,
        dialogScroll: dialog.scrollHeight > dialog.clientHeight + 1,
        viewportScroll: viewport.scrollHeight > viewport.clientHeight + 1,
        mastheadBottom: masthead.getBoundingClientRect().bottom,
        dialogTop: dialog.getBoundingClientRect().top,
        dialogBottom: dialog.getBoundingClientRect().bottom,
        image: {
          width: imageBox.width,
          height: imageBox.height,
          left: imageBox.left,
          right: imageBox.right,
          top: imageBox.top,
          bottom: imageBox.bottom,
        },
        viewport: {
          width: viewportBox.width,
          height: viewportBox.height,
        },
        actions,
      };
    });

    expect(layout.verticalOverflow).toBe(false);
    expect(layout.rootOverflow).toBe('hidden');
    expect(layout.horizontalOverflow).toBe(false);
    expect(layout.dialogOverflow).toBe('hidden');
    expect(layout.dialogScroll).toBe(false);
    expect(layout.viewportScroll).toBe(false);
    expect(
      await b.page.locator('.received-image').evaluate((image: HTMLImageElement) => getComputedStyle(image).objectFit),
    ).toBe('contain');
    expect(layout.dialogTop).toBeGreaterThanOrEqual(layout.mastheadBottom);
    expect(layout.dialogBottom).toBeLessThanOrEqual(viewport.height);
    expect(layout.image.width).toBeGreaterThan(0);
    expect(layout.image.height).toBeGreaterThan(0);
    expect(layout.image.width).toBeLessThanOrEqual(layout.viewport.width + 1);
    expect(layout.image.height).toBeLessThanOrEqual(layout.viewport.height + 1);
    expect(layout.image.left).toBeGreaterThanOrEqual(0);
    expect(layout.image.right).toBeLessThanOrEqual(viewport.width);
    expect(layout.image.top).toBeGreaterThanOrEqual(0);
    expect(layout.image.bottom).toBeLessThanOrEqual(viewport.height);
    for (const action of layout.actions) {
      expect(action.left).toBeGreaterThanOrEqual(0);
      expect(action.right).toBeLessThanOrEqual(viewport.width);
      expect(action.top).toBeGreaterThanOrEqual(0);
      expect(action.bottom).toBeLessThanOrEqual(viewport.height);
    }
    expect(await b.page.evaluate(() => window.scrollY)).toBe(scrollPosition);
  }

  await b.page.getByRole('button', { name: 'dismiss', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toHaveCount(0);
  await expect.poll(() => b.page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('visible');
  expect(await b.page.evaluate(() => window.scrollY)).toBe(scrollPosition);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: /reuse last image/ }).click();
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expect(b.page.locator('img.received-image')).toBeVisible();
  await b.page.locator('[data-action="back"]').evaluate((button: HTMLButtonElement) => button.click());
  await expect(b.page.locator('img.received-image')).toHaveCount(0);
  await expect.poll(() => b.page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('visible');
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);

  await a.context.close();
  await b.context.close();
});

test('an Android photo travels from a phone-sized sender to a desktop', async ({ browser }, testInfo) => {
  const { a, b, bWords } = await setupPair(browser, true);
  const file = testInfo.outputPath('phone.png');
  writeFileSync(file, PORTRAIT_PNG);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);

  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expectPortraitPhoto(b.page);
  await expect(a.page.locator('.progress-panel')).toHaveCount(0, { timeout: 15_000 });
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);

  await a.context.close();
  await b.context.close();
});

test('an Android photo transfers when native and legacy blob reading fail', async ({ browser }, testInfo) => {
  const { a, b, bWords } = await setupPair(browser, true);
  await a.page.evaluate(() => {
    Blob.prototype.arrayBuffer = function () {
      return Promise.reject(new DOMException('The selected file is unavailable.', 'NotReadableError'));
    };
    Object.defineProperty(window, 'FileReader', {
      configurable: true,
      value: class extends EventTarget {
        result = null;
        error = new DOMException('The selected file is unavailable.', 'NotReadableError');

        readAsArrayBuffer(): void {
          this.dispatchEvent(new Event('error'));
        }
      },
    });
  });
  const file = testInfo.outputPath('phone-fallback.png');
  const body = Buffer.alloc(2 * 1024 * 1024);
  PORTRAIT_PNG.copy(body);
  writeFileSync(file, body);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);

  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();
  await expectPortraitPhoto(b.page, false);
  await expect(a.page.locator('.progress-panel')).toHaveCount(0, { timeout: 15_000 });
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);

  await a.context.close();
  await b.context.close();
});

test('uncapped audio request, consent, live panel, and end', async ({ browser }) => {
  const { a, b, aWords, bWords } = await setupPair(browser);
  const aEmoji = (await beingRow(b.page, aWords).locator('.being-emoji').innerText()).trim();
  const bEmoji = (await beingRow(a.page, bWords).locator('.being-emoji').innerText()).trim();

  await beingRow(a.page, bWords).getByRole('button', { name: 'open voice' }).click();
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await expect(b.page.locator('.offer .offer-emoji')).toContainText(aEmoji);
  await expect(b.page.locator('.offer-being strong')).toContainText(aWords.split(' ').slice(0, 4).join(' '));
  await expect(b.page.locator('.offer-being .offer-verification')).toContainText('✓ verified');
  await expect(b.page.locator('.offer-duration')).toHaveText('no time limit');
  await expect(b.page.locator('.offer-duration')).not.toContainText('verified');
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();

  await expect(a.page.locator('.audio-panel')).toBeVisible();
  await expect(b.page.locator('.audio-panel')).toBeVisible();
  await expect(a.page.locator('.audio-panel .being-emoji')).toHaveText(bEmoji);
  await expect(b.page.locator('.audio-panel .being-emoji')).toHaveText(aEmoji);
  await expect(a.page.locator('.audio-panel')).toContainText('live');
  await expect(a.page.locator('.audio-panel')).toContainText('voice · no time limit');
  await expect(a.page.locator('.pink-bar')).toHaveCount(0);

  await a.page.getByRole('button', { name: 'end', exact: true }).click();
  await expect(a.page.locator('.audio-panel')).toHaveCount(0);
  await expect(b.page.locator('.audio-panel')).toHaveCount(0);
  await expect(b.page.locator('.toast')).toContainText(
    'The other person ended the voice conversation.',
  );

  await a.context.close();
  await b.context.close();
});

test('declining a voice request tells the requester', async ({ browser }) => {
  const { a, b, bWords } = await setupPair(browser);

  await beingRow(a.page, bWords).getByRole('button', { name: 'open voice' }).click();
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'decline', exact: true }).click();

  await expect(a.page.locator('.toast')).toContainText('The voice request was declined.');
  await expect(a.page.locator('.audio-panel')).toHaveCount(0);
  await expect(b.page.locator('.audio-panel')).toHaveCount(0);

  await a.context.close();
  await b.context.close();
});

test('a phone clock ahead does not strand the voice call', async ({ browser }) => {
  const { a, b, bWords } = await setupPair(browser);
  await b.page.clock.install({ time: Date.now() + 30_000 });

  await beingRow(a.page, bWords).getByRole('button', { name: 'open voice' }).click();
  await expect(b.page.getByRole('button', { name: 'accept', exact: true })).toBeVisible();
  await b.page.getByRole('button', { name: 'accept', exact: true }).click();

  await expect(a.page.locator('.audio-panel')).toContainText('live');
  await expect(b.page.locator('.audio-panel')).toContainText('live');

  await a.page.getByRole('button', { name: 'end', exact: true }).click();
  await expect(a.page.locator('.audio-panel')).toHaveCount(0);
  await expect(b.page.locator('.audio-panel')).toHaveCount(0);

  await a.context.close();
  await b.context.close();
});

test('the app starts without a seed and reports offline honestly', async ({ browser }) => {
  const a = await openPage(browser, '?seed=off');
  await expect(a.page.locator('.live')).toHaveText('off');
  await expect(a.page.getByRole('heading', { name: 'The Internet is Here' })).toBeVisible();
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('pin a channel, filter by its local label, and reopen from the dock', async ({ browser }) => {
  const { a, b } = await setupPair(browser);

  await a.page.getByRole('button', { name: 'pin to gathering circle', exact: true }).click();
  await a.page.locator('input[name=label]').fill('moon circle');
  await a.page.getByRole('button', { name: 'pin', exact: true }).click();
  await expect(a.page.locator('.dock-item')).toHaveCount(1);

  await a.page.getByRole('button', { name: /landing/ }).click();
  await expect(a.page.locator('.filter-icon')).toBeVisible();
  await a.page.locator('#filter').fill('moon');
  await expect(a.page.locator('.channel-card').filter({ hasText: 'moon circle' })).toBeVisible();

  await a.page.locator('.dock-item').click();
  await expect(a.page.locator('.channel-title')).toBeVisible();

  await a.context.close();
  await b.context.close();
});

test('verification and pinned circles survive a reload', async ({ browser }) => {
  const { a, b, bWords } = await setupPair(browser);

  await a.page.getByRole('button', { name: 'pin to gathering circle', exact: true }).click();
  await a.page.locator('input[name=label]').fill('persisted circle');
  await a.page.getByRole('button', { name: 'pin', exact: true }).click();
  await a.page.getByRole('button', { name: /landing/ }).click();
  await expect(beingRow(a.page, bWords)).toContainText('verified');

  await a.page.reload();
  await expect(a.page.locator('.live')).toHaveText('live');
  await expect(beingRow(a.page, bWords)).toContainText('verified');
  await expect(a.page.locator('.dock-item')).toHaveCount(1);

  await a.context.close();
  await b.context.close();
});

test('a GOING announcement leaves the channel three minutes after its time', async ({ browser }) => {
  const time = futureTime();
  const base = Date.now();
  const aContext = await browser.newContext();
  const aPage = await aContext.newPage();
  await aPage.clock.install({ time: base });
  await aPage.clock.pauseAt(base);
  await aPage.goto('/internet/');
  await aPage.waitForTimeout(1_000);
  await aPage.clock.fastForward(1_000);
  await expect(aPage.locator('.live')).toHaveText('live');

  const bContext = await browser.newContext();
  const bPage = await bContext.newPage();
  await bPage.clock.install({ time: base });
  await bPage.clock.pauseAt(base);
  await bPage.goto('/internet/');
  await bPage.waitForTimeout(1_000);
  await bPage.clock.fastForward(1_000);
  await expect(bPage.locator('.live')).toHaveText('live');

  const channel = await createChannel(aPage, time);
  await expect
    .poll(async () => {
      await bPage.clock.fastForward(250);
      return bPage.locator('.channel-card').count();
    })
    .toBeGreaterThan(0);
  await openChannel(bPage, channel);
  // Put A's clock slightly ahead so B's later messages still fall within the
  // one-minute skew allowance while B still accepts A's earlier GOING.
  await aPage.clock.fastForward(10_000);
  await announce(bPage, time);
  await expect
    .poll(async () => {
      await aPage.clock.fastForward(250);
      return aPage.locator('.time-group').count();
    })
    .toBe(1);

  await aPage.clock.fastForward(3 * 60 * 60 * 1000 + 4 * 60 * 1000);
  const currentTime = await aPage.evaluate(() => {
    const date = new Date();
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  });
  await aPage.locator('.channel-actions').getByRole('button', { name: 'join now', exact: true }).click();
  await expect(aPage.locator('.modal')).toHaveCount(0);
  await expect(aPage.locator('.time-group')).toHaveCount(0);
  await expect(aPage.locator('.own-announcements')).toBeVisible();
  await expect(aPage.locator('.own-announcement strong')).toHaveText(currentTime);
  await expect(aPage.getByText('No one else has announced a time here yet.')).toBeVisible();

  await aContext.close();
  await bContext.close();
});

test('a recipient can hold multiple image offers at once', async ({ browser }, testInfo) => {
  const time = futureTime();
  const a = await openPage(browser);
  const b = await openPage(browser);
  const c = await openPage(browser);
  const aWords = await identityWords(a.page);
  const bWords = await identityWords(b.page);
  const cWords = await identityWords(c.page);
  const channel = await createChannel(a.page, time);
  await openChannel(b.page, channel);
  await announce(b.page, time);
  await openChannel(c.page, channel);
  await announce(c.page, time);

  await expect(beingRow(a.page, bWords)).toBeVisible();
  await expect(beingRow(a.page, cWords)).toBeVisible();
  await verify(a.page, bWords);
  await verify(a.page, cWords);
  await verify(b.page, aWords);
  await verify(b.page, cWords);
  await verify(c.page, bWords);

  const file = testInfo.outputPath('one.png');
  writeFileSync(file, PNG);

  await beingRow(a.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await a.page.getByRole('button', { name: 'choose image' }).click();
  await a.page.locator('input[type=file]').setInputFiles(file);

  await beingRow(c.page, bWords).getByRole('button', { name: 'send photo' }).click();
  await c.page.getByRole('button', { name: 'choose image' }).click();
  await c.page.locator('input[type=file]').setInputFiles(file);

  await expect(b.page.locator('.offers .offer')).toHaveCount(2);
  await expect(b.page.locator('.offers .offer').first()).toContainText('verified');

  await b.page.getByRole('button', { name: 'accept', exact: true }).first().click();
  await expect(b.page.locator('img.received-image')).toBeVisible();
  await b.page.getByRole('button', { name: 'dismiss', exact: true }).click();
  await b.page.getByRole('button', { name: 'decline', exact: true }).first().click();

  await a.context.close();
  await b.context.close();
  await c.context.close();
});

test('application messages travel only over the WebRTC mesh', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const frames: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', (event) => {
      if (typeof event.payload === 'string') frames.push(event.payload);
    });
    socket.on('framereceived', (event) => {
      if (typeof event.payload === 'string') frames.push(event.payload);
    });
  });

  await page.goto('/internet/');
  await expectLive(page);
  await createChannel(page, futureTime());
  await page.waitForTimeout(500);

  const types = frames
    .map((frame) => {
      try {
        return (JSON.parse(frame) as { type?: string }).type ?? '';
      } catch {
        return '';
      }
    })
    .filter(Boolean);

  expect(types).toContain('bootstrap-offer');
  expect(types).toContain('bootstrap-answer');
  expect(types.every((type) => type.startsWith('bootstrap-'))).toBe(true);
  expect(types.some((type) => type === 'PING' || type === 'GOING' || type === 'SIGNAL')).toBe(false);

  await context.close();
});

test('the seed is a headless WebRTC peer and counts as a live peer', async ({ browser, request }) => {
  const a = await openPage(browser);
  await expectLive(a.page);

  await expect
    .poll(async () => {
      const health = (await (await request.get('/health')).json()) as {
        sessions: number;
        peers: number;
      };
      return health.peers;
    })
    .toBeGreaterThanOrEqual(1);

  const health = (await (await request.get('/health')).json()) as {
    sessions: number;
    peers: number;
  };
  expect(health.sessions).toBeGreaterThanOrEqual(1);
  expect(health.peers).toBeGreaterThanOrEqual(1);

  await a.context.close();
});

test('multiple masks: create, switch, persist, and remove', async ({ browser }) => {
  const a = await openPage(browser);
  const first = await identityWords(a.page);

  await a.page.locator('.identity-chip').click();
  await expect(a.page.getByRole('heading', { name: 'Masks' })).toBeVisible();
  await expect(a.page.locator('.mask-row')).toHaveCount(1);

  await a.page.getByRole('button', { name: 'new mask' }).click();
  await expect(a.page.locator('.mask-row')).toHaveCount(2);
  await expect(a.page.locator('.mask-row.is-active')).toHaveCount(1);
  const second = await identityWords(a.page);
  expect(second).not.toBe(first);
  await expectLive(a.page);

  const firstRow = a.page
    .locator('.mask-row')
    .filter({ hasText: first.split(' ').slice(0, 4).join(' ') });
  await firstRow.getByRole('button', { name: 'switch' }).click();
  await expect.poll(async () => identityWords(a.page)).toBe(first);
  await expect(a.page.locator('.mask-row.is-active')).toHaveCount(1);
  await expectLive(a.page);

  await a.page.reload();
  await expectLive(a.page);
  expect(await identityWords(a.page)).toBe(first);

  await a.page.locator('.identity-chip').click();
  await expect(a.page.locator('.mask-row')).toHaveCount(2);
  await a.page.locator('.mask-row.is-active').getByRole('button', { name: 'remove' }).click();
  await expect(a.page.locator('.mask-row')).toHaveCount(1);
  await expect.poll(async () => identityWords(a.page)).toBe(second);
  await expectLive(a.page);

  await a.page.locator('.mask-row').getByRole('button', { name: 'remove' }).click();
  await expect.poll(async () => identityWords(a.page)).not.toBe(second);
  await expect(a.page.locator('.mask-row')).toHaveCount(1);
  const third = await identityWords(a.page);
  expect([first, second]).not.toContain(third);

  await a.context.close();
});

test('verification is scoped to the active mask', async ({ browser }) => {
  const { a, b, aWords, bWords } = await setupPair(browser);
  await expect(beingRow(a.page, bWords)).toContainText('verified');

  await a.page.locator('.identity-chip').click();
  await a.page.getByRole('button', { name: 'new mask' }).click();
  await expect.poll(async () => identityWords(a.page)).not.toBe(aWords);
  const newWords = await identityWords(a.page);

  await expect(beingRow(a.page, bWords)).toContainText('not verified');
  await expect(beingRow(a.page, bWords).getByRole('button', { name: 'send photo' })).toHaveCount(0);
  await expect(a.page.locator('.time-group')).toHaveCount(1);
  await b.page.getByRole('button', { name: /landing/ }).click();
  await expect(beingRow(b.page, newWords)).toBeVisible();

  const firstRow = a.page
    .locator('.mask-row')
    .filter({ hasText: aWords.split(' ').slice(0, 4).join(' ') });
  await firstRow.getByRole('button', { name: 'switch' }).click();
  await expect.poll(async () => identityWords(a.page)).toBe(aWords);
  await expect(beingRow(a.page, bWords)).toContainText('verified');
  await expect(beingRow(a.page, bWords).getByRole('button', { name: 'send photo' })).toBeVisible();

  await a.context.close();
  await b.context.close();
});

test('a verified being can be nicknamed locally', async ({ browser }) => {
  const { a, b, aWords, bWords } = await setupPair(browser);
  const row = beingRow(a.page, bWords);
  const shortB = bWords.split(' ').slice(0, 4).join(' ');

  await saveNickname(a.page, bWords, '  Moonshadow  ');
  await expect(a.page.locator('form[data-form="nickname"] input[name="nickname"]')).toHaveValue('Moonshadow');
  await closeModal(a.page);

  await expect(row.locator('.being-nickname')).toHaveText('Moonshadow');
  await expect(row).toContainText(shortB);
  await expect(row).toContainText('✓ verified');

  await row.locator('.being-main').click();
  const nicknameInput = a.page.locator('form[data-form="nickname"] input[name="nickname"]');
  await nicknameInput.fill('Temporary');
  await a.page.getByRole('button', { name: 'cancel', exact: true }).click();
  await expect(nicknameInput).toHaveValue('Moonshadow');
  await closeModal(a.page);
  await expect(row.locator('.being-nickname')).toHaveText('Moonshadow');

  await a.page.getByRole('button', { name: /landing/ }).click();
  await a.page.locator('#filter').fill('moonshadow');
  await expect(row).toBeVisible();
  await expect(a.page.locator('.being-row')).toHaveCount(1);
  await a.page.locator('#filter').fill('');

  await saveNickname(a.page, bWords, 'Sunflower');
  await closeModal(a.page);
  await expect(row.locator('.being-nickname')).toHaveText('Sunflower');

  // Nicknames are local: B can give A a different one without changing A's view.
  await saveNickname(b.page, aWords, 'Moon');
  await closeModal(b.page);
  await expect(beingRow(b.page, aWords).locator('.being-nickname')).toHaveText('Moon');
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveText('Sunflower');

  await a.page.reload();
  await expectLive(a.page);
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveText('Sunflower');

  await a.page.locator('.identity-chip').click();
  await a.page.getByRole('button', { name: 'new mask' }).click();
  await expect.poll(async () => identityWords(a.page)).not.toBe(aWords);
  await expect(beingRow(a.page, bWords)).toContainText('not verified');
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveCount(0);

  const firstMask = a.page
    .locator('.mask-row')
    .filter({ hasText: aWords.split(' ').slice(0, 4).join(' ') });
  await firstMask.getByRole('button', { name: 'switch' }).click();
  await expect.poll(async () => identityWords(a.page)).toBe(aWords);
  await closeModal(a.page);
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveText('Sunflower');

  await beingRow(a.page, bWords).locator('.being-main').click();
  await a.page.getByRole('button', { name: 'unverify' }).click();
  await expect(a.page.locator('form[data-form="nickname"]')).toHaveCount(0);
  await a.page.getByRole('button', { name: 'mark as verified' }).click();
  await expect(a.page.locator('.modal')).toHaveCount(0);
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveText('Sunflower');

  await beingRow(a.page, bWords).locator('.being-main').click();
  await a.page.getByRole('button', { name: 'clear nickname' }).click();
  await expect(a.page.locator('form[data-form="nickname"] input[name="nickname"]')).toHaveValue('');
  await closeModal(a.page);
  await expect(beingRow(a.page, bWords).locator('.being-nickname')).toHaveCount(0);
  await expect(beingRow(a.page, bWords)).toContainText(shortB);

  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
  await a.context.close();
  await b.context.close();
});

test('I see my active mask in the online list', async ({ browser }) => {
  const a = await openPage(browser);
  const first = await identityWords(a.page);
  const selfRow = beingRow(a.page, first);

  await expect(a.page.locator('.masthead-name')).toHaveText('rendezvous');
  await expect(a.page.locator('.masthead-stamp svg')).toBeVisible();
  await expect(a.page.locator('.masthead-link')).toHaveAttribute('href', 'https://instanthero.ca');
  await expect(a.page.locator('.masthead-link')).toHaveAttribute('target', '_blank');
  const beingEmoji = (await selfRow.locator('.being-emoji').innerText()).trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  expect([...segmenter.segment(beingEmoji)].length).toBeGreaterThanOrEqual(6);
  const beingEmojiStyle = await selfRow.locator('.being-emoji').evaluate((element) => {
    const style = getComputedStyle(element);
    return { whiteSpace: style.whiteSpace, textOverflow: style.textOverflow };
  });
  expect(beingEmojiStyle).toEqual({ whiteSpace: 'normal', textOverflow: 'clip' });
  await expect(selfRow).toBeVisible();
  await expect(selfRow).toContainText('me · active mask');
  await expect(selfRow).toContainText('here now');
  await expect(selfRow.getByRole('button', { name: 'send photo' })).toHaveCount(0);
  await expect(a.page.locator('.hero .orbit')).toBeVisible();

  await selfRow.locator('.being-main').click();
  await expect(a.page.getByRole('heading', { name: 'Masks' })).toBeVisible();
  const fullWords = a.page.locator('.identity-words.full.mono').first();
  const fullText = (await fullWords.innerText()).trim();
  expect(fullText.split(/\s+/)).toHaveLength(8);
  const fullStyle = await fullWords.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow,
    };
  });
  expect(fullStyle).toEqual({
    whiteSpace: 'normal',
    overflow: 'visible',
    textOverflow: 'clip',
  });
  await a.page.getByRole('button', { name: 'new mask' }).click();
  await expect.poll(async () => identityWords(a.page)).not.toBe(first);
  const second = await identityWords(a.page);
  await a.page.locator('.modal-actions [data-action="close-modal"]').click();

  await expect(beingRow(a.page, second)).toContainText('me · active mask');
  await expect(a.page.locator('.being-row').filter({ hasText: first })).toHaveCount(0);

  await createChannel(a.page, futureTime());
  await expect(a.page.locator('.own-announcements')).toContainText('You set this rendezvous for');
  await expect(a.page.locator('.time-group')).toHaveCount(0);
  await expect(a.page.locator('.being-row')).toHaveCount(0);
  await expect(a.page.locator('.orbit')).toHaveCount(0);

  await a.context.close();
});

test('the mask switcher shows the full words and emoji on a small screen', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/internet/');
  await expect(page.locator('.live')).toHaveText(/live|off/);
  await expect(page.locator('.traffic-signalling .signal-toggle')).toBeVisible();
  expect(
    await page
      .locator('.traffic-widget')
      .evaluate((widget) => widget.scrollWidth > widget.clientWidth + 1),
  ).toBe(false);
  await page.locator('.identity-chip').click();
  await expect(page.getByRole('heading', { name: 'Masks' })).toBeVisible();

  const fullEmoji = page.locator('.identity-words.full:not(.mono)').first();
  const fullWords = page.locator('.identity-words.full.mono').first();
  const rowEmoji = page.locator('.mask-row .mask-emoji').first();
  const rowWords = page.locator('.mask-row .mask-copy strong').first();
  await expect(fullEmoji).toBeVisible();
  await expect(fullWords).toBeVisible();

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  expect([...segmenter.segment((await fullEmoji.innerText()).trim())]).toHaveLength(11);
  expect([...segmenter.segment((await rowEmoji.innerText()).trim())]).toHaveLength(11);
  expect((await fullWords.innerText()).trim().split(/\s+/)).toHaveLength(8);
  expect((await rowWords.innerText()).trim().split(/\s+/)).toHaveLength(8);

  const layout = await page.evaluate(() => {
    const modal = document.querySelector<HTMLElement>('.modal')!;
    const row = document.querySelector<HTMLElement>('.mask-row')!;
    const words = document.querySelector<HTMLElement>('.mask-row .mask-copy strong')!;
    const style = (element: HTMLElement) => ({
      display: getComputedStyle(element).display,
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
    });
    return {
      modal: {
        clientHeight: modal.clientHeight,
        scrollHeight: modal.scrollHeight,
        overflowY: getComputedStyle(modal).overflowY,
      },
      emoji: style(document.querySelector<HTMLElement>('.identity-words.full:not(.mono)')!),
      fullWords: style(document.querySelector<HTMLElement>('.identity-words.full.mono')!),
      rowWords: style(words),
      rowClipped: row.scrollWidth > row.clientWidth + 1,
    };
  });

  expect(layout.emoji).toEqual({ display: 'block', whiteSpace: 'normal', textOverflow: 'clip' });
  expect(layout.fullWords).toEqual({ display: 'block', whiteSpace: 'normal', textOverflow: 'clip' });
  expect(layout.rowWords).toEqual({ display: 'block', whiteSpace: 'normal', textOverflow: 'clip' });
  expect(layout.rowClipped).toBe(false);
  expect(layout.modal.overflowY).toBe('auto');
  expect(layout.modal.clientHeight).toBeLessThanOrEqual(568);
  await page.locator('.modal').evaluate((modal) => {
    modal.scrollTop = modal.scrollHeight;
  });
  await expect(page.locator('.modal-actions [data-action="close-modal"]')).toBeInViewport();
  expect(errors).toEqual([]);
  await context.close();
});

test('the landing orbit survives a list update', async ({ browser }) => {
  const a = await openPage(browser);
  await expect(a.page.locator('.hero .orbit')).toBeVisible();
  await a.page.waitForTimeout(2500);
  const before = await orbitProgress(a.page);
  expect(before).toBeGreaterThan(5);

  await a.page.locator('.hero .orbit').evaluate((orbit) => {
    orbit.dataset.renderProbe = 'kept';
  });
  await a.page.locator('#filter').fill('x');
  await expect(a.page.locator('.hero .orbit')).toHaveAttribute('data-render-probe', 'kept');

  const after = await orbitProgress(a.page);
  expect(after).toBeGreaterThan(before - 1.5);
  expect(a.errors).toEqual([]);
  await a.context.close();
});

test('the clock tick does not rebuild the landing', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const base = Date.now();
  await page.clock.install({ time: base });
  await page.clock.pauseAt(base);
  await page.goto('/internet/');
  await page.waitForTimeout(1_000);
  await page.clock.fastForward(1_000);
  await expect(page.locator('.live')).toHaveText(/live|off/);
  await expect(page.locator('.hero .orbit')).toBeVisible();

  const filter = page.locator('#filter');
  await filter.focus();
  await filter.evaluate((element) => {
    element.dataset.tickProbe = 'kept';
  });

  await page.clock.fastForward(11_000);

  await expect(page.locator('#filter')).toHaveAttribute('data-tick-probe', 'kept');
  await expect(page.locator('#filter')).toBeFocused();
  await context.close();
});

test('beings lead the landing and tabs switch lists on small screens', async ({ browser }) => {
  const desktop = await browser.newContext();
  const desktopPage = await desktop.newPage();
  await desktopPage.goto('/internet/');
  await expect(desktopPage.locator('.live')).toHaveText(/live|off/);

  const desktopHumans = await desktopPage.locator('[data-region="beings-panel"]').boundingBox();
  const desktopChannels = await desktopPage.locator('[data-region="channels-panel"]').boundingBox();
  expect(desktopHumans).not.toBeNull();
  expect(desktopChannels).not.toBeNull();
  expect(desktopHumans!.x).toBeLessThan(desktopChannels!.x);
  await expect(desktopPage.locator('.landing-tabs')).toBeHidden();
  await desktop.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await mobile.newPage();
  await page.goto('/internet/');
  await expect(page.locator('.live')).toHaveText(/live|off/);

  const beings = page.locator('[data-region="beings-panel"]');
  const channels = page.locator('[data-region="channels-panel"]');
  await expect(page.locator('.landing-tabs')).toBeVisible();
  await expect(beings).toBeVisible();
  await expect(channels).toBeHidden();
  await expect(page.getByRole('button', { name: 'Beings', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('button', { name: 'Rendezvous', exact: true }).click();
  await expect(channels).toBeVisible();
  await expect(beings).toBeHidden();
  await expect(channels.locator('.panel-sub')).toHaveText('places and times for meeting');
  await expect(page.getByRole('button', { name: 'Rendezvous', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await page.getByRole('button', { name: 'Beings', exact: true }).click();
  await expect(beings).toBeVisible();
  await expect(channels).toBeHidden();

  await mobile.close();
});

test('landing rendezvous emoji prefixes are complete and unique', async ({ browser }) => {
  const a = await openPage(browser);
  for (let index = 0; index < 3; index += 1) {
    await createChannel(a.page, futureTime());
    await a.page.getByRole('button', { name: /landing/ }).click();
  }

  const values = (await a.page.locator('.channel-card .channel-emoji').allInnerTexts()).map(
    (value) => value.trim(),
  );
  expect(values.length).toBeGreaterThanOrEqual(3);
  expect(new Set(values).size).toBe(values.length);

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const value of values) {
    expect(value).not.toContain('…');
    const length = [...segmenter.segment(value)].length;
    expect(length).toBeGreaterThanOrEqual(3);
    expect(length).toBeLessThanOrEqual(11);
  }

  await a.context.close();
});

test('a being can be banned locally and restored from masks', async ({ browser }) => {
  const a = await openPage(browser);
  const b = await openPage(browser);
  await expectLive(a.page);
  await expectLive(b.page);

  const aWords = (await identityWords(a.page)).split(' ').slice(0, 4).join(' ');
  const bWords = (await identityWords(b.page)).split(' ').slice(0, 4).join(' ');
  await expect(beingRow(a.page, bWords)).toBeVisible();
  await verify(a.page, bWords);

  await beingRow(a.page, bWords).locator('.being-main').click();
  await a.page.getByRole('button', { name: 'ban being', exact: true }).click();
  await expect(a.page.locator('.modal')).toContainText('Ban this being?');
  await a.page.getByRole('button', { name: 'ban being', exact: true }).click();
  await expect(beingRow(a.page, bWords)).toHaveCount(0);
  await expect(beingRow(b.page, aWords)).toBeVisible();

  await a.page.locator('.identity-chip').click();
  await expect(a.page.locator('.modal')).toContainText('Banned beings');
  await a.page.getByRole('button', { name: 'unban', exact: true }).click();
  await expect(a.page.locator('.modal')).toContainText('Unban this being?');
  await a.page.getByRole('button', { name: 'unban', exact: true }).click();
  await expect(a.page.locator('.modal')).not.toContainText('Banned beings');

  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
  await a.context.close();
  await b.context.close();
});
