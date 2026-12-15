import { spawn, type ChildProcess } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const STARTUP_TIMEOUT_MS = 20_000;
const PROJECT_ROOT = resolve(import.meta.dirname, '../..');

let seed: ChildProcess | undefined;
let seedPort = 0;
let seedOutput = '';

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close(() => reject(new Error('Could not allocate a test port.')));
        return;
      }
      probe.close(() => resolvePort(address.port));
    });
  });
}

function sendRaw(port: number, request: string): Promise<string> {
  return new Promise((resolveResponse, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk: string) => {
      data += chunk;
    });
    socket.on('close', () => resolveResponse(data));
    socket.on('error', reject);
    socket.setTimeout(5_000, () => {
      socket.destroy();
      resolveResponse(data);
    });
  });
}

async function waitForSeed(): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (seed && seed.exitCode !== null) {
      throw new Error(`Seed exited with code ${seed.exitCode}\n${seedOutput}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${seedPort}/health`);
      if (response.ok) return;
    } catch {
      // The seed is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`Seed did not become healthy in time.\n${seedOutput}`);
}

async function expectHealthy(): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${seedPort}/health`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { ok: boolean; seedId?: unknown };
  expect(body).toMatchObject({ ok: true });
  expect(typeof body.seedId).toBe('string');
}

function openSignal(): Promise<WebSocket> {
  return new Promise((resolveSocket, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${seedPort}/signal`);
    socket.once('open', () => resolveSocket(socket));
    socket.once('error', reject);
  });
}

function waitForClose(socket: WebSocket): Promise<number> {
  return new Promise((resolveCode, reject) => {
    const timer = setTimeout(() => reject(new Error('socket did not close')), 5_000);
    socket.once('close', (code) => {
      clearTimeout(timer);
      resolveCode(code);
    });
  });
}

beforeAll(async () => {
  seedPort = await freePort();
  const child = spawn(
    process.execPath,
    [resolve(PROJECT_ROOT, 'node_modules/tsx/dist/cli.mjs'), resolve(PROJECT_ROOT, 'server/index.ts')],
    {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PORT: String(seedPort),
        RENDEZVOUS_HOST: '127.0.0.1',
        RENDEZVOUS_MAX_PER_IPV4: '2',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  seed = child;
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    seedOutput += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    seedOutput += chunk;
  });
  await waitForSeed();
}, 30_000);

afterAll(async () => {
  const child = seed;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
  child.kill('SIGTERM');
  await Promise.race([
    exited,
    new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 3_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
});

describe('seed HTTP request parsing', () => {
  it('never lets a missing file be cached across deploys', async () => {
    const response = await fetch(`http://127.0.0.1:${seedPort}/assets/missing-0000.js`);
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers a malformed Host header with 400 and keeps serving', async () => {
    const response = await sendRaw(
      seedPort,
      'GET / HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n',
    );
    expect(response).toMatch(/^HTTP\/1\.1 400 /);
    await expectHealthy();
  });

  it('destroys a WebSocket upgrade with a malformed Host header and keeps serving', async () => {
    const response = await sendRaw(
      seedPort,
      [
        'GET /signal HTTP/1.1',
        'Host: bad host',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n'),
    );
    expect(response).toBe('');
    await expectHealthy();
  });

  it('rejects a malformed request target without crashing', async () => {
    const response = await sendRaw(
      seedPort,
      'GET //[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
    );
    expect(response).toMatch(/^HTTP\/1\.1 400 /);
    await expectHealthy();
  });

  it('serves responses with strict security headers', async () => {
    const response = await fetch(`http://127.0.0.1:${seedPort}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // The welcome splash embeds the two YouTube Shorts and loads their posters.
    expect(csp).toContain(
      'frame-src https://www.youtube-nocookie.com https://www.youtube.com bytedance: sslocal:',
    );
    // PostHog and TikTok Pixel load from their own hosts and send events there.
    expect(csp).toContain(
      "img-src 'self' blob: data: https://i.ytimg.com https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com",
    );
    expect(csp).toContain(
      "script-src 'self' https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com",
    );
    expect(csp).toContain(
      'connect-src \'self\' ws: wss: https://ipv4.icanhazip.com https://ipv6.icanhazip.com https://z.instanthero.ca https://analytics.tiktok.com https://analytics-ipv6.tiktokw.us https://ads.tiktok.com',
    );
  });

  it('closes a third WebSocket from the same IPv4 address', async () => {
    const first = await openSignal();
    const second = await openSignal();
    const third = new WebSocket(`ws://127.0.0.1:${seedPort}/signal`);
    third.on('error', () => undefined);
    const code = await waitForClose(third);
    expect(code).toBe(1013);

    const closed = [waitForClose(first), waitForClose(second)];
    first.on('error', () => undefined);
    second.on('error', () => undefined);
    first.close();
    second.close();
    await Promise.all(closed);
  });
});
