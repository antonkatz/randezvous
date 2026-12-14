import { describe, expect, it } from 'vitest';
import {
  FIRST_WORDS,
  FIRST_WORDS_RU,
  PRACTICE_BOTS,
  PRACTICE_MAX_ROUNDS,
  PRACTICE_TARGET,
  PRACTICE_RESULT_MS,
  PRACTICE_SELF,
  PRACTICE_THINK_MS,
  advancePractice,
  applyBotWords,
  awaitBotWords,
  chooseBotWords,
  firstWordsFor,
  wordsForWord,
  continuePractice,
  practiceFinished,
  practiceHistory,
  practiceWinner,
  releaseBotWords,
  practiceSealed,
  sendPracticeWord,
  sharedPracticeWords,
  startPractice,
  summarizePractice,
  type PracticeRound,
} from '../../src/mmmm/practice';
import { scoreReveals } from '../../src/mmmm/protocol';

/** A deterministic generator: a fixed sequence that repeats. */
function sequence(...values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length]!;
}

function round(number: number, words: Record<string, string>): PracticeRound {
  const map = new Map(Object.entries(words));
  return { round: number, words: map, result: scoreReveals(map) };
}

const [PIP, JUNO] = PRACTICE_BOTS.map((bot) => bot.id) as [string, string];

describe('emergency bot words', () => {
  it('are two different common words', () => {
    for (const value of [0, 0.3, 0.6, 0.99]) {
      const words = chooseBotWords([], sequence(value));
      expect(FIRST_WORDS).toContain(words.get(PIP));
      expect(FIRST_WORDS).toContain(words.get(JUNO));
      expect(words.get(PIP)).not.toBe(words.get(JUNO));
    }
  });

  it('never repeat a bot word and never echo the player', () => {
    const history = [round(1, { [PRACTICE_SELF]: 'кофе', [PIP]: 'кофе', [JUNO]: 'дом' })];
    for (const value of [0, 0.3, 0.6, 0.99]) {
      const words = chooseBotWords(history, sequence(value), FIRST_WORDS_RU);
      for (const word of words.values()) expect(['кофе', 'дом']).not.toContain(word);
    }
  });

  it('open in Russian for a Russian browser', () => {
    expect(firstWordsFor('ru-RU')).toBe(FIRST_WORDS_RU);
    expect(firstWordsFor('en-US')).toBe(FIRST_WORDS);
    const words = chooseBotWords([], sequence(0.2), FIRST_WORDS_RU);
    expect(FIRST_WORDS_RU).toContain(words.get(PIP));
  });

  it('vary from game to game', () => {
    const openings = new Set<string>();
    for (let index = 0; index < 40; index += 1) {
      openings.add(chooseBotWords([], sequence(index / 40, ((index * 7) % 40) / 40)).get(PIP)!);
    }
    expect(openings.size).toBeGreaterThan(20);
  });

  it('follow the language the player last wrote in', () => {
    expect(wordsForWord('pizza', FIRST_WORDS_RU)).toBe(FIRST_WORDS);
    expect(wordsForWord('пицца', FIRST_WORDS)).toBe(FIRST_WORDS_RU);
    expect(wordsForWord('42', FIRST_WORDS_RU)).toBe(FIRST_WORDS_RU);
    const state = startPractice(0, sequence(0.5), FIRST_WORDS_RU);
    sendPracticeWord(state, 'pizza');
    advancePractice(state, PRACTICE_THINK_MS + 1, sequence(0.5));
    advancePractice(state, PRACTICE_THINK_MS + PRACTICE_RESULT_MS + 2, sequence(0.5));
    expect(state.round).toBe(2);
    for (const plan of state.planned.values()) expect(FIRST_WORDS).toContain(plan.word);
  });
});

