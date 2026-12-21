import { type ConfigReader } from '../config/env-choice';
import {
  isCalibratedEmbedding,
  storyMinScore,
  vectorMinScore,
} from '../embedding-provider/embedding-config';

/**
 * Score floors for topic and followed-story matches. Topics use
 * `VECTOR_MIN_SCORE` (the base, 0.78 by default); a followed story uses
 * `STORY_MIN_SCORE` when set, else the base, so a deployment can fetch more
 * candidates for topics without loosening its followed stories.
 *
 * On the calibrated model, measured against labelled matches:
 * - a followed story keeps a match at its floor or above, or down to
 *   `floor - 0.04` when the article holds two of the story's distinctive
 *   words, or its one word when it has only one (the same relevant matches
 *   as a flat `base - 0.02`, with half the off-story ones);
 * - any other topic keeps a match at the base: its articles are read and
 *   scored by a model on the reader's side, so the floor stays close to what
 *   is relevant (`base - 0.01` fetched about twice the off-topic matches for
 *   half again the relevant ones); a word rule did not help there.
 * The search reaches down to the lowest floor. On any other model the offsets
 * mean nothing, so every floor is the base and no word rule applies.
 */
export interface TopicFloors {
  /** A followed story's match at or above this is kept. */
  story: number;
  /** A followed story's match at or above this is kept when it names the story. */
  storyWords: number;
  /** Any other topic's floor. */
  topic: number;
  /** The vector search floor: the lowest of the floors. */
  search: number;
}

export const STORY_WORDS_OFFSET = 0.04;
/** Distinctive topic words an article needs in the story's word band (fewer when the story has fewer). */
export const STORY_WORDS_REQUIRED = 2;

const round = (n: number) => Math.round(n * 1000) / 1000;

export function topicFloors(config: ConfigReader): TopicFloors {
  const base = vectorMinScore(config);
  const story = storyMinScore(config);
  if (!isCalibratedEmbedding(config)) {
    return {
      story,
      storyWords: story,
      topic: base,
      search: Math.min(story, base),
    };
  }
  const storyWords = round(story - STORY_WORDS_OFFSET);
  return { story, storyWords, topic: base, search: Math.min(storyWords, base) };
}

/**
 * Words too common in news to show an article is about a topic. Distinctive
 * words are the topic's other words of four letters or more.
 */
const GENERIC_WORDS = new Set(
  (
    'news update updates latest case about into over from with laws bill ' +
    'files file report reports rule rules market trends crisis events wave ' +
    'attacks options policy system network'
  ).split(' '),
);

/**
 * Also not enough on their own to show an article names a story: words that
 * many unrelated reports share.
 */
const NAME_GENERIC_WORDS = new Set(
  'party summit protest protests india indian netherlands dutch amsterdam'.split(
    ' ',
  ),
);

const WORD = /[\p{L}\p{N}]+/gu;

/** Whether one word of a story's name is enough to show an article names it. */
export function isDistinctiveNameWord(word: string): boolean {
  const w = word.normalize('NFC').toLowerCase();
  return distinctiveWords(w).length === 1 && !NAME_GENERIC_WORDS.has(w);
}

/** The topic's distinctive words, lowercased, each once. */
export function distinctiveWords(text: string): string[] {
  const words = text.normalize('NFC').toLowerCase().match(WORD) ?? [];
  return [
    ...new Set(
      words.filter(
        (w) => w.length >= 4 && !GENERIC_WORDS.has(w) && !/^\d+$/.test(w),
      ),
    ),
  ];
}

/**
 * How many of `words` start a word in the lowercased `haystack` ("elect"
 * counts in "elections"; a prefix inside a word does not).
 */
export function wordHits(words: readonly string[], haystack: string): number {
  const text = haystack.normalize('NFC').toLowerCase();
  let hits = 0;
  for (const w of words) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escaped}`, 'u').test(text)) hits++;
  }
  return hits;
}

/**
 * Whether a vector match with `score` stays. A followed story below its
 * floor is kept in the word band when `haystack` holds enough of `words`.
 */
export function keepsMatch(
  score: number,
  strict: boolean,
  floors: TopicFloors,
  words: readonly string[],
  haystack: () => string,
): boolean {
  if (!strict) return score >= floors.topic;
  if (score >= floors.story) return true;
  if (score < floors.storyWords || floors.storyWords >= floors.story) {
    return false;
  }
  if (words.length === 0) return false;
  return (
    wordHits(words, haystack()) >= Math.min(STORY_WORDS_REQUIRED, words.length)
  );
}
