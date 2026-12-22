import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import {
  ArticleCacheService,
  QueueName,
  TRANSLATION_PROVIDER,
  type TranslateInput,
  type TranslateOutput,
  type TranslationProvider,
} from '@mera/shared';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { LanguageDetectionService } from '../../../../apps/mera-server-async/src/modules/shared-utilities/language-detection/language-detection.service';
import { TranslateArticleService } from '../../../../apps/mera-server-async/src/modules/sync-news/processor-translate-article/translate-article.service';
import {
  bootAsyncApp,
  memoryRedisClient,
  waitFor,
  type Harness,
} from '../../../harness/boot';

/** A translator that records its calls and can be held open or made to fail. */
class RecordingProvider implements TranslationProvider {
  readonly tuning = {
    concurrency: 8,
    chunkTimeoutMs: 20_000,
    policyRetries: 0,
  };
  readonly calls: TranslateInput[][] = [];
  failures = 0;
  /** Replaces the reply of the next call. */
  next?: (items: TranslateInput[]) => TranslateOutput[] | undefined;
  private open?: Promise<void>;
  release: () => void = () => undefined;

  hold() {
    this.open = new Promise((resolve) => (this.release = resolve));
  }

  get sent(): string[] {
    return this.calls.flat().map((i) => i.title);
  }

  async translateBatch(items: TranslateInput[]): Promise<TranslateOutput[]> {
    this.calls.push(items);
    const fail = this.failures > 0;
    if (fail) this.failures--;
    const next = this.next;
    this.next = undefined;
    await this.open;
    if (fail) throw new Error('provider down');
    // A broken provider may answer anything, undefined included.
    if (next) return next(items) as TranslateOutput[];
    return items.map((i) => ({
      title_en: `EN ${i.title}`,
      description_en: `EN ${i.description}`,
      skipped: false,
    }));
  }

  reset() {
    this.release();
    this.open = undefined;
    this.failures = 0;
    this.next = undefined;
    this.calls.length = 0;
  }
}

const GERMAN = {
  title: 'Stadtrat beschliesst neuen Fahrplan',
  description:
    'Der Stadtrat hat am Dienstag zwei zusaetzliche Abendfahrten zur Insel beschlossen und den neuen Fahrplan fuer die Faehre nach einer langen Debatte angenommen.',
};

