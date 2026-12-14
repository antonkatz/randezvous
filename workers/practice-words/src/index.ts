import { PracticeWordService, parsePracticeRequest } from '../../../server/practice-words';

/**
 * The practice-words endpoint as a Cloudflare Worker, so the Anthropic key can
 * live in an account its owner controls instead of on the game's host.
 * Same request and answer as the seed's POST /api/practice-words.
 */

interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  ANTHROPIC_API_KEY?: string;
  ALLOWED_ORIGINS?: string;
  PER_DAY?: string;
  PER_IP?: RateLimit;
}

const MAX_BODY = 8_192;
let service: PracticeWordService | null = null;

function getService(env: Env): PracticeWordService {
  service ??= new PracticeWordService(env.ANTHROPIC_API_KEY?.trim() || undefined, {
    // Cloudflare's PER_IP binding is the per-address limit; this one only
    // bounds what a single instance can spend in a day.
    perClient: Number.MAX_SAFE_INTEGER,
    windowMs: 60_000,
    perDay: Number(env.PER_DAY ?? 3_000),
  });
  return service;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin') ?? '';
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json(405, { error: 'method' }, cors);
    // Browsers from other sites get no CORS headers and cannot read the answer;
    // refuse them before spending anything.
    if (!cors['access-control-allow-origin']) return json(403, { error: 'origin' }, cors);
    const words = getService(env);
    if (!words.enabled) return json(503, { error: 'disabled' }, cors);

    const address = request.headers.get('cf-connecting-ip') ?? 'unknown';
    if (env.PER_IP && !(await env.PER_IP.limit({ key: address })).success) {
      return json(429, { error: 'limit' }, cors);
    }
    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, { error: 'too-large' }, cors);
    let practice;
    try {
      practice = parsePracticeRequest(JSON.parse(text));
    } catch {
      practice = null;
    }
    if (!practice) return json(400, { error: 'invalid' }, cors);
    const result = await words.words(practice, address);
    return result.ok ? json(200, result.words, cors) : json(result.status, { error: result.reason }, cors);
  },
};