describe('practice rounds', () => {
  it('reveal when everyone has sent and score a match', () => {
    // 0.0 picks the first word for Pip ("love") and the next for Juno ("sun").
    const state = startPractice(0, sequence(0));
    expect(sendPracticeWord(state, ' Love ')).toBe('love');
    expect(sendPracticeWord(state, 'again')).toBeNull();
    expect(advancePractice(state, 1_000)).toBe('none');
    expect(practiceSealed(state, 10_000)).toBe(3);
    expect(advancePractice(state, 10_000)).toBe('revealed');
    expect(state.totals.get(PRACTICE_SELF)).toBe(4);
    expect(state.totals.get(JUNO)).toBe(0);
    expect(state.firstMatchRound).toBe(1);
    // A match does not end the game: it runs to the points target.
    expect(advancePractice(state, 10_000 + PRACTICE_RESULT_MS)).toBe('next-round');
  });

  it('reject more than one word', () => {
    const state = startPractice(0, sequence(0));
    expect(sendPracticeWord(state, 'two words')).toBeNull();
    expect(state.current.words.has(PRACTICE_SELF)).toBe(false);
  });

  it('wait for a tap after a round without the player', () => {
    const state = startPractice(0, sequence(0.5));
    expect(advancePractice(state, PRACTICE_THINK_MS)).toBe('revealed');
    expect(state.idle).toBe(true);
    expect(advancePractice(state, PRACTICE_THINK_MS + PRACTICE_RESULT_MS)).toBe('none');
    continuePractice(state, PRACTICE_THINK_MS + PRACTICE_RESULT_MS);
    expect(state.phase).toBe('think');
    expect(state.round).toBe(2);
  });

  it('end when someone reaches the target, or at the round cap', () => {
    const state = startPractice(0, sequence(0.5));
    let now = 0;
    for (let index = 0; index < PRACTICE_MAX_ROUNDS && state.phase !== 'done'; index += 1) {
      sendPracticeWord(state, `zzz${'q'.repeat(index % 20)}`);
      now += PRACTICE_THINK_MS;
      expect(advancePractice(state, now)).toBe('revealed');
      now += PRACTICE_RESULT_MS;
      advancePractice(state, now);
    }
    expect(state.phase).toBe('done');
    const top = Math.max(...state.totals.values());
    expect(top >= PRACTICE_TARGET || state.rounds.length === PRACTICE_MAX_ROUNDS).toBe(true);
  });

  it('name the winner, or nobody on a tie at the top', () => {
    const state = startPractice(0, sequence(0));
    state.totals = new Map([[PRACTICE_SELF, 16], [PIP, 8], [JUNO, 4]]);
    expect(practiceFinished(state)).toBe(true);
    expect(practiceWinner(state)).toBe(PRACTICE_SELF);
    state.totals = new Map([[PRACTICE_SELF, 16], [PIP, 16], [JUNO, 4]]);
    expect(practiceWinner(state)).toBeNull();
  });

});

describe('model words', () => {
  it('replace the plan only for bots that have not sent', () => {
    const state = startPractice(0, sequence(0));
    sendPracticeWord(state, 'pizza');
    advancePractice(state, PRACTICE_THINK_MS);
    continuePractice(state, PRACTICE_THINK_MS + 1);
    const start = PRACTICE_THINK_MS + 1;
    expect(applyBotWords(state, state.round, { pip: 'Food', juno: 'cheese', pipWhy: 'pizza → food' }, start)).toBe(true);
    expect(state.planned.get(PIP)?.word).toBe('food');
    expect(state.planned.get(JUNO)?.word).toBe('cheese');
    expect(state.current.ai).toBe(true);
    // The why rides with the round, to show after the reveal.
    expect(state.current.why?.get(PIP)).toBe('pizza → food');
    expect(state.current.why?.has(JUNO)).toBe(false);
    // Once both have sent, a late answer changes nothing.
    expect(applyBotWords(state, state.round, { pip: 'late', juno: 'late' }, start + 60_000)).toBe(false);
    // A stale round is ignored.
    expect(applyBotWords(state, state.round - 1, { pip: 'old', juno: 'old' }, start)).toBe(false);
  });

  it('replace both bots in the help round too', () => {
    const state = startPractice(0, sequence(0.5));
    let now = 0;
    for (const word of ['zebra', 'yak']) {
      sendPracticeWord(state, word);
      now += PRACTICE_THINK_MS;
      advancePractice(state, now);
      now += 1;
      continuePractice(state, now);
    }
    expect(state.round).toBe(3);
    if (state.firstMatchRound === 0) {
      applyBotWords(state, 3, { pip: 'animal', juno: 'zoo' }, now);
      expect(state.planned.get(PIP)?.word).toBe('animal');
      expect(state.planned.get(JUNO)?.word).toBe('zoo');
    }
  });

  it('describe the history oldest first', () => {
    const state = startPractice(0, sequence(0));
    sendPracticeWord(state, 'tea');
    advancePractice(state, PRACTICE_THINK_MS);
    expect(practiceHistory(state)).toEqual([{ you: 'tea', pip: 'love', juno: 'sun' }]);
  });
});