describe('translate stage', () => {
  const provider = new RecordingProvider();
  const redis = memoryRedisClient();
  const redisKeys: string[] = [];
  const expiries: (number | undefined)[] = [];
  let broken: 'mGet' | 'set' | undefined;
  const breakIf = (command: 'mGet' | 'set', key: string) => {
    if (broken === command && key.includes('translation-text:')) {
      throw new Error('redis down');
    }
  };
  let h: Harness;
  let lines: string[];

  beforeAll(async () => {
    const cache = new ArticleCacheService(
      { ttlMs: 60_000 },
      {
        ...redis,
        mGet: async (keys) => {
          redisKeys.push(...keys);
          breakIf('mGet', keys[0]);
          return redis.mGet(keys);
        },
        set: async (key, value, options) => {
          redisKeys.push(key);
          breakIf('set', key);
          if (key.includes('translation-text:')) expiries.push(options?.PX);
          return redis.set(key, value, options);
        },
      },
    );
    h = await bootAsyncApp({
      overrides: (builder) =>
        builder
          .overrideProvider(TRANSLATION_PROVIDER)
          .useValue(provider)
          .overrideProvider(ArticleCacheService)
          .useValue(cache),
    });
  });
  afterAll(() => h?.close());
  beforeEach(async () => {
    await h.resetDb();
    lines = [];
    redisKeys.length = 0;
    expiries.length = 0;
    for (const queue of Object.values(h.queues)) queue.take();
    const push = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    Logger.overrideLogger({
      log: push,
      error: push,
      warn: push,
      debug: push,
      verbose: push,
      fatal: push,
    });
  });
  afterEach(() => {
    Logger.overrideLogger(false);
    jest.restoreAllMocks();
    provider.reset();
    broken = undefined;
  });

  const articles = () =>
    h.app.get<Model<NewsArticle>>(getModelToken(NewsArticle.name), {
      strict: false,
    });

  async function seed(
    text: { title: string; description: string },
    language: string,
    publicationSourceId = new Types.ObjectId(),
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await articles().collection.insertOne({
      _id,
      ...text,
      original_language_code: language,
      article_url: `https://reuse.example.test/${_id.toString()}`,
      publicationSourceId,
    });
    return _id.toString();
  }

  const translate = (...articleIds: string[]) =>
    h.runJob(QueueName.TRANSLATE_ARTICLE, { articleIds });
  const entry = (id: string) =>
    h.app.get(ArticleCacheService, { strict: false }).get(id);

  describe('English feeds', () => {
    it('passes a short Latin item through unsent, its text and language unchanged', async () => {
      const text = {
        title: 'Harbour council approves a new ferry timetable for the island',
        description: 'Two evening crossings.',
      };
      const id = await seed(text, 'en-GB');
      await translate(id);

      expect(provider.calls).toHaveLength(0);
      const stored = await entry(id);
      expect(stored).toMatchObject({
        title_en_internal_only: text.title,
        description_en_internal_only: text.description,
        embedding_text_source: 'english_original',
      });
      expect(stored?.original_language_code).toBeUndefined();
      expect(lines.join('\n')).toContain('passthrough=1');
    });

    it('sends a short item the detector leans to another language on', async () => {
      const id = await seed(
        {
          title:
            'Prep\u00e1rese para el Evento \u201cWild West Days\u201d el S\u00e1bado',
          description: '',
        },
        'en',
      );
      await translate(id);

      expect(provider.sent).toHaveLength(1);
      expect((await entry(id))?.embedding_text_source).toBe(
        'english_translation',
      );
    });

    it('sends an item on when the best guess throws, with the rest of its batch', async () => {
      const service = h.app.get(LanguageDetectionService, { strict: false });
      const { anyLengthIdentifier } = service as unknown as {
        anyLengthIdentifier: { findLanguage: (text: string) => unknown };
      };
      jest
        .spyOn(anyLengthIdentifier, 'findLanguage')
        .mockImplementationOnce(() => {
          throw new Error('detector fault');
        });
      const short = await seed(
        { title: 'Ferry timetable approved', description: '' },
        'en',
      );
      // Its own text: a translation stored here would be reused by later tests.
      const german = await seed(
        { ...GERMAN, title: `Q ${GERMAN.title}` },
        'de',
      );
      await translate(short, german);

      expect(provider.sent).toHaveLength(2);
      for (const id of [short, german]) {
        expect((await entry(id))?.embedding_text_source).toBe(
          'english_translation',
        );
      }
      const logged = lines.filter((l) => l.includes('detector fault'));
      expect(logged).toHaveLength(1);
      expect(logged[0]).not.toContain('Ferry');
    });

    it('still sends a short Hindi title and a long German text', async () => {
      const hindi = await seed(
        { title: 'नगर परिषद ने समय सारणी मंज़ूर की', description: '' },
        'en',
      );
      const german = await seed(GERMAN, 'en');
      await translate(hindi, german);

      expect(provider.sent).toHaveLength(2);
      expect((await entry(german))?.original_language_code).toBe('de');
    });
  });

  describe('identical text', () => {
    const text = (name: string) => ({
      title: `${name} ${GERMAN.title}`,
      description: GERMAN.description,
    });
    const embedded = () =>
      h.queues[QueueName.GENERATE_EMBEDDING_ARTICLE].jobs.flatMap(
        (j) => (j.data as { articleIds: string[] }).articleIds,
      );
    const errorOf = async (id: string) =>
      (await articles().findById(id).select('+translationError').lean())
        ?.translationError;
    /** Waits until the held provider has `count` calls and the other jobs are waiting. */
    const settle = async (count: number) => {
      await waitFor(() => Promise.resolve(provider.calls.length >= count));
      await new Promise((r) => setTimeout(r, 200));
    };

    afterEach(() => {
      const service = h.app.get(TranslateArticleService, { strict: false });
      expect(
        (service as unknown as { inFlight: Map<string, unknown> }).inFlight
          .size,
      ).toBe(0);
    });

    it('asks once for copies that arrive together, and both get the answer', async () => {
      const a = await seed(text('A'), 'de');
      const b = await seed(text('A'), 'de');
      provider.hold();
      const jobs = Promise.all([translate(a), translate(b)]);
      await settle(1);
      provider.release();
      await jobs;

      expect(provider.sent).toHaveLength(1);
      expect((await entry(a))?.title_en_internal_only).toBe(
        `EN ${text('A').title}`,
      );
      expect((await entry(b))?.title_en_internal_only).toBe(
        `EN ${text('A').title}`,
      );
      expect(embedded().sort()).toEqual([a, b].sort());
    });

    it('reuses a stored translation for a later job, under its own article id', async () => {
      const a = await seed(text('B'), 'de');
      const b = await seed(text('B'), 'de');
      await translate(a);
      await translate(b);

      expect(provider.sent).toHaveLength(1);
      expect(await entry(b)).toMatchObject({
        articleId: b,
        title_en_internal_only: `EN ${text('B').title}`,
        embedding_text_source: 'english_translation',
      });
      expect(lines.join('\n')).toMatch(
        /translated=0 .*embed=1 reused=1 TranslateArticleService/,
      );
    });

    it('sends two copies in one job as one item', async () => {
      const a = await seed(text('C'), 'de');
      const b = await seed(text('C'), 'de');
      await translate(a, b);

      expect(provider.sent).toHaveLength(1);
      expect(embedded().sort()).toEqual([a, b].sort());
    });

    it('sends texts that differ in description or source language', async () => {
      const a = await seed(text('D'), 'de');
      const b = await seed(
        { ...text('D'), description: `${GERMAN.description} Neu.` },
        'de',
      );
      await translate(a, b);
      expect(provider.sent).toHaveLength(2);

      // The language set on a feed stands in for detection.
      for (const language of ['de', 'nl']) {
        const source = new Types.ObjectId();
        await h.connection.collection('publication-source').insertOne({
          _id: source,
          language_override: language,
          feed_url: `https://${language}.example.test/rss.xml`,
        });
        await translate(await seed(text('D2'), language, source));
      }
      expect(
        provider.calls
          .flat()
          .slice(2)
          .map((i) => i.sourceLang),
      ).toEqual(['de', 'nl']);
    });

    it('fails the waiting copy with the owner, and asks again later', async () => {
      const a = await seed(text('E'), 'de');
      const b = await seed(text('E'), 'de');
      provider.failures = 1;
      provider.hold();
      const jobs = Promise.all([translate(a), translate(b)]);
      await settle(1);
      provider.release();
      await jobs;

      const errors = [await errorOf(a), await errorOf(b)].sort();
      expect(errors).toEqual([
        'Translation error: provider down',
        'Translation error: the same text failed in another job',
      ]);
      await translate(await seed(text('E'), 'de'));
      expect(provider.sent).toHaveLength(2);
    });

    it('finishes jobs that wait on several others', async () => {
      const x = text('X');
      const y = text('Y');
      const ids = await Promise.all([x, y, x, x, y].map((t) => seed(t, 'de')));
      provider.hold();
      const first = translate(ids[0]);
      await settle(1);
      const second = translate(ids[1], ids[2]);
      await settle(2);
      const third = translate(ids[3], ids[4]);
      await new Promise((r) => setTimeout(r, 200));
      provider.release();
      await Promise.all([first, second, third]);

      expect(provider.sent).toHaveLength(2);
      expect(embedded().sort()).toEqual([...ids].sort());
    });

    it.each(['mGet', 'set'] as const)(
      'still translates when Redis %s fails for stored translations',
      async (command) => {
        broken = command;
        const id = await seed(text(`F-${command}`), 'de');
        await translate(id);

        expect((await entry(id))?.title_en_internal_only).toBeTruthy();
        const warned = lines.filter((l) => l.includes('redis down'));
        expect(warned).toHaveLength(1);
        expect(warned[0]).not.toContain(GERMAN.title);
      },
    );

    it('leaves nothing waiting when the provider or the article write throws', async () => {
      jest.spyOn(provider, 'translateBatch').mockImplementationOnce(() => {
        throw new Error('thrown at once');
      });
      const a = await seed(text('H'), 'de');
      await translate(a);
      expect(await errorOf(a)).toBe('Translation error: thrown at once');

      jest
        .spyOn(h.app.get(ArticleCacheService, { strict: false }), 'setMany')
        .mockRejectedValueOnce(new Error('cache write failed'));
      await expect(translate(await seed(text('I'), 'de'))).rejects.toThrow(
        'cache write failed',
      );
    });

    it('does not store a reply that left the text unchanged', async () => {
      const unchanged = (items: TranslateInput[]) =>
        items.map((i) => ({
          title_en: i.title,
          description_en: i.description,
          skipped: false,
        }));
      provider.next = unchanged;
      await translate(await seed(text('J'), 'de'));
      await translate(await seed(text('J'), 'de'));

      expect(provider.sent).toHaveLength(2);
    });

    it.each([
      ['skipped', { title_en: 'x', description_en: '', skipped: true }],
      ['empty', { title_en: ' ', description_en: '', skipped: false }],
    ])('neither stores nor shares a %s reply', async (name, reply) => {
      const a = await seed(text(`K-${name}`), 'de');
      const b = await seed(text(`K-${name}`), 'de');
      provider.next = () => [reply];
      provider.hold();
      const jobs = Promise.all([translate(a), translate(b)]);
      await settle(1);
      provider.release();
      await jobs;

      expect((await entry(a))?.title_en_internal_only).toBeUndefined();
      expect((await entry(b))?.title_en_internal_only).toBeUndefined();
      expect(await errorOf(a)).toBeTruthy();
      expect(await errorOf(b)).toBeTruthy();
      await translate(await seed(text(`K-${name}`), 'de'));
      expect(provider.sent).toHaveLength(2);
    });

    it('settles the waiting job when the reply is undefined', async () => {
      const a = await seed(text('L'), 'de');
      const b = await seed(text('L'), 'de');
      provider.next = () => undefined;
      provider.hold();
      const jobs = Promise.allSettled([translate(a), translate(b)]);
      await settle(1);
      provider.release();
      const outcomes = await jobs;

      expect(outcomes.map((o) => o.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
    });

    it('stores a translation for six hours', async () => {
      await translate(await seed(text('M'), 'de'));
      expect(expiries).toEqual([6 * 60 * 60 * 1000]);
    });

    it.each(['{"t":1,"d":"x"}', '{"t":"x"}', 'null', 'not json'])(
      'translates again over a stored value of %s',
      async (value) => {
        const name = `N-${value}`;
        await translate(await seed(text(name), 'de'));
        const key = redisKeys.find((k) => k.includes('translation-text:'))!;
        await redis.set(key, value);
        const id = await seed(text(name), 'de');
        await translate(id);

        expect(provider.sent).toHaveLength(2);
        expect((await entry(id))?.title_en_internal_only).toBe(
          `EN ${text(name).title}`,
        );
      },
    );

    it('keeps titles and article ids out of the Redis keys and values', async () => {
      const id = await seed(text('G'), 'de');
      await translate(id);

      const keys = redisKeys.filter((k) => k.includes('translation-text:'));
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(key).toMatch(/translation-text:[0-9a-f]{64}$/);
      }
      expect(redisKeys.join()).not.toContain('Stadtrat');
      const [value] = await redis.mGet([keys[0]]);
      expect(Object.keys(JSON.parse(value!) as object)).toEqual(['t', 'd']);
    });
  });
});
