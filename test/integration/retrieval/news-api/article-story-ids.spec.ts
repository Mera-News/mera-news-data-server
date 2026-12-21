import { NewsClusterService } from '@mera/news-core';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedSource,
} from '../support/fixtures';

type Row = {
  _id: string;
  story_key: string | null;
  clusters: {
    clusterId: string;
    confidence: number;
    stableClusterId: string | null;
  }[];
};

const FIELDS =
  '_id story_key clusters { clusterId confidence stableClusterId }';
const COUNTRY = `query($c: String, $order: PublisherArticleOrder) { articlesForCountry(countryCode: $c, order: $order) { articles { ${FIELDS} } } }`;
const BY_ID = `query($id: ID!) { articleById(id: $id) { ${FIELDS} } }`;

describe('NewsArticle story and cluster ids', () => {
  let api: NewsApi;

  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());

  async function seedCopies() {
    const source = await seedSource(api.connection, { country_code: 'NLD' });
    const seed = await seedArticle(api.connection, {
      source,
      createdAt: hoursAgo(1),
    });
    const copy = await seedArticle(api.connection, {
      source,
      createdAt: hoursAgo(2),
      overrides: { story_key: String(seed) },
    });
    await seedArticle(api.connection, { source, createdAt: hoursAgo(3) });
    const clusterId = await seedCluster(api.connection, [seed, copy], {
      stableClusterId: 'story-a',
    });
    return {
      seed: String(seed),
      copy: String(copy),
      clusterId: String(clusterId),
    };
  }

  it.each(['NEWEST', 'TOP_HEADLINES'])(
    'articlesForCountry %s answers story_key and clusters, with one membership read per request',
    async (order) => {
      const { seed, copy, clusterId } = await seedCopies();
      const reads = jest.spyOn(
        api.app.get(NewsClusterService),
        'clusterMembershipsForArticles',
      );
      try {
        const res = await api.gql<{ articlesForCountry: { articles: Row[] } }>(
          COUNTRY,
          { c: 'NLD', order },
        );

        expect(res.body.errors).toBeUndefined();
        const rows = res.body.data!.articlesForCountry.articles;
        expect(rows).toHaveLength(3);
        const byId = new Map(rows.map((r) => [r._id, r]));
        expect(byId.get(copy)!.story_key).toBe(seed);
        expect(byId.get(seed)!.story_key).toBeNull();
        for (const id of [seed, copy]) {
          expect(byId.get(id)!.clusters).toEqual([
            { clusterId, confidence: 0.9, stableClusterId: 'story-a' },
          ]);
        }
        const lone = rows.find((r) => r._id !== seed && r._id !== copy)!;
        expect(lone.clusters).toEqual([]);
        expect(reads).toHaveBeenCalledTimes(1);
      } finally {
        reads.mockRestore();
      }
    },
  );

  it('articleById answers the same fields', async () => {
    const { seed, copy, clusterId } = await seedCopies();

    const res = await api.gql<{ articleById: Row }>(BY_ID, { id: copy });

    expect(res.body.errors).toBeUndefined();
    expect(res.body.data!.articleById).toEqual({
      _id: copy,
      story_key: seed,
      clusters: [{ clusterId, confidence: 0.9, stableClusterId: 'story-a' }],
    });
  });
});
