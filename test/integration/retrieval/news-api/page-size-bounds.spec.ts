import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  NewsArticleService,
  NewsClusterService,
  NewsPublisherService,
} from '@mera/news-core';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import { seedArticle, seedCluster, seedSource } from '../support/fixtures';

// The shared services bound a page whatever the caller asks for.
describe('page size bounds', () => {
  let api: NewsApi;

  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());

  const get = <T>(type: new (...args: any[]) => T): T =>
    api.app.get(type, { strict: false });

  const publisherPageSize = async (first: number) => {
    const res = await api.gql<{
      newsPublishers: { pageInfo: { pageSize: number } };
    }>(
      'query($first: Int) { newsPublishers(first: $first) { pageInfo { pageSize } } }',
      { first },
    );
    return res.body.data?.newsPublishers.pageInfo.pageSize;
  };

  it('gives at most 500 publishers, and all of a smaller ask', async () => {
    expect(await publisherPageSize(1_000_000)).toBe(500);
    expect(await publisherPageSize(300)).toBe(300);
  });

  it('gives at most 200 rows from the other lists', async () => {
    const source = await seedSource(api.connection);

    const found = await get(NewsPublisherService).searchPublishers(
      'daily',
      100_000,
    );
    const feed = await get(NewsArticleService).articlesForPublicationSource(
      source._id.toString(),
      100_000,
    );
    const clusters = await get(NewsClusterService).newsClusters(100_000);

    expect(found.pageInfo.pageSize).toBe(200);
    expect(feed.pageInfo.pageSize).toBe(200);
    expect(clusters.pageInfo.pageSize).toBe(200);
  });

  it('answers no cluster articles for a page size below zero', async () => {
    const source = await seedSource(api.connection);
    const ids = [
      await seedArticle(api.connection, { source }),
      await seedArticle(api.connection, { source }),
      await seedArticle(api.connection, { source }),
    ];
    const cluster = await seedCluster(api.connection, ids);

    const page = await get(NewsClusterService).clusterArticles(
      cluster.toString(),
      -1,
      undefined,
      false,
    );

    expect(page.articles).toEqual([]);
  });

  it('cuts a long vector search query and bounds its limit', async () => {
    const fake = installAtlasSearchFake();
    const embedder = api.app.get<{ embed: (...args: any[]) => unknown }>(
      'EMBEDDING_PROVIDER',
      { strict: false },
    );
    const embed = jest.spyOn(embedder, 'embed');
    const articles = api.app.get<Model<NewsArticle>>(
      getModelToken(NewsArticle.name),
      { strict: false },
    );
    const aggregate = jest.spyOn(articles, 'aggregate');
    try {
      await get(NewsArticleService).searchVector('a'.repeat(5000), 100_000);

      await get(NewsClusterService).newsClustersForTopicText('a'.repeat(5000));

      expect(embed.mock.calls[0][0]).toEqual(['a'.repeat(200)]);
      expect(embed.mock.calls[1][0]).toEqual(['a'.repeat(200)]);
      expect(aggregate.mock.calls[0][0]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            $vectorSearch: expect.objectContaining({ limit: 200 }),
          }),
        ]),
      );
    } finally {
      fake.uninstall();
      embed.mockRestore();
      aggregate.mockRestore();
    }
  });
});
