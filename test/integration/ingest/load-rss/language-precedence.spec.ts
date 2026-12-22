import { getModelToken } from '@nestjs/mongoose';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import { QueueName } from '@mera/shared';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, type Harness } from '../../../harness/boot';
import { server } from '../../../harness/msw';

// CLD3 reads this Serbian text as Croatian with a probability near 0.5.
const SERBIAN = {
  title:
    'Novi Sad: Policija uhapsila dvojicu osumnjičenih za krađu automobila.',
  description:
    'Muškarci su privedeni u centru grada i biće saslušani u tužilaštvu.',
};

// CLD3 reads this Nagamese text as Albanian.
const NAGAMESE = {
  title: 'Assam Rifles Para Free Medical Camp Organize Kurishey',
  description:
    'Dui din te shikha program hobo. Taikhan pora koise je eneka kaam kori thakibo. Skul te porhibole kitab pen dise. Tini din pora khan gaon te ahise.',
};

describe('feed load: the declared language against an unsure detector', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h?.close());
  beforeEach(() => h.resetDb());

  it('keeps a declared non-English language on the source and the article', async () => {
    const url = 'https://serbian.example.test/rss.xml';
    server.use(
      http.get(url, () =>
        HttpResponse.text(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Fixture</title><link>https://serbian.example.test/</link><description>Fixture</description><language>sr</language>
<item>
  <title>${SERBIAN.title}</title>
  <link>https://serbian.example.test/a</link>
  <description>${SERBIAN.description}</description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item></channel></rss>`,
          { headers: { 'content-type': 'application/rss+xml' } },
        ),
      ),
    );
    const sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
    const source = await sources.create({
      publication_name: 'Serbian Feed',
      feed_url: url,
      type: 'rss-feed',
      country_code: 'SRB',
      category: 'general',
    });

    await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    });

    expect((await sources.findById(source._id))?.detected_language_code).toBe(
      'sr',
    );
    expect(
      await h.connection
        .collection('news-article')
        .distinct('original_language_code'),
    ).toEqual(['sr']);
  });

  it('takes the language set in the feed list instead of detecting one', async () => {
    const url = 'https://nagamese.example.test/rss.xml';
    server.use(
      http.get(url, () =>
        HttpResponse.text(
          `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
<title>Fixture</title><link>https://nagamese.example.test/</link><description>Fixture</description><language>en-US</language>
<item>
  <title>${NAGAMESE.title}</title>
  <link>https://nagamese.example.test/a</link>
  <description>${NAGAMESE.description}</description>
  <pubDate>${new Date(Date.now() - 60_000).toUTCString()}</pubDate>
</item></channel></rss>`,
          { headers: { 'content-type': 'application/rss+xml' } },
        ),
      ),
    );
    const sources = h.app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );
    const source = await sources.create({
      publication_name: 'Nagamese Feed',
      feed_url: url,
      type: 'rss-feed',
      country_code: 'IND',
      category: 'general',
      language_override: 'nag',
    });

    await h.runJob(QueueName.LOAD_RSS_FEED, {
      rssFeedId: String(source._id),
    });

    const stored = await sources.findById(source._id);
    expect(stored?.detected_language_code).toBe('nag');
    expect(stored?.feed_language_code).toBe('en-US');
    expect(
      await h.connection
        .collection('news-article')
        .distinct('original_language_code'),
    ).toEqual(['nag']);
  });
});
