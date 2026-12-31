// Search and topic retrieval over the one-computer store. Deliberately simple:
// nearest articles by vector, a date window, and text match, fused by rank the
// way the full server fuses its two search legs.
import type { Embedder } from '../embed/embedder.ts';
import { MODELS } from '../embed/models.ts';
import { linkedHosts } from '../store/linked.ts';
import type { Store } from '../store/store.ts';

/** How nearest articles are found. Measured: sqlite-vec answers 100,000 articles in about 34 ms. */
export const VECTOR_LEG: 'sqlite-vec' | 'scan' = 'sqlite-vec';

/** The full server's search constants. */
export const RRF_K = 60;
export const LEXICAL_WEIGHT = 1.0;
export const SEMANTIC_WEIGHT = 0.9;
export const MAX_SEARCH_LIMIT = 25;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_PAGE_LIMIT = 100;
export const MAX_SEARCH_DEPTH = 500;
const OVERFETCH = 4;
const MAX_NEAREST = 4096;

/** Picks cover this many hours, counted back from the last ingest. */
export const PERSONA_WINDOW_HOURS = 48;

export interface SearchHit {
  id: string;
  title: string;
  articleUrl: string;
  publicationName: string;
  pubDate: string;
  languageCode: string | null;
  countryCode: string | null;
  imageUrl: string | null;
  score: number;
}

export interface SearchResult {
  hits: SearchHit[];
  empty: 'no_articles_yet' | 'no_match' | null;
  /** More hits follow `offset + hits.length`. */
  more: boolean;
}

const queryCache = new Map<string, Float32Array>();

/** Query vectors are kept in memory only; nothing a person asks for is written to the file. */
export async function embedQueryCached(embedder: Embedder, text: string): Promise<Float32Array> {
  const key = `${embedder.model}\u0000${text}`;
  const hit = queryCache.get(key);
  if (hit) return hit;
  const vector = await embedder.embedQuery(text);
  if (queryCache.size >= 1000) queryCache.delete(queryCache.keys().next().value!);
  queryCache.set(key, vector);
  return vector;
}

function nearest(store: Store, vector: Float32Array, k: number, since?: string) {
  return VECTOR_LEG === 'sqlite-vec' ? store.nearest(vector, k, since) : store.scanNearest(vector, k, since);
}

/** Article ids whose headline or description contains the text, best first. */
function textMatch(store: Store, query: string, limit: number): string[] {
  const words = query.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  // Trigrams match only three characters or more; a shorter word needs a scan.
  if (words.some((w) => [...w].length < 3)) {
    const like = words.map(() => '(title LIKE ? OR description LIKE ?)').join(' AND ');
    const args = words.flatMap((w) => [`%${w}%`, `%${w}%`]);
    return (store.db.prepare(`SELECT id FROM articles WHERE ${like} ORDER BY pub_date DESC, id LIMIT ?`).all(...args, limit) as { id: string }[]).map((r) => r.id);
  }
  // Each word as a quoted phrase, so the text is never read as FTS5 syntax.
  const match = words.map((w) => `"${w.replaceAll('"', '""')}"`).join(' ');
  return (
    store.db
      .prepare('SELECT a.id FROM articles_fts f JOIN articles a ON a.rowid = f.rowid WHERE articles_fts MATCH ? ORDER BY bm25(articles_fts), a.id LIMIT ?')
      .all(match, limit) as { id: string }[]
  ).map((r) => r.id);
}

/** The full server's fusion: sum of weight / (k + rank) per leg, ties broken by id. */
export function fuseByRank(legs: { ids: string[]; weight: number }[], k = RRF_K): { id: string; score: number }[] {
  const acc = new Map<string, number>();
  for (const leg of legs) leg.ids.forEach((id, index) => acc.set(id, (acc.get(id) ?? 0) + leg.weight / (k + index + 1)));
  return [...acc.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id, score]) => ({ id, score }));
}

interface ArticleRow {
  id: string;
  title: string;
  article_url: string;
  pub_date: string;
  language_code: string | null;
  image_url: string | null;
  story_key: string;
  publication_name: string;
  country_code: string | null;
}

export function articleRows(store: Store, ids: string[]): Map<string, ArticleRow> {
  const get = store.db.prepare(
    // As the full server answers: the article's detected language, else the feed's declared one.
    `SELECT a.id, a.title, a.article_url, a.pub_date, COALESCE(a.language_code, f.feed_language_code) AS language_code,
       a.image_url, a.story_key, f.publication_name, f.feed_url, f.publication_url, f.id AS feed_id, f.country_code
     FROM articles a JOIN feeds f ON f.id = a.feed_id WHERE a.id = ?`,
  );
  const rows = new Map<string, ArticleRow>();
  const linked = linkedHosts(store);
  for (const id of ids) {
    const row = get.get(id) as (ArticleRow & { feed_url: string; publication_url: string | null; feed_id: string }) | undefined;
    if (!row) continue;
    const host = linked({ id: row.feed_id, feed_url: row.feed_url, publication_url: row.publication_url }, row.article_url);
    rows.set(id, { ...row, publication_name: host ?? (row.publication_name || new URL(row.feed_url).hostname) });
  }
  return rows;
}

/**
 * Text and meaning together, over everything stored (no time limit). Copies of one article
 * show once. An empty answer says whether the file is empty or nothing matched. `offset`
 * skips that many hits of the same ranking, for a page after the first.
 */
