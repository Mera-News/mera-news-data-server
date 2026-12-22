import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { buildArticleEnrichmentProvider } from '@mera/shared/enrichment/build-enrichment-provider';
import { buildTranslationProvider } from '../../../../apps/mera-server-async/src/modules/sync-news/pipeline-providers/translation-provider.module';
import { http, HttpResponse } from 'msw';
import type { Model } from 'mongoose';
import {
  QueueName,
  TRANSLATION_PROVIDER,
  type TranslationProvider,
} from '@mera/shared';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { NewsPublisher } from '@mera/models/models/news-publisher.model';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { bootAsyncApp, waitFor, type Harness } from '../../../harness/boot';
import { server, takeUnhandled } from '../../../harness/msw';

interface Item {
  title: string;
  description: string;
}

/** An RSS document whose items were published minutes ago, so no date is hardcoded. */
function feedXml(host: string, language: string, items: Item[]): string {
  const entries = items
    .map(
      (item, i) => `<item>
  <title>${item.title}</title>
  <link>https://${host}/story-${i}</link>
  <description>${item.description}</description>
  <pubDate>${new Date(Date.now() - (i + 1) * 60_000).toUTCString()}</pubDate>
</item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>${host}</title><link>https://${host}/</link><description>Fixture feed</description>
<language>${language}</language>
${entries}
</channel></rss>`;
}

// English descriptions are longer than CLD3's 140-byte minimum, so the
// translate stage detects English and passes them through untranslated.
const ENGLISH: Item[] = [
  {
    title: 'Harbour council approves new ferry timetable',
    description:
      'The council voted on Tuesday to add two evening crossings to the island ferry, after a year of complaints from commuters who work late shifts on the mainland.',
  },
  {
    title: 'Library opens a seed exchange for gardeners',
    description:
      'Residents can borrow vegetable seeds from the central library and return a share of the seeds they harvest each autumn, so the collection grows every year.',
  },
];
const GERMAN: Item[] = [
  {
    title: 'Stadtrat beschliesst neuen Fahrplan fuer die Faehre',
    description:
      'Der Stadtrat hat am Dienstag zwei zusaetzliche Abendfahrten zur Insel beschlossen.',
  },
  {
    title: 'Bibliothek eroeffnet eine Saatgutboerse fuer Gaertner',
    description:
      'Anwohner koennen Gemuesesamen ausleihen und im Herbst geerntete Samen zurueckgeben.',
  },
];

// Each field is under CLD3's 140-byte minimum; the two joined are over it.
const SHORT_ENGLISH: Item = {
  title:
    'Harbour council approves a new ferry timetable for the island after a long debate',
  description:
    'The council voted on Tuesday to add two evening crossings to the island ferry service.',
};
const SHORT_FRENCH: Item = {
  title:
    'Le conseil municipal approuve un nouvel horaire pour le ferry de l\u2019\u00eele apr\u00e8s un long d\u00e9bat',
  description:
    'Le conseil a vot\u00e9 mardi pour ajouter deux travers\u00e9es en soir\u00e9e au service de ferry de l\u2019\u00eele.',
};

// CLD3 reads this English cricket report as Shona (about 0.85).
const MISREAD_ENGLISH: Item = {
  title:
    'Tinashe Kamunhukamwe and Takudzwa Chirimuuta star as Mashonaland thump Matabeleland by 48 runs',
  description: 'Rahmanullah Gurbaz takes four wickets for the winners',
};
const SPANISH: Item = {
  title:
    'El ayuntamiento aprob\u00f3 ayer la compra de cuarenta autobuses el\u00e9ctricos',
  description:
    'Los autobuses cubrir\u00e1n las l\u00edneas urbanas de la ciudad tras un largo debate entre los grupos.',
};
const ITALIAN: Item = {
  title:
    'Il consiglio comunale ha approvato ieri l\u2019acquisto di quaranta autobus elettrici',
  description:
    'I mezzi serviranno le linee urbane della citt\u00e0 dopo un lungo dibattito tra i gruppi politici.',
};
// Serbian that CLD3 reads as Croatian (about 0.5).
const SERBIAN: Item = {
  title:
    'Novi Sad: Policija uhapsila dvojicu osumnji\u010denih za kra\u0111u automobila.',
  description:
    'Mu\u0161karci su privedeni u centru grada i bi\u0107e saslu\u0161ani u tu\u017eila\u0161tvu.',
};

// CLD3 reads this Nagamese text as Albanian.
const NAGAMESE: Item = {
  title: 'Assam Rifles Para Free Medical Camp Organize Kurishey',
  description:
    'Dui din te shikha program hobo. Taikhan pora koise je eneka kaam kori thakibo. Skul te porhibole kitab pen dise. Tini din pora khan gaon te ahise.',
};

describe('ingest pipeline', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await bootAsyncApp();
  });
  afterAll(() => h.close());
  beforeEach(() => h.resetDb());

  it('carries every feed item from the fanout to a projected, embedded article', async () => {
    const model = <T>(name: string) =>
      h.app.get<Model<T>>(getModelToken(name), { strict: false });
    const publisher = await model<NewsPublisher>(NewsPublisher.name).create({
      name: 'Example Press',
      country_code: 'GBR',
      is_active: true,
    });
    const feeds = [
      { host: 'english.example.test', language: 'en', items: ENGLISH },
      { host: 'deutsch.example.test', language: 'de', items: GERMAN },
    ];
    for (const feed of feeds) {
      await model<PublicationSource>(PublicationSource.name).create({
        publication_name: feed.host,
        feed_url: `https://${feed.host}/rss.xml`,
        type: 'rss-feed',
        country_code: 'GBR',
        category: 'general',
        newsPublisherId: publisher._id,
      });
      server.use(
        http.get(`https://${feed.host}/rss.xml`, () =>
          HttpResponse.text(feedXml(feed.host, feed.language, feed.items), {
            headers: { 'content-type': 'application/rss+xml' },
          }),
        ),
      );
    }

    await h.runJob(QueueName.NEWS_SYNC_FANOUT, {});
    expect(h.queues[QueueName.LOAD_RSS_FEED].jobs).toHaveLength(feeds.length);
    for (const stage of [
      QueueName.LOAD_RSS_FEED,
      QueueName.TRANSLATE_ARTICLE,
      QueueName.GENERATE_EMBEDDING_ARTICLE,
      QueueName.DATABASE_PROJECTOR,
    ]) {
      expect(await h.drain(stage)).toBeGreaterThan(0);
    }

    const articles = model<NewsArticle>(NewsArticle.name);
    const expected = feeds.flatMap((f) =>
      f.items.map((_, i) => `https://${f.host}/story-${i}`),
    );
    const stored = await articles
      .find()
      .select('+embedding_article_data_retrieval')
      .lean();
    expect(stored.map((a) => a.article_url).sort()).toEqual(expected.sort());
    for (const article of stored) {
      expect(article.title_en_internal_only).toBeTruthy();
      expect(article.description_en_internal_only).toBeTruthy();
      expect(article.embedding_article_data_retrieval).toHaveLength(768);
      expect(article.copy_keys?.length).toBeGreaterThan(0);
      // The fake translator copies text, so the source field is what shows which
      // path an article took: German was translated, English passed through.
      const german = article.article_url.includes('deutsch.example.test');
      expect(article.embedding_text_source).toBe(
        german ? 'english_translation' : 'english_original',
      );
      // The story key is written after the projector returns, so wait for it.
      await waitFor(() =>
        articles.exists({
          _id: article._id,
          story_key: { $exists: true, $ne: '' },
        }),
      );
    }
  });

  /** Ingests a fresh feed and returns its last item's stored article. */
  async function ingest(
    host: string,
    language: string,
    items: Item[],
    beforeTranslate?: () => Promise<unknown>,
  ) {
    const model = <T>(name: string) =>
      h.app.get<Model<T>>(getModelToken(name), { strict: false });
    const publisher = await model<NewsPublisher>(NewsPublisher.name).create({
      name: 'Example Press',
      country_code: 'GBR',
      is_active: true,
    });
    await model<PublicationSource>(PublicationSource.name).create({
      publication_name: host,
      feed_url: `https://${host}/rss.xml`,
      type: 'rss-feed',
      country_code: 'GBR',
      category: 'general',
      newsPublisherId: publisher._id,
    });
    server.use(
      http.get(`https://${host}/rss.xml`, () =>
        HttpResponse.text(feedXml(host, language, items), {
          headers: { 'content-type': 'application/rss+xml' },
        }),
      ),
    );
    await h.runJob(QueueName.NEWS_SYNC_FANOUT, {});
    await h.drain(QueueName.LOAD_RSS_FEED);
    await beforeTranslate?.();
    for (const stage of [
      QueueName.TRANSLATE_ARTICLE,
      QueueName.GENERATE_EMBEDDING_ARTICLE,
      QueueName.DATABASE_PROJECTOR,
    ]) {
      await h.drain(stage);
    }
    return model<NewsArticle>(NewsArticle.name)
      .findOne({ article_url: `https://${host}/story-${items.length - 1}` })
      .lean();
  }

  const ingestOne = (host: string, language: string, item: Item) =>
    ingest(host, language, [item]);

  it('passes a short English item through untranslated when title and description together are long enough to detect', async () => {
    const article = await ingestOne(
      'short-en.example.test',
      'en',
      SHORT_ENGLISH,
    );
    expect(article?.embedding_text_source).toBe('english_original');
    expect(article?.translationSkipReason).toBe('Article is in English');
  });

  it('still translates a short French item of the same shape', async () => {
    const article = await ingestOne(
      'short-fr.example.test',
      'fr',
      SHORT_FRENCH,
    );
    expect(article?.embedding_text_source).toBe('english_translation');
    expect(article?.original_language_code).toBe('fr');
  });

  it('keeps a declared Serbian label when the detector leans to Croatian', async () => {
    const article = await ingestOne('sr.example.test', 'sr', SERBIAN);
    expect(article?.original_language_code).toBe('sr');
    expect(article?.embedding_text_source).toBe('english_translation');
  });

  it('keeps an English label when the detector is unsure of another language', async () => {
    const article = await ingest('misread.example.test', 'en', [
      ENGLISH[0],
      MISREAD_ENGLISH,
    ]);
    expect(article?.original_language_code).toBe('en');
  });

  it('relabels a clearly Spanish item on an English feed', async () => {
    const article = await ingest('es-on-en.example.test', 'en', [
      ENGLISH[0],
      SPANISH,
    ]);
    expect(article?.original_language_code).toBe('es');
  });

  it('passes a clearly English item on an Italian feed through', async () => {
    const article = await ingest('en-on-it.example.test', 'it', [
      ITALIAN,
      ENGLISH[0],
    ]);
    expect(article?.original_language_code).toBe('en');
    expect(article?.embedding_text_source).toBe('english_original');
  });

  // Set after the feed load, so only the translate stage can apply it.
  it('translates from the language set in the feed list, not the detected one', async () => {
    const translate = jest.spyOn(
      h.app.get<TranslationProvider>(TRANSLATION_PROVIDER, { strict: false }),
      'translateBatch',
    );
    const article = await ingest('nag.example.test', 'en', [NAGAMESE], () =>
      h.app
        .get<
          Model<PublicationSource>
        >(getModelToken(PublicationSource.name), { strict: false })
        .updateMany({}, { language_override: 'nag' }),
    );
    expect(translate.mock.calls[0][0].map((i) => i.sourceLang)).toEqual([
      'nag',
    ]);
    expect(article?.original_language_code).toBe('nag');
    translate.mockRestore();
  });

  it('keeps the detected language without one in the feed list', async () => {
    const article = await ingestOne('no-override.example.test', 'en', NAGAMESE);
    expect(article?.original_language_code).toBe('sq');
  });

  it('still translates an English item too short to detect even when joined', async () => {
    const article = await ingestOne('tiny-en.example.test', 'en', {
      title: 'Council approves ferry timetable',
      description: 'Two evening crossings added.',
    });
    expect(article?.embedding_text_source).toBe('english_translation');
  });
});

