import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { markWelcomeSeen } from './welcome';

async function openPlayer(context: BrowserContext): Promise<Page> {
  await markWelcomeSeen(context);
  const page = await context.newPage();
  await page.goto('/mmmm/');
  await expect(page.locator('.mmmm-room-head[data-room-id]')).toBeVisible({ timeout: 10_000 });
  return page;
}

test('a typed word survives room re-renders and a double Send seals it once', async ({
  browser,
}) => {
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  try {
    const first = await openPlayer(firstContext);
    // The second player auto-joins the only open room, so a game starts.
    const second = await openPlayer(secondContext);
    await expect(first.locator('.mmmm-room-sub')).toContainText('2/5 players', {
      timeout: 20_000,
    });
    const input = first.locator('#mmmm-word');
    await expect(input).toBeVisible({ timeout: 30_000 });
    await expect(second.locator('#mmmm-word')).toBeVisible({ timeout: 30_000 });

    // Type, then move focus away, as a phone does when the keyboard closes.
    await input.fill('apple');
    const node = await input.elementHandle();
    await first.locator('.mmmm-room-head h1').click();
    // Roster beats arrive every two seconds and each one re-renders the room.
    await first.waitForTimeout(4_500);
    await expect(input).toHaveValue('apple');
    expect(await node!.evaluate((element) => element.isConnected)).toBe(true);
    await first.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(first.locator('.mmmm-sealed')).toContainText('Word sent');

    // Enter and a Send tap in quick succession: only one seal may go out, or
    // peers keep one commitment while this browser reveals another word.
    await second.locator('#mmmm-word').fill('pear');
    await second.evaluate(() => {
      const form = document.querySelector<HTMLFormElement>('form[data-form="seal-word"]');
      form?.requestSubmit();
      form?.requestSubmit();
    });
    await expect(second.locator('.mmmm-sealed')).toContainText('Word sent');

    // Both words verify at the reveal on the other player's screen.
    await expect(first.locator('.mmmm-reveal:not(.is-missing)', { hasText: 'pear' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(second.locator('.mmmm-reveal:not(.is-missing)', { hasText: 'apple' })).toBeVisible({
      timeout: 20_000,
    });
  } finally {
    await firstContext.close();
    await secondContext.close();
  }
});
