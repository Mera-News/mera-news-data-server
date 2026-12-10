// The loopback control plane: feed management and progress for the page that runs
// beside the store. Every field is a thin call into the library behind the commands.
import { GraphQLError, type GraphQLFieldResolver } from 'graphql';
import { CliError } from '../cli/errors.ts';
import { discoverFeed } from '../feeds/discover.ts';
import { loadFeedList, starterSets } from '../feeds/catalog.ts';
import { statusData } from '../feeds/status.ts';
import { parseAllowHosts } from '../ingest/shared.ts';
import type { Store } from '../store/store.ts';
import { StoreError } from '../store/store.ts';
import type { LocalIngestProgress, LocalModelProgress } from './progress.ts';

export interface IngestNowResult {
  queued: boolean;
  running: boolean;
}

export interface Control {
  store: Store;
  dbPath: string;
  allowHosts: string[];
  feedFile?: string;
  /** Starts an ingest in the background; throws a StoreError store_busy when another process holds the write lock. */
  ingestNow(): IngestNowResult;
  progress(): { model: LocalModelProgress; ingest: LocalIngestProgress | null };
}

type Ctx = { control?: Control };
type Resolver = GraphQLFieldResolver<unknown, Ctx, any>;

/** The root fields control.gql declares, as `Type.field`. */
export const CONTROL_FIELDS = new Set(['Query.feeds', 'Query.localStatus', 'Query.starterSets', 'Mutation.addFeed', 'Mutation.removeFeed', 'Mutation.loadFeeds', 'Mutation.ingestNow']);

const needControl = (field: string, { control }: Ctx): Control => {
  if (!control) {
    throw new GraphQLError(`The one-computer setup does not answer ${field} here.`, { extensions: { code: 'NOT_IN_LOCAL_MODE' } });
  }
  return control;
};

/** A command's refusal as a GraphQL error whose code is the command's, upper-cased. Anything else passes on. */
function refused(error: unknown): never {
  if (error instanceof CliError || error instanceof StoreError) {
    throw new GraphQLError(error.message, { extensions: { code: error.code.toUpperCase() } });
  }
  throw error;
}

const guarded = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (error) {
    return refused(error);
  }
};

interface FeedLine {
  id: string;
  publisher_id: string;
  feed_url: string;
  publication_name: string;
  country_code: string | null;
  feed_language_code: string | null;
  last_fetch_status: string | null;
  last_fetch_error: string | null;
  last_ok_at: string | null;
  last_fetch_at: string | null;
  articles: number;
}

function feedList(store: Store) {
  const counts = new Map((store.db.prepare('SELECT feed_id, COUNT(*) AS n FROM articles GROUP BY feed_id').all() as { feed_id: string; n: number }[]).map((r) => [r.feed_id, r.n]));
  return store.listFeeds({ activeOnly: true }).map((f) => localFeed({ ...f, articles: counts.get(f.id) ?? 0 }));
}

const localFeed = (f: FeedLine) => ({
  id: f.id,
  url: f.feed_url,
  name: f.publication_name || new URL(f.feed_url).hostname,
  publisherId: f.publisher_id,
  countryCode: f.country_code,
  languageCode: f.feed_language_code,
  status: f.last_fetch_status ?? 'not_fetched',
  reason: f.last_fetch_error,
  lastSuccessAt: f.last_ok_at,
  lastFetchAt: f.last_fetch_at,
  articles: f.articles,
});

export const CONTROL_RESOLVERS: Record<string, Resolver> = {
  feeds: (_p, _a, ctx) => feedList(needControl('feeds', ctx).store),

  localStatus(_p, _a, ctx) {
    const c = needControl('localStatus', ctx);
    const { articles, feeds, fetching, lastIngestAt, problems } = statusData(c.store, c.dbPath);
    const { model, ingest } = c.progress();
    return { articles, lastIngestAt, fetching, feeds, ingest, model, problems: problems.map((p) => ({ code: p.code, message: p.message })) };
  },

  starterSets: (_p, _a, ctx) => guarded(() => starterSets(needControl('starterSets', ctx).feedFile)),

  async addFeed(_p, { address, name, countryCode, language }, ctx) {
    const c = needControl('addFeed', ctx);
    try {
      if (countryCode && !/^[A-Za-z]{3}$/.test(countryCode)) throw new CliError('feed_url_invalid', 'The country must be a three letter code such as GBR.');
      const found = await discoverFeed(address, { allowHosts: parseAllowHosts({ get: <T>() => c.allowHosts.join(',') as T }) });
      const given = typeof name === 'string' ? name.trim() : '';
      const host = new URL(found.feedUrl).hostname;
      const country = countryCode ? String(countryCode).toUpperCase() : null;
      const lang = (typeof language === 'string' && language.trim()) || null;
      // A feed stored already keeps its publisher unless a name is given.
      const stored = c.store.db.prepare('SELECT p.name, p.country_code FROM feeds f JOIN publishers p ON p.id = f.publisher_id WHERE f.feed_url = ?').get(found.feedUrl) as
        | { name: string; country_code: string | null }
        | undefined;
      const { id } = c.store.upsertFeed({
        feedUrl: found.feedUrl,
        publicationName: given,
        publicationUrl: null,
        countryCode: country,
        feedLanguageCode: lang,
        publisher: !given && stored ? { name: stored.name, countryCode: stored.country_code, websiteUrl: null } : { name: given || host, countryCode: country, websiteUrl: null },
      });
      // An empty name and language come from the feed itself; ones already given are kept.
      c.store.fillFeedDetails(id, found);
      return feedList(c.store).find((f) => f.id === id);
    } catch (error) {
      return refused(error);
    }
  },

  removeFeed: (_p, { url }, ctx) => guarded(() => needControl('removeFeed', ctx).store.removeFeed(url)),

  loadFeeds(_p, { only, limit }, ctx) {
    const c = needControl('loadFeeds', ctx);
    return guarded(() => {
      if ((only as string[]).length === 0 || (only as string[]).includes('all')) {
        throw new CliError('feeds_choose', 'Loading every feed takes a long time. Choose a country or a language to start from.');
      }
      const { loaded, created, updated } = loadFeedList(c.store, { only, file: c.feedFile, limit: limit ?? undefined });
      return { loaded, created, updated };
    });
  },

  ingestNow: (_p, _a, ctx) => guarded(() => needControl('ingestNow', ctx).ingestNow()),
};
