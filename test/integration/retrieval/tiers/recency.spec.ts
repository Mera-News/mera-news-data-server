import { Types } from 'mongoose';
import {
  PLACE_TERMS_PROMPT_VERSION,
  STORY_NAMES_GENERATOR,
  STORY_NAMES_PROMPT_VERSION,
} from '@mera/shared/story-names/story-names.port';
import type {
  StoryCheckItem,
  StoryCheckOutcome,
  StoryNamesGenerator,
  StoryNamesOutcome,
  StoryPlace,
} from '@mera/shared/story-names/story-names.port';
import { STORY_GATES_VERSION } from '../../../../libs/mera-news-core/src/articles-for-topics/story-gates';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedSource,
  seedTopic,
  seedTopicLink,
  vectorWithScore,
  type SeededSource,
} from '../support/fixtures';

const QUERY = `
query MeraResolveTopics($query: PersonaQueryInput!) {
  articleIdsForPersona(query: $query) {
    topicResults { topicText articleIds }
  }
}`;

interface Result {
  articleIdsForPersona: {
    topicResults: { topicText: string; articleIds: string[] }[];
  };
}

/** The followed place as the live row for "Niew west Amsterdam" stores it. */
const NIEUW_WEST: StoryPlace = {
  level: 'city',
  name: 'Amsterdam',
  code: 'NL',
  names: ['Nieuw-West', 'Amsterdam Nieuw-West'],
};

const RADION =
  'Man dies after falling ill at a party at Radion in Amsterdam Nieuw-West';
const ARREST =
  'Amsterdam resident arrested after discovery of firearms and 1.5 kilos of cocaine in a home in Nieuw-West';