describe('translation provider choice', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const key of ['TRANSLATION_PROVIDER', 'ARTICLE_ENRICHMENT_PROVIDER']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('TRANSLATION_PROVIDER=none keeps the article in its own language and calls no service', async () => {
    process.env.TRANSLATION_PROVIDER = 'none';
    const h = await bootAsyncApp();
    try {
      await h.resetDb();
      const model = <T>(name: string) =>
        h.app.get<Model<T>>(getModelToken(name), { strict: false });
      const publisher = await model<NewsPublisher>(NewsPublisher.name).create({
        name: 'Example Press',
        country_code: 'FRA',
        is_active: true,
      });
      await model<PublicationSource>(PublicationSource.name).create({
        publication_name: 'none.example.test',
        feed_url: 'https://none.example.test/rss.xml',
        type: 'rss-feed',
        country_code: 'FRA',
        category: 'general',
        newsPublisherId: publisher._id,
      });
      server.use(
        http.get('https://none.example.test/rss.xml', () =>
          HttpResponse.text(
            feedXml('none.example.test', 'fr', [SHORT_FRENCH]),
            {
              headers: { 'content-type': 'application/rss+xml' },
            },
          ),
        ),
      );
      await h.runJob(QueueName.NEWS_SYNC_FANOUT, {});
      for (const stage of [
        QueueName.LOAD_RSS_FEED,
        QueueName.TRANSLATE_ARTICLE,
        QueueName.GENERATE_EMBEDDING_ARTICLE,
        QueueName.DATABASE_PROJECTOR,
      ]) {
        await h.drain(stage);
      }
      const article = await model<NewsArticle>(NewsArticle.name)
        .findOne({ article_url: 'https://none.example.test/story-0' })
        .lean();
      expect(article?.title_en_internal_only).toBe(SHORT_FRENCH.title);
      expect(takeUnhandled()).toEqual([]);
    } finally {
      await h.close();
    }
  });

  // The two refusals call the factories the provider modules run at boot. A
  // whole-app boot that fails half way leaves its Mongo connection building
  // indexes after the suite ends, which breaks later suites on the worker.
  const config = (values: Record<string, string>) => new ConfigService(values);

  it('refuses an unknown TRANSLATION_PROVIDER, naming the allowed values', () => {
    expect(() =>
      buildTranslationProvider(config({ TRANSLATION_PROVIDER: 'gemni' })),
    ).toThrow('gemini, routed, none, fake');
  });

  it('refuses an unknown ARTICLE_ENRICHMENT_PROVIDER', () => {
    expect(() =>
      buildArticleEnrichmentProvider({
        config: config({ ARTICLE_ENRICHMENT_PROVIDER: 'gpt' }),
        job: 'pre-process-articles',
        loadPlaces: () => Promise.resolve([]),
      }),
    ).toThrow('gemini, openrouter, fake');
  });
});
