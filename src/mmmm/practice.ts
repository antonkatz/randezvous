import { normalizeWord, scoreReveals, wordCharacters, type RoundResult } from './protocol';

/**
 * Practice: a local game against two bots, so a first visit starts playing at
 * once even when nobody else is online. It never touches the mesh: no room is
 * announced, nothing is signed, and nothing is recorded or scored for real.
 *
 * The bots cannot see the player's sealed word. They match by the game's own
 * convergence: everyone sees the last round, so the bots lean on the words the
 * player has already shown, the way real players drift towards one another.
 */

export const PRACTICE_SELF = 'you';
export const PRACTICE_THINK_MS = 20_000;
export const PRACTICE_RESULT_MS = 6_000;
/** A practice game is a real game: first to this many points wins. */
export const PRACTICE_TARGET = 15;
/** A safety stop for a game nobody wins. */
export const PRACTICE_MAX_ROUNDS = 30;
const BOT_DELAY_MIN_MS = 3_500;
const BOT_DELAY_MAX_MS = 7_000;
/** After the model answers late, a bot that was due still "finishes typing" for a moment. */
const BOT_LATE_MIN_MS = 500;
const BOT_LATE_MAX_MS = 2_000;

export interface PracticeBot {
  id: string;
  name: string;
  emoji: string;
  hue: number;
}

export const PRACTICE_BOTS: readonly PracticeBot[] = [
  // The ids stay as first shipped: stored warm-ups and connections are keyed by them.
  { id: 'bot-pip', name: 'Maple', emoji: '🍁', hue: 12 },
  { id: 'bot-juno', name: 'Moose', emoji: '🦌', hue: 30 },
];

/**
 * Words people often write first when there is no prompt. Round 1 draws the
 * bots' words from here at random, so every warm-up opens differently.
 */
export const FIRST_WORDS: readonly string[] = [
  'love', 'sun', 'cat', 'dog', 'home', 'water', 'music', 'happy', 'coffee', 'pizza',
  'money', 'tree', 'blue', 'sky', 'friend', 'hello', 'dream', 'food', 'fire', 'moon',
  'sea', 'beach', 'summer', 'winter', 'rain', 'snow', 'flower', 'apple', 'banana', 'chocolate',
  'bread', 'cake', 'tea', 'car', 'book', 'phone', 'game', 'party', 'smile', 'heart',
  'star', 'night', 'morning', 'family', 'mom', 'baby', 'bird', 'horse', 'fish', 'forest',
  'mountain', 'river', 'city', 'travel', 'gold', 'red', 'green', 'light', 'peace', 'time',
];

/** The same idea for Russian-speaking players. */
export const FIRST_WORDS_RU: readonly string[] = [
  'любовь', 'солнце', 'кот', 'собака', 'дом', 'вода', 'музыка', 'счастье', 'кофе', 'еда',
  'деньги', 'дерево', 'небо', 'друг', 'привет', 'мечта', 'море', 'огонь', 'луна', 'мама',
  'лето', 'зима', 'дождь', 'снег', 'цветок', 'яблоко', 'шоколад', 'хлеб', 'торт', 'чай',
  'машина', 'книга', 'телефон', 'игра', 'праздник', 'улыбка', 'сердце', 'звезда', 'ночь', 'утро',
  'семья', 'ребёнок', 'птица', 'лошадь', 'рыба', 'лес', 'гора', 'река', 'город', 'путешествие',
  'золото', 'красный', 'зелёный', 'свет', 'мир', 'время', 'радость', 'кошка', 'пицца', 'отпуск',
];

/** First words in the player's language, from the browser's language tag. */
export function firstWordsFor(language: string | undefined): readonly string[] {
  return language?.toLowerCase().startsWith('ru') ? FIRST_WORDS_RU : FIRST_WORDS;
}

/**
 * The word list for the language a word is written in: a player with a Russian
 * browser who types English gets English words back, and the other way round.
 */
export function wordsForWord(word: string, fallback: readonly string[]): readonly string[] {
  if (/\p{Script=Cyrillic}/u.test(word)) return FIRST_WORDS_RU;
  if (/\p{Script=Latin}/u.test(word)) return FIRST_WORDS;
  return fallback;
}

export type PracticePhase = 'think' | 'result' | 'done';

