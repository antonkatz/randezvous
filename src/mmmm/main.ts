import '../analytics';
import './styles.css';
import { MmmmApp } from './app';

/**
 * Every tab of one browser shares the same player identity, and the seed keeps
 * one connection per player. Two live tabs would keep replacing each other's
 * connection, so only one tab plays at a time; the others offer to take over.
 */
const TAB_LOCK = 'mmmm-active-tab';
const TAB_CHANNEL = 'mmmm-active-tab';

const root = document.querySelector<HTMLDivElement>('#mmmm');

if (!window.isSecureContext || !globalThis.crypto?.subtle) {
  if (root) {
    root.innerHTML = `
      <main class="mmmm-fatal">
        <p class="mmmm-eyebrow">MMMM</p>
        <h1>HTTPS required</h1>
        <p>MMMM needs a secure context for Web Crypto and WebRTC. Open this page over HTTPS, or on localhost.</p>
        <p><a href="/internet/">Open the internet base instead</a></p>
      </main>
    `;
  }
} else if (root) {
  runInOneTab(root);
}

function runInOneTab(root: HTMLElement): void {
  if (!('locks' in navigator) || typeof BroadcastChannel === 'undefined') {
    startApp(root);
    return;
  }
  const channel = new BroadcastChannel(TAB_CHANNEL);
  let release: (() => void) | null = null;
  let app: MmmmApp | null = null;

  const play = (): Promise<void> => {
    app = startApp(root);
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  };

  const takeOver = (): void => {
    renderTabNotice(root, 'Switching to this tab…', '', false);
    channel.postMessage('take-over');
    void navigator.locks.request(TAB_LOCK, () => play());
  };

  channel.onmessage = (event) => {
    if (event.data !== 'take-over' || !release) return;
    app?.stop();
    app = null;
    const done = release;
    release = null;
    renderTabNotice(
      root,
      'MMMM moved to another tab',
      'You can only play in one tab at a time.',
      true,
    );
    done();
  };

  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-action="take-over-tab"]')) takeOver();
  });

  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) app?.stop();
  });

  void navigator.locks.request(TAB_LOCK, { ifAvailable: true }, (lock) => {
    if (!lock) {
      renderTabNotice(
        root,
        'MMMM is open in another tab',
        'You can only play in one tab at a time. Keep playing there, or switch to this tab.',
        true,
      );
      return undefined;
    }
    return play();
  });
}

function startApp(root: HTMLElement): MmmmApp {
  const app = new MmmmApp(root);
  void app.start().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Could not start MMMM.';
    root.innerHTML = `
      <main class="mmmm-fatal">
        <p class="mmmm-eyebrow">MMMM</p>
        <h1>MMMM could not start</h1>
        <p>${escapeHtml(message)}</p>
      </main>
    `;
  });
  return app;
}

function renderTabNotice(root: HTMLElement, title: string, body: string, action: boolean): void {
  root.innerHTML = `
    <main class="mmmm-fatal mmmm-tab-notice">
      <p class="mmmm-eyebrow">MMMM</p>
      <h1>${escapeHtml(title)}</h1>
      ${body ? `<p>${escapeHtml(body)}</p>` : ''}
      ${action ? '<button class="mmmm-button" type="button" data-action="take-over-tab">Play here instead</button>' : ''}
    </main>
  `;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
