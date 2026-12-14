import Anthropic from '@anthropic-ai/sdk';

/**
 * Practice bots that think. The client sends the rounds it has revealed so
 * far; a small model plays both bots, finding new words that link the board
 * the way a real player does. It never sees the human's current (sealed) word.
 *
 * The API key stays on the seed. Without one the endpoint answers 503 and the
 * client keeps its own rule-based bots.
 */

export const PRACTICE_MODEL = 'claude-haiku-5-5';
const MAX_ROUNDS = 30;
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/iu;
const MAX_WORD = 32;
const WORD = /^[\p{L}\p{M}\p{N}'-]{1,32}$/u;

export interface PracticeHistoryRound {
  you: string | null;
  pip: string;
  juno: string;
}

export interface PracticeRequest {
  rounds: PracticeHistoryRound[];
  /** The player's browser language tag, e.g. "ru-RU", or null. */
  language: string | null;
}

export interface PracticeWords {
  pip: string;
  juno: string;
  /** A few words on each bot's thinking, shown after the reveal. */
  pipWhy: string;
  junoWhy: string;
}

function cleanWord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const word = value.normalize('NFKC').trim().toLowerCase();
  return word.length <= MAX_WORD && WORD.test(word) ? word : null;
}

/**
 * Validate a request body: `{ rounds: [{ you, pip, juno }, ...], language? }`,
 * oldest round first. No rounds means the game's first round.
 */
export function parsePracticeRequest(value: unknown): PracticeRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const rounds = (value as { rounds?: unknown }).rounds;
  const rawLanguage = (value as { language?: unknown }).language;
  const language =
    typeof rawLanguage === 'string' && rawLanguage.length <= 35 && LANGUAGE.test(rawLanguage)
      ? rawLanguage
      : null;
  if (!Array.isArray(rounds) || rounds.length > MAX_ROUNDS) return null;
  const parsed: PracticeHistoryRound[] = [];
  for (const entry of rounds) {
    if (typeof entry !== 'object' || entry === null) return null;
    const round = entry as Record<string, unknown>;
    const pip = cleanWord(round.pip);
    const juno = cleanWord(round.juno);
    const you = round.you === null || round.you === undefined ? null : cleanWord(round.you);
    if (!pip || !juno || (round.you != null && !you)) return null;
    parsed.push({ you, pip, juno });
  }
  return { rounds: parsed, language };
}

const SYSTEM = `You play two bot players, Maple and Moose, in MMMM, a word game, against one human.

The rules: every round each player secretly writes one word at the same moment, with no prompt or topic. Players who wrote the same word score. After each round everyone sees the words, and next round everyone writes a NEW word: an association to the last round's words, trying to land on the same meaning as the others. Nobody copies an old word; the game is about finding the word that links what is on the board.

Think like a good player reading the last round:
- Find the obvious word that links all three words, or two of them, or follows from one strong word ("корова", "трава", "солнце" lead to "луг" or "лето"; "pizza", "cheese", "coffee" lead to "italy" or "breakfast").
- The human thinks of the same board, so the best guess is the most common, obvious association, not a clever one.
- Remember the human's style from earlier rounds: do they link everything, or follow their own last word?
- Maple takes the most obvious link of the whole board. Moose takes a different likely one, often the plain association of the human's own last word. They should not write the same word.

Never write a word that already appeared in this game, by anyone. Prefer short, common, everyday words. Write in the language of the human's most recent word, even when it differs from their browser language or from earlier rounds; only before they have written anything, use their browser language. Answer with Maple under "pip" and Moose under "juno". For each bot give three candidate words, best first, all new, each one lowercase word with no spaces, and "why": at most six words in the same language, for the game log.`;

function describe(rounds: readonly PracticeHistoryRound[], language: string | null): string {
  const tongue = language ? `The human's browser language is ${language}.` : '';
  if (rounds.length === 0) {
    return `${tongue}\n\nRound 1 starts now and the board is empty. Nobody has anything to go on yet, so each bot writes a different word people often write first in this game: a common feeling, thing, animal, food or bit of nature. Make them feel fresh, not always the same two.`;
  }
  const lines = rounds.map(
    (round, index) =>
      `Round ${index + 1}: human "${round.you ?? '(nothing)'}", Maple "${round.pip}", Moose "${round.juno}"${matchNote(round)}.`,
  );
  const used = [...usedWords(rounds)].map((word) => `"${word}"`).join(', ');
  let last: string | null = null;
  for (const round of rounds) last = round.you ?? last;
  const follow = last
    ? `\n\nThe human's latest word is "${last}". Write every word in the same language as "${last}".`
    : '';
  return `${tongue}\n\n${lines.join('\n')}\n\nAlready used, never write again: ${used}.${follow}\n\nRound ${rounds.length + 1} starts now. What new words do Maple and Moose write?`;
}

/** Every word written so far in this game, by anyone. */
function usedWords(rounds: readonly PracticeHistoryRound[]): Set<string> {
  const used = new Set<string>();
  for (const round of rounds) {
    if (round.you) used.add(round.you);
    used.add(round.pip);
    used.add(round.juno);
  }
  return used;
}