export interface PracticeRound {
  round: number;
  /** Player id → normalized word, for the players who sent one. */
  words: Map<string, string>;
  result: RoundResult | null;
  /** The bots' words came from the language model, not the built-in rule. */
  ai?: boolean;
  /** Bot id → a few words on why it chose its word, shown after the reveal. */
  why?: Map<string, string>;
}

export interface PracticeState {
  phase: PracticePhase;
  round: number;
  startedAt: number;
  thinkEnd: number;
  resultUntil: number;
  /** Bot id → [word, the time the bot sends it]. Hidden until the reveal. */
  planned: Map<string, { word: string; at: number }>;
  /** The model is choosing this round's words; the bots hold their words until it answers. */
  awaitingWords: boolean;
  /** Common first words in the player's language, for the rule-based bots. */
  firstWords: readonly string[];
  current: PracticeRound;
  rounds: PracticeRound[];
  totals: Map<string, number>;
  /** The round the player first matched in, or 0. */
  firstMatchRound: number;
  /** The player let a round pass without a word; the next one waits for a tap. */
  idle: boolean;
}

export type Rng = () => number;

function pick<T>(items: readonly T[], rng: Rng): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))]!;
}

export function practicePlayers(): string[] {
  return [PRACTICE_SELF, ...PRACTICE_BOTS.map((bot) => bot.id)];
}

/**
 * An emergency plan, used only when the model's words never arrive (no network,
 * the worker down): two different common words that no bot has written yet.
 * There is no strategy here on purpose; the model is what plays.
 */
export function chooseBotWords(
  rounds: readonly PracticeRound[],
  rng: Rng = Math.random,
  firstWords: readonly string[] = FIRST_WORDS,
): Map<string, string> {
  const [first, second] = PRACTICE_BOTS as [PracticeBot, PracticeBot];
  const used = new Set<string>();
  for (const round of rounds) {
    for (const bot of PRACTICE_BOTS) {
      const word = round.words.get(bot.id);
      if (word) used.add(word);
    }
  }
  const fresh = firstWords.filter((word) => !used.has(word));
  const pool = fresh.length >= 2 ? fresh : firstWords;
  const a = pick(pool, rng);
  const words = new Map<string, string>();
  words.set(first.id, a);
  words.set(second.id, pick(pool.filter((word) => word !== a), rng));
  return words;
}

export function startPractice(
  now: number,
  rng: Rng = Math.random,
  firstWords: readonly string[] = FIRST_WORDS,
): PracticeState {
  const state: PracticeState = {
    phase: 'think',
    round: 0,
    startedAt: now,
    thinkEnd: 0,
    resultUntil: 0,
    planned: new Map(),
    awaitingWords: false,
    firstWords,
    current: { round: 0, words: new Map(), result: null },
    rounds: [],
    totals: new Map(practicePlayers().map((player) => [player, 0])),
    firstMatchRound: 0,
    idle: false,
  };
  beginRound(state, now, rng);
  return state;
}

export function beginRound(state: PracticeState, now: number, rng: Rng = Math.random): void {
  state.round += 1;
  state.phase = 'think';
  state.idle = false;
  state.thinkEnd = now + PRACTICE_THINK_MS;
  state.current = { round: state.round, words: new Map(), result: null };
  state.planned = new Map();
  state.awaitingWords = false;
  // The emergency words follow the language the player last wrote in.
  let lastWord: string | undefined;
  for (const round of state.rounds) lastWord = round.words.get(PRACTICE_SELF) ?? lastWord;
  const words = lastWord ? wordsForWord(lastWord, state.firstWords) : state.firstWords;
  for (const [bot, word] of chooseBotWords(state.rounds, rng, words)) {
    const delay = BOT_DELAY_MIN_MS + rng() * (BOT_DELAY_MAX_MS - BOT_DELAY_MIN_MS);
    state.planned.set(bot, { word, at: now + delay });
  }
}

/** Seal the player's word. Returns the normalized word, or null when it is not one word. */
export function sendPracticeWord(state: PracticeState, input: string): string | null {
  if (state.phase !== 'think' || state.current.words.has(PRACTICE_SELF)) return null;
  const word = normalizeWord(input);
  if (!word) return null;
  state.current.words.set(PRACTICE_SELF, word);
  return word;
}

