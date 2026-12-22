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
import {
  bootAsyncApp,
  memoryRedisClient,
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
    await this.open;
    if (fail) throw new Error('provider down');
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
  let h: Harness;
  let lines: string[];

  beforeAll(async () => {
    const cache = new ArticleCacheService(
      { ttlMs: 60_000 },
      {
        ...redis,
        mGet: (keys) => {
          redisKeys.push(...keys);
          return redis.mGet(keys);
        },
        set: (key, value, options) => {
          redisKeys.push(key);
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
  });

  const articles = () =>
    h.app.get<Model<NewsArticle>>(getModelToken(NewsArticle.name), {
      strict: false,
    });

  async function seed(
    text: { title: string; description: string },
    language: string,
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await articles().collection.insertOne({
      _id,
      ...text,
      original_language_code: language,
      article_url: `https://reuse.example.test/${_id.toString()}`,
      publicationSourceId: new Types.ObjectId(),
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
});
