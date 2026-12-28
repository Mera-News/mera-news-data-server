import { getModelToken } from '@nestjs/mongoose';
import { NewsCluster } from '@mera/models/models/news-cluster.model';
import { QueueName } from '@mera/shared';
import type { Model, Types } from 'mongoose';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedSource,
} from '../support/fixtures';

type Entry = {
  stableClusterId: string | null;
  clusterId: Types.ObjectId | null;
  inScopeCount: number;
};

// The clustering job writes a new generation before it deletes the old one, so
// a build can find two clusters for one story.
describe('headline editions while two clustering generations exist', () => {
  jest.setTimeout(60_000);
  const cap = process.env.HEADLINE_EDITION_MAX_ENTRIES;
  let h: Harness;

  beforeAll(async () => {
    process.env.HEADLINE_EDITION_MAX_ENTRIES = '2';
    h = await bootAsyncApp();
  });
  afterAll(async () => {
    process.env.HEADLINE_EDITION_MAX_ENTRIES = cap;
    await h?.close();
  });
  beforeEach(() => h.resetDb());
  afterEach(() => jest.restoreAllMocks());

  async function articles(count: number) {
    const source = await seedSource(h.connection);
    const ids: Types.ObjectId[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await seedArticle(h.connection, { source, createdAt: hoursAgo(1) }),
      );
    }
    return ids;
  }

  const cluster = (
    ids: Types.ObjectId[],
    stableClusterId: string | null,
    clusterSize = ids.length,
  ) => seedCluster(h.connection, ids, { stableClusterId, clusterSize });

  async function build() {
    await h.runJob(QueueName.BUILD_HEADLINE_EDITIONS, {});
    const edition = await h.connection
      .collection('headline-edition')
      .findOne({ scopeKey: 'GLOBAL' });
    return (edition!.entries as Entry[]).map((e) => [
      e.stableClusterId,
      String(e.clusterId),
      e.inScopeCount,
    ]);
  }

  it('lists a story once, from the newest generation, and gives the slot to another', async () => {
    // The story lost a member, so the newest generation is not the biggest.
    const big = await articles(4);
    await cluster(big, 'story-a');
    const newer = await cluster(big.slice(0, 3), 'story-a');
    const other = await cluster(await articles(2), 'story-b');

    expect(await build()).toEqual([
      ['story-a', String(newer), 3],
      ['story-b', String(other), 2],
    ]);
  });

  it('keeps the older whole generation while the newest is still arriving', async () => {
    const ids = await articles(4);
    const older = await cluster(ids.slice(0, 2), 'story-a');
    // Says six members and holds three links so far.
    await cluster(ids.slice(1), 'story-a', 6);

    // An article only the unfinished one holds stays a lone headline.
    expect(await build()).toEqual([
      ['story-a', String(older), 2],
      [null, 'null', 1],
    ]);
  });

  it('keeps the fuller one when neither is whole', async () => {
    // Expired articles take their links with them, so an older generation can
    // fall short of its size too.
    const ids = await articles(3);
    const older = await cluster(ids, 'story-a', 5);
    await cluster(ids.slice(0, 1), 'story-a', 5);

    expect(await build()).toEqual([['story-a', String(older), 3]]);
  });

  it('never merges clusters that have no shared story id', async () => {
    const first = await cluster(await articles(3), null);
    const second = await cluster(await articles(2), null);

    expect(await build()).toEqual([
      [null, String(first), 3],
      [null, String(second), 2],
    ]);
  });

  it('takes the whole newest generation when its links land during the read', async () => {
    const ids = await articles(4);
    await cluster(ids, 'story-a');
    const newer = await cluster(ids.slice(0, 1), 'story-a', 4);
    const clusters = h.app.get<Model<NewsCluster>>(
      getModelToken(NewsCluster.name),
    );
    const find = clusters.find.bind(clusters) as Model<NewsCluster>['find'];
    // The cluster read follows the link read: the rest arrives in between.
    jest.spyOn(clusters, 'find').mockImplementationOnce(((filter: object) => {
      const query = find(filter);
      const exec = query.exec.bind(query);
      query.exec = async () => {
        await h.connection.collection('cluster-article-link').insertMany(
          ids.slice(1).map((articleId) => ({
            clusterId: newer,
            articleId,
            confidence: 0.9,
          })),
        );
        return exec();
      };
      return query;
    }) as Model<NewsCluster>['find']);

    expect(await build()).toEqual([['story-a', String(newer), 4]]);
  });
});
