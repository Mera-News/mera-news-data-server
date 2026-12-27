import { encodeSearchCursor } from '@mera/news-core';
import mongoose from 'mongoose';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  searchVectorWithScore,
  seedArticle,
  seedSource,
  type SeededSource,
} from '../support/fixtures';

type Page = {
  searchNewsPage: { hits: { _id: string }[]; nextCursor: string | null };
};

const PAGE =
  'query($q: String!, $limit: Int, $after: String) { searchNewsPage(query: $q, limit: $limit, after: $after) { hits { _id } nextCursor } }';

const QUERY = 'ferry strike talks';

describe('searchNewsPage, one ranking per query and window', () => {
  jest.setTimeout(60_000);
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  let source: SeededSource;
  /** What the lexical leg finds, best first. The vector fake refuses its `text` clauses. */
  let lexical: string[] = [];

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    const exec = mongoose.Aggregate.prototype.exec;
    mongoose.Aggregate.prototype.exec = async function (
      this: mongoose.Aggregate<unknown>,
    ) {
      const pipeline = this.pipeline() as unknown as Record<string, unknown>[];
      if (!('$search' in pipeline[0]) || lexical.length === 0) {
        return exec.apply(this) as Promise<unknown>;
      }
      const limit = pipeline[1].$limit as number;
      const ids = lexical
        .slice(0, limit)
        .map((id) => new mongoose.Types.ObjectId(id));
      const rows = await this.model()
        .collection.find({ _id: { $in: ids } })
        .toArray();
      const at = (row: { _id: unknown }) => lexical.indexOf(String(row._id));
      return rows.sort((a, b) => at(a) - at(b));
    } as typeof exec;
    api = await bootNewsApi({ env: { SEARCH_CACHE_SECRET: 'rank-secret' } });
  });
  afterAll(async () => {
    fake.uninstall();
    await api.close();
  });
  beforeEach(async () => {
    lexical = [];
    await api.resetDb();
    source = await seedSource(api.connection);
  });

  const seed = async (score: number, title?: string) =>
    String(
      await seedArticle(api.connection, {
        source,
        vector: searchVectorWithScore(QUERY, score),
        ...(title ? { overrides: { title_en_internal_only: title } } : {}),
      }),
    );

  async function walk(limit: number) {
    const seen: string[] = [];
    let after: string | null = null;
    for (let calls = 0; calls < 40; calls++) {
      const answer: Page['searchNewsPage'] = (
        await api.gql<Page>(PAGE, { q: QUERY, limit, after })
      ).body.data!.searchNewsPage;
      seen.push(...answer.hits.map((h) => h._id));
      after = answer.nextCursor;
      if (!after) break;
    }
    return seen;
  }

  it('searches once for a whole scroll, and not at all past the end', async () => {
    for (let i = 0; i < 30; i++) await seed(0.99 - i / 1000);
    const before = fake.calls.length;
    expect(await walk(10)).toHaveLength(30);
    expect(fake.calls.length - before).toBe(1);

    const now = new Date();
    const res = await api.gql<Page>(PAGE, {
      q: QUERY,
      limit: 100,
      after: encodeSearchCursor({
        asOf: now,
        from: new Date(now.getTime() - 48 * 3600_000),
        offset: 2400,
      }),
    });
    expect(res.body.data!.searchNewsPage).toEqual({
      hits: [],
      nextCursor: null,
    });
    expect(fake.calls.length - before).toBe(1);
  });

  it('never moves a hit into a part already read', async () => {
    const semantic: string[] = [];
    for (let i = 0; i < 101; i++) semantic.push(await seed(0.99 - i / 1000));
    const textOnly: string[] = [];
    // Below the vector floor, so only the lexical leg holds these.
    for (let i = 0; i < 100; i++) textOnly.push(await seed(0.5));
    // Middling in both legs, so together they put it first once a search reaches it.
    lexical = [...textOnly.slice(0, 50), semantic[50], ...textOnly.slice(50)];

    const seen = await walk(10);

    expect(seen[0]).toBe(semantic[50]);
    expect([...seen].sort()).toEqual([...semantic, ...textOnly].sort());
  });

  it('reads past stories that many publications carry', async () => {
    for (let i = 0; i < 200; i++)
      await seed(0.99 - i / 10_000, `Story ${i % 20}`);
    for (let i = 0; i < 40; i++) await seed(0.9 - i / 1000);

    expect(await walk(25)).toHaveLength(60);
  });
});
