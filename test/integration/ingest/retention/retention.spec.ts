import { Types } from 'mongoose';
import { QueueName, RETENTION_RULES } from '@mera/shared';
import { DataRetentionSweepService } from '../../../../apps/mera-server-async/src/modules/data-retention/processor-data-retention-sweep/data-retention-sweep.service';
import { bootAsyncApp, type Harness } from '../../../harness/boot';

const DAY = 24 * 3600_000;

describe('data retention sweep', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await bootAsyncApp();
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.resetDb());

  it('every rule and cascade names a model registered on the connection', () => {
    const registered = Object.keys(harness.connection.models);
    const named = RETENTION_RULES.flatMap((r) => [
      r.model,
      ...(r.cascade ?? []).map((c) => c.model),
    ]);
    expect(named.filter((m) => !registered.includes(m))).toEqual([]);
  });

  it('removes an old article with its links and keeps a fresh one', async () => {
    const { connection } = harness;
    const insert = async (model: string, doc: object) =>
      (await connection.model(model).collection.insertOne(doc)).insertedId;
    const oldAt = new Date(Date.now() - 10 * DAY);
    const freshAt = new Date(Date.now() - 1000);

    const oldId = await insert('NewsArticle', {
      title: 'old',
      article_url: 'https://news.example.test/old',
      createdAt: oldAt,
    });
    const freshId = await insert('NewsArticle', {
      title: 'fresh',
      article_url: 'https://news.example.test/fresh',
      createdAt: freshAt,
    });
    for (const articleId of [oldId, freshId]) {
      await insert('ClusterArticleLink', {
        articleId,
        clusterId: new Types.ObjectId(),
      });
      await insert('TopicArticleLink', {
        articleId,
        topicId: new Types.ObjectId(),
      });
    }

    await harness.runJob(QueueName.DATA_RETENTION_SWEEP, {
      onlyModels: ['NewsArticle'],
      skipOrphans: true,
    });

    const count = (model: string, articleId: Types.ObjectId) =>
      connection.model(model).countDocuments({ articleId });
    expect(
      await connection.model('NewsArticle').countDocuments({ _id: oldId }),
    ).toBe(0);
    expect(await count('ClusterArticleLink', oldId)).toBe(0);
    expect(await count('TopicArticleLink', oldId)).toBe(0);
    expect(
      await connection.model('NewsArticle').countDocuments({ _id: freshId }),
    ).toBe(1);
    expect(await count('ClusterArticleLink', freshId)).toBe(1);
    expect(await count('TopicArticleLink', freshId)).toBe(1);
  });

  it('keeps an article a followed story linked until the keep age, and the rest for 48 hours', async () => {
    const { connection } = harness;
    const at = (hours: number) => new Date(Date.now() - hours * 3600_000);
    const insert = async (name: string, createdAt: Date, kept: boolean) =>
      (
        await connection.model('NewsArticle').collection.insertOne({
          title: name,
          article_url: `https://news.example.test/${name}`,
          createdAt,
          ...(kept ? { story_kept: true } : {}),
        })
      ).insertedId;
    const keptRecent = await insert('kept-72h', at(72), true);
    const keptOld = await insert('kept-8d', at(8 * 24), true);
    const plain = await insert('plain-49h', at(49), false);
    const fresh = await insert('plain-47h', at(47), false);
    await connection.model('TopicArticleLink').collection.insertOne({
      articleId: keptOld,
      topicId: new Types.ObjectId(),
    });

    await harness.runJob(QueueName.DATA_RETENTION_SWEEP, {
      onlyModels: ['NewsArticle'],
      skipOrphans: true,
    });

    const left = (
      await connection.model('NewsArticle').find({}, { _id: 1 }).lean()
    ).map((d) => String(d._id));
    expect(left.sort()).toEqual([String(keptRecent), String(fresh)].sort());
    expect(left).not.toContain(String(plain));
    expect(
      await connection
        .model('TopicArticleLink')
        .countDocuments({ articleId: keptOld }),
    ).toBe(0);
  });
  it('drops a topic nobody asked for in a week, and an unstamped one created over a week ago, with their links', async () => {
    const { connection } = harness;
    const topics = connection.model('UserTopic').collection;
    const at = (days: number) => new Date(Date.now() - days * DAY);
    const insert = async (text: string, doc: object) =>
      (await topics.insertOne({ news_topic_text: text, ...doc })).insertedId;
    const stale = await insert('stale', {
      createdAt: at(30),
      lastRequestedAt: at(8),
    });
    const recent = await insert('recent', {
      createdAt: at(30),
      lastRequestedAt: at(6),
    });
    const unstampedOld = await insert('unstamped-old', { createdAt: at(30) });
    const unstampedNew = await insert('unstamped-new', { createdAt: at(2) });
    const canonical = await insert('canonical', {
      createdAt: at(30),
      is_canonical: true,
    });
    for (const topicId of [stale, unstampedOld, recent]) {
      await connection.model('TopicArticleLink').collection.insertOne({
        topicId,
        articleId: new Types.ObjectId(),
      });
    }

    await harness.runJob(QueueName.DATA_RETENTION_SWEEP, {
      onlyModels: ['UserTopic'],
      skipOrphans: true,
    });

    const left = (
      await topics.find({}, { projection: { _id: 1 } }).toArray()
    ).map((d) => String(d._id));
    expect(left.sort()).toEqual(
      [recent, unstampedNew, canonical].map(String).sort(),
    );
    const links = connection.model('TopicArticleLink');
    expect(
      await links.countDocuments({ topicId: { $in: [stale, unstampedOld] } }),
    ).toBe(0);
    expect(await links.countDocuments({ topicId: recent })).toBe(1);
  });

  // Two topic links and one cluster link are orphaned, in each case by one
  // missing parent; the rest have live parents.
  const seedLinks = async () => {
    const { connection } = harness;
    const insert = async (model: string, doc: object) =>
      (
        await connection
          .model(model)
          .collection.insertOne({ createdAt: new Date(), ...doc })
      ).insertedId;
    const topicId = await insert('UserTopic', { news_topic_text: 'live' });
    const clusterId = await insert('NewsCluster', {});
    const goneTopic = new Types.ObjectId();
    const goneCluster = new Types.ObjectId();

    const liveArticle = await insert('TopicArticleLink', {
      topicId,
      articleId: new Types.ObjectId(),
    });
    await insert('TopicArticleLink', {
      topicId: goneTopic,
      articleId: new Types.ObjectId(),
    });
    const liveCluster = await insert('TopicClusterLink', {
      topicId,
      clusterId,
    });
    await insert('TopicClusterLink', { topicId: goneTopic, clusterId });
    await insert('TopicClusterLink', { topicId, clusterId: goneCluster });
    return { liveArticle, liveCluster };
  };

  it('deletes links whose topic or cluster is gone and keeps the rest', async () => {
    const { liveArticle, liveCluster } = await seedLinks();

    const result = await harness.app
      .get(DataRetentionSweepService, { strict: false })
      .sweep({}, new AbortController().signal);

    expect(result.orphans).toEqual({
      orphanTopicsDeleted: 0,
      orphanTopicArticleLinksDeleted: 1,
      orphanTopicClusterLinksDeleted: 1,
      orphanTopicClusterLinksByClusterDeleted: 1,
    });
    const left = async (model: string) =>
      (await harness.connection.model(model).find({}, { _id: 1 }).lean()).map(
        (d) => String(d._id),
      );
    expect(await left('TopicArticleLink')).toEqual([String(liveArticle)]);
    expect(await left('TopicClusterLink')).toEqual([String(liveCluster)]);
  });

  it('finds orphans without scanning or joining the cluster links', async () => {
    await seedLinks();
    const db = harness.connection.db!;
    await db.command({ profile: 2 });
    try {
      await harness.runJob(QueueName.DATA_RETENTION_SWEEP, {});
      await db.command({ profile: 0 });

      const reads = await db
        .collection('system.profile')
        .find({
          ns: `${db.databaseName}.topic-cluster-link`,
          op: { $in: ['query', 'command', 'getmore'] },
        })
        .toArray();
      expect(reads.length).toBeGreaterThan(0);
      for (const read of reads) {
        expect(read.planSummary).not.toContain('COLLSCAN');
        expect(JSON.stringify(read.command)).not.toContain('$lookup');
      }
    } finally {
      await db.command({ profile: 0 });
      await db.dropCollection('system.profile');
    }
  });
});
