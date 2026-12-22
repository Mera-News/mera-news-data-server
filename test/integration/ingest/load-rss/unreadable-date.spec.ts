import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const item = (slug: string, pubDate: string) => `
<item>
  <title>Harbour council story ${slug}</title>
  <link>https://dates.example.test/${slug}</link>
  <description>A fixture story that is long enough to count as a real description for the feed fixture.</description>
  <pubDate>${pubDate}</pubDate>
</item>`;

describe('feed load: unreadable dates', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  it('stores an item with an unreadable date as published now, and still refuses an old one', async () => {
    const url = 'https://dates.example.test/rss.xml';
    const old = new Date(Date.now() - 30 * 86_400_000).toUTCString();
    server.use(
      http.get(url, () =>
        HttpResponse.text(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Fixture</title><link>https://dates.example.test/</link><description>Fixture</description><language>en</language>` +
            item('unreadable', 'Thu, 07/09/2026 - 08:15') +
            item('old', old) +
            `</channel></rss>`,
          { headers: { 'content-type': 'application/rss+xml' } },
        ),
      ),
    );
    const sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
    const source = await sources.create({
      publication_name: 'Date Feed',
      feed_url: url,
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
    });

    const before = Date.now();
    const { result } = (await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    })) as { result: { newArticles: number; errors: number } };

    expect(result).toMatchObject({ newArticles: 1, errors: 1 });
    const stored = await h.connection
      .collection('news-article')
      .find()
      .toArray();
    expect(stored.map((a) => a.article_url)).toEqual([
      'https://dates.example.test/unreadable',
    ]);
    const pubDate = (stored[0].pubDate as Date).getTime();
    expect(pubDate).toBeGreaterThanOrEqual(before - 1000);
    expect(pubDate).toBeLessThanOrEqual(Date.now());
  });
});