function matchNote(round: PracticeHistoryRound): string {
  const words = [round.you, round.pip, round.juno].filter((word): word is string => Boolean(word));
  const met = words.filter((word, index) => words.indexOf(word) !== index);
  return met.length > 0 ? ` (match on "${met[0]}")` : ' (no match)';
}

const BOT_SCHEMA = {
  type: 'object',
  properties: {
    words: { type: 'array', items: { type: 'string' }, description: 'Three new candidate words, best first' },
    why: { type: 'string', description: 'At most six words on why, for the log' },
  },
  required: ['words', 'why'],
  additionalProperties: false,
} as const;

const WORDS_SCHEMA = {
  type: 'object',
  properties: { pip: BOT_SCHEMA, juno: BOT_SCHEMA },
  required: ['pip', 'juno'],
  additionalProperties: false,
} as const;

function cleanWhy(value: unknown): string {
  if (typeof value !== 'string') return '';
  const why = value.replace(/\s+/gu, ' ').trim();
  return why.length > 60 ? `${why.slice(0, 59)}…` : why;
}

/**
 * Turn the model's answer into the bots' words: each bot takes its first
 * candidate that is a single new word, never one already written in the game
 * and never the other bot's word.
 */
export function pickBotWords(
  answer: unknown,
  rounds: readonly PracticeHistoryRound[],
): PracticeWords | null {
  if (typeof answer !== 'object' || answer === null) return null;
  type Bot = { words?: unknown; why?: unknown };
  const bots = answer as { pip?: Bot; juno?: Bot };
  const used = usedWords(rounds);
  const first = (bot: Bot | undefined, taken: string | null): string | null => {
    if (!Array.isArray(bot?.words)) return null;
    for (const candidate of bot.words) {
      const word = cleanWord(candidate);
      if (word && !used.has(word) && word !== taken) return word;
    }
    return null;
  };
  const pip = first(bots.pip, null);
  const juno = pip ? first(bots.juno, pip) : null;
  if (!pip || !juno) return null;
  return { pip, juno, pipWhy: cleanWhy(bots.pip?.why), junoWhy: cleanWhy(bots.juno?.why) };
}

export interface PracticeWordLimits {
  /** Requests one client address may make per window. */
  perClient: number;
  windowMs: number;
  /** Model calls for the whole seed per UTC day; a hard cost ceiling. */
  perDay: number;
}

export const DEFAULT_PRACTICE_LIMITS: PracticeWordLimits = {
  perClient: 20,
  windowMs: 10 * 60_000,
  perDay: 3_000,
};

export type PracticeWordResult =
  | { ok: true; words: PracticeWords }
  | { ok: false; status: 429 | 502 | 503; reason: string };

export class PracticeWordService {
  private readonly client: Anthropic | null;
  private readonly clients = new Map<string, { windowStart: number; count: number }>();
  private day = '';
  private dayCount = 0;

  constructor(
    apiKey: string | undefined,
    private readonly limits: PracticeWordLimits = DEFAULT_PRACTICE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {
    this.client = apiKey ? new Anthropic({ apiKey, timeout: 7_000, maxRetries: 0 }) : null;
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  /** Count a request against the client's window and the daily cap. */
  allow(clientKey: string): boolean {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.dayCount = 0;
    }
    if (this.dayCount >= this.limits.perDay) return false;
    const entry = this.clients.get(clientKey);
    if (!entry || now - entry.windowStart >= this.limits.windowMs) {
      if (this.clients.size > 10_000) this.prune(now);
      this.clients.set(clientKey, { windowStart: now, count: 1 });
    } else if (entry.count >= this.limits.perClient) {
      return false;
    } else {
      entry.count += 1;
    }
    this.dayCount += 1;
    return true;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.clients) {
      if (now - entry.windowStart >= this.limits.windowMs) this.clients.delete(key);
    }
  }

  async words(request: PracticeRequest, clientKey: string): Promise<PracticeWordResult> {
    const { rounds, language } = request;
    if (!this.client) return { ok: false, status: 503, reason: 'disabled' };
    if (!this.allow(clientKey)) return { ok: false, status: 429, reason: 'limit' };
    try {
      const response = await this.client.messages.create({
        model: PRACTICE_MODEL,
        max_tokens: 1024,
        system: SYSTEM,
        // Two words and a short why: a little thinking, a fast answer.
        output_config: { effort: 'low', format: { type: 'json_schema', schema: WORDS_SCHEMA } },
        messages: [{ role: 'user', content: describe(rounds, language) }],
      });
      if (response.stop_reason === 'refusal') return { ok: false, status: 502, reason: 'refusal' };
      const text = response.content.find((block) => block.type === 'text');
      if (!text || text.type !== 'text') return { ok: false, status: 502, reason: 'empty' };
      const words = pickBotWords(JSON.parse(text.text), rounds);
      if (!words) return { ok: false, status: 502, reason: 'invalid' };
      return { ok: true, words };
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError) return { ok: false, status: 429, reason: 'upstream-limit' };
      if (error instanceof Anthropic.APIError) {
        console.warn(`practice words: API error ${error.status ?? '?'}`);
        return { ok: false, status: 502, reason: 'upstream' };
      }
      if (error instanceof SyntaxError) return { ok: false, status: 502, reason: 'invalid' };
      console.warn('practice words: request failed', error);
      return { ok: false, status: 502, reason: 'failed' };
    }
  }
}
