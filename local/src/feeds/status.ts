import { ERRORS } from '../cli/errors.ts';
import { writeLockHolder } from '../ingest/lock.ts';
import type { Store } from '../store/store.ts';
import { MANY_FEEDS_NOTE_AT } from './catalog.ts';

const CMD = 'mera-news-local';
export const failedStatus = (s: string | null) => s === 'failed' || s === 'refused';

/** The numbers behind `status`: what is stored, what works, what does not and what to do next. */
export function statusData(store: Store, dbPath: string) {
  const feeds = store.listFeeds({ activeOnly: true });
  const failedFeeds = feeds.filter((f) => failedStatus(f.last_fetch_status));
  const okFeeds = feeds.filter((f) => f.last_fetch_status === 'ok' || f.last_fetch_status === 'not_modified');
  // The rest have never been fetched: added since the last fetch, or a fetch is under way.
  const notFetched = feeds.length - okFeeds.length - failedFeeds.length;
  const fetching = writeLockHolder(dbPath) !== null;
  const articles = store.articleCount();
  const last = store.lastIngestAt();
  const problems: { code: string; message: string; fix: string }[] = [...store.integrityProblems()];
  const note =
    feeds.length > MANY_FEEDS_NOTE_AT
      ? `This setup is built for 10 to 20 feeds and now has ${feeds.length}. For more, the server setup in docs/self-host.md fits better.`
      : null;
  const other = problems[0];
  let next: string;
  if (feeds.length === 0) next = ERRORS.feeds_choose!.fix!;
  else if (other) next = other.fix;
  else if (!last) next = `${CMD} ingest`;
  else if (failedFeeds.length > 0) next = `${CMD} feeds list --failed`;
  else next = `${CMD} ingest`;
  const failed = failedFeeds.map((f) => ({ feed: f.feed_url, host: new URL(f.feed_url).host, reason: f.last_fetch_error ?? f.last_fetch_status, lastSuccess: f.last_ok_at }));
  return { articles, feeds: { total: feeds.length, ok: okFeeds.length, failed: failed.length, notFetched }, fetching, lastIngestAt: last, failed, problems, ...(note ? { note } : {}), next };
}
