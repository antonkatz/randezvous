import type { BrowserContext } from '@playwright/test';

/**
 * Close Playwright contexts without letting a rare Chromium/WebRTC teardown
 * hang fail an otherwise passing test. The browser is torn down by the worker
 * after the file regardless, so a bounded wait is enough here.
 */
export async function closeContexts(
  contexts: readonly BrowserContext[],
  timeoutMs = 5_000,
): Promise<void> {
  await Promise.race([
    Promise.allSettled(contexts.map((context) => context.close())),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
