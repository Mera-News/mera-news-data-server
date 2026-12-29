// Some feeds collect links to other people's sites (a link board, a reading list). An article
// from such a feed is published by the site its link opens, not by the feed.
import { createHash } from 'node:crypto';
import type { FeedRow, Store } from './store.ts';

/** A feed whose newest links open at least this many sites, none of them half of the links, collects links. */
const MIN_SITES = 5;
const SAMPLE = 200;

const hostOf = (url: string) => (URL.parse(url)?.hostname ?? '').replace(/^www\./, '');

/**
 * The part of a host that tells one owner from another, so subdomains count as one site.
 * shortcut: guesses two-part endings such as co.uk by their length, use the public suffix list if a feed is misjudged.
 */
function siteOf(host: string): string {
  const parts = host.split('.');
  const two = parts.length > 2 && parts.at(-1)!.length === 2 && parts.at(-2)!.length <= 3;
  return parts.slice(two ? -3 : -2).join('.');
}

type Feed = Pick<FeedRow, 'id' | 'feed_url' | 'publication_url'>;

/**
 * For one request: the host to name an article by when its feed collects links and the link
 * leaves the feed's own site, otherwise null. Each feed is judged once, from its stored links.
 */
export function linkedHosts(store: Store): (feed: Feed, articleUrl: string) => string | null {
  const judged = new Map<string, Set<string> | null>();
  const newest = store.db.prepare('SELECT article_url FROM articles WHERE feed_id = ? ORDER BY pub_date DESC LIMIT ?');
  /** The feed's own sites when it collects links, otherwise null. */
  const ownSites = (feed: Feed) => {
    const urls = newest.all(feed.id, SAMPLE) as { article_url: string }[];
    const counts = new Map<string, number>();
    for (const { article_url } of urls) {
      const site = siteOf(hostOf(article_url));
      counts.set(site, (counts.get(site) ?? 0) + 1);
    }
    if (counts.size < MIN_SITES || Math.max(...counts.values()) * 2 >= urls.length) return null;
    return new Set([feed.feed_url, feed.publication_url ?? ''].map((u) => siteOf(hostOf(u))));
  };
  return (feed, articleUrl) => {
    let own = judged.get(feed.id);
    if (own === undefined) judged.set(feed.id, (own = ownSites(feed)));
    if (!own) return null;
    const host = hostOf(articleUrl);
    return host && !own.has(siteOf(host)) ? host : null;
  };
}

export interface LinkedPublisher {
  /** Made from the host, so it is the same on every call and after a restart. */
  id: string;
  host: string;
  feeds: (FeedRow & { created_at: string; updated_at: string })[];
  articleIds: string[];
}

export const linkedId = (host: string) => createHash('sha1').update(`link:${host}`).digest('hex').slice(0, 24);

/** Every site that link-collecting feeds have stored articles from. Reads all their articles. */
export function linkedPublishers(store: Store): LinkedPublisher[] {
  const linked = linkedHosts(store);
  const found = new Map<string, LinkedPublisher>();
  const articles = store.db.prepare('SELECT id, article_url FROM articles WHERE feed_id = ?');
  for (const feed of store.db.prepare('SELECT * FROM feeds ORDER BY publication_name, feed_url').all() as unknown as LinkedPublisher['feeds']) {
    for (const a of articles.all(feed.id) as { id: string; article_url: string }[]) {
      const host = linked(feed, a.article_url);
      if (!host) continue;
      const pub = found.get(host) ?? { id: linkedId(host), host, feeds: [], articleIds: [] };
      if (!pub.feeds.includes(feed)) pub.feeds.push(feed);
      pub.articleIds.push(a.id);
      found.set(host, pub);
    }
  }
  return [...found.values()];
}
