import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { markWelcomeSeen } from './welcome';

/** Replace the share sheet with a clipboard the test can read back. */
async function captureCopiedInvites(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true });
    const copied: string[] = [];
    (window as unknown as { copiedInvites: string[] }).copiedInvites = copied;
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

async function copiedInvite(page: Page): Promise<{ text: string; url: URL }> {
  const text = await page.evaluate(
    () => (window as unknown as { copiedInvites: string[] }).copiedInvites.at(-1) ?? '',
  );
  const link = /https?:\/\/\S+/u.exec(text)?.[0] ?? '';
  return { text, url: new URL(link) };
}

test("an invite link brings a friend into the inviter's room", async ({ browser }) => {
  const inviterContext = await browser.newContext();
  const friendContext = await browser.newContext();
  try {
    await markWelcomeSeen(inviterContext);
    await markWelcomeSeen(friendContext);
    await captureCopiedInvites(inviterContext);

    const inviter = await inviterContext.newPage();
    await inviter.goto('/mmmm/');
    const room = await roomId(inviter);
    expect(room).not.toBe('');

    await inviter.locator('[data-action="invite"]').click();
    await expect(inviter.locator('.mmmm-waiting h2')).toHaveText('Waiting for your friend');
    const invite = await copiedInvite(inviter);
    expect(invite.text).toContain('join my room');
    expect(invite.url.pathname).toBe('/mmmm/');
    const inviterId = invite.url.searchParams.get('with');
    expect(inviterId).toMatch(/^[A-Za-z0-9_-]{15}$/u);

    // `noauto` turns off automatic entry, so only the invite can seat the friend.
    const friend = await friendContext.newPage();
    await friend.goto(`/mmmm/?noauto&with=${encodeURIComponent(inviterId!)}`);
    expect(await roomId(friend)).toBe(room);
    await expect(friend.locator('[data-region="notices"]')).toContainText(
      "You're in your friend's room",
    );
    // The invite parameter is consumed so a reload resumes normally.
    expect(new URL(friend.url()).searchParams.has('with')).toBe(false);

    await expect(inviter.locator('.mmmm-room-sub')).toContainText('2/5 players', {
      timeout: 15_000,
    });
  } finally {
    await inviterContext.close();
    await friendContext.close();
  }
});

test('an invite link follows the inviter into the room they are in now', async ({ browser }) => {
  const inviterContext = await browser.newContext();
  const friendContext = await browser.newContext();
  try {
    await markWelcomeSeen(inviterContext);
    await markWelcomeSeen(friendContext);
    await captureCopiedInvites(inviterContext);

    const inviter = await inviterContext.newPage();
    await inviter.goto('/mmmm/');
    const first = await roomId(inviter);
    await inviter.locator('[data-action="invite"]').click();
    const invite = await copiedInvite(inviter);

    // The inviter moves on: leave, then open a fresh room of their own.
    await inviter.locator('[data-action="leave-room"]').click();
    await expect(inviter.locator('[data-region="landing"]')).toBeVisible();
    await inviter.locator('[data-action="create-room"]').first().click();
    await inviter.locator('form[data-form="create-room"] [type="submit"]').click();
    const second = await roomId(inviter);
    expect(second).not.toBe(first);

    const friend = await friendContext.newPage();
    await friend.goto(`/mmmm/?noauto&with=${invite.url.searchParams.get('with')}`);
    expect(await roomId(friend)).toBe(second);
  } finally {
    await inviterContext.close();
    await friendContext.close();
  }
});

test('an invite from a player who is not in a game falls back with a notice', async ({
  browser,
}) => {
  const inviterContext = await browser.newContext();
  const friendContext = await browser.newContext();
  try {
    await markWelcomeSeen(inviterContext);
    await markWelcomeSeen(friendContext);
    await captureCopiedInvites(inviterContext);

    const inviter = await inviterContext.newPage();
    await inviter.goto('/mmmm/');
    await roomId(inviter);
    await inviter.locator('[data-action="invite"]').click();
    const invite = await copiedInvite(inviter);
    await inviter.locator('[data-action="leave-room"]').click();
    await expect(inviter.locator('[data-region="landing"]')).toBeVisible();

    const friend = await friendContext.newPage();
    await friend.goto(`/mmmm/?noauto&with=${invite.url.searchParams.get('with')}`);
    await expect(friend.locator('[data-region="notices"]')).toContainText(
      "Your friend isn't in a game right now",
      { timeout: 20_000 },
    );
    await expect(friend.locator('.mmmm-room-head[data-room-id]')).toHaveCount(0);
  } finally {
    await inviterContext.close();
    await friendContext.close();
  }
});

test('a malformed invite link falls back to the normal game', async ({ page }) => {
  await markWelcomeSeen(page.context());
  await page.goto('/mmmm/?with=not-a-being');
  await expect(page.locator('[data-region="notices"]')).toContainText(
    "invite link doesn't look right",
  );
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({ timeout: 10_000 });
});
