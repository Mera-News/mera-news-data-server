import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigModule } from '@nestjs/config';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Logger, type INestApplicationContext } from '@nestjs/common';
import { Connection, Model } from 'mongoose';
import { LoadRssCommand } from '../../../../apps/mera-scripts/src/commands/load-rss/load-rss.command';
import { LoadRssModule } from '../../../../apps/mera-scripts/src/commands/load-rss/load-rss.module';
import { NewsPublisher } from '@mera/models/models/news-publisher.model';
import { PublicationSource } from '@mera/models/models/publication-source.model';

// Keyed alpha-3, as the real feed list is; the import stores the key verbatim.
const SEED = {
  GBR: [
    {
      publication_name: 'Harbour Gazette',
      publication_website_uri: 'https://harbour-gazette.example.test',
      publication_subscription_uri: null,
      publication_rss_feed_uris: [
        {
          uri: 'https://harbour-gazette.example.test/rss/front.xml',
          category: 'general_news',
        },
        {
          uri: 'https://harbour-gazette.example.test/rss/sport.xml',
          category: 'sports',
          gated: true,
        },
      ],
    },
  ],
  IND: [
    {
      publication_name: 'Lantern Daily',
      publication_website_uri: 'https://lantern-daily.example.test',
      publication_rss_feed_uris: [
        { uri: 'https://lantern-daily.example.test/feed.xml', is_valid: false },
      ],
    },
  ],
};

const feed = (host: string, name: string, language_code: string) => ({
  uri: `https://${host}.example.test/${name}.xml`,
  language_code,
});
const FILE_SEED = {
  GBR: [
    {
      publication_name: 'Tide Post',
      publication_website_uri: 'https://tide.example.test',
      publication_rss_feed_uris: [
        feed('tide', 'en', 'en'),
        feed('tide', 'en-gb', 'en-GB'),
        feed('tide', 'es', 'es'),
        feed('tide', 'fr', 'fr'),
      ],
    },
  ],
  USA: [
    {
      publication_name: 'Prairie Wire',
      publication_website_uri: 'https://prairie.example.test',
      publication_rss_feed_uris: [feed('prairie', 'fr', 'fr')],
    },
  ],
};
const tide = (...names: string[]) =>
  names.map((n) => `https://tide.example.test/${n}.xml`);
const PRAIRIE = 'https://prairie.example.test/fr.xml';

