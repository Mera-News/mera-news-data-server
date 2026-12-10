import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from '../cli/errors.ts';
import type { Store } from '../store/store.ts';

interface SeedFeed {
  uri: string;
  language_code?: string;
  is_valid?: boolean;
  gated?: boolean;
  bot_protection?: boolean;
}

/** This setup is built for a small set of sources. */
export const DEFAULT_LOAD_LIMIT = 20;
export const MANY_FEEDS_NOTE_AT = 50;

/** A feed the list marks as working, open and not behind bot protection. */
const usable = (feed: SeedFeed) => feed.is_valid !== false && feed.gated !== true && feed.bot_protection !== true;
interface SeedPublication {
  publication_name: string;
  publication_website_uri?: string | null;
  publication_rss_feed_uris: SeedFeed[];
}

type Selector = { kind: 'all' | 'url' | 'country' | 'language'; value: string; raw: string };

export function parseSelector(raw: string): Selector {
  if (/^https?:\/\//.test(raw)) return { kind: 'url', value: raw, raw };
  if (raw === 'all') return { kind: 'all', value: raw, raw };
  const m = /^(country|language):(.+)$/.exec(raw);
  if (!m) throw new CliError('selector_invalid', `"${raw}" is not a feed address, country:<ALPHA3>, language:<code> or all.`);
  const kind = m[1] as 'country' | 'language';
  return { kind, value: kind === 'country' ? m[2]!.toUpperCase() : m[2]!.toLowerCase(), raw };
}

function selects(sel: Selector, feed: SeedFeed, country: string): boolean {
  if (sel.kind === 'all') return true;
  if (sel.kind === 'url') return feed.uri === sel.value;
  if (sel.kind === 'country') return country.toUpperCase() === sel.value;
  const lang = (feed.language_code ?? '').toLowerCase();
  return lang === sel.value || lang.startsWith(`${sel.value}-`);
}

/** The shipped list sits at apps/mera-scripts/seed-data, a few folders above the source or the bundle. */
export function defaultFeedFile(): string {
  const tail = join('apps', 'mera-scripts', 'seed-data', 'active-feeds-auto-generated.json');
  for (let dir = dirname(fileURLToPath(import.meta.url)), i = 0; i < 6; i++, dir = dirname(dir)) {
    if (existsSync(join(dir, tail))) return join(dir, tail);
  }
  return resolve(tail);
}

function readList(file: string): Record<string, SeedPublication[]> {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new CliError('selector_invalid', `The feed list ${file} could not be read.`);
  }
}

export function loadFeedList(
  store: Store,
  options: { only: string[]; file?: string; limit?: number },
): { loaded: number; created: number; updated: number; warning?: string } {
  if (options.only.length === 0) {
    throw new CliError('feeds_choose', 'Loading every feed takes a long time and fetches ten thousand sites, so say which ones. Use --only all to load them all.');
  }
  const selectors = options.only.map(parseSelector);
  const file = options.file ?? defaultFeedFile();
  const data = readList(file);
  const loadAll = selectors.some((s) => s.kind === 'all');
  const limit = loadAll ? Infinity : (options.limit ?? DEFAULT_LOAD_LIMIT);
  // A feed named by its address always loads. Otherwise: in the list's own order, the first
  // usable feed of each publication, up to the limit.
  const wanted: { pub: SeedPublication; feed: SeedFeed; country: string }[] = [];
  const urlSelectors = selectors.filter((s) => s.kind === 'url');
  const broad = selectors.filter((s) => s.kind !== 'url');
  let picked = 0;
  for (const [country, pubs] of Object.entries(data)) {
    for (const pub of pubs) {
      let tookOne = false;
      for (const feed of pub.publication_rss_feed_uris) {
        if (urlSelectors.some((s) => selects(s, feed, country))) {
          wanted.push({ pub, feed, country });
          continue;
        }
        if (tookOne || picked >= limit || !usable(feed) || !broad.some((s) => selects(s, feed, country))) continue;
        wanted.push({ pub, feed, country });
        tookOne = true;
        picked++;
      }
    }
  }
  const warning = loadAll
    ? `This setup is meant for 10 to 20 sources. Loading all ${wanted.length} feeds makes every ingest slow; for that many, use the server setup in docs/self-host.md.`
    : undefined;
  const empty = selectors.filter((s) => s.kind !== 'all' && !Object.entries(data).some(([c, ps]) => ps.some((p) => p.publication_rss_feed_uris.some((f) => selects(s, f, c)))));
  if (empty.length > 0) throw new CliError('selector_invalid', `Nothing in ${file} matches ${empty.map((s) => s.raw).join(', ')}.`);
  let created = 0;
  for (const { pub, feed, country } of wanted) {
    const site = pub.publication_website_uri ?? null;
    const r = store.upsertFeed({
      feedUrl: feed.uri,
      publicationName: pub.publication_name,
      publicationUrl: site,
      countryCode: country,
      feedLanguageCode: feed.language_code ?? null,
      publisher: { name: pub.publication_name, countryCode: country, websiteUrl: site },
    });
    if (r.created) created++;
  }
  return { loaded: wanted.length, created, updated: wanted.length - created, ...(warning ? { warning } : {}) };
}

export interface StarterSet {
  selector: string;
  kind: 'country' | 'language';
  code: string;
  publications: number;
}

/** The sets a person can start from, counting only publications that have a usable feed. */
export function starterSets(file?: string): StarterSet[] {
  const data = readList(file ?? defaultFeedFile());
  const counts = new Map<string, StarterSet>();
  const bump = (kind: 'country' | 'language', code: string) => {
    const selector = `${kind}:${code}`;
    const set = counts.get(selector) ?? { selector, kind, code, publications: 0 };
    set.publications++;
    counts.set(selector, set);
  };
  for (const [country, pubs] of Object.entries(data)) {
    for (const pub of pubs) {
      const feeds = pub.publication_rss_feed_uris.filter(usable);
      if (feeds.length === 0) continue;
      bump('country', country.toUpperCase());
      // A language load takes the publication's first usable feed in that language, so count it once per language.
      const langs = new Set(feeds.map((f) => (f.language_code ?? '').toLowerCase().split('-')[0]).filter(Boolean));
      for (const lang of langs) bump('language', lang!);
    }
  }
  return [...counts.values()].sort((a, b) => b.publications - a.publications);
}
