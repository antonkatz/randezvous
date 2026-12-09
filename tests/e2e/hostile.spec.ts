import { test, expect, type Browser, type Page, type BrowserContext } from '@playwright/test';
import { createEnvelope, createIdentity } from '../../src/internet/crypto';
import { randomRendezvousId, formatWords, idToWords, shortWords } from '../../src/internet/ids';
import { connectHostilePeer } from './hostile-peer';

async function openVictim(
  browser: Browser,
): Promise<{ page: Page; errors: string[]; context: BrowserContext }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/internet/');
  await expect(page.locator('.live')).toHaveText('live', { timeout: 20_000 });
  return { page, errors, context };
}

/**
 * Writes an envelope straight into the app's local message store, as a build
 * from before the fix would have persisted it. The board must ignore and purge
 * it rather than render it.
 */
async function seedStoredEnvelope(page: Page, envelope: unknown): Promise<void> {
  await page.evaluate(async (value) => {
    const request = indexedDB.open('rdz');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const id = 'poisoned-envelope';
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').put({ id, envelope: value });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, envelope);
}

function futureTime(): string {
  const date = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

test('a malformed rendezvous id is dropped and never bricks the board', async ({ browser }) => {
  const victim = await openVictim(browser);
  const other = await openVictim(browser);
  const hostile = await connectHostilePeer();
  hostile.send(
    await createEnvelope(await createIdentity(), {
      type: 'GOING',
      rendezvousId: 'not-a-valid-id',
      scheduledAt: Date.now() + 60 * 60_000,
    }),
  );

  // The renderer must stay healthy on both boards.
  for (const page of [victim.page, other.page]) {
    await page.locator('#filter').fill('x');
    await page.locator('#filter').fill('');
  }

  // A fresh rendezvous still works, which proves the render loop survived.
  await victim.page.getByRole('button', { name: 'Set a rendezvous' }).click();
  await victim.page.locator('input[name=time]').fill(futureTime());
  await victim.page.getByRole('button', { name: 'create & go' }).click();
  await expect(victim.page.locator('.channel-title')).toBeVisible();

  expect(victim.errors).toEqual([]);
  expect(other.errors).toEqual([]);

  hostile.close();
  await victim.context.close();
  await other.context.close();
});

test('a far-future rendezvous is dropped instead of filling the seed cache', async ({ request }) => {
  const before = (await (await request.get('/health')).json()) as { cached: number };
  const hostile = await connectHostilePeer();
  const identity = await createIdentity();
  for (let index = 0; index < 20; index += 1) {
    hostile.send(
      await createEnvelope(identity, {
        type: 'GOING',
        rendezvousId: randomRendezvousId(),
        scheduledAt: Date.now() + 100 * 365 * 24 * 60 * 60 * 1000,
      }),
    );
  }
  await new Promise((resolve) => setTimeout(resolve, 750));
  const after = (await (await request.get('/health')).json()) as { cached: number };

  // All 20 announcements are beyond the horizon, so none may be cached. Allow
  // at most one unrelated PING from a concurrently closing peer.
  expect(after.cached - before.cached).toBeLessThanOrEqual(1);
  hostile.close();
});

test('envelopes with extra fields are dropped before caching or rendering', async ({
  browser,
  request,
}) => {
  const victim = await openVictim(browser);
  const before = (await (await request.get('/health')).json()) as { cached: number };
  const hostile = await connectHostilePeer();
  const valid = await createIdentity();
  const padded = await createIdentity();
  hostile.send(await createEnvelope(valid, { type: 'PING' }));
  hostile.send(
    await createEnvelope(padded, {
      type: 'PING',
      padding: 'x'.repeat(1_000),
    } as never),
  );

  const validWords = formatWords(shortWords(idToWords(valid.humanId)));
  const paddedWords = formatWords(shortWords(idToWords(padded.humanId)));
  await expect(victim.page.locator('[data-region="beings-panel"]')).toContainText(validWords, {
    timeout: 20_000,
  });
  await expect(victim.page.locator('[data-region="beings-panel"]')).not.toContainText(paddedWords);

  await new Promise((resolve) => setTimeout(resolve, 500));
  const after = (await (await request.get('/health')).json()) as { cached: number };
  // The valid PING may be cached; the padded one must never be.
  expect(after.cached - before.cached).toBeLessThanOrEqual(1);
  expect(victim.errors).toEqual([]);

  hostile.close();
  await victim.context.close();
});

test('a poisoned envelope already in local storage is purged instead of rendered', async ({ browser }) => {
  const victim = await openVictim(browser);
  const poisoned = await createEnvelope(await createIdentity(), {
    type: 'GOING',
    rendezvousId: 'not-a-valid-id',
    scheduledAt: Date.now() + 60 * 60_000,
  });
  await seedStoredEnvelope(victim.page, poisoned);
  // Reload the way a previously bricked visitor would.
  await victim.page.reload();
  await expect(victim.page.locator('.live')).toHaveText('live', { timeout: 20_000 });

  // The board must stay responsive: filter input and a fresh rendezvous work.
  await victim.page.locator('#filter').fill('x');
  await victim.page.locator('#filter').fill('');
  await victim.page.getByRole('button', { name: 'Set a rendezvous' }).click();
  await victim.page.locator('input[name=time]').fill(futureTime());
  await victim.page.getByRole('button', { name: 'create & go' }).click();
  await expect(victim.page.locator('.channel-title')).toBeVisible();
  expect(victim.errors).toEqual([]);

  // The invalid row is deleted during startup, not merely hidden at render time.
  const ids = await victim.page.evaluate(async () => {
    const request = indexedDB.open('rdz');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<Array<{ id: string }>>((resolve, reject) => {
      const read = db.transaction('messages', 'readonly').objectStore('messages').getAll();
      read.onsuccess = () => resolve(read.result as Array<{ id: string }>);
      read.onerror = () => reject(read.error);
    });
    db.close();
    return rows.map((row) => row.id);
  });
  expect(ids).not.toContain('poisoned-envelope');

  await victim.context.close();
});