describe('load-rss command', () => {
  let app: INestApplicationContext;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'load-rss-'));
    mkdirSync(join(dir, 'apps/mera-scripts/seed-data'), { recursive: true });
    writeFileSync(
      join(dir, 'apps/mera-scripts/seed-data/active-feeds-auto-generated.json'),
      JSON.stringify(SEED),
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true, isGlobal: true }),
        MongooseModule.forRoot(process.env.MONGODB_URI!),
        LoadRssModule,
      ],
    }).compile();
    app = await moduleRef.init();
    // The worker database is shared with other test files: start empty.
    const db = app.get<Connection>(getConnectionToken()).db!;
    for (const c of await db.collections()) await c.deleteMany({});
  });

  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('imports publishers and their feeds from the seed', async () => {
    // The command reads <cwd>/apps/mera-scripts/seed-data/..., so it runs from
    // the temp root. The process cwd is shared by every test file in this
    // worker, so it is restored even when the run throws.
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await app.get(LoadRssCommand).run([], {});
    } finally {
      process.chdir(cwd);
    }

    const publishers = app.get<Model<NewsPublisher>>(
      getModelToken(NewsPublisher.name),
      { strict: false },
    );
    const sources = app.get<Model<PublicationSource>>(
      getModelToken(PublicationSource.name),
      { strict: false },
    );

    const harbour = await publishers
      .findOne({ name: 'Harbour Gazette' })
      .lean();
    expect(harbour).toMatchObject({
      country_code: 'GBR',
      website_url: 'https://harbour-gazette.example.test',
      subscription_uri: null,
      is_active: true,
    });
    expect(await publishers.countDocuments()).toBe(2);

    const feeds = await sources
      .find({ newsPublisherId: harbour!._id })
      .sort({ feed_url: 1 })
      .lean();
    expect(feeds.map((f) => [f.feed_url, f.category, f.gated])).toEqual([
      [
        'https://harbour-gazette.example.test/rss/front.xml',
        'general_news',
        false,
      ],
      ['https://harbour-gazette.example.test/rss/sport.xml', 'sports', true],
    ]);
    expect(feeds[0]).toMatchObject({
      type: 'rss-feed',
      country_code: 'GBR',
      is_active_user: true,
    });

    const lantern = await sources
      .findOne({ feed_url: 'https://lantern-daily.example.test/feed.xml' })
      .lean();
    expect(lantern).toMatchObject({
      is_active_codegen: false,
      codegen_status: 'invalid',
    });
  });
  describe('file and selectors', () => {
    let sources: Model<PublicationSource>;
    beforeAll(() => {
      writeFileSync(join(dir, 'custom-feeds.json'), JSON.stringify(FILE_SEED));
      sources = app.get<Model<PublicationSource>>(
        getModelToken(PublicationSource.name),
        { strict: false },
      );
    });
    beforeEach(async () => {
      const db = app.get<Connection>(getConnectionToken()).db!;
      for (const c of await db.collections()) await c.deleteMany({});
    });

    const run = async (options: Record<string, unknown>) => {
      const cwd = process.cwd();
      process.chdir(dir);
      try {
        await app.get(LoadRssCommand).run([], options);
      } finally {
        process.chdir(cwd);
      }
    };
    const loaded = async () =>
      (await sources.find().lean()).map((f) => f.feed_url).sort();

    it('reads the file given by --file and not the bundled seed', async () => {
      await run({ file: 'custom-feeds.json' });
      expect(await loaded()).toEqual(
        [...tide('en', 'en-gb', 'es', 'fr'), PRAIRIE].sort(),
      );
    });

    it('names the path when the file cannot be read', async () => {
      await expect(run({ file: 'missing.json' })).rejects.toThrow(
        'missing.json',
      );
    });

    it('country: loads every feed of that country only, in any case', async () => {
      await run({ file: 'custom-feeds.json', only: ['country:gbr'] });
      expect(await loaded()).toEqual(tide('en', 'en-gb', 'es', 'fr').sort());
    });

    it('language: matches the code and its regional variants, never another language', async () => {
      await run({ file: 'custom-feeds.json', only: ['language:en'] });
      expect(await loaded()).toEqual(tide('en', 'en-gb').sort());
    });

    it('a feed URL loads just that feed', async () => {
      await run({ file: 'custom-feeds.json', only: [tide('es')[0]] });
      expect(await loaded()).toEqual(tide('es'));
    });

    it('rejects a language prefix that is not a whole code', async () => {
      await expect(
        run({ file: 'custom-feeds.json', only: ['language:e'] }),
      ).rejects.toThrow('language:e');
    });

    it('rejects a country that matches nothing', async () => {
      await expect(
        run({ file: 'custom-feeds.json', only: ['country:XXX'] }),
      ).rejects.toThrow('country:XXX');
    });

    it('rejects an unknown selector form', async () => {
      await expect(
        run({ file: 'custom-feeds.json', only: ['gbr'] }),
      ).rejects.toThrow(
        'is not a feed URL, country:<ALPHA3>, language:<code> or all',
      );
    });

    it('all loads everything and deletes nothing', async () => {
      await sources.create({
        publication_name: 'Old',
        feed_url: 'https://old.example.test/x.xml',
        type: 'rss-feed',
        country_code: 'GBR',
        category: 'general',
      });
      await run({ file: 'custom-feeds.json', only: ['all'] });
      expect(await loaded()).toHaveLength(6);
      expect(await loaded()).toContain('https://old.example.test/x.xml');
    });

    describe('sync-delete and feeds added through the form', () => {
      const rows = (name: string, count: number, origin?: 'form') =>
        Array.from({ length: count }, (_, i) => ({
          publication_name: name,
          feed_url: `https://${name}.example.test/${i}.xml`,
          type: 'rss-feed' as const,
          country_code: 'GBR',
          category: 'general',
          origin,
        }));
      const sync = () => run({ file: 'custom-feeds.json', syncDelete: true });

      it('keeps them when the file does not list them', async () => {
        await sources.create([...rows('old', 1), ...rows('form', 1, 'form')]);
        await sync();
        expect(await loaded()).toContain('https://form.example.test/0.xml');
        expect(await loaded()).not.toContain('https://old.example.test/0.xml');
      });

      it('hands them to the file once it lists them', async () => {
        await run({ file: 'custom-feeds.json' });
        const [feed] = await loaded();
        await sources.updateOne({ feed_url: feed }, { origin: 'form' });
        await run({ file: 'custom-feeds.json' });
        const row = await sources.findOne({ feed_url: feed }).lean();
        expect(row).toBeTruthy();
        expect(row!.origin).toBeUndefined();
      });

      it('leaves them out of the more-than-half safety check', async () => {
        // 6 of 11 listed feeds would go: refused, however many form rows exist.
        await sources.create([...rows('old', 6), ...rows('form', 6, 'form')]);
        await sync();
        expect(await loaded()).toHaveLength(17);
      });
    });

    it('refuses --sync-delete together with a selector', async () => {
      await expect(
        run({ file: 'custom-feeds.json', only: ['all'], syncDelete: true }),
      ).rejects.toThrow('--sync-delete');
    });

    describe('publication language', () => {
      const uri = 'https://hill.example.test/feed.xml';
      // `undefined` leaves the key out of the file, as for most publications.
      const load = async (language?: string) => {
        writeFileSync(
          join(dir, 'language.json'),
          JSON.stringify({
            IND: [
              {
                publication_name: 'Hill Post',
                publication_website_uri: 'https://hill.example.test',
                language,
                publication_rss_feed_uris: [{ uri }],
              },
            ],
          }),
        );
        await run({ file: 'language.json' });
        return (await sources.findOne({ feed_url: uri }).lean())!;
      };

      it('stores it on a new feed', async () => {
        expect((await load('nag')).language_override).toBe('nag');
      });

      it('adds it to a stored feed, keeps it, and removes it with the list', async () => {
        expect(await load()).not.toHaveProperty('language_override');
        const added = await load('nag');
        expect(added.language_override).toBe('nag');
        // An unchanged row is not written again.
        expect((await load('nag')).updatedAt).toEqual(added.updatedAt);
        expect(await load()).not.toHaveProperty('language_override');
      });

      it('warns about a value that is not a language code and ignores it', async () => {
        const warnings = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation();
        expect(await load('Nagamese')).not.toHaveProperty('language_override');
        expect(warnings.mock.calls.map((c) => String(c[0]))).toContainEqual(
          expect.stringContaining('"Nagamese"'),
        );
        warnings.mockRestore();
      });
    });

    describe('private feed addresses', () => {
      const PRIVATE_SEED = {
        GBR: [
          {
            publication_name: 'Back Office',
            publication_website_uri: 'https://office.example.test',
            publication_rss_feed_uris: [
              { uri: 'http://169.254.169.254/latest/a.xml' },
              { uri: 'http://169.254.169.254/latest/b.xml' },
              { uri: 'http://10.0.0.5:8080/lan.xml' },
              { uri: 'https://office.example.test/public.xml' },
            ],
          },
        ],
      };
      let warnings: jest.SpyInstance;
      beforeAll(() => {
        writeFileSync(join(dir, 'private.json'), JSON.stringify(PRIVATE_SEED));
      });
      beforeEach(() => {
        warnings = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      });
      afterEach(() => {
        warnings.mockRestore();
        delete process.env.FEED_FETCH_ALLOW_HOSTS;
      });
      const refusalWarnings = () =>
        warnings.mock.calls
          .map((c) => String(c[0]))
          .filter((m) => m.includes('FEED_FETCH_ALLOW_HOSTS'));

      it('warns once per host, with the host only, and still loads every feed', async () => {
        await run({ file: 'private.json' });

        expect(refusalWarnings().sort()).toEqual([
          'refused: 10.0.0.5 is not a public address; add it to FEED_FETCH_ALLOW_HOSTS',
          'refused: 169.254.169.254 is not a public address; add it to FEED_FETCH_ALLOW_HOSTS',
        ]);
        expect(await loaded()).toHaveLength(4);
      });

      it('stays quiet about a listed host and port', async () => {
        process.env.FEED_FETCH_ALLOW_HOSTS = '10.0.0.5:8080,169.254.169.254:80';

        await run({ file: 'private.json' });

        expect(refusalWarnings()).toEqual([]);
      });
    });
  });
});
