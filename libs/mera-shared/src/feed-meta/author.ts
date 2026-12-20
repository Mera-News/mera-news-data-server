import { feedTexts } from './feed-text';

const EMAIL = /\S+@\S+\.\S+/;

/** "reporter@example.com (Cara Lee)" -> "Cara Lee"; a bare address -> undefined. */
function authorName(raw: string): string | undefined {
  const named = raw.match(/\(([^)]+)\)\s*$/);
  const text = (named && EMAIL.test(raw) ? named[1] : raw).trim();
  return text && !EMAIL.test(text) ? text : undefined;
}

/**
 * The byline: every `dc:creator`, else the RSS `<author>` or Atom author name,
 * joined with ", ". Email addresses are dropped.
 */
export function feedAuthor(
  creators: unknown,
  ...fallbacks: unknown[]
): string | undefined {
  let names = feedTexts(creators);
  if (names.length === 0) names = feedTexts(...fallbacks).slice(0, 1);
  const clean = names
    .map(authorName)
    .filter((n): n is string => !!n)
    .filter((n, i, all) => all.indexOf(n) === i);
  return clean.length ? clean.join(', ') : undefined;
}
