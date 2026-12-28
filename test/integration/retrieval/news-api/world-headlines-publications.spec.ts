import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Types } from 'mongoose';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedHeadlineEdition,
  seedSource,
  seedTopic,
  seedTopicLink,
} from '../support/fixtures';

type Page = {
  worldHeadlines: {
    headlines: {
      stableClusterId: string | null;
      clusterSize: number;
      publisherCount: number;
      cursor: string | null;
      article: { _id: string };
    }[];
    facets: { topicId: string; count: number }[];
    editionBuiltAt: string | null;
    unavailableReason: string | null;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
};

const READ = `query($first: Int, $after: String, $ids: [ID!], $l: String, $p: [String!], $s: [String!]) {
  worldHeadlines(countryCode: "GLOBAL", first: $first, after: $after, canonicalTopicIds: $ids, language: $l, preferredPublications: $p, subscribedPublications: $s) {
    headlines { stableClusterId clusterSize publisherCount cursor article { _id } }
    facets { topicId count } editionBuiltAt unavailableReason
    pageInfo { hasNextPage endCursor }
  }
}`;

describe('world headlines: the copy from the reader’s publications', () => {
  let api: NewsApi;
  let cache: Cache;

  beforeAll(async () => {
    api = await bootNewsApi();
    cache = api.app.get<Cache>(CACHE_MANAGER);
  });
  afterAll(() => api.close());
  beforeEach(async () => {
    await api.resetDb();
    await cache.clear();
  });
  afterEach(() => jest.restoreAllMocks());

  const read = (variables: Record<string, unknown> = {}) =>
    api.gql<Page>(READ, variables);

  const page = async (variables: Record<string, unknown> = {}) => {
    const res = await read(variables);
    expect(res.body.errors).toBeUndefined();
    return res.body.data!.worldHeadlines;
  };

  const shown = async (variables: Record<string, unknown> = {}) =>
    (await page(variables)).headlines.map((h) => h.article._id);

  /** One article from `publication`. */
  async function copy(
    publication: string,
    hours = 1,
    language = 'en',
    overrides: Record<string, unknown> = {},
  ) {
    return seedArticle(api.connection, {
      overrides,
      source: await seedSource(api.connection, {
        publication_name: publication,
        feed_language_code: language,
      }),
      createdAt: hoursAgo(hours),
    });
  }

  /** A clustered story; its first article is the edition's card. */
  async function story(stableClusterId: string, ids: Types.ObjectId[]) {
    await seedCluster(api.connection, ids, { stableClusterId });
    return { articleId: ids[0], stableClusterId };
  }

  const edition = (...entries: Parameters<typeof seedHeadlineEdition>[2]) =>
    seedHeadlineEdition(api.connection, 'GLOBAL', entries);

  async function hinduStory() {
    // The card is not the newest copy, so a pick that ignores the names shows.
    const hindu = await copy('The Hindu', 4);
    const nrc = await copy('NRC', 5, 'nl');
    const wire = await copy('Example Wire', 3);
    await edition(await story('stable-a', [hindu, nrc, wire]));
    return { hindu: String(hindu), nrc: String(nrc), wire: String(wire) };
  }

  it('shows the subscribed copy, else the preferred one, else the card', async () => {
    const { hindu, nrc, wire } = await hinduStory();

    expect(await shown()).toEqual([hindu]);
    expect(await shown({ p: [], s: [] })).toEqual([hindu]);
    expect(await shown({ p: ['nrc'] })).toEqual([nrc]);
    expect(await shown({ s: ['nrc'] })).toEqual([nrc]);
    expect(await shown({ p: ['example wire'], s: ['nrc'] })).toEqual([nrc]);
    expect(await shown({ p: ['nrc'], s: ['example wire'] })).toEqual([wire]);
    expect(await shown({ p: ['some other paper'] })).toEqual([hindu]);
    // Names are compared as related coverage compares them.
    expect(await shown({ p: ['  Example   WIRE '] })).toEqual([wire]);
  });

  it('picks what related coverage would put first in the reader’s language', async () => {
    const card = await copy('Card Paper', 1);
    const newestEn = await copy('Alpha', 2);
    const olderNl = await copy('Beta', 8, 'nl');
    const de = await copy('Gamma', 3, 'de');
    await edition(await story('stable-a', [card, newestEn, olderNl, de]));
    const names = ['alpha', 'beta', 'gamma'];

    for (const language of [null, 'nl', 'en', 'de', 'fr']) {
      const related = await api.gql<{
        relatedArticlesPage: { articles: { _id: string }[] };
      }>(
        `query($id: ID!, $c: RelatedArticlesContextInput) {
          relatedArticlesPage(articleId: $id, stableClusterId: "stable-a", context: $c) { articles { _id } } }`,
        {
          id: String(card),
          c: { preferredPublications: names, appLanguageBase: language },
        },
      );
      const first = related.body.data!.relatedArticlesPage.articles[0]._id;
      expect(await shown({ p: names, l: language })).toEqual([first]);
    }
    expect(await shown({ p: names, l: 'nl' })).toEqual([String(olderNl)]);
  });

  it('changes the article and nothing else', async () => {
    const stories = [];
    const copies: Types.ObjectId[] = [];
    for (let i = 0; i < 4; i++) {
      const card = await copy('Card Paper', 1 + i);
      const fav = await copy('NRC', 2 + i);
      copies.push(fav);
      stories.push(await story(`stable-${i}`, [card, fav]));
    }
    const lone = await copy('Lone Paper', 1);
    await edition(...stories, lone);
    const sports = await seedTopic(api.connection, 'cat:/Sports', {
      is_canonical: true,
      canonical_path: '/Sports',
      canonical_level: 1,
    });
    await seedTopicLink(api.connection, sports, stories[1].articleId, 0.9);
    await seedTopicLink(api.connection, sports, stories[3].articleId, 0.9);

    const strip = (p: Page['worldHeadlines']) => ({
      ...p,
      headlines: p.headlines.map(({ article: _article, ...rest }) => rest),
    });
    const after = (await page({ first: 2 })).pageInfo.endCursor;
    for (const variables of [
      { first: 2 },
      { first: 2, after },
      { first: 10 },
      { first: 10, ids: [String(sports)] },
      { first: 10, l: 'en' },
    ]) {
      const plain = await page(variables);
      const starred = await page({ ...variables, s: ['nrc'] });
      expect(strip(starred)).toEqual(strip(plain));
    }
    expect(await shown({ s: ['nrc'] })).toEqual([...copies, lone].map(String));
    // The topic filter stays on the stored card, the copy is shown.
    expect(await shown({ s: ['nrc'], ids: [String(sports)] })).toEqual(
      [copies[1], copies[3]].map(String),
    );
    expect((await page({ s: ['nrc'] })).headlines[0].clusterSize).toBe(2);
  });

  it('reads only the stories on the page, at most four at a time', async () => {
    const stories = [];
    for (let i = 0; i < 12; i++) {
      stories.push(await story(`stable-${i}`, [await copy('NRC')]));
    }
    await edition(...stories);
    let running = 0;
    let most = 0;
    const asked: string[] = [];
    jest.spyOn(cache, 'get').mockImplementation((async (key: string) => {
      asked.push(key);
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return [];
    }) as Cache['get']);

    await page({ first: 3, after: null });
    expect(asked).toEqual([]);
    await page({ first: 10, p: ['nrc'] });
    expect(asked.sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `relkeys:stable-${i}`).sort(),
    );
    expect(most).toBe(4);
  });

  it('keeps the slot when a copy is gone, and drops it only with its card', async () => {
    const { hindu, wire } = await hinduStory();
    expect(await shown({ p: ['example wire'] })).toEqual([wire]);

    // Still in the cached keys, gone from the database.
    const articles = api.connection.collection('news-article');
    await articles.deleteOne({ _id: new Types.ObjectId(wire) });
    expect(await shown({ p: ['example wire'] })).toEqual([hindu]);

    await articles.deleteOne({ _id: new Types.ObjectId(hindu) });
    expect(await shown()).toEqual([]);
    expect(await shown({ p: ['example wire'] })).toEqual([]);
  });

  it('passes over a copy the reader could not read', async () => {
    const card = await copy('Card Paper', 4);
    // No English title: nothing to show a reader who does not read Dutch.
    const dutch = await copy('NRC', 1, 'nl', { title_en_internal_only: null });
    const english = await copy('Beta', 2);
    await edition(await story('stable-a', [card, dutch, english]));
    const both = { s: ['nrc'], p: ['beta'] };

    for (const l of [null, 'en', 'de']) {
      expect(await shown({ ...both, l })).toEqual([String(english)]);
      expect(await shown({ s: ['nrc'], l })).toEqual([String(card)]);
    }
    expect(await shown({ ...both, l: 'nl' })).toEqual([String(dutch)]);
  });

  it('never shows one article in two places', async () => {
    const card = await copy('Card Paper');
    const fav = await copy('NRC');
    // The copy is also the card of a story of its own on the page.
    await edition(await story('stable-a', [card, fav]), fav);
    expect(await shown({ p: ['nrc'] })).toEqual([card, fav].map(String));
  });

  it('gives a copy that two stories share to the first one only', async () => {
    const first = await copy('Card Paper', 1);
    const second = await copy('Card Paper', 2);
    const fav = await copy('NRC', 3);
    await edition(
      await story('stable-a', [first, fav]),
      await story('stable-b', [second, fav]),
    );
    expect(await shown({ p: ['nrc'] })).toEqual([fav, second].map(String));
  });

  it('finds a copy past the two thousandth', async () => {
    const card = await copy('Bulk Wire', 5);
    const bulk = await seedSource(api.connection, {
      publication_name: 'Bulk Wire',
    });
    const docs = Array.from({ length: 2300 }, (_, i) => ({
      _id: new Types.ObjectId(),
      title: `Copy ${i}`,
      article_url: `https://example.test/copies/${i}`,
      publicationSourceId: bulk._id,
      createdAt: hoursAgo(5),
    }));
    await api.connection.collection('news-article').insertMany(docs);
    const last = await copy('Last Daily', 1);
    await edition(
      await story('stable-big', [card, ...docs.map((d) => d._id), last]),
    );

    expect(await shown({ p: ['last daily'] })).toEqual([String(last)]);
    expect(await cache.get('relkeys:stable-big')).toHaveLength(2302);
  });

  /** Holds one story's cache read, which stands in for a slow database. */
  function hold(stableClusterId: string) {
    let release!: () => void;
    let fail!: (error: Error) => void;
    const gate = new Promise<undefined>((resolve, reject) => {
      release = () => resolve(undefined);
      fail = reject;
    });
    const real = cache.get.bind(cache);
    const get = jest
      .spyOn(cache, 'get')
      .mockImplementation(((key: string) =>
        key === `relkeys:${stableClusterId}`
          ? gate
          : real(key)) as Cache['get']);
    const reads = () =>
      get.mock.calls.filter(([key]) => key === `relkeys:${stableClusterId}`)
        .length;
    return { release, fail, reads };
  }

  async function twoStories() {
    const [slowCard, slowFav, card, fav] = [
      await copy('Card Paper'),
      await copy('NRC'),
      await copy('Card Paper'),
      await copy('NRC'),
    ];
    await edition(
      await story('stable-slow', [slowCard, slowFav]),
      await story('stable-fast', [card, fav]),
    );
    return {
      original: [slowCard, fav].map(String),
      swapped: [slowFav, fav].map(String),
    };
  }

  it('keeps the card of a slow story, shares its one read, and caches it when done', async () => {
    const { original, swapped } = await twoStories();
    const held = hold('stable-slow');

    const started = Date.now();
    const [first, second] = await Promise.all([
      shown({ p: ['nrc'] }),
      shown({ p: ['nrc'] }),
    ]);
    const waited = Date.now() - started;

    expect(first).toEqual(original);
    expect(second).toEqual(original);
    expect(waited).toBeGreaterThanOrEqual(750);
    expect(waited).toBeLessThan(2500);
    expect(held.reads()).toBe(1);

    jest.restoreAllMocks();
    held.release();
    for (let i = 0; i < 100 && !(await cache.get('relkeys:stable-slow')); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await cache.get('relkeys:stable-slow')).toHaveLength(2);
    expect(await shown({ p: ['nrc'] })).toEqual(swapped);
  });

  it('keeps the card when a read fails, early or after the answer', async () => {
    const { original, swapped } = await twoStories();

    const early = hold('stable-slow');
    early.fail(new Error('database down'));
    expect(await shown({ p: ['nrc'] })).toEqual(original);
    jest.restoreAllMocks();

    const late = hold('stable-slow');
    expect(await shown({ p: ['nrc'] })).toEqual(original);
    late.fail(new Error('database down'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    jest.restoreAllMocks();

    expect(await shown({ p: ['nrc'] })).toEqual(swapped);
  });

  it('stores the names nowhere: no cache entry and no collection', async () => {
    const { hindu } = await hinduStory();
    const marker = 'zq7pub41';
    expect(
      await shown({ p: [marker], s: [`${marker} weekly`, 'nrc'] }),
    ).not.toEqual([hindu]);

    const held: string[] = [];
    for (const { name } of await api.connection
      .db!.listCollections()
      .toArray()) {
      for (const doc of await api.connection
        .collection(name)
        .find()
        .toArray()) {
        if (JSON.stringify(doc).includes(marker)) held.push(name);
      }
    }
    expect(held).toEqual([]);

    const stores = (cache as unknown as { stores?: { store?: unknown }[] })
      .stores!;
    const maps = stores
      .map((s) => s.store)
      .filter((s): s is Map<string, unknown> => s instanceof Map);
    const entries = JSON.stringify(maps.map((m) => [...m.entries()]));
    expect(entries).toContain('relkeys:stable-a');
    expect(entries).not.toContain(marker);
  });

  it('takes 200 names of up to 200 characters and names only the limit when it refuses', async () => {
    await hinduStory();
    const names = Array.from({ length: 200 }, (_, i) => `n${i}`);
    for (const key of ['p', 's']) {
      await page({ [key]: names });
      await page({ [key]: ['x'.repeat(200)] });

      const many = await read({ [key]: [...names, 'zq7over'] });
      expect(many.body.errors?.[0].extensions?.code).toBe('BAD_REQUEST');
      expect(many.body.errors?.[0].message).toMatch(/at most 200 names/);
      const long = await read({ [key]: ['zq7'.repeat(67)] });
      expect(long.body.errors?.[0].extensions?.code).toBe('BAD_REQUEST');
      expect(long.body.errors?.[0].message).toMatch(/200 characters/);
      expect(JSON.stringify([many.body, long.body])).not.toContain('zq7');
    }
  });
});
