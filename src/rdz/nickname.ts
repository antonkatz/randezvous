export const NICKNAME_MAX_LENGTH = 40;

/**
 * A nickname is local display text, never an identifier. Whitespace-only input
 * clears it; surrounding whitespace is never stored.
 */
export function normalizeNickname(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
