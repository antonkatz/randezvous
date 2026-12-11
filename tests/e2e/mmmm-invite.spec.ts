import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { markWelcomeSeen } from './welcome';

/** Replace the share sheet with a clipboard the test can read back. */
async function captureCopiedLinks(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true });
    const copied: string[] = [];
    (window as unknown as { copiedLinks: string[] }).copiedLinks = copied;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
  });
}

async function roomId(page: Page): Promise<string> {
  const head = page.locator('.mmmm-room-head[data-room-id]');
  await expect(head).toBeVisible({ timeout: 10_000 });
  return (await head.getAttribute('data-room-id')) ?? '';
}

test('an invite link brings a friend into the inviter\'s room', async ({ browser }) => {
  const inviterContext = await browser.newContext();
  const friendContext = await browser.newContext();
  try {
    await markWelcomeSeen(inviterContext);
    await markWelcomeSeen(friendContext);
    await captureCopiedLinks(inviterContext);

    const inviter = await inviterContext.newPage();
    await inviter.goto('/mmmm/');
    const room = await roomId(inviter);
    expect(room).not.toBe('');

    await inviter.locator('[data-action="invite"]').click();
    await expect(inviter.locator('.mmmm-waiting h2')).toHaveText('Waiting for your friend');
    const link = await inviter.evaluate(
      () => (window as unknown as { copiedLinks: string[] }).copiedLinks.at(-1) ?? '',
    );
    const url = new URL(link);
    expect(url.pathname).toBe('/mmmm/');
    expect(url.searchParams.get('room')).toBe(room);

    // `noauto` turns off automatic entry, so only the invite can seat the friend.
    const friend = await friendContext.newPage();
    await friend.goto(`${url.pathname}?noauto&room=${encodeURIComponent(room)}`);
    expect(await roomId(friend)).toBe(room);
    await expect(friend.locator('[data-region="notices"]')).toContainText("You're in your friend's room");
    // The invite parameter is consumed so a reload resumes normally.
    expect(new URL(friend.url()).searchParams.has('room')).toBe(false);

    await expect(inviter.locator('.mmmm-room-sub')).toContainText('2/5 players', {
      timeout: 15_000,
    });
  } finally {
    await inviterContext.close();
    await friendContext.close();
  }
});

test('a malformed invite link falls back to the normal game', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/?room=not-a-room');
  await expect(page.locator('[data-region="notices"]')).toContainText("invite link doesn't look right");
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({ timeout: 10_000 });
});