describe('waiting for the model', () => {
  it('holds the bots until the model answers, then sends its words', () => {
    const state = startPractice(0, sequence(0));
    sendPracticeWord(state, 'tea');
    advancePractice(state, PRACTICE_THINK_MS);
    continuePractice(state, PRACTICE_THINK_MS);
    const start = PRACTICE_THINK_MS;
    awaitBotWords(state);
    // Long past the bots' own send times, but the model has not answered.
    expect(practiceSealed(state, start + 7_500)).toBe(0);
    expect(applyBotWords(state, state.round, { pip: 'tea', juno: 'milk' }, start + 7_500)).toBe(true);
    releaseBotWords(state, state.round, start + 7_500, sequence(0));
    expect(practiceSealed(state, start + 7_600)).toBe(0);
    expect(practiceSealed(state, start + 8_000)).toBe(2);
    expect(state.planned.get(PIP)?.word).toBe('tea');
  });
});

describe('a warm-up summary', () => {
  it('counts the rounds and points the player shared with each bot', () => {
    const state = startPractice(0, sequence(0));
    state.rounds = [
      round(1, { you: 'кот', [PIP]: 'кот', [JUNO]: 'дом' }),
      round(2, { you: 'ферма', [PIP]: 'луг', [JUNO]: 'ферма' }),
      round(3, { [PIP]: 'лето', [JUNO]: 'лето' }),
    ];
    state.totals = new Map([['you', 8], [PIP, 3], [JUNO, 9]]);
    expect(summarizePractice(state, 42)).toEqual({
      endedAt: 42,
      rounds: 3,
      points: 8,
      // Mid-game (no one reached the target): left early, no winner.
      winner: null,
      finished: false,
      bots: { [PIP]: { rounds: 1, points: 3 }, [JUNO]: { rounds: 1, points: 5 } },
      history: [
        { you: 'кот', pip: 'кот', juno: 'дом' },
        { you: 'ферма', pip: 'луг', juno: 'ферма' },
        { you: null, pip: 'лето', juno: 'лето' },
      ],
    });
    state.phase = 'done';
    expect(summarizePractice(state, 42)).toMatchObject({ winner: JUNO, finished: true });
  });
});

describe('shared words with a bot', () => {
  it('lists words the player and that bot wrote in the same round, most often first', () => {
    const history = [
      { you: 'кот', pip: 'кот', juno: 'дом' },
      { you: 'ферма', pip: 'луг', juno: 'ферма' },
    ];
    const logs = [
      { endedAt: 1, rounds: 2, points: 8, winner: null, finished: true, bots: {}, history },
      { endedAt: 2, rounds: 1, points: 3, winner: null, finished: true, bots: {}, history: [{ you: 'кот', pip: 'кот', juno: 'луг' }] },
    ];
    expect(sharedPracticeWords(logs, PIP)).toEqual([{ word: 'кот', rounds: 2, last: 2 }]);
    expect(sharedPracticeWords(logs, JUNO)).toEqual([{ word: 'ферма', rounds: 1, last: 1 }]);
  });
});
