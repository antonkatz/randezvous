import type { BrowserContext } from '@playwright/test';

export const WELCOME_SEEN_KEY = 'mmmm-welcome-seen-v1';

/** Skip the first-visit explainer in tests that are not about it. */
export async function markWelcomeSeen(context: BrowserContext): Promise<void> {
  await context.addInitScript((key) => {
    try {
      window.localStorage.setItem(key, '1');
    } catch {
      // about:blank and restricted origins may deny storage; the real page can set it.
    }
  }, WELCOME_SEEN_KEY);
}
