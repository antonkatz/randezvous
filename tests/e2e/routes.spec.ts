import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

test('the root directory links to both products', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: /two doors/i })).toBeVisible();
  await expect(page.locator('a[href="/internet/"]').first()).toContainText('internet');
  await expect(page.locator('a[href="/mmmm/"]').first()).toContainText('MMMM');
});

test('the internet base is served at /internet/', async ({ page }) => {
  await page.goto('/internet/');

  await expect(page.getByRole('heading', { name: 'The Internet is Here' })).toBeVisible();
  await expect(page.locator('.live')).toHaveText(/live|off/);
  await expect(page.locator('.version-stamp')).toHaveText(`v${VERSION}`);
});

test('MMMM is served at /mmmm/ with its shared version stamp', async ({ page }) => {
  await page.goto('/mmmm/');

  await expect(page.locator('.mmmm-graph-head h1')).toContainText('Every room');
  await expect(page.locator('.mmmm-version')).toHaveText(`v${VERSION}`);
  await expect(page.getByRole('link', { name: /the internet base/i })).toHaveAttribute(
    'href',
    '/internet/',
  );
});

test('product roots redirect to their trailing-slash URL', async ({ request }) => {
  const internet = await request.get('/internet', { maxRedirects: 0 });
  expect(internet.status()).toBe(308);
  expect(internet.headers()['location']).toContain('/internet/');

  const mmmm = await request.get('/mmmm', { maxRedirects: 0 });
  expect(mmmm.status()).toBe(308);
  expect(mmmm.headers()['location']).toContain('/mmmm/');
});
