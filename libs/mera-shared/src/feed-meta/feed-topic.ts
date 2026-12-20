import seed from './topic-seed.json';

// A Map, so a category such as "constructor" never reaches Object.prototype.
const TOPIC_BY_CATEGORY: ReadonlyMap<string, string> = new Map(
  Object.entries(seed),
);

/** The lookup key for a feed category: trimmed, lowercased, single spaces. */
export function categoryKey(category: string): string {
  return category.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * The level-1 topic path (for example `/Finance`) of the first category that
 * maps to one, or undefined. Exact matches on the seed list only.
 */
export function topicPathForCategories(
  categories: readonly string[],
): string | undefined {
  for (const c of categories) {
    const path = TOPIC_BY_CATEGORY.get(categoryKey(c));
    if (path) return path;
  }
  return undefined;
}
