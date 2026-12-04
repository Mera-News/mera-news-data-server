import { Types } from 'mongoose';

/** A report in the reader's language at or above this score is shown first. */
export const READER_LANGUAGE_MIN_SCORE = 50;

/**
 * Base language tags ML Kit's on-device translator handles (its 59 languages).
 * A report in one of these can be translated on the reader's phone.
 */
export const ON_DEVICE_TRANSLATABLE = new Set(
  (
    'af ar be bg bn ca cs cy da de el en eo es et fa fi fr ga gl gu he hi hr ht ' +
    'hu id is it ja ka kn ko lt lv mk mr ms mt nl no pl pt ro ru sk sl sq sv sw ' +
    'ta te th tl tr uk ur vi zh'
  ).split(' '),
);

/** Older or regional tags language detection and feeds still use. */
const LANGUAGE_ALIASES: Record<string, string> = {
  iw: 'he',
  in: 'id',
  ji: 'yi',
  fil: 'tl',
  nb: 'no',
  nn: 'no',
};

/** A tag as its base language, aliases resolved: `iw` and `he-IL` -> `he`, `pt_BR` -> `pt`. */
export function canonicalLanguage(tag: string | null | undefined): string {
  const base = (tag ?? '').toLowerCase().split(/[-_]/, 1)[0];
  return LANGUAGE_ALIASES[base] ?? base;
}

/** Ranks: each tier sits above every score (0 to 100) of the tier below. */
const TIER = 1000;
const READER_LANGUAGE_TIER = 3;
const TRANSLATABLE_TIER = 2;
const IMAGE_TIER = 1;

export interface EditionCardLike {
  articleId: Types.ObjectId;
  lang?: string | null;
  score?: number | null;
  /** True when the article has an image. Absent: no image, or an edition built before the field. */
  image?: boolean | null;
}

export interface EditionEntryLike {
  articleId: Types.ObjectId;
  cards?: readonly EditionCardLike[] | null;
}

const isScored = (score: number | null | undefined): score is number =>
  typeof score === 'number' && Number.isFinite(score);

/**
 * How strongly a report is preferred, in four tiers, then by reading score
 * (an unscored report counts 0):
 * 1. in the reader's language, scored READER_LANGUAGE_MIN_SCORE or more, with an image;
 * 2. in the reader's language or one the phone translates on device, with an image;
 * 3. any language, with an image;
 * 4. any report.
 * `language` is the reader's tag as `canonicalLanguage` gives it.
 */
export function readingRank(card: EditionCardLike, language: string): number {
  const score = isScored(card.score) ? card.score : 0;
  if (!card.image) return score;
  const lang = canonicalLanguage(card.lang);
  const tier =
    lang === language && score >= READER_LANGUAGE_MIN_SCORE
      ? READER_LANGUAGE_TIER
      : lang === language || ON_DEVICE_TRANSLATABLE.has(lang)
        ? TRANSLATABLE_TIER
        : IMAGE_TIER;
  return tier * TIER + score;
}

function pick(
  entry: EditionEntryLike,
  language: string,
): { articleId: Types.ObjectId; rank: number } {
  const cards = entry.cards ?? [];
  if (cards.length === 0) return { articleId: entry.articleId, rank: 0 };
  let best = cards[0];
  let bestRank = readingRank(best, language);
  for (let i = 1; i < cards.length; i++) {
    const rank = readingRank(cards[i], language);
    // Strictly greater: an equal rank keeps the earlier card (stored in the
    // order the representative is chosen).
    if (rank > bestRank) {
      best = cards[i];
      bestRank = rank;
    }
  }
  return { articleId: best.articleId, rank: bestRank };
}

/**
 * The article to show for one edition entry. The stored `entry.articleId`
 * when there is no language or no card; otherwise the card with the highest
 * `readingRank`, ties to the earlier card.
 */
export function pickEditionCard(
  entry: EditionEntryLike,
  language: string | null | undefined,
): Types.ObjectId {
  return language
    ? pick(entry, canonicalLanguage(language)).articleId
    : entry.articleId;
}

/**
 * An edition ordered for a reader: every entry shows its picked card, and the
 * entries whose card is a reader-language report (tier 1) come first. Both
 * groups keep the edition's order; nothing is sorted by score. Returns the
 * input unchanged when there is no language.
 */
export function orderEditionForLanguage<T extends EditionEntryLike>(
  entries: T[],
  language: string | null | undefined,
): T[] {
  if (!language) return entries;
  const reader = canonicalLanguage(language);
  const first: T[] = [];
  const rest: T[] = [];
  for (const entry of entries) {
    const { articleId, rank } = pick(entry, reader);
    (rank >= READER_LANGUAGE_TIER * TIER ? first : rest).push({
      ...entry,
      articleId,
    });
  }
  return [...first, ...rest];
}
