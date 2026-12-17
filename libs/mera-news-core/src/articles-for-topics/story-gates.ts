import { CountryCodeMapper } from '@mera/shared';
import type { ArticleMatchText } from '@mera/shared/retrieval/must-match';
import type {
  StoryPlace,
  StoryPlaceLevel,
} from '@mera/shared/story-names/story-names.port';

/**
 * A followed story is its topic match plus two gates: where it happens (the
 * story's place, resolved once per topic text) and what it is about (a
 * per-article check, cached per topic text and article).
 *
 * Bumping `STORY_GATES_VERSION` regenerates stored places and invalidates
 * cached followed-story answers and article checks.
 */
export const STORY_GATES_VERSION = 2;

const LEVELS: readonly StoryPlaceLevel[] = [
  'city',
  'region',
  'country',
  'bloc',
  'anywhere',
];

/** At most this many other spellings of a place are kept. */
const MAX_PLACE_NAMES = 6;

/**
 * A stored or generated place, cleaned: a known level, trimmed names of 2 to
 * 60 characters, deduplicated without case. Null when unusable, which the
 * caller treats as no place at all.
 */
export function cleanStoryPlace(raw: unknown): StoryPlace | null {
  const p = raw as Partial<StoryPlace> | null;
  if (!p || !LEVELS.includes(p.level as StoryPlaceLevel)) return null;
  const level = p.level as StoryPlaceLevel;
  if (level === 'anywhere') {
    return { level, name: '', code: '', names: [] };
  }
  const clean = (s: unknown) =>
    typeof s === 'string' ? s.normalize('NFC').trim() : '';
  const name = clean(p.name);
  if (name.length < 2 || name.length > 60) return null;
  const seen = new Set([name.toLowerCase()]);
  const names: string[] = [];
  for (const n of Array.isArray(p.names) ? p.names.map(clean) : []) {
    if (n.length < 2 || n.length > 60 || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    names.push(n);
    if (names.length === MAX_PLACE_NAMES) break;
  }
  return { level, name, code: clean(p.code).toUpperCase(), names };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One pattern per spelling. A short all-capitals spelling ("EU", "NYC")
 * matches only in capitals, so "eu" inside another language's words does not.
 */
function placePatterns(place: StoryPlace): RegExp[] {
  return [place.name, ...place.names].map((n) => {
    const caseSensitive = n.length <= 3 && n === n.toUpperCase();
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(n)}(?![\\p{L}\\p{N}])`,
      caseSensitive ? 'u' : 'iu',
    );
  });
}

/** True when the article's title or description names the place. */
function namesPlace(patterns: RegExp[], text: ArticleMatchText): boolean {
  const hay = [text.titleEn, text.descriptionEn, text.titleOriginal]
    .filter((t): t is string => typeof t === 'string' && t.length > 0)
    .join('\u0001');
  return patterns.some((p) => p.test(hay));
}

export interface StoryPlaceArticle {
  geoTags: {
    city?: string;
    region?: string;
    countryCode: string;
    source?: string;
  }[];
  text: ArticleMatchText;
  /** The publisher's alpha-3 country, or null when unknown. */
  publisherCountry: string | null;
}

/**
 * Where an article stands against a followed story's place:
 * - `in`: it happens there (a matching event-place tag, or the text names it,
 *   or, for a country, an untagged article from a publisher in it). A tag
 *   from the article's address is the desk's place, not the story's: a match
 *   admits, a miss counts as untagged;
 * - `out`: it does not;
 * - `ask`: an untagged article on a city or region story that does not name
 *   it, decided by the article check's place answer.
 */
export type PlaceStanding = 'in' | 'out' | 'ask';

/** True for a tag read from the article's address (the desk's place). */
export const isAddressTag = (t: { source?: string }): boolean =>
  t.source === 'url';

export function placeStanding(
  place: StoryPlace,
  article: StoryPlaceArticle,
  patterns: RegExp[] = placePatterns(place),
): PlaceStanding {
  if (place.level === 'anywhere') return 'in';
  const spellings = new Set(
    [place.name, ...place.names].map((n) => n.toLowerCase()),
  );
  const hits = (t: StoryPlaceArticle['geoTags'][number]): boolean => {
    switch (place.level) {
      case 'city':
        return !!t.city && spellings.has(t.city.toLowerCase());
      case 'region':
        return !!t.region && spellings.has(t.region.toLowerCase());
      default:
        return t.countryCode?.toUpperCase() === place.code;
    }
  };
  if (article.geoTags.some((t) => isAddressTag(t) && hits(t))) return 'in';
  const eventTags = article.geoTags.filter((t) => !isAddressTag(t));
  if (eventTags.length > 0) return eventTags.some(hits) ? 'in' : 'out';
  if (namesPlace(patterns, article.text)) return 'in';
  if (place.level === 'country') {
    const alpha3 = place.code ? CountryCodeMapper.toAlpha3(place.code) : null;
    return alpha3 !== null && article.publisherCountry === alpha3
      ? 'in'
      : 'out';
  }
  return place.level === 'bloc' ? 'out' : 'ask';
}

/** `placeStanding` for many articles, building the patterns once. */
export function placeStandings(
  place: StoryPlace,
  articles: StoryPlaceArticle[],
): PlaceStanding[] {
  const patterns = placePatterns(place);
  return articles.map((a) => placeStanding(place, a, patterns));
}

/** The topic text as the check cache keys it: case, spacing and form folded. */
export const normalizeStoryText = (text: string): string =>
  text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
