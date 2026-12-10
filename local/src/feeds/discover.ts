import { CliError } from '../cli/errors.ts';
import { FetchError, fetchFeed } from '../ingest/fetch.ts';
import { PER_HOST_GAP_MS, USER_AGENT } from '../ingest/ingest.ts';
import { decodeFeed, parseFeed } from '../ingest/parse.ts';
import type { AllowList } from '../ingest/shared.ts';

const FEED_TYPES = /^(application\/rss\+xml|application\/atom\+xml|application\/feed\+json)$/i;
const GUESSES = ['/feed', '/rss', '/rss.xml', '/atom.xml'];
const MAX_LINKED = 3;

/** The `href` of each feed `<link rel=alternate>` in a page, in document order. */
function linkedFeeds(html: string): string[] {
  const out: string[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    const get = (name: string) => {
      const m = attr(name);
      return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
    };
    if (!get('rel').toLowerCase().split(/\s+/).includes('alternate') || !FEED_TYPES.test(get('type').trim()) || !get('href')) continue;
    out.push(get('href').replace(/&amp;/g, '&'));
  }
  return out;
}

/** Finds the feed behind a site or feed address, with the same agent and guard as an ingest. */
export async function discoverFeed(
  address: string,
  options: { allowHosts?: AllowList; gapMs?: number },
): Promise<{ feedUrl: string; title: string | null; language: string | null }> {
  const raw = address.trim();
  const given = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/]*:\d+(\/|$)/.test(raw) ? raw : `https://${raw}`;
  let start: URL;
  try {
    if (!/^https?:\/\//i.test(given)) throw new Error('scheme');
    start = new URL(given);
  } catch {
    throw new CliError('feed_url_invalid', `"${raw}" is not a web address Mera News can read. Use a site or feed address such as https://example.com/rss.xml.`);
  }
  const gapMs = options.gapMs ?? PER_HOST_GAP_MS;
  const lastAt = new Map<string, number>();
  let first = true;
  // One request at a time, with the gap between requests to the same host.
  const get = async (url: string) => {
    const host = new URL(url).host;
    const wait = (lastAt.get(host) ?? -Infinity) + gapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetchFeed(url, { userAgent: USER_AGENT, allowHosts: options.allowHosts });
      return res.status === 'ok' ? res : null;
    } catch (error) {
      if (!(error instanceof FetchError)) throw error;
      if (error.code === 'refused') throw new CliError('feed_refused', `Mera News does not fetch ${host}: ${error.message}`);
      if (first && (error.code === 'network' || error.code === 'timeout')) throw new CliError('feed_unreachable', `Mera News could not reach ${host}. Check the address and your connection.`);
      return null;
    } finally {
      first = false;
      lastAt.set(host, Date.now());
    }
  };
  const asFeed = async (res: { body: Uint8Array; contentType: string | null; finalUrl: string }) => {
    try {
      const parsed = await parseFeed(res.body, res.contentType);
      return { feedUrl: res.finalUrl, title: parsed.title, language: parsed.language };
    } catch {
      return null;
    }
  };

  const page = await get(start.href);
  if (page) {
    const direct = await asFeed(page);
    if (direct) return direct;
  }
  const tried = new Set([start.href]);
  const candidates: string[] = [];
  if (page) {
    const html = decodeFeed(page.body, page.contentType);
    for (const href of linkedFeeds(html).slice(0, MAX_LINKED)) {
      try {
        candidates.push(new URL(href, page.finalUrl).href);
      } catch {
        // An unusable href is skipped.
      }
    }
  }
  for (const path of GUESSES) candidates.push(new URL(path, start.origin).href);
  for (const url of candidates) {
    if (tried.has(url)) continue;
    tried.add(url);
    const res = await get(url);
    const found = res && (await asFeed(res));
    if (found) return found;
  }
  throw new CliError('feed_not_found', `Mera News found no feed at ${start.host}. Paste the feed address if the site lists one.`);
}
