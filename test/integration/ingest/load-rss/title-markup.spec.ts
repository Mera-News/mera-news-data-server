import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const description =
  'A fixture story that is long enough to count as a real description for the feed fixture.';
const published = () => new Date(Date.now() - 60_000);

const rssItem = (title: string, slug: string, body = description) => `
<item>
  ${title}
  <link>https://markup.example.test/${slug}</link>
  <description>${body}</description>
  <pubDate>${published().toUTCString()}</pubDate>
</item>`;

describe('feed load: markup inside a title', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  const load = async (xml: string) => {
    const url = 'https://markup.example.test/feed.xml';
    server.use(
      http.get(url, () =>
        HttpResponse.text(`<?xml version="1.0" encoding="UTF-8"?>${xml}`, {
          headers: { 'content-type': 'application/xml' },
        }),
      ),
    );
    const sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
    const source = await sources.create({
      publication_name: 'Markup Feed',
      feed_url: url,
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
    });
    await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    });
    const articles = await h.connection
      .collection('news-article')
      .find()
      .toArray();
    return Object.fromEntries(
      articles.map((a) => [
        String(a.article_url).split('/').pop(),
        a.title as string,
      ]),
    );
  };

  it('keeps the whole headline of an RSS title with tags inside', async () => {
    const titles = await load(
      `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>Fixture</title><link>https://markup.example.test/</link><description>Fixture</description><language>en</language>` +
        rssItem(
          '<title>Council <i>quietly</i> drops the plan</title>',
          'mixed',
        ) +
        rssItem('<title><b>Trains stop for a day</b></title>', 'wrapped') +
        rssItem('<title>Fish &amp; <em>chips</em> prices rise</title>', 'amp') +
        rssItem(
          '<title><![CDATA[Ferry <i>service</i> resumes]]></title>',
          'cdata',
        ) +
        rssItem('<title>Library opens late on Fridays</title>', 'plain') +
        rssItem(
          '<media:title>Photo <b>one</b></media:title><title>Bridge closes</title>',
          'media',
        ) +
        // A title tag quoted inside another element's CDATA must stay as it is.
        rssItem(
          '<title>Park reopens</title>',
          'embedded',
          `<![CDATA[<svg><title>an <b>icon</b></title></svg>${description}]]>`,
        ) +
        `</channel></rss>`,
    );

    expect(titles).toEqual({
      mixed: 'Council quietly drops the plan',
      wrapped: 'Trains stop for a day',
      amp: 'Fish & chips prices rise',
      cdata: 'Ferry service resumes',
      plain: 'Library opens late on Fridays',
      media: 'Bridge closes',
      embedded: 'Park reopens',
    });
  });

  it('keeps the headline of an Atom xhtml title', async () => {
    const titles = await load(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title>Fixture</title>
<entry>
  <title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Harbour <em>tunnel</em> opens</div></title>
  <link href="https://markup.example.test/atom"/>
  <summary>${description}</summary>
  <updated>${published().toISOString()}</updated>
  <published>${published().toISOString()}</published>
</entry></feed>`,
    );

    expect(titles).toEqual({ atom: 'Harbour tunnel opens' });
  });
});
