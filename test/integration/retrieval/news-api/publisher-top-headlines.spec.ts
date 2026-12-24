import { Types } from 'mongoose';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedPublisher,
  seedSource,
} from '../support/fixtures';

type Page = {
  articlesForPublisher: {
    articles: { _id: string }[];
    pageInfo: { endCursor: string | null; hasNextPage: boolean };
  };
};

const QUERY = `query($id: ID!, $first: Int, $after: String) {
  articlesForPublisher(newsPublisherId: $id, first: $first, after: $after) {
    articles { _id }
    pageInfo { endCursor hasNextPage }
  }
}`;

describe('articlesForPublisher TOP_HEADLINES', () => {
  let api: NewsApi;

  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());

  async function seedEdition(
    scopeKey: string,
    counts: Array<[string, number]>,
  ): Promise<void> {
    const entries = counts.map(([stableClusterId, publisherCount], rank) => ({
      articleId: new Types.ObjectId(),
      clusterId: new Types.ObjectId(),
      stableClusterId,
      clusterSize: 1,
      inScopeCount: 1,
      publisherCount,
      rank,
    }));
    await api.connection.collection('headline-edition').insertOne({
      scopeKey,
      windowHours: 48,
      builtAt: new Date(),
      buildRunId: `run-${scopeKey}`,
      entryCount: entries.length,
      entries,
      views: [],
    });
  }

  /** Four stories from one publisher, ranked by how many publications carry them. */
  async function seedStories() {
    const publisher = await seedPublisher(api.connection);
    const source = await seedSource(api.connection, {
      newsPublisherId: publisher,
    });
    const at = (h: number) =>
      seedArticle(api.connection, { source, createdAt: hoursAgo(h) });
    const big = await at(1); // the largest cluster, few publications
    const wide = await at(5); // a small cluster many publications carry
    const sharedOld = await at(4);
    const sharedNew = await at(3); // same story as sharedOld
    const lone = await at(0.5); // in no cluster
    await seedCluster(api.connection, [big], {
      clusterSize: 9,
      stableClusterId: 's-big',
    });
    await seedCluster(api.connection, [wide], {
      clusterSize: 2,
      stableClusterId: 's-wide',
    });
    await seedCluster(api.connection, [sharedOld, sharedNew], {
      clusterSize: 3,
      stableClusterId: 's-shared',
    });
    await seedEdition('NLD', [
      ['s-wide', 6],
      ['s-big', 2],
    ]);
    await seedEdition('GLOBAL', [['s-shared', 4]]);
    return { publisher: String(publisher), big, wide, sharedNew, lone };
  }

  it('ranks by publications carrying the story, one card per story, paged by offset', async () => {
    const s = await seedStories();

    const one = await api.gql<Page>(QUERY, { id: s.publisher, first: 2 });
    const p1 = one.body.data!.articlesForPublisher;
    const two = await api.gql<Page>(QUERY, {
      id: s.publisher,
      first: 2,
      after: p1.pageInfo.endCursor,
    });
    const p2 = two.body.data!.articlesForPublisher;

    expect(one.body.errors).toBeUndefined();
    expect(p1.articles.map((a) => a._id)).toEqual(
      [s.wide, s.sharedNew].map(String),
    );
    expect(p1.pageInfo.hasNextPage).toBe(true);
    expect(p2.articles.map((a) => a._id)).toEqual([s.big, s.lone].map(String));
    expect(p2.pageInfo.hasNextPage).toBe(false);
  });

  it('ends the list on a cursor it cannot read', async () => {
    const s = await seedStories();
    const oldKeyset = Buffer.from(
      JSON.stringify({
        maxClusterSize: 3,
        createdAt: new Date().toISOString(),
        _id: String(new Types.ObjectId()),
      }),
    ).toString('base64');

    const res = await api.gql<Page>(QUERY, {
      id: s.publisher,
      after: oldKeyset,
    });

    expect(res.body.errors).toBeUndefined();
    expect(res.body.data!.articlesForPublisher.articles).toEqual([]);
    expect(res.body.data!.articlesForPublisher.pageInfo.hasNextPage).toBe(
      false,
    );
  });

  it('looks back 48h only when the publisher has nothing in the last 24h', async () => {
    const publisher = await seedPublisher(api.connection);
    const source = await seedSource(api.connection, {
      newsPublisherId: publisher,
    });
    const at = (h: number) =>
      seedArticle(api.connection, { source, createdAt: hoursAgo(h) });
    const newer = await at(28);
    const older = await at(40);
    await at(50);

    const one = await api.gql<Page>(QUERY, {
      id: String(publisher),
      first: 1,
    });
    const p1 = one.body.data!.articlesForPublisher;
    const two = await api.gql<Page>(QUERY, {
      id: String(publisher),
      first: 1,
      after: p1.pageInfo.endCursor,
    });
    const p2 = two.body.data!.articlesForPublisher;

    expect(p1.articles.map((a) => a._id)).toEqual([String(newer)]);
    expect(p2.articles.map((a) => a._id)).toEqual([String(older)]);
    expect(p2.pageInfo.hasNextPage).toBe(false);
  });

  it('keeps to the last 24h when the publisher has an article in it', async () => {
    const publisher = await seedPublisher(api.connection);
    const source = await seedSource(api.connection, {
      newsPublisherId: publisher,
    });
    const at = (h: number) =>
      seedArticle(api.connection, { source, createdAt: hoursAgo(h) });
    const fresh = await at(2);
    await at(28);

    const res = await api.gql<Page>(QUERY, { id: String(publisher) });

    expect(
      res.body.data!.articlesForPublisher.articles.map((a) => a._id),
    ).toEqual([String(fresh)]);
  });
});
