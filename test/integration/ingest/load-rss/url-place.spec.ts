import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PLACE_GAZETTEER } from '@mera/shared/enrichment/place-gazetteer';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const FEED = 'https://desk.example.test/feed.xml';

const rss = (links: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Fixture</title><link>https://desk.example.test/</link><description>Fixture feed</description>
<language>en</language>${links
  .map(
    (link, i) => `
<item>
  <title>Local desk story number ${i}</title>
  <link>${link}</link>
  <description>A fixture story that is long enough to count as a real description for the feed fixture, written in plain English.</description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item>`,
  )
  .join('')}</channel></rss>`;

const LINKS = [
  'https://desk.example.test/city/rajkot/water-cuts/articleshow/1.cms',
  'https://desk.example.test/city/news/markets-close/articleshow/2.cms',
];

async function loadFeed(h: Harness) {
  server.use(
    http.get(FEED, () =>
      HttpResponse.text(rss(LINKS), {
        headers: { 'content-type': 'application/rss+xml' },
      }),
    ),
  );
  const sources = h.app.get<Model<PublicationSource>>(
    getModelToken(PublicationSource.name),
    { strict: false },
  );
  const source = await sources.create({
    publication_name: 'Desk Daily',
    feed_url: FEED,
    type: 'rss-feed',
    country_code: 'IND',
    category: 'general',
  });
  await h.runJob(QueueName.LOAD_RSS_FEED, { rssFeedId: String(source._id) });
  const rows = await h.connection
    .collection('news-article')
    .find({}, { projection: { article_url: 1, geo_tags: 1 } })
    .toArray();
  return new Map(rows.map((r) => [r.article_url as string, r.geo_tags]));
}

describe('feed load: a place read from the article address', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());

  it('tags an article whose address names a city of the publication country', async () => {
    await h.resetDb();
    await h.connection.collection('places').insertOne({
      city: 'Rajkot',
      normalized: 'rajkot',
      region: 'Gujarat',
      countryCode: 'IN',
      population: 1_300_000,
      search_keys: ['rajkot'],
    });

    const tags = await loadFeed(h);

    expect(tags.get(LINKS[0])).toEqual([
      { city: 'rajkot', region: 'gujarat', countryCode: 'IN', source: 'url' },
    ]);
    expect(tags.get(LINKS[1])).toEqual([]);
  });
});

describe('feed load: without places', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await bootAsyncApp({
      overrides: (b) =>
        b.overrideProvider(PLACE_GAZETTEER).useValue({
          get: () => Promise.reject(new Error('places unreadable')),
        }),
    });
  });
  afterAll(() => h?.close());

  it('stores the articles untagged and the job succeeds', async () => {
    await h.resetDb();

    const tags = await loadFeed(h);

    expect([...tags.keys()].sort()).toEqual([...LINKS].sort());
    expect([...tags.values()]).toEqual([[], []]);
  });
});
