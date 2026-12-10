import '../analytics';
import './styles.css';
import { MmmmApp } from './app';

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
  const app = new MmmmApp(root);
  // Close WebRTC peers, audio, and timers before the page goes away so a
  // closed tab releases its seats and does not leave connections to time out.
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) app.stop();
  });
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
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
