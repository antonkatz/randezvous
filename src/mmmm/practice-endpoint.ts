/**
 * Where the practice bots ask for their words. Empty means the seed's own
 * `/api/practice-words` (which needs ANTHROPIC_API_KEY on the game's host).
 * Set it to the Cloudflare Worker's URL from `workers/practice-words` to keep
 * the key in an account you control; the seed's CSP then allows its origin.
 */
export const PRACTICE_WORDS_URL = 'https://mmmm-practice-words.write-please-on.workers.dev';

export function practiceWordsUrl(): string {
  return PRACTICE_WORDS_URL || '/api/practice-words';
}

/** The worker's origin for the content security policy, or null when unset. */
export function practiceWordsOrigin(): string | null {
  if (!PRACTICE_WORDS_URL) return null;
  try {
    return new URL(PRACTICE_WORDS_URL).origin;
  } catch {
    return null;
  }
}
