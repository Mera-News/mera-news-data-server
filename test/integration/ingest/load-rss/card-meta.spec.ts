import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

const HOST = 'https://meta.example.test';
const DESC =
  'A fixture story that is long enough to count as a real description for the feed fixture, and then some more words.';
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

const rssItem = (slug: string, extra: string, title = `Story ${slug}`) => `
<item>
  <title>${title}</title>
  <link>${HOST}/${slug}</link>
  <description>${DESC}</description>
  <pubDate>${minutesAgo(1).toUTCString()}</pubDate>
  ${extra}
</item>`;

const rss = (items: string, ns = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/"${ns}><channel>
<title>Fixture</title><link>${HOST}/</link><description>Fixture</description><language>en</language>
${items}
</channel></rss>`;

describe('feed load: byline, topic, kind and image credit', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  async function load(path: string, body: string) {
    const url = `${HOST}/${path}`;
    server.use(
      http.get(url, () =>
        HttpResponse.text(body, {
          headers: { 'content-type': 'application/xml' },
        }),
      ),
    );
    const sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
    const source = await sources.create({
      publication_name: `Meta ${path}`,
      feed_url: url,
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
    });
    await h.runJob(QueueName.LOAD_RSS_FEED, { rssFeedId: String(source._id) });
    const docs = await h.connection
      .collection('news-article')
      .find({})
      .toArray();
    return new Map(
      docs.map((d) => [String(d.article_url).slice(HOST.length + 1), d]),
    );
  }

  it('reads RSS authors: every dc:creator, and an <author> without its email', async () => {
    const docs = await load(
      'authors.xml',
      rss(
        rssItem(
          'two-authors',
          '<dc:creator>Ana Ruiz</dc:creator><dc:creator>Ben Ode</dc:creator>',
        ) +
          rssItem(
            'rss-author',
            '<author>reporter@example.test (Cara Lee)</author>',
          ),
      ),
    );
    expect(docs.get('two-authors')?.creator).toBe('Ana Ruiz, Ben Ode');
    expect(docs.get('rss-author')?.creator).toBe('Cara Lee');
  });

  it('reads an Atom entry: author name, summary as description, category term as topic', async () => {
    const docs = await load(
      'atom.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Fixture</title><id>${HOST}/</id><updated>${minutesAgo(1).toISOString()}</updated>
  <link href="${HOST}/"/>
  <entry>
    <title>Markets steady before the rate decision</title>
    <id>${HOST}/atom-entry</id>
    <link rel="alternate" href="${HOST}/atom-entry"/>
    <published>${minutesAgo(1).toISOString()}</published>
    <author><name>Dan Moe</name></author>
    <category term="Finance"/>
    <summary>${DESC}</summary>
  </entry>
</feed>`,
    );
    const doc = docs.get('atom-entry');
    expect(doc?.creator).toBe('Dan Moe');
    expect(doc?.description).toBe(DESC);
    expect(doc?.topic_path).toBe('/Finance');
  });

  it('maps the first category that has a topic, in every RSS category shape', async () => {
    const docs = await load(
      'topics.xml',
      rss(
        rssItem(
          'plain',
          '<category>Featured</category><category>Sport</category>',
        ) +
          rssItem(
            'domain',
            '<category domain="https://meta.example.test/c">Politics</category>',
          ) +
          rssItem(
            'none',
            '<category>News</category><category>Crime</category>',
          ),
      ),
    );
    expect(docs.get('plain')?.topic_path).toBe('/Sports');
    expect(docs.get('domain')?.topic_path).toBe('/Law & Government');
    expect(docs.get('none')?.topic_path).toBeUndefined();
  });

  it('takes the credit of the image it chose, else the item credit', async () => {
    const docs = await load(
      'credit.xml',
      rss(
        rssItem(
          'chosen',
          `<media:content url="${HOST}/small.jpg" medium="image" width="300"><media:credit>Small Pix</media:credit></media:content>
           <media:content url="${HOST}/large.jpg" medium="image" width="1200"><media:credit>Foto: Eva Pix</media:credit></media:content>
           <media:credit>Item Credit</media:credit>`,
        ) +
          rssItem(
            'item-level',
            `<media:content url="${HOST}/only.jpg" medium="image"/>
             <media:credit>© Agency X</media:credit>`,
          ),
      ),
    );
    expect(docs.get('chosen')?.image_url).toBe(`${HOST}/large.jpg`);
    expect(docs.get('chosen')?.image_credit).toBe('© Eva Pix');
    expect(docs.get('item-level')?.image_credit).toBe('© Agency X');
  });

  it('marks the kind from the media type, the link path, the category and a live title', async () => {
    const docs = await load(
      'kinds.xml',
      rss(
        rssItem(
          'clip',
          `<enclosure url="${HOST}/clip.mp4" type="video/mp4" length="1"/>`,
        ) +
          rssItem('opinion/why-it-matters', '') +
          rssItem('episode-12', '<category>Podcast</category>') +
          rssItem(
            'radio-clip',
            `<enclosure url="${HOST}/clip.mp3" type="audio/mpeg" length="1"/>`,
          ) +
          rssItem('storm', '', 'LIVE: Storm reaches the coast') +
          rssItem('plain-story', '<category>Sport</category>'),
      ),
    );
    expect(docs.get('clip')?.content_kind).toBe('video');
    expect(docs.get('opinion/why-it-matters')?.content_kind).toBe('opinion');
    expect(docs.get('episode-12')?.content_kind).toBe('podcast');
    expect(docs.get('radio-clip')?.content_kind).toBe('audio');
    expect(docs.get('storm')?.content_kind).toBe('live');
    expect(docs.get('plain-story')?.content_kind).toBeUndefined();
  });

  it('turns audio into a podcast when the item carries iTunes episode tags', async () => {
    const docs = await load(
      'podcast.xml',
      rss(
        rssItem(
          'ep',
          `<enclosure url="${HOST}/ep.mp3" type="audio/mpeg" length="1"/><itunes:duration>12:00</itunes:duration>`,
        ),
        ' xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"',
      ),
    );
    expect(docs.get('ep')?.content_kind).toBe('podcast');
  });
});