/** Answers the article check from `verdicts` by title; nothing else. */
class FakeGenerator implements StoryNamesGenerator {
  verdicts: Record<string, [boolean, boolean]> = {};
  checked: string[] = [];
  generate() {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generatePlaceTerms(
    _text: string,
    _signal: AbortSignal,
  ): Promise<StoryNamesOutcome> {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generateStoryPlace() {
    return Promise.resolve({ status: 'ok' as const, place: NIEUW_WEST });
  }
  checkStoryArticles(
    _text: string,
    _place: StoryPlace | null,
    items: StoryCheckItem[],
  ): Promise<StoryCheckOutcome> {
    this.checked.push(...items.map((i) => i.title));
    return Promise.resolve({
      status: 'ok',
      verdicts: items
        .filter((i) => this.verdicts[i.title])
        .map((i) => ({
          id: i.id,
          about: this.verdicts[i.title][0],
          inPlace: this.verdicts[i.title][1],
        })),
    });
  }
}

describe('topic matches, newest first, with place-name matches', () => {
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  let source: SeededSource;
  const gen = new FakeGenerator();

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    api = await bootNewsApi({
      override: (b) => b.overrideProvider(STORY_NAMES_GENERATOR).useValue(gen),
    });
  });
  afterAll(async () => {
    await api.close();
    fake.uninstall();
  });
  // The classify cache outlives resetDb, so each test uses its own topic text.
  beforeEach(async () => {
    await api.resetDb();
    fake.calls.length = 0;
    gen.verdicts = {};
    gen.checked = [];
    source = await seedSource(api.connection);
  });

  const resolve = async (text: string, strictMatch = false, limit = 40) => {
    const res = await api.gql<Result>(QUERY, {
      query: { topics: [{ text, strictMatch }], limitPerTopic: limit },
    });
    expect(res.body.errors).toBeUndefined();
    return res.body.data!.articleIdsForPersona.topicResults[0].articleIds;
  };

  const article = async (
    title: string,
    createdAt: Date,
    vector?: number[],
    overrides: Record<string, unknown> = {},
  ) =>
    (
      await seedArticle(api.connection, {
        source,
        createdAt,
        vector,
        overrides: {
          title,
          title_en_internal_only: title,
          description_en_internal_only: title,
          geo_tags: [],
          ...overrides,
        },
      })
    ).toString();

  /**
   * 60 articles above the floor, best score oldest. The newest of them ranks
   * 45th by score, which a top-40-by-score answer never reaches. Returns ids
   * newest first, and the newest one's id.
   */
  async function busyTopic(text: string, title: (i: number) => string) {
    const byAge: { id: string; at: Date }[] = [];
    let newest = '';
    for (let rank = 1; rank <= 60; rank++) {
      const score = 0.99 - rank * 0.003;
      const at = rank === 45 ? hoursAgo(0.5) : hoursAgo(1 + rank * 0.3);
      const vector = vectorWithScore(text, score);
      const id = await article(rank === 45 ? RADION : title(rank), at, vector);
      if (rank === 45) newest = id;
      byAge.push({ id, at });
    }
    byAge.sort((a, b) => b.at.getTime() - a.at.getTime());
    return { newestFirst: byAge.map((a) => a.id), newest };
  }

  it('a busy topic answers its newest matches first, the 45th by score included', async () => {
    const text = 'Amsterdam news';
    const { newestFirst, newest } = await busyTopic(
      text,
      (i) => `Amsterdam council story ${i}`,
    );
    // Below the floor and naming no place: never a match.
    await article(
      'Weather around Europe',
      hoursAgo(0.1),
      vectorWithScore(text, 0.7),
    );

    const ids = await resolve(text);

    expect(ids).toHaveLength(40);
    expect(ids[0]).toBe(newest);
    expect(ids).toEqual(newestFirst.slice(0, 40));
  });

  it('a warm topic serves its links newest first, not by confidence', async () => {
    const text = 'Amsterdam city hall';
    const topicId = await seedTopic(api.connection, text, {
      place_terms: [],
      place_regions: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const { newestFirst, newest } = await busyTopic(
      text,
      (i) => `City hall item ${i}`,
    );
    // Link confidence follows the score: the newest article sits 45th.
    for (const [i, id] of [...newestFirst].reverse().entries()) {
      await seedTopicLink(
        api.connection,
        topicId,
        new Types.ObjectId(id),
        id === newest ? 0.8 : 0.85 + i * 0.001,
      );
    }

    const ids = await resolve(text);

    expect(ids[0]).toBe(newest);
    expect(ids).toEqual(newestFirst.slice(0, 40));
  });

  it('a fact topic with a place term takes every article naming it, whatever its score', async () => {
    const text = 'Amsterdam local news';
    await seedTopic(api.connection, text, {
      place_terms: ['Amsterdam'],
      place_regions: ['North Holland'],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const scored = await article(
      'Amsterdam canal ring cleanup',
      hoursAgo(5),
      vectorWithScore(text, 0.9),
    );
    const named = await article(
      RADION,
      hoursAgo(1),
      vectorWithScore(text, 0.7),
    );
    const unembedded = await article(
      'Amsterdam tram line 26 delayed',
      hoursAgo(2),
    );
    await article(
      'Rotterdam port strike',
      hoursAgo(1),
      vectorWithScore(text, 0.75),
    );
    await article('Amsterdam marathon results', hoursAgo(30));

    expect(await resolve(text)).toEqual([named, unembedded, scored]);
    // Read through the text index, not a pattern over the window.
    expect(fake.searches).toEqual([['Amsterdam']]);
  });

  it('a place-only follow keeps every article naming the place, even under the floor and judged off subject', async () => {
    const text = 'Niew west Amsterdam';
    await seedTopic(api.connection, text, {
      must_match: [],
      must_match_version: STORY_NAMES_PROMPT_VERSION,
      story_place: NIEUW_WEST,
      story_gates_version: STORY_GATES_VERSION,
    });
    const arrest = await article(
      ARREST,
      hoursAgo(6),
      vectorWithScore(text, 0.81),
    );
    const radion = await article(
      RADION,
      hoursAgo(1),
      vectorWithScore(text, 0.7493),
    );
    const spaced = await article('Market in Nieuw West reopens', hoursAgo(2));
    const tagged = await article(
      'Nieuw-West man held in Rotterdam',
      hoursAgo(3),
      undefined,
      { geo_tags: [{ city: 'Rotterdam', countryCode: 'NL' }] },
    );
    await article(
      'Rotterdam port strike',
      hoursAgo(1),
      vectorWithScore(text, 0.75),
    );
    // Past the followed-story window (the keep age, a week by default).
    await article('Nieuw-West street party', hoursAgo(7 * 24 + 2));
    // The article check calls the party death off subject for a place follow.
    gen.verdicts = { [RADION]: [false, true], [ARREST]: [true, true] };

    expect(await resolve(text, true)).toEqual([radion, spaced, tagged, arrest]);
  });

  it('a subject follow still asks the check about an article that only names its place', async () => {
    const text = 'Nieuw-West shooting trial';
    await seedTopic(api.connection, text, {
      must_match: [],
      must_match_version: STORY_NAMES_PROMPT_VERSION,
      story_place: NIEUW_WEST,
      story_gates_version: STORY_GATES_VERSION,
    });
    const trial = await article(
      'Trial opens over Nieuw-West shooting',
      hoursAgo(2),
    );
    await article(RADION, hoursAgo(1));
    await article('Nieuw-West market reopens', hoursAgo(3));
    gen.verdicts = {
      'Trial opens over Nieuw-West shooting': [true, true],
      [RADION]: [false, true],
    };

    // The market article got no verdict: a place-name match needs a yes.
    expect(await resolve(text, true)).toEqual([trial]);
  });

  it('a failed place-name read still serves the topic from its vector matches', async () => {
    const text = 'Amsterdam housing news';
    await seedTopic(api.connection, text, {
      place_terms: ['Amsterdam'],
      place_regions: ['North Holland'],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const scored = await article(
      'Amsterdam rent cap extended',
      hoursAgo(5),
      vectorWithScore(text, 0.9),
    );
    await article('Amsterdam tram line 26 delayed', hoursAgo(2));
    fake.searchError = new Error('operation exceeded time limit');

    try {
      expect(await resolve(text)).toEqual([scored]);
    } finally {
      fake.searchError = undefined;
    }
  });

  it('finds a short all-capitals place term behind many newer lowercase words', async () => {
    const text = 'US trade tariffs';
    await seedTopic(api.connection, text, {
      place_terms: ['US'],
      place_regions: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const named = await article('US tariffs rise on steel', hoursAgo(20));
    await api.connection.collection('news-article').insertMany(
      Array.from({ length: 250 }, (_, i) => {
        const at = hoursAgo(1 + i * 0.05);
        const title = `Join us for the weekend market ${i}`;
        return {
          title,
          title_en_internal_only: title,
          description_en_internal_only: title,
          article_url: `https://example.test/us-pronoun/${i}`,
          publicationSourceId: source._id,
          type: 'rss-feed',
          language_code: 'en',
          geo_tags: [],
          pubDate: at,
          createdAt: at,
          updatedAt: at,
        };
      }),
    );

    fake.searches.length = 0;
    expect(await resolve(text)).toEqual([named]);
    // Read through the text index, never a pattern over the whole window.
    expect(fake.searches).toEqual([['US']]);
  });

  it('generates the place of every new topic in one request, each once', async () => {
    const texts = Array.from({ length: 12 }, (_, i) => `Ghent theme ${i}`);
    for (const t of texts) await seedTopic(api.connection, t);
    const asked: string[] = [];
    const aborted: boolean[] = [];
    let running = 0;
    let most = 0;
    const generate = jest
      .spyOn(gen, 'generatePlaceTerms')
      .mockImplementation(async (text: string, signal: AbortSignal) => {
        asked.push(text);
        most = Math.max(most, ++running);
        await new Promise((done) => setTimeout(done, 20));
        aborted.push(signal.aborted);
        running--;
        return { status: 'ok' as const, names: [] };
      });

    try {
      const ask = () =>
        api.gql<Result>(QUERY, {
          query: { topics: texts.map((text) => ({ text })) },
        });
      // Two requests at once ask for each topic a single time.
      await Promise.all([ask(), ask()]);
      const stored = () =>
        api.connection.collection('user-topic').countDocuments({
          place_terms_version: PLACE_TERMS_PROMPT_VERSION,
        });
      for (let i = 0; i < 100 && (await stored()) < 12; i++)
        await new Promise((done) => setTimeout(done, 20));

      expect(await stored()).toBe(12);
      expect([...asked].sort()).toEqual([...texts].sort());
      expect(most).toBeLessThanOrEqual(4);
      expect(aborted).not.toContain(true);
    } finally {
      generate.mockRestore();
    }
  });

  // With no place both articles can only come from the first search's matches.
  it.each([
    ['its place', 'Lyon street art', ['Lyon'], 1],
    ['no place', 'Lyon street art murals', [], 2],
  ])('answers a new topic with %s without searching again', async (...args) => {
    const [, text, names, left] = args;
    const inLyon = await article(
      'Lyon street art festival opens',
      hoursAgo(1),
      vectorWithScore(text, 0.9),
    );
    const elsewhere = await article(
      'Street art festival opens in Porto',
      hoursAgo(2),
      vectorWithScore(text, 0.85),
    );
    let release!: () => void;
    const generated = new Promise<void>((done) => (release = done));
    const generate = jest
      .spyOn(gen, 'generatePlaceTerms')
      .mockImplementation(async () => {
        await generated;
        return { status: 'ok' as const, names };
      });
    const now = jest.spyOn(Date, 'now');
    try {
      // No stored place yet: both, at once.
      expect(await resolve(text)).toEqual([inLyon, elsewhere]);
      expect(fake.calls).toHaveLength(1);

      release();
      const stored = () =>
        api.connection.collection('user-topic').countDocuments({
          news_topic_text: text,
          place_terms_version: PLACE_TERMS_PROMPT_VERSION,
        });
      for (let i = 0; i < 100 && !(await stored()); i++)
        await new Promise((done) => setTimeout(done, 20));
      const later = Date.now() + 61_000;
      now.mockImplementation(() => later);

      expect(await resolve(text)).toEqual([inLyon, elsewhere].slice(0, left));
      expect(fake.calls).toHaveLength(1);
    } finally {
      now.mockRestore();
      generate.mockRestore();
    }
  });

  // A client that asks every 60 minutes must not get the answer it got last time.
  it('caches a followed story for 55 minutes and any other topic for 60', async () => {
    const searched = 'Delft canal cleanup';
    const linked = 'Gouda market reform';
    const loose = 'Leiden museum opening';
    await seedStory(searched);
    const linkedId = await seedStory(linked);
    // A place still pending would keep the ordinary topic only a minute.
    await seedTopic(api.connection, loose, {
      place_terms: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const publish = async (text: string, createdAt: Date) =>
      article(`${text} news`, createdAt, vectorWithScore(text, 0.9));
    const link = (id: string) =>
      seedTopicLink(api.connection, linkedId, new Types.ObjectId(id), 0.9);
    const first: string[] = [];
    for (const text of [searched, linked, loose])
      first.push(await publish(text, hoursAgo(2)));
    await link(first[1]);
    const ask = async () => [
      await resolve(searched, true),
      await resolve(linked, true),
      await resolve(loose),
    ];
    const old = first.map((id) => [id]);
    expect(await ask()).toEqual(old);

    const second: string[] = [];
    for (const text of [searched, linked, loose])
      second.push(await publish(text, hoursAgo(1)));
    await link(second[1]);
    const fresh = first.map((id, i) => [second[i], id]);

    const start = Date.now();
    const now = jest.spyOn(Date, 'now');
    const askAt = (minutes: number) => {
      now.mockImplementation(() => start + minutes * 60_000);
      return ask();
    };
    try {
      expect(await askAt(54)).toEqual(old);
      expect(await askAt(56)).toEqual([fresh[0], fresh[1], old[2]]);
      expect((await askAt(61))[2]).toEqual(fresh[2]);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps the window inside the vector search by default', async () => {
    const text = 'Utrecht cycling lanes';
    await article(
      'Utrecht cycling lanes widen',
      hoursAgo(1),
      vectorWithScore(text, 0.9),
    );

    await resolve(text);

    const call = fake.calls.at(-1)!;
    expect(call.filter).toEqual({ createdAt: { $gte: expect.any(Date) } });
    expect(call.limit).toBe(200);
    expect(call.numCandidates).toBe(2000);

    // A followed story asks for its whole budget in one search.
    const story = 'Utrecht cycling lanes dispute';
    await seedStory(story);
    fake.calls.length = 0;
    await resolve(story, true);
    expect(fake.calls.map((c) => c.limit)).toEqual([1000]);
  });

  /** A followed-story row whose names, place and gates are already resolved. */
  const seedStory = (text: string, overrides: Record<string, unknown> = {}) =>
    seedTopic(api.connection, text, {
      must_match: [],
      must_match_version: STORY_NAMES_PROMPT_VERSION,
      story_place: null,
      story_gates_version: STORY_GATES_VERSION,
      ...overrides,
    });

  it('a followed story reaches back over the keep age, a loose topic does not', async () => {
    const story = 'Lisbon metro strike';
    const loose = 'Lisbon metro fares';
    await seedStory(story);
    await seedTopic(api.connection, loose, {
      place_terms: [],
      place_regions: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const kept = await article(
      'Lisbon metro strike enters its fourth day',
      hoursAgo(4 * 24),
      vectorWithScore(story, 0.9),
      { story_kept: true },
    );
    await article(
      'Lisbon metro fares rise',
      hoursAgo(4 * 24),
      vectorWithScore(loose, 0.9),
    );
    gen.verdicts = {
      'Lisbon metro strike enters its fourth day': [true, true],
    };

    expect(await resolve(story, true)).toEqual([kept]);
    expect(await resolve(loose)).toEqual([]);
  });

  it('a followed-story request stamps the row as requested by a story, a loose one does not', async () => {
    const story = 'Porto bridge closure';
    const loose = 'Porto bridge tolls';
    const long = { lastRequestedAt: hoursAgo(10) };
    await seedStory(story, long);
    await seedTopic(api.connection, loose, long);
    const row = (text: string) =>
      api.connection
        .collection('user-topic')
        .findOne({ news_topic_text: text });
    // Both writes are fire and forget: poll the row until one lands.
    const until = async (text: string, field: string) => {
      for (let i = 0; i < 50; i++) {
        const r = await row(text);
        if (r?.[field] instanceof Date && r[field] > hoursAgo(1)) return r;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error(`${field} never written`);
    };

    await resolve(story, true);
    await resolve(loose);

    await until(story, 'story_requested_at');
    expect(
      (await until(loose, 'lastRequestedAt')).story_requested_at,
    ).toBeUndefined();
  });
});
