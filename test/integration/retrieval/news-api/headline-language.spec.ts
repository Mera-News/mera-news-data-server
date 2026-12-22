import { CACHE_MANAGER, type Cache } from '@nestjs/cache-manager';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedHeadlineEdition,
  seedSource,
} from '../support/fixtures';

type Result = {
  articleIdsForPersona: { headlineResults: { articleIds: string[] }[] };
};

const QUERY =
  'query($l: String) { articleIdsForPersona(query: { topics: [], topHeadlines: { scopes: [{ scope: GLOBAL }] } }, language: $l) { headlineResults { articleIds } } }';

describe('For You headline stories for a reader language', () => {
  let api: NewsApi;
  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(async () => {
    await api.resetDb();
    // The candidate list is cached for 10 minutes, across tests too.
    await api.app.get<Cache>(CACHE_MANAGER).clear();
  });

  async function seed() {
    const source = await seedSource(api.connection);
    const [aEn, aFr, b, c] = [
      await seedArticle(api.connection, { source }),
      await seedArticle(api.connection, { source }),
      await seedArticle(api.connection, { source }),
      await seedArticle(api.connection, { source }),
    ];
    await seedHeadlineEdition(api.connection, 'GLOBAL', [
      {
        articleId: aEn,
        cards: [
          { articleId: aEn, lang: 'en', score: 70, image: true },
          { articleId: aFr, lang: 'fr', score: 30, image: true },
        ],
      },
      {
        articleId: b,
        cards: [
          { articleId: b, lang: 'en', score: 20, image: true },
          { articleId: c, lang: 'fr', score: 80, image: true },
        ],
      },
    ]);
    return { aEn: String(aEn), b: String(b), c: String(c) };
  }
  const ids = (res: { body: { data?: Result | null } }) =>
    res.body.data!.articleIdsForPersona.headlineResults[0].articleIds;

  it('swaps the card per language, keyed on the language, and keeps the story order', async () => {
    const { aEn, b, c } = await seed();
    // Without a language first: a cache key lacking the language would replay this.
    expect(ids(await api.gql<Result>(QUERY, {}))).toEqual([aEn, b]);
    const fr = await api.gql<Result>(QUERY, { l: 'fr' });
    expect(fr.body.errors).toBeUndefined();
    expect(ids(fr)).toEqual([aEn, c]);
  });

  /** One clustered article outside the edition, so a live answer differs. */
  async function seedAged(hours: number) {
    const { aEn, b } = await seed();
    const source = await seedSource(api.connection);
    const live = await seedArticle(api.connection, { source });
    const other = await seedArticle(api.connection, { source });
    await seedCluster(api.connection, [live, other]);
    await api.connection
      .collection('headline-edition')
      .updateOne({}, { $set: { builtAt: hoursAgo(hours) } });
    return { edition: [aEn, b], live: String(live), other: String(other) };
  }

  it('serves an edition whose rebuild is late instead of computing headlines live', async () => {
    const { edition } = await seedAged(11);
    expect(ids(await api.gql<Result>(QUERY, {}))).toEqual(edition);
  });

  it('computes headlines live once the edition is over 12 hours old', async () => {
    const { live, other } = await seedAged(13);
    const answer = ids(await api.gql<Result>(QUERY, {}));
    expect([live, other]).toContain(answer[0]);
  });

  it('rejects a language that is not a base tag', async () => {
    const res = await api.gql<Result>(QUERY, { l: 'english' });
    expect(res.body.errors?.[0].extensions?.code).toBe('BAD_REQUEST');
  });
});