/** How many players have sent a word this round. */
export function practiceSealed(state: PracticeState, now: number): number {
  let count = state.current.words.has(PRACTICE_SELF) ? 1 : 0;
  if (state.awaitingWords) return count;
  for (const plan of state.planned.values()) if (plan.at <= now) count += 1;
  return count;
}

export type PracticeStep = 'none' | 'revealed' | 'next-round' | 'done';

/**
 * Advance the clock. The round reveals when everyone has sent a word or the
 * time runs out; the next round starts after the result, unless the player
 * sat the round out or practice is over.
 */
export function advancePractice(
  state: PracticeState,
  now: number,
  rng: Rng = Math.random,
): PracticeStep {
  if (state.phase === 'think') {
    const everyone = practiceSealed(state, now) === practicePlayers().length;
    if (!everyone && now < state.thinkEnd) return 'none';
    revealRound(state, now);
    return 'revealed';
  }
  if (state.phase === 'result' && now >= state.resultUntil) {
    if (practiceFinished(state)) {
      state.phase = 'done';
      return 'done';
    }
    if (state.idle) return 'none';
    beginRound(state, now, rng);
    return 'next-round';
  }
  return 'none';
}

/** Skip the rest of the result pause, or resume after an idle round. */
export function continuePractice(state: PracticeState, now: number, rng: Rng = Math.random): void {
  if (state.phase !== 'result') return;
  if (practiceFinished(state)) {
    state.phase = 'done';
    return;
  }
  beginRound(state, now, rng);
}

export function practiceFinished(state: PracticeState): boolean {
  if (state.round >= PRACTICE_MAX_ROUNDS) return true;
  for (const total of state.totals.values()) if (total >= PRACTICE_TARGET) return true;
  return false;
}

/** The winner of a finished game: the highest total, or null for a draw at the top. */
export function practiceWinner(state: PracticeState): string | null {
  let best: string | null = null;
  let bestTotal = -1;
  let tied = false;
  for (const [player, total] of state.totals) {
    if (total > bestTotal) {
      best = player;
      bestTotal = total;
      tied = false;
    } else if (total === bestTotal) {
      tied = true;
    }
  }
  return tied ? null : best;
}

function revealRound(state: PracticeState, now: number): void {
  for (const [bot, plan] of state.planned) state.current.words.set(bot, plan.word);
  const result = scoreReveals(state.current.words);
  state.current.result = result;
  for (const [player, score] of result.scores) {
    state.totals.set(player, (state.totals.get(player) ?? 0) + score.points);
  }
  if (state.firstMatchRound === 0 && (result.scores.get(PRACTICE_SELF)?.points ?? 0) > 0) {
    state.firstMatchRound = state.round;
  }
  state.idle = !state.current.words.has(PRACTICE_SELF);
  state.rounds.push(state.current);
  state.phase = 'result';
  state.resultUntil = now + PRACTICE_RESULT_MS;
}

/** One coaching line for the result screen, chosen from what just happened. */
export function practiceTip(state: PracticeState): string {
  const last = state.rounds[state.rounds.length - 1];
  if (!last?.result) return '';
  const mine = last.result.scores.get(PRACTICE_SELF);
  if (!last.words.has(PRACTICE_SELF)) {
    return 'Time ran out. Tap Next round when you’re ready.';
  }
  if (mine && mine.points > 0) {
    return `+${mine.points}! Longer words score more.`;
  }
  const botsMatched = last.result.groups.some((group) => group.players.length > 1);
  if (botsMatched) {
    return 'They matched, you didn’t. Next round, write a new word that links these.';
  }
  return 'No match. Next round, write a new word that links these.';
}

/** The revealed rounds as the practice-words endpoint takes them, oldest first. */
export function practiceHistory(state: PracticeState): Array<{ you: string | null; pip: string; juno: string }> {
  const [pip, juno] = PRACTICE_BOTS as [PracticeBot, PracticeBot];
  return state.rounds.slice(-30).map((round) => ({
    you: round.words.get(PRACTICE_SELF) ?? null,
    pip: round.words.get(pip.id) ?? '',
    juno: round.words.get(juno.id) ?? '',
  }));
}

/**
 * Swap in the model's words for a round that is still running. They replace
 * the rule-based plan entirely; a bot that has already sent keeps its word.
 * Returns whether any word changed.
 */
