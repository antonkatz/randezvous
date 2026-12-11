import '../analytics';
import './ui/styles.css';
import { RdzApp } from './app';
import { watchForUpdates } from '../update-check';

const root = document.querySelector<HTMLDivElement>('#app');

if (!window.isSecureContext || !globalThis.crypto?.subtle) {
  if (root) {
    root.innerHTML = `
      <main class="fatal">
        <h1>HTTPS required</h1>
        <p>RDZ needs a secure context for Web Crypto and WebRTC. Open this page over HTTPS, or on localhost.</p>
      </main>
    `;
  }
} else {
  const app = new RdzApp();
  // The base keeps live peer sessions and open forms, so a new deploy loads
  // only while the tab is in the background.
  watchForUpdates({ canReload: () => document.hidden });
  void app.start().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Could not start RDZ.';
    if (root) {
      root.innerHTML = `<main class="fatal"><h1>RDZ could not start</h1><p>${escapeHtml(message)}</p></main>`;
    }
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
