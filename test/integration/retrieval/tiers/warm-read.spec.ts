import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedSource,
  seedTopic,
  seedTopicLink,
} from '../support/fixtures';

const QUERY = `
query MeraResolveTopics($query: PersonaQueryInput!) {
  articleIdsForPersona(query: $query) {
    topicResults { topicText articleIds }
  }
}`;

interface Result {
  articleIdsForPersona: {
    topicResults: { topicText: string; articleIds: string[] }[];
  };
}

/** An article whose `_id` was minted at `at`, as ingest mints it. */
async function seedArticleMintedAt(
  api: NewsApi,
  source: Awaited<ReturnType<typeof seedSource>>,
  at: Date,
  createdAt = at,
  overrides: Record<string, unknown> = {},
) {
  // The time from `at`, the rest from a fresh id, so ids stay unique.
  const seconds = Math.floor(at.getTime() / 1000)
    .toString(16)
    .padStart(8, '0');
  const _id = new Types.ObjectId(
    seconds + new Types.ObjectId().toHexString().slice(8),
  );
  await seedArticle(api.connection, {
    source,
    createdAt,
    overrides: { _id, ...overrides },
  });
  return _id;
}

function slowLines(warn: jest.SpyInstance) {
  return warn.mock.calls.filter(
    ([line]) =>
      typeof line === 'object' &&
      (line as { msg?: string }).msg === 'persona-resolve-slow',
  );
}

describe('warm path reads only articles minted inside the window', () => {
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  let warn: jest.SpyInstance;

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    api = await bootNewsApi({ env: { PERSONA_SLOW_LOG_MS: '0' } });
  });
  afterAll(async () => {
    await api.close();
    fake.uninstall();
  });
  beforeEach(async () => {
    await api.resetDb();
    fake.calls.length = 0;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const resolve = (text: string) =>
    api.gql<Result>(QUERY, {
      query: { topics: [{ text }], limitPerTopic: 20 },
    });

  it('skips a link whose article id predates the window, before the fetch', async () => {
    const topic = 'Warm read topic';
    const source = await seedSource(api.connection);
    const fresh = await seedArticleMintedAt(api, source, hoursAgo(2));
    // Its createdAt says fresh, its id says stale: only the id prefilter can
    // drop it, which proves the stale id never reaches the article read.
    const mintedEarly = await seedArticleMintedAt(
      api,
      source,
      hoursAgo(30),
      hoursAgo(2),
    );
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, fresh, 0.9);
    await seedTopicLink(api.connection, topicId, mintedEarly, 0.95);

    const res = await resolve(topic);

    expect(res.body.errors).toBeUndefined();
    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual([fresh.toString()]);
    expect(fake.calls).toHaveLength(0);
  });

  it('falls through to the cold path when every linked id is stale', async () => {
    const topic = 'All stale links topic';
    const source = await seedSource(api.connection);
    const stale = await seedArticleMintedAt(api, source, hoursAgo(30));
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, stale, 0.9);

    const res = await resolve(topic);

    expect(res.body.errors).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  /** The article ids each warm read asks the database for. */
  const readIds = () => {
    const model = api.app.get<{ find: (f: unknown) => unknown }>(
      getModelToken('NewsArticle'),
      { strict: false },
    );
    const find = jest.spyOn(model, 'find');
    return () =>
      find.mock.calls
        .map(([f]) => (f as { _id?: { $in?: unknown[] } })._id?.$in)
        .filter((ids): ids is unknown[] => Array.isArray(ids))
        .map((ids) => ids.map(String));
  };

  it('never reads an article whose link is below the floor', async () => {
    const topic = 'Below the floor topic';
    const source = await seedSource(api.connection);
    const above = await seedArticleMintedAt(api, source, hoursAgo(2));
    const below = await seedArticleMintedAt(api, source, hoursAgo(1));
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, above, 0.8);
    await seedTopicLink(api.connection, topicId, below, 0.75);
    const read = readIds();

    const res = await resolve(topic);

    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual([above.toString()]);
    expect(read()).toEqual([[above.toString()]]);
  });

  it('answers empty, with no vector search, when the floor drops every link', async () => {
    const topic = 'Only weak links topic';
    const source = await seedSource(api.connection);
    const below = await seedArticleMintedAt(api, source, hoursAgo(1));
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, below, 0.75);

    const res = await resolve(topic);

    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual([]);
    expect(fake.calls).toHaveLength(0);
  });

  it('still searches when no linked article is left, whatever the link scores', async () => {
    const topic = 'Deleted articles topic';
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, new Types.ObjectId(), 0.9);
    await seedTopicLink(api.connection, topicId, new Types.ObjectId(), 0.75);

    const res = await resolve(topic);

    expect(res.body.errors).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  it('reads a busy topic newest first, only as deep as it can serve', async () => {
    const topic = 'Busy warm topic';
    const source = await seedSource(api.connection);
    const topicId = await seedTopic(api.connection, topic);
    const newestFirst = await Promise.all(
      Array.from({ length: 400 }, async (_, i) => {
        const at = hoursAgo(1 + i * 0.05);
        const id = await seedArticleMintedAt(api, source, at);
        await seedTopicLink(api.connection, topicId, id, 0.8);
        return id.toString();
      }),
    );
    const read = readIds();

    const res = await resolve(topic);

    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual(newestFirst.slice(0, 20));
    expect(read().flat().length).toBeLessThanOrEqual(250);
  });

  it('reads past newer articles it may not serve', async () => {
    const topic = 'Unservable newest topic';
    const source = await seedSource(api.connection);
    const topicId = await seedTopic(api.connection, topic);
    await Promise.all(
      Array.from({ length: 260 }, async (_, i) => {
        const at = hoursAgo(1 + i * 0.01);
        const id = await seedArticleMintedAt(api, source, at, at, {
          url_security_state: 'insecure',
        });
        await seedTopicLink(api.connection, topicId, id, 0.8);
      }),
    );
    const servable = await seedArticleMintedAt(api, source, hoursAgo(20));
    await seedTopicLink(api.connection, topicId, servable, 0.8);

    const res = await resolve(topic);

    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual([servable.toString()]);
  });

  it('logs every resolution when PERSONA_SLOW_LOG_MS is 0', async () => {
    const topic = 'Slow log zero topic';
    const source = await seedSource(api.connection);
    const fresh = await seedArticleMintedAt(api, source, hoursAgo(1));
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, fresh, 0.9);

    await resolve(topic);

    expect(slowLines(warn)).toHaveLength(1);
  });
});

describe('slow-resolve threshold when PERSONA_SLOW_LOG_MS is unset', () => {
  let api: NewsApi;

  beforeAll(async () => {
    api = await bootNewsApi({ env: { PERSONA_SLOW_LOG_MS: '' } });
  });
  afterAll(() => api.close());
  afterEach(() => jest.restoreAllMocks());

  it('keeps the 5 s default, so a fast resolution logs nothing', async () => {
    const topic = 'Slow log unset topic';
    const source = await seedSource(api.connection);
    const fresh = await seedArticleMintedAt(api, source, hoursAgo(1));
    const topicId = await seedTopic(api.connection, topic);
    await seedTopicLink(api.connection, topicId, fresh, 0.9);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    const res = await api.gql<Result>(QUERY, {
      query: { topics: [{ text: topic }], limitPerTopic: 20 },
    });

    expect(
      res.body.data!.articleIdsForPersona.topicResults[0].articleIds,
    ).toEqual([fresh.toString()]);
    expect(slowLines(warn)).toHaveLength(0);
  });
});