export function applyBotWords(
  state: PracticeState,
  round: number,
  words: { pip: string; juno: string; pipWhy?: string; junoWhy?: string },
  now: number,
): boolean {
  if (state.phase !== 'think' || state.round !== round) return false;
  const [pipBot, junoBot] = PRACTICE_BOTS as [PracticeBot, PracticeBot];
  const pip = normalizeWord(words.pip);
  const juno = normalizeWord(words.juno);
  let changed = false;
  for (const [bot, word, why] of [[pipBot.id, pip, words.pipWhy], [junoBot.id, juno, words.junoWhy]] as const) {
    const plan = state.planned.get(bot);
    if (!plan || !word || (plan.at <= now && !state.awaitingWords)) continue;
    plan.word = word;
    if (why) (state.current.why ??= new Map()).set(bot, why);
    else state.current.why?.delete(bot);
    changed = true;
  }
  if (changed) state.current.ai = true;
  return changed;
}

/** The model has been asked for this round's words: the bots wait for its answer. */
export function awaitBotWords(state: PracticeState): void {
  if (state.phase === 'think') state.awaitingWords = true;
}

/**
 * Stop waiting for the model (it answered, failed, or timed out). A bot whose
 * time has already passed sends a moment later, as if it just finished typing.
 */
export function releaseBotWords(state: PracticeState, round: number, now: number, rng: Rng = Math.random): void {
  if (state.round !== round || !state.awaitingWords) return;
  state.awaitingWords = false;
  for (const plan of state.planned.values()) {
    if (plan.at <= now) plan.at = now + BOT_LATE_MIN_MS + rng() * (BOT_LATE_MAX_MS - BOT_LATE_MIN_MS);
  }
}

/** A finished warm-up as this browser remembers it: no words, just the outcome. */
export interface PracticeGameLog {
  endedAt: number;
  rounds: number;
  /** The player's final points. */
  points: number;
  /** PRACTICE_SELF, a bot id, or null for a draw or a warm-up left early. */
  winner: string | null;
  /** False when the player left before anyone reached the target. */
  finished: boolean;
  /** Bot id → what the player shared with that bot: matched rounds and their points. */
  bots: Record<string, { rounds: number; points: number }>;
  /** Every round's words, oldest first, to replay the warm-up later. */
  history: Array<{ you: string | null; pip: string; juno: string }>;
}

/** The words the player and one bot both wrote in the same round, across warm-ups. */
export function sharedPracticeWords(
  logs: readonly PracticeGameLog[],
  botId: string,
): Array<{ word: string; rounds: number; last: number }> {
  const key = PRACTICE_BOTS[0]?.id === botId ? 'pip' : 'juno';
  const words = new Map<string, { rounds: number; last: number }>();
  for (const log of logs) {
    for (const round of log.history) {
      if (!round.you || round.you !== round[key]) continue;
      const entry = words.get(round.you) ?? { rounds: 0, last: 0 };
      entry.rounds += 1;
      entry.last = Math.max(entry.last, log.endedAt);
      words.set(round.you, entry);
    }
  }
  return [...words]
    .map(([word, entry]) => ({ word, ...entry }))
    .sort((left, right) => right.rounds - left.rounds || right.last - left.last || left.word.localeCompare(right.word));
}

/**
 * Sum up a finished warm-up. A round where the player and a bot wrote the same
 * word counts as a shared round, worth that word's length, the same per-pair
 * score a real game gives.
 */
export function summarizePractice(state: PracticeState, endedAt: number): PracticeGameLog {
  const bots: PracticeGameLog['bots'] = {};
  for (const bot of PRACTICE_BOTS) bots[bot.id] = { rounds: 0, points: 0 };
  for (const round of state.rounds) {
    const mine = round.words.get(PRACTICE_SELF);
    if (!mine) continue;
    for (const bot of PRACTICE_BOTS) {
      if (round.words.get(bot.id) !== mine) continue;
      bots[bot.id]!.rounds += 1;
      bots[bot.id]!.points += wordCharacters(mine);
    }
  }
  return {
    endedAt,
    rounds: state.rounds.length,
    points: state.totals.get(PRACTICE_SELF) ?? 0,
    winner: state.phase === 'done' ? practiceWinner(state) : null,
    finished: state.phase === 'done',
    bots,
    history: practiceHistory(state),
  };
}
