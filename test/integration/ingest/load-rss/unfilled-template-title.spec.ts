import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const item = (title: string, link: string) => `
<item>
  <title>${title}</title>
  <link>${link}</link>
  <description>A fixture story that is long enough to count as a real description for the feed fixture.</description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item>`;

describe('feed load: unfilled template titles', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  it('skips an item whose title is a template variable the CMS never filled', async () => {
    const url = 'https://template.example.test/rss.xml';
    server.use(
      http.get(url, () =>
        HttpResponse.text(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Fixture</title><link>https://template.example.test/</link><description>Fixture</description><language>fr</language>` +
            item('Vidéo. $content.TitleNoTags', 'https://template.example.test/a') +
            item('Vidéo. ${content.Title}', 'https://template.example.test/b') +
            item('Le prix passe à $5.99 en France', 'https://template.example.test/c') +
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
      publication_name: 'Template Feed',
      feed_url: url,
      type: 'rss-feed',
      country_code: 'FRA',
      category: 'general',
    });

    const { result } = (await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    })) as { result: { newArticles: number; errors: number } };

    expect(result).toMatchObject({ newArticles: 1, errors: 2 });
    const titles = await h.connection
      .collection('news-article')
      .distinct('title');
    expect(titles).toEqual(['Le prix passe à $5.99 en France']);
  });
});
