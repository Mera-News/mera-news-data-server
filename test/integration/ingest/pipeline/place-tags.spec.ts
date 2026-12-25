import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { getModelToken } from '@nestjs/mongoose';
import type { Cache } from 'cache-manager';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { NewsPublisher } from '@mera/models/models/news-publisher.model';
import { Place } from '@mera/models/models/place.model';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

// Each load has its own host: the duplicate cache outlives `resetDb`.
let loads = 0;
const KEYS = ['NL|overijssel|deventer', 'NL|overijssel'];

const model = <T>(h: Harness, name: string) =>
  h.app.get<Model<T>>(getModelToken(name), { strict: false });

/** Loads one Dutch story about Deventer and runs it through to the projector. */
async function ingest(
  h: Harness,
  beforeEmbed?: (sourceId: string) => Promise<unknown>,
) {
  const HOST = `places-${process.pid}-${++loads}-${Date.now()}.example.test`;
  await model(h, Place.name).collection.insertOne({
    city: 'Deventer',
    normalized: 'deventer',
    region: 'Overijssel',
    countryCode: 'NL',
    population: 100_000,
  });
  const publisher = await model<NewsPublisher>(h, NewsPublisher.name).create({
    name: 'Example Press',
    country_code: 'NLD',
    is_active: true,
  });
  const source = await model<PublicationSource>(
    h,
    PublicationSource.name,
  ).create({
    publication_name: HOST,
    feed_url: `https://${HOST}/rss.xml`,
    type: 'rss-feed',
    country_code: 'NLD',
    category: 'general',
    newsPublisherId: publisher._id,
  });
  server.use(
    http.get(`https://${HOST}/rss.xml`, () =>
      HttpResponse.text(
        `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>${HOST}</title><link>https://${HOST}/</link><description>Fixture feed</description>
<language>en</language>
<item>
<title>Deventer bridge closes for a month of repairs</title>
<link>https://${HOST}/story-0</link>
<description>Cyclists and drivers will have to take the longer way round while engineers replace the worn deck of the old crossing over the river this winter.</description>
<pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item>
</channel></rss>`,
        { headers: { 'content-type': 'application/rss+xml' } },
      ),
    ),
  );
  await h.runJob(QueueName.NEWS_SYNC_FANOUT, {});
  await h.drain(QueueName.LOAD_RSS_FEED);
  await h.drain(QueueName.TRANSLATE_ARTICLE);
  await beforeEmbed?.(String(source._id));
  await h.drain(QueueName.GENERATE_EMBEDDING_ARTICLE);
  await h.drain(QueueName.DATABASE_PROJECTOR);
  return model<NewsArticle>(h, NewsArticle.name)
    .findOne({ article_url: `https://${HOST}/story-0` })
    .select('+embedding_article_data_retrieval')
    .lean();
}

/** Boots with the settings in place; both are read once, at construction. */
function harness(env: Record<string, string>) {
  const ref = {} as { h: Harness };
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    ref.h = await bootAsyncApp();
  });
  afterAll(async () => {
    await ref.h.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  beforeEach(() => ref.h.resetDb());
  afterEach(() => jest.restoreAllMocks());
  return ref;
}

describe.each(['false', 'true'])(
  'place tags on, enrich on ingest %s',
  (enrich) => {
    const ref = harness({
      PLACE_TAGS_ENABLED: 'true',
      PREPROCESS_ON_INGEST_ENABLED: enrich,
    });

    it('stores the town and its province with the story', async () => {
      // A failed load must neither hold the story back nor be remembered.
      if (enrich === 'false') {
        const without = await ingest(ref.h, () => {
          jest
            .spyOn(model(ref.h, Place.name), 'find')
            .mockImplementationOnce(() => {
              throw new Error('places are unavailable');
            });
          return Promise.resolve();
        });
        expect(without?.embedding_article_data_retrieval).toHaveLength(768);
        expect(without).not.toHaveProperty('places');
        await ref.h.resetDb();
      }
      const article = await ingest(ref.h);
      expect(article?.places).toEqual(KEYS);
    });

    it('works with source details cached without a country code', async () => {
      const article = await ingest(ref.h, (sourceId) =>
        ref.h.app
          .get<Cache>(CACHE_MANAGER, { strict: false })
          .set(`pub-source-info:${sourceId}`, {
            countryName: 'Netherlands',
            category: 'general',
          }),
      );
      expect(article?.places).toEqual(KEYS);
    });
  },
);

describe('place tags off', () => {
  const ref = harness({ PLACE_TAGS_ENABLED: 'false' });

  it('writes no places and never reads the place list', async () => {
    // Feed loading has its own reader of the list, so watch from here on.
    let find!: jest.SpyInstance;
    const article = await ingest(ref.h, () => {
      find = jest.spyOn(model(ref.h, Place.name), 'find');
      return Promise.resolve();
    });
    expect(article?.embedding_article_data_retrieval).toHaveLength(768);
    expect(article).not.toHaveProperty('places');
    expect(find).not.toHaveBeenCalled();
  });
});