export async function searchArticles(
  store: Store,
  embedder: Embedder,
  query: string,
  opts: { limit: number; offset?: number; maxLimit?: number },
): Promise<SearchResult> {
  if (store.articleCount() === 0) return { hits: [], empty: 'no_articles_yet', more: false };
  const limit = Math.min(Math.max(opts.limit, 1), opts.maxLimit ?? MAX_SEARCH_LIMIT);
  const offset = opts.offset ?? 0;
  const text = query.trim();
  if (!text) return { hits: [], empty: 'no_match', more: false };
  // sqlite-vec answers at most 4096 nearest per query.
  const pool = Math.min((offset + limit) * OVERFETCH, MAX_NEAREST);
  const lexical = textMatch(store, text, pool);
  const semantic = nearest(store, await embedQueryCached(embedder, text), pool).map((h) => h.id);
  const fused = fuseByRank([
    { ids: lexical, weight: LEXICAL_WEIGHT },
    { ids: semantic, weight: SEMANTIC_WEIGHT },
  ]);
  const rows = articleRows(store, fused.map((f) => f.id));
  const seenStories = new Set<string>();
  const hits: SearchHit[] = [];
  let skipped = 0;
  let more = false;
  for (const { id, score } of fused) {
    const row = rows.get(id);
    if (!row || seenStories.has(row.story_key)) continue;
    seenStories.add(row.story_key);
    if (skipped < offset) {
      skipped++;
      continue;
    }
    if (hits.length === limit) {
      more = true;
      break;
    }
    hits.push({
      id,
      title: row.title,
      articleUrl: row.article_url,
      publicationName: row.publication_name,
      pubDate: row.pub_date,
      languageCode: row.language_code,
      countryCode: row.country_code,
      imageUrl: row.image_url,
      score,
    });
  }
  return { hits, empty: hits.length === 0 ? 'no_match' : null, more };
}

/** The start of the picks window: PERSONA_WINDOW_HOURS before the last ingest, or null before the first one. */
export function personaWindowStart(store: Store, hours = PERSONA_WINDOW_HOURS): string | null {
  const last = store.lastIngestAt();
  return last ? new Date(Date.parse(last) - hours * 3600_000).toISOString() : null;
}

/** The nearest articles to one topic inside the picks window, nearest first. */
export async function topicArticles(
  store: Store,
  embedder: Embedder,
  topic: string,
  opts: { limit: number; since: string | null },
): Promise<{ id: string; storyKey: string }[]> {
  if (!opts.since || opts.limit <= 0) return [];
  const hits = nearest(store, await embedQueryCached(embedder, topic), opts.limit, opts.since);
  const rows = articleRows(store, hits.map((h) => h.id));
  return hits.flatMap((h) => {
    const row = rows.get(h.id);
    return row ? [{ id: h.id, storyKey: row.story_key }] : [];
  });
}

// Scripts that put no space between words, so a word is looked for inside the text.
const UNSPACED = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}\p{scx=Khmr}\p{scx=Laoo}\p{scx=Mymr}]/u;

/** Lower case, without the accents of Latin, Greek and Cyrillic; vowel signs of other scripts stay. */
const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();

// Korean writes these onto the end of a name: "인도에서" is "in India".
const KOREAN_PARTICLES = '(?:은|는|이|가|을|를|의|에|에는|에도|에서|에서는|에게|와|과|도|만|로|으로|까지|부터|보다)?';

/** Finds a folded word whole in a folded text, as far as its script marks where a word ends. */
function wordPattern(word: string): RegExp {
  // Not in the middle of a longer katakana name: "インド" (India) is not in "インドネシア".
  const edge = '(?:(?<![ァ-ヺー])|(?![ァ-ヺー]))';
  if (UNSPACED.test(word)) return new RegExp(`${edge}${word}${edge}`, 'u');
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${word}${/\p{sc=Hangul}$/u.test(word) ? KOREAN_PARTICLES : ''}(?![\\p{L}\\p{M}\\p{N}])`, 'u');
}

/** A function giving the share, 0 to 1, of the topic's words that a text holds as whole words. */
function wordShare(topic: string): (text: string) => number {
  // "AT&T" is one word: its letters alone are in any text.
  const patterns = (fold(topic).match(/[\p{L}\p{M}\p{N}]+(?:&[\p{L}\p{M}\p{N}]+)*/gu) ?? []).map(wordPattern);
  return (text) => {
    const folded = fold(text);
    return patterns.filter((p) => p.test(folded)).length / patterns.length;
  };
}

/**
 * The articles about one followed story, nearest first, or none. Nothing rates them afterwards,
 * so a doubtful one is left out: an article matches when it holds every word of the topic, or is
 * close enough in meaning, with a lower floor when it holds most of the words.
 */
export async function storyArticles(
  store: Store,
  embedder: Embedder,
  topic: string,
  opts: { limit: number; since: string | null },
): Promise<{ id: string; storyKey: string }[]> {
  if (!opts.since || opts.limit <= 0) return [];
  const floors = MODELS[embedder.model]?.strictFloors ?? { any: Infinity, named: Infinity };
  const share = wordShare(topic);
  const get = store.db.prepare('SELECT title, description, story_key FROM articles WHERE id = ?');
  const kept: { id: string; storyKey: string }[] = [];
  for (const { id, distance } of nearest(store, await embedQueryCached(embedder, topic), MAX_NEAREST, opts.since)) {
    const row = get.get(id) as { title: string; description: string | null; story_key: string };
    const held = share(`${row.title}\n${row.description ?? ''}`);
    if (held === 1 || 1 - distance >= (held > 0.5 ? floors.named : floors.any)) kept.push({ id, storyKey: row.story_key });
    if (kept.length === opts.limit) break;
  }
  return kept;
}
