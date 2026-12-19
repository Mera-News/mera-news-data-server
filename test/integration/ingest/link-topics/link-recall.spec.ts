import { Types } from 'mongoose';
import { QueueName } from '@mera/shared';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedSource,
  seedTopic,
  vectorWithScore,
} from '../../retrieval/support/fixtures';

// The warm path serves a topic's links newest first, so the linker must link
// every match in its window, not only the best hundred.
describe('link-topic-to-clusters recall', () => {
  let h: Harness;
  let fake: ReturnType<typeof installAtlasSearchFake>;

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    h = await bootAsyncApp();
  });
  afterAll(async () => {
    await h?.close();
    fake.uninstall();
  });
  beforeEach(async () => {
    await h.resetDb();
    fake.calls.length = 0;
  });

  const link = (topicId: Types.ObjectId) =>
    h.runJob(QueueName.LINK_TOPIC_TO_CLUSTERS, {
      topicId: topicId.toString(),
      userTopicLinkingResultId: new Types.ObjectId().toString(),
    });

  it('links every match above the floor in the last 24 hours, and only those', async () => {
    const text = 'Epstein files';
    const source = await seedSource(h.connection);
    const fresh: Types.ObjectId[] = [];
    for (let i = 0; i < 150; i++) {
      fresh.push(
        await seedArticle(h.connection, {
          source,
          createdAt: hoursAgo(1 + i * 0.1),
          vector: vectorWithScore(text, 0.95 - i * 0.001),
        }),
      );
    }
    // Better scores, but a day and a half old.
    for (let i = 0; i < 3; i++) {
      await seedArticle(h.connection, {
        source,
        createdAt: hoursAgo(36),
        vector: vectorWithScore(text, 0.99),
      });
    }
    await seedArticle(h.connection, {
      source,
      vector: vectorWithScore(text, 0.7),
    });
    await seedCluster(h.connection, fresh.slice(0, 2));
    const topicId = await seedTopic(h.connection, text);

    await link(topicId);

    const links = await h.connection
      .collection('topic-article-link')
      .find({ topicId })
      .toArray();
    expect(links.map((l) => l.articleId.toString()).sort()).toEqual(
      fresh.map((id) => id.toString()).sort(),
    );
    expect(
      await h.connection.collection('topic-cluster-link').countDocuments({
        topicId,
      }),
    ).toBe(1);
  });

  it('a second run adds only the new matches and keeps the first confidence', async () => {
    const text = 'Harbour dredging';
    const source = await seedSource(h.connection);
    const first = await seedArticle(h.connection, {
      source,
      vector: vectorWithScore(text, 0.9),
    });
    const topicId = await seedTopic(h.connection, text);
    await link(topicId);
    const second = await seedArticle(h.connection, {
      source,
      vector: vectorWithScore(text, 0.85),
    });

    await link(topicId);

    const links = await h.connection
      .collection('topic-article-link')
      .find({ topicId })
      .toArray();
    const confidence = Object.fromEntries(
      links.map((l) => [l.articleId.toString(), l.confidence as number]),
    );
    expect(Object.keys(confidence).sort()).toEqual(
      [first.toString(), second.toString()].sort(),
    );
    expect(confidence[first.toString()]).toBeCloseTo(0.9, 3);
    expect(confidence[second.toString()]).toBeCloseTo(0.85, 3);
  });
});
