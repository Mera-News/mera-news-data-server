import type { ArticleMatchText } from '@mera/shared/retrieval/must-match';
import type { StoryPlace } from '@mera/shared/story-names/story-names.port';

/**
 * Place-name matching: whether an article's English title or description
 * names a place, by word, ignoring case, accents and the separator between
 * words ("Nieuw-West", "Nieuw West" and "NIEUW–WEST" are one name).
 */

/** Letters NFD does not decompose. */
const EXTRA_FOLDS: Record<string, string> = {
  ø: 'o',
  Ø: 'o',
  ł: 'l',
  Ł: 'l',
  đ: 'd',
  Đ: 'd',
  ı: 'i',
};

export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[øØłŁđĐı]/g, (c) => EXTRA_FOLDS[c])
    .toLowerCase();
}

/** Whitespace, any dash and the minus sign, between the words of a name. */
const SEPARATOR = /[\s\p{Pd}−]+/u;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BEFORE = '(?<![\\p{L}\\p{N}])';
const AFTER = '(?![\\p{L}\\p{N}])';

/** A short all-capitals spelling ("EU", "NYC") matches only in capitals. */
export const isShortCaps = (name: string) =>
  name.length <= 3 && /\p{Lu}/u.test(name) && name === name.toUpperCase();

/** Words of up to three letters that the text index's English analyzer drops. */
const STOP_WORDS = new Set(
  'a an and are as at be but by for if in is it no not of on or the to was'.split(
    ' ',
  ),
);
/** A short capitals name the text index can never find ("IN" for Indiana). */
export const isStopWordCaps = (name: string) =>
  isShortCaps(name.trim()) && STOP_WORDS.has(name.trim().toLowerCase());

const wordsOf = (name: string) =>
  foldText(name.normalize('NFC').trim())
    .split(SEPARATOR)
    .filter((w) => w.length > 0);

/**
 * A matcher over the article's English title and description (and its
 * original title when `withOriginal`). No names matches nothing.
 */
export function placeNameMatcher(
  names: readonly string[],
  withOriginal = false,
): (text: ArticleMatchText) => boolean {
  const folded: RegExp[] = [];
  const exact: RegExp[] = [];
  for (const name of names) {
    if (isShortCaps(name.trim())) {
      exact.push(
        new RegExp(`${BEFORE}${escapeRegExp(name.trim())}${AFTER}`, 'u'),
      );
      continue;
    }
    const words = wordsOf(name);
    if (words.length === 0) continue;
    folded.push(
      new RegExp(
        `${BEFORE}${words.map(escapeRegExp).join('[\\s\\p{Pd}\\u2212]*')}${AFTER}`,
        'u',
      ),
    );
  }
  return (text) => {
    const raw = [
      text.titleEn,
      text.descriptionEn,
      withOriginal ? text.titleOriginal : null,
    ]
      .filter((t): t is string => typeof t === 'string' && t.length > 0)
      // A control character, so a name never straddles two fields.
      .join('\u0001');
    if (raw.length === 0) return false;
    if (exact.some((p) => p.test(raw))) return true;
    const hay = foldText(raw);
    return folded.some((p) => p.test(hay));
  };
}

/** Every base letter, with the accented letters that fold to it. */
const LETTER_CLASSES: Map<string, string> = (() => {
  const byBase = new Map<string, Set<string>>();
  const add = (base: string, c: string) => {
    if (!byBase.has(base))
      byBase.set(base, new Set([base, base.toUpperCase()]));
    byBase.get(base)!.add(c);
  };
  const ranges: [number, number][] = [
    [0x00c0, 0x024f],
    [0x1e00, 0x1eff],
  ];
  for (const [from, to] of ranges) {
    for (let cp = from; cp <= to; cp++) {
      const c = String.fromCodePoint(cp);
      const base = foldText(c);
      if (/^[a-z]$/.test(base)) add(base, c);
    }
  }
  return new Map(
    [...byBase].map(([base, set]) => [base, `[${[...set].join('')}]`]),
  );
})();

