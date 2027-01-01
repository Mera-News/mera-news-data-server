import { QueueName } from '@mera/shared';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { hoursAgo, seedTopic } from '../../retrieval/support/fixtures';

// The hourly run takes a bounded number of topics, longest in use first, and
// waits for the last run's jobs before it starts another.
describe('link-all-topics-to-clusters bounds', () => {
  let h: Harness;

  beforeAll(async () => {
    process.env.LINK_TOPICS_MAX_PER_RUN = '2';
    h = await bootAsyncApp();
  });

  afterAll(async () => {
    await h?.close();
    delete process.env.LINK_TOPICS_MAX_PER_RUN;
  });

  beforeEach(async () => {
    await h.resetDb();
    h.queues[QueueName.LINK_TOPIC_TO_CLUSTERS].take();
  });

  const queued = () =>
    h.queues[QueueName.LINK_TOPIC_TO_CLUSTERS].jobs.map(
      (j) => (j.data as { topicId: string }).topicId,
    );
  const runs = () =>
    h.connection
      .collection('state-machine-link-topics-to-clusters')
      .countDocuments();

  it('takes the topics asked for over the longest time, up to the limit', async () => {
    const weeks = await seedTopic(h.connection, 'harbour tides', {
      createdAt: hoursAgo(24 * 20),
      lastRequestedAt: hoursAgo(20),
    });
    const days = await seedTopic(h.connection, 'canal repairs', {
      createdAt: hoursAgo(24 * 3),
      lastRequestedAt: hoursAgo(10),
    });
    for (const text of ['one', 'two', 'three']) {
      await seedTopic(h.connection, text, {
        createdAt: hoursAgo(0),
        lastRequestedAt: hoursAgo(0),
      });
    }

    await h.runJob(QueueName.LINK_ALL_TOPICS_TO_CLUSTERS, {});

    expect(queued()).toEqual([weeks.toString(), days.toString()]);
  });

  it('starts no run while jobs of the last one still wait', async () => {
    await seedTopic(h.connection, 'harbour tides');
    await h.runJob(QueueName.LINK_ALL_TOPICS_TO_CLUSTERS, {});

    const second = await h.runJob(QueueName.LINK_ALL_TOPICS_TO_CLUSTERS, {});

    expect(second).toMatchObject({ result: { enqueuedWorkers: 0 } });
    expect(queued()).toHaveLength(1);
    expect(await runs()).toBe(1);
  });
});
