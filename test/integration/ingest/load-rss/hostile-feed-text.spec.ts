import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { RSSFeedService } from '../../../../apps/mera-server-async/src/modules/shared-utilities/rss-feed/rss-feed.service';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const HOST = 'https://hostile.example.test';
const filled = (unit: string, length = 40_000) =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

const rssItem = (
  slug: string,
  description: string,
  title = `Story ${slug}`,
) => `
<item>
  <title><![CDATA[${title}]]></title>
  <link>${HOST}/${slug}</link>
  <description><![CDATA[${description}]]></description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item>`;

const rss = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Fixture</title><link>${HOST}/</link><description>Fixture</description><language>en</language>${items}</channel></rss>`;

describe('feed load: hostile feed text', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  const serve = (path: string, body: string) => {
    server.use(
      http.get(`${HOST}/${path}`, () =>
        HttpResponse.text(body, {
          headers: { 'content-type': 'application/xml' },
        }),
      ),
    );
    return `${HOST}/${path}`;
  };

  const sources = () =>
    h.app.get<Model<PublicationSource>>(getModelToken(PublicationSource.name), {
      strict: false,
    });

  const load = async (body: string) => {
    const source = await sources().create({
      publication_name: 'Hostile Feed',
      feed_url: serve('feed.xml', body),
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
    });
    const started = Date.now();
    await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    });
    const ms = Date.now() - started;
    const articles = await h.connection
      .collection('news-article')
      .find()
      .toArray();
    return {
      ms,
      bySlug: Object.fromEntries(
        articles.map((a) => [String(a.article_url).split('/').pop(), a]),
      ),
    };
  };

  // About 2 MB of text built to make tag stripping backtrack.
  it('loads a feed of unclosed markup quickly', async () => {
    const units = [
      '<',
      '<p',
      '<br>\n',
      '<p>\n',
      '<!--',
      '&lt;!--',
      '&amp;amp;lt;![CDATA[',
    ];
    const items = Array.from({ length: 56 }, (_, i) =>
      rssItem(`bad${i}`, filled(units[i % units.length])),
    );
    items.push(rssItem('title', 'A short story.', filled('<!--')));
    items.push(rssItem('good', '<p>The <b>good</b> story, still here.</p>'));

    const { ms, bySlug } = await load(rss(items.join('')));

    console.log(`hostile feed loaded in ${ms} ms`);
    expect(ms).toBeLessThan(5_000);
    expect(bySlug.good.description).toBe('The good story, still here.');
    expect(Object.keys(bySlug).length).toBeGreaterThan(40);
  }, 600_000);

  it('keeps a long ordinary description and drops one comment opener flood', async () => {
    const long = filled('<p>A plain sentence of the story.</p>\n', 30_000);
    const { bySlug } = await load(
      rss(
        rssItem('long', long) +
          rssItem('comments', `${'<!-- ad -->'.repeat(300)}<p>Real text.</p>`) +
          rssItem('flood', filled('<!--')),
      ),
    );

    expect(bySlug.long.description.length).toBeGreaterThan(20_000);
    expect(bySlug.comments.description).toBe('Real text.');
    expect(bySlug.flood.description).toBe('Story flood');
  });

  it('reports each malformed feed and still reads the next good one', async () => {
    const service = h.app.get(RSSFeedService, { strict: false });
    const fetch = (path: string, body: string) =>
      service.fetchRSSFeed({
        publication_name: path,
        feed_url: serve(path, body),
      } as PublicationSource);
    const broken = `<rss version="2.0"><channel><item></wrong>${'<a></b>'.repeat(20_000)}`;

    await expect(fetch('one', broken)).rejects.toThrow(/valid XML/);
    const started = Date.now();
    await expect(fetch('two', broken)).rejects.toThrow(/valid XML/);
    expect(Date.now() - started).toBeLessThan(2_000);
    const good = await fetch('three', rss(rssItem('next', 'Next story.')));
    expect(good.items.map((i) => i.title)).toEqual(['Story next']);
  }, 600_000);
});
