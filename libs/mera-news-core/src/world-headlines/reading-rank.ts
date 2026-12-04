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
/** Inside a reader-country tier, a report with an image sits above every score without one. */
const IMAGE_BONUS = 200;
const COUNTRY_LANGUAGE_TIER = 6;
const COUNTRY_TRANSLATABLE_TIER = 5;
const READER_LANGUAGE_TIER = 4;
const TRANSLATABLE_TIER = 3;
const IMAGE_TIER = 2;
/** A pick at or above this rank moves its story to the top of the list. */
const LEAD_RANK = READER_LANGUAGE_TIER * TIER;

export interface EditionCardLike {
  articleId: Types.ObjectId;
  lang?: string | null;
  score?: number | null;
  /** True when the article has an image. Absent: no image, or an edition built before the field. */
  image?: boolean | null;
  /** The source's alpha-3 country. Absent: a wire outlet, or an edition built before the field. */
  country?: string | null;
}

export interface EditionEntryLike {
  articleId: Types.ObjectId;
  cards?: readonly EditionCardLike[] | null;
}

/** Who the pick is for: a canonical base language and the reader's alpha-3 countries. */
export interface EditionReader {
  language: string;
  countries?: ReadonlySet<string> | null;
}

const isScored = (score: number | null | undefined): score is number =>
  typeof score === 'number' && Number.isFinite(score);

/**
 * How strongly a report is preferred, in six tiers, then by reading score (an
 * unscored report counts 0):
 * 1. from one of the reader's countries, in the reader's language, scored
 *    READER_LANGUAGE_MIN_SCORE or more (an image first);
 * 2. from one of the reader's countries, in a language the phone translates on
 *    device, scored READER_LANGUAGE_MIN_SCORE or more (an image first);
 * 3. in the reader's language, scored READER_LANGUAGE_MIN_SCORE or more, with an image;
 * 4. in the reader's language or one the phone translates on device, with an image;
 * 5. any language, with an image;
 * 6. any report.
 * `reader.language` is a tag as `canonicalLanguage` gives it.
 */
export function readingRank(
  card: EditionCardLike,
  reader: EditionReader,
): number {
  const score = isScored(card.score) ? card.score : 0;
  const lang = canonicalLanguage(card.lang);
  const inLanguage = lang === reader.language;
  const readable = inLanguage || ON_DEVICE_TRANSLATABLE.has(lang);
  const qualifies = score >= READER_LANGUAGE_MIN_SCORE;
  if (
    qualifies &&
    readable &&
    card.country &&
    reader.countries?.has(card.country)
  ) {
    const tier = inLanguage ? COUNTRY_LANGUAGE_TIER : COUNTRY_TRANSLATABLE_TIER;
    return tier * TIER + (card.image ? IMAGE_BONUS : 0) + score;
  }
  if (!card.image) return score;
  const tier =
    inLanguage && qualifies
      ? READER_LANGUAGE_TIER
      : readable
        ? TRANSLATABLE_TIER
        : IMAGE_TIER;
  return tier * TIER + score;
}

function pick(
  entry: EditionEntryLike,
  reader: EditionReader,
): { articleId: Types.ObjectId; rank: number } {
  const cards = entry.cards ?? [];
  if (cards.length === 0) return { articleId: entry.articleId, rank: 0 };
  let best = cards[0];
  let bestRank = readingRank(best, reader);
  for (let i = 1; i < cards.length; i++) {
    const rank = readingRank(cards[i], reader);
    // Strictly greater: an equal rank keeps the earlier card (stored in the
    // order the representative is chosen).
    if (rank > bestRank) {
      best = cards[i];
      bestRank = rank;
    }
  }
  return { articleId: best.articleId, rank: bestRank };
}

const readerOf = (
  language: string,
  countries: ReadonlySet<string> | null | undefined,
): EditionReader => ({ language: canonicalLanguage(language), countries });

/**
 * The article to show for one edition entry. The stored `entry.articleId`
 * when there is no language or no card; otherwise the card with the highest
 * `readingRank`, ties to the earlier card.
 */
export function pickEditionCard(
  entry: EditionEntryLike,
  language: string | null | undefined,
  countries?: ReadonlySet<string> | null,
): Types.ObjectId {
  return language
    ? pick(entry, readerOf(language, countries)).articleId
    : entry.articleId;
}

/**
 * An edition ordered for a reader: every entry shows its picked card, and the
 * entries whose card is in the first three tiers (a reader-country report, or
 * a reader-language one) come first. Both groups keep the edition's order;
 * nothing is sorted by score. Returns the input unchanged when there is no
 * language.
 */
export function orderEditionForLanguage<T extends EditionEntryLike>(
  entries: T[],
  language: string | null | undefined,
  countries?: ReadonlySet<string> | null,
): T[] {
  if (!language) return entries;
  const reader = readerOf(language, countries);
  const first: T[] = [];
  const rest: T[] = [];
  for (const entry of entries) {
    const { articleId, rank } = pick(entry, reader);
    (rank >= LEAD_RANK ? first : rest).push({ ...entry, articleId });
  }
  return [...first, ...rest];
}
