import { Logger } from '@nestjs/common';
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
    overrides: { _id },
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