/**
 * A regular expression source a database can run (PCRE, with the `i`
 * option), finding at least every article `placeNameMatcher` accepts, so it
 * can pre-filter before the exact check. Null when no name is usable.
 */
export function placeNameRegexSource(names: readonly string[]): string | null {
  const alternatives = names
    .map((name) =>
      // Case-sensitive inside the `i` option, as the matcher takes it, so
      // "us" never fills the read's limit ahead of "US".
      isShortCaps(name.trim())
        ? `(?-i:${escapeRegExp(name.trim())})`
        : wordsOf(name)
            .map((word) =>
              [...word]
                .map((c) => LETTER_CLASSES.get(c) ?? escapeRegExp(c))
                .join(''),
            )
            .join('[\\s\\-‐-―−]*'),
    )
    .filter((a) => a.length > 0);
  if (alternatives.length === 0) return null;
  return `${BEFORE}(?:${alternatives.join('|')})${AFTER}`;
}

/** Words a place follow carries besides the place itself. */
const FILLER = new Set([
  'news',
  'latest',
  'local',
  'update',
  'updates',
  'today',
  'the',
  'in',
  'of',
  'and',
  'around',
  'near',
  'about',
  'city',
  'area',
  'neighbourhood',
  'neighborhood',
  'district',
]);

/** True when `a` and `b` differ by at most one inserted, deleted or changed letter. */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** The words of a followed text or a spelling, accents folded. */
const plainWords = (text: string) =>
  foldText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);

/** A place with the spellings matching leaves out: still words of the place. */
type FollowPlace = StoryPlace & { partNames?: string[] };

/**
 * The place as a followed story matches it. A follow that is only its place
 * drops a part spelling when what it leaves out is the stored place's own
 * name: "Zuid" of "Amsterdam Zuid" matches any city's south. "Delhi" of "New
 * Delhi" stays. The stored place keeps every spelling.
 *
 * shortcut: a row named after the district itself keeps its fragment, as does
 * a follow in another script than the stored name; telling those from
 * "Frankfurt" of "Frankfurt am Main" needs a gazetteer lookup.
 */
export function followPlace(
  topicText: string,
  place: StoryPlace | null,
): FollowPlace | null {
  if (!place || !isPlaceOnlyFollow(topicText, place)) return place;
  const meaningful = (text: string) =>
    plainWords(text).filter((w) => !FILLER.has(w));
  const follow = new Set(meaningful(topicText));
  const city = new Set(meaningful(place.name));
  const isPart = (spelling: string) => {
    const words = new Set(plainWords(spelling));
    if (![...words].every((w) => follow.has(w))) return false;
    const rest = [...follow].filter((w) => !words.has(w));
    return rest.length === city.size && rest.every((w) => city.has(w));
  };
  return {
    ...place,
    names: place.names.filter((n) => !isPart(n)),
    partNames: place.names.filter(isPart),
  };
}

/**
 * True when a followed text is only its place ("Niew west Amsterdam" for a
 * place spelled Amsterdam, Nieuw-West): every word left after the filler
 * words is a word of one of the place's spellings, allowing one typo in a
 * word of four letters or more.
 */
export function isPlaceOnlyFollow(
  topicText: string,
  place: FollowPlace | null,
): boolean {
  if (!place || place.level === 'anywhere') return false;
  const placeWords = new Set(
    [place.name, ...place.names, ...(place.partNames ?? [])].flatMap(
      plainWords,
    ),
  );
  const words = plainWords(topicText).filter((w) => !FILLER.has(w));
  return (
    words.length > 0 &&
    words.every((w) =>
      [...placeWords].some(
        (p) =>
          p === w || (w.length >= 4 && p.length >= 4 && withinOneEdit(w, p)),
      ),
    )
  );
}
