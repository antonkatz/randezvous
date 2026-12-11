/**
 * Keeps long-lived tabs on the deployed build.
 *
 * Every production build writes `/version.json` with its build ID and bakes
 * the same ID into the bundle. A tab polls that file and, once the server
 * names a different build, reloads at the first moment the caller says is
 * safe (or when the tab is hidden, if the caller allows that). The HTML is
 * served `no-cache` and fingerprinted assets are immutable, so a reload
 * always picks up the new entry point and its new asset URLs.
 *
 * Shared by the internet base and MMMM, like `analytics.ts`; it imports
 * neither product.
 */

declare const __APP_BUILD__: string | undefined;

/** The build this bundle came from; null in tests and in the dev server. */
export const CURRENT_BUILD: string | null =
  typeof __APP_BUILD__ === 'string' && __APP_BUILD__ ? __APP_BUILD__ : null;

const VERSION_URL = '/version.json';
const CHECK_INTERVAL_MS = 5 * 60_000;
const RELOAD_POLL_MS = 5_000;
/** One reload attempt per target build per tab, so a stale edge cache cannot loop. */
const RELOAD_GUARD_KEY = 'rdz-update-reload';
const PRELOAD_GUARD_KEY = 'rdz-preload-reload';

export interface UpdateWatchOptions {
  /** True when reloading now would not interrupt the player. */
  canReload: () => boolean;
  /** Called once when a newer build is first seen. */
  onAvailable?: (build: string) => void;
}

export interface UpdateWatch {
  stop(): void;
  /** Ask for a reload now if one is pending and allowed. */
  poke(): void;
}

/** Extract the build ID from `/version.json`. Exported for tests. */
export function parseBuild(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const build = (value as { build?: unknown }).build;
  return typeof build === 'string' && build.length > 0 && build.length <= 128 ? build : null;
}

export function watchForUpdates(options: UpdateWatchOptions): UpdateWatch {
  installPreloadRecovery();
  if (!CURRENT_BUILD) return { stop: () => undefined, poke: () => undefined };
  const current = CURRENT_BUILD;
  let available: string | null = null;
  let stopped = false;
  let checking = false;
  let reloadTimer = 0;

  const reload = (): void => {
    if (!available || stopped) return;
    if (readGuard(RELOAD_GUARD_KEY) === available) return;
    writeGuard(RELOAD_GUARD_KEY, available);
    window.location.reload();
  };

  const poke = (): void => {
    if (!available || stopped) return;
    let allowed = false;
    try {
      allowed = options.canReload();
    } catch {
      allowed = false;
    }
    if (allowed) reload();
  };

  const check = async (): Promise<void> => {
    if (stopped || checking || available) return;
    checking = true;
    try {
      const response = await fetch(VERSION_URL, { cache: 'no-store' });
      if (!response.ok) return;
      const build = parseBuild(await response.json());
      if (!build || build === current || stopped) return;
      available = build;
      options.onAvailable?.(build);
      reloadTimer = window.setInterval(poke, RELOAD_POLL_MS);
      poke();
    } catch {
      // Offline or mid-deploy; the next check retries.
    } finally {
      checking = false;
    }
  };

  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') void check();
    else poke();
  };
  const onOnline = (): void => void check();

  const interval = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  void check();

  return {
    stop(): void {
      stopped = true;
      window.clearInterval(interval);
      window.clearInterval(reloadTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    },
    poke,
  };
}

let preloadRecoveryInstalled = false;

/**
 * A tab that still runs an old build can ask for a lazy chunk that the new
 * deploy no longer serves. Vite reports that as `vite:preloadError`; reload
 * once to get the current entry point instead of leaving the page broken.
 */
function installPreloadRecovery(): void {
  if (preloadRecoveryInstalled) return;
  preloadRecoveryInstalled = true;
  window.addEventListener('vite:preloadError', (event) => {
    const marker = CURRENT_BUILD ?? 'dev';
    if (readGuard(PRELOAD_GUARD_KEY) === marker) return;
    writeGuard(PRELOAD_GUARD_KEY, marker);
    event.preventDefault();
    window.location.reload();
  });
}

function readGuard(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeGuard(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Without session storage the guard is per page load only.
  }
}
