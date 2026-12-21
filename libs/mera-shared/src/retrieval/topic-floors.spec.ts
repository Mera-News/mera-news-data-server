import {
  distinctiveWords,
  keepsMatch,
  topicFloors,
  wordHits,
} from './topic-floors';

const config = (env: Record<string, string>) => ({
  get: <T>(key: string) => env[key] as T | undefined,
});

describe('topicFloors', () => {
  it('counts down from the base on the calibrated model', () => {
    expect(topicFloors(config({}))).toEqual({
      story: 0.78,
      storyWords: 0.74,
      topic: 0.78,
      search: 0.74,
    });
    expect(topicFloors(config({ VECTOR_MIN_SCORE: '0.8' })).topic).toBe(0.8);
  });

  it('gives a followed story its own floor when STORY_MIN_SCORE is set', () => {
    const f = topicFloors(
      config({ VECTOR_MIN_SCORE: '0.76', STORY_MIN_SCORE: '0.78' }),
    );
    expect(f).toEqual({
      story: 0.78,
      storyWords: 0.74,
      topic: 0.76,
      search: 0.74,
    });
    expect(keepsMatch(0.77, true, f, [], () => '')).toBe(false);
    expect(keepsMatch(0.77, false, f, [], () => '')).toBe(true);
    expect(
      topicFloors(config({ VECTOR_MIN_SCORE: '0.8', STORY_MIN_SCORE: '0.9' }))
        .search,
    ).toBe(0.8);
    expect(() => topicFloors(config({ STORY_MIN_SCORE: '1.2' }))).toThrow();
  });

  it('uses the base for every kind on another model', () => {
    const f = topicFloors(
      config({
        EMBEDDING_PROVIDER: 'openai-compatible',
        VECTOR_MIN_SCORE: '0.6',
      }),
    );
    expect(f).toEqual({ story: 0.6, storyWords: 0.6, topic: 0.6, search: 0.6 });
    expect(keepsMatch(0.59, true, f, ['x', 'y'], () => 'x y')).toBe(false);
  });
});

describe('words', () => {
  it('drops short, generic and numeric words', () => {
    expect(distinctiveWords('Epstein Files Bill Law US Congress 2026')).toEqual(
      ['epstein', 'congress'],
    );
  });

  it('counts a word that starts a word, never one inside a word', () => {
    expect(wordHits(['vote', 'congress'], 'congress votes today')).toBe(2);
    expect(wordHits(['vote'], 'devote')).toBe(0);
  });

  it('keeps a story match in the word band only with two words', () => {
    const f = topicFloors(config({}));
    const words = ['epstein', 'congress'];
    expect(keepsMatch(0.75, true, f, words, () => 'epstein and congress')).toBe(
      true,
    );
    expect(keepsMatch(0.75, true, f, words, () => 'epstein only')).toBe(false);
    expect(
      keepsMatch(0.75, false, f, words, () => 'epstein and congress'),
    ).toBe(false);
  });

  it('asks a one-word story for its one word, and keeps nothing in the band for a story with none', () => {
    const f = topicFloors(config({}));
    expect(keepsMatch(0.75, true, f, ['bhopal'], () => 'rain in bhopal')).toBe(
      true,
    );
    expect(keepsMatch(0.75, true, f, ['bhopal'], () => 'rain in indore')).toBe(
      false,
    );
    expect(keepsMatch(0.75, true, f, [], () => 'anything')).toBe(false);
    expect(keepsMatch(0.79, true, f, [], () => 'anything')).toBe(true);
  });
});
