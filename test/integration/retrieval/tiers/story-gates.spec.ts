import { Types } from 'mongoose';
import {
  PLACE_TERMS_PROMPT_VERSION,
  STORY_NAMES_GENERATOR,
} from '@mera/shared/story-names/story-names.port';
import type {
  StoryCheckItem,
  StoryCheckOutcome,
  StoryNamesGenerator,
  StoryPlace,
  StoryPlaceOutcome,
} from '@mera/shared/story-names/story-names.port';
import { FakeEmbeddingProvider } from '../../../../libs/mera-news-core/src/embedding-provider/fake-embedding.provider';
import { topicEmbedText } from '../../../../libs/mera-news-core/src/embedding-provider/topic-embed-text';
import { STORY_GATES_VERSION } from '../../../../libs/mera-news-core/src/articles-for-topics/story-gates';
import { installAtlasSearchFake } from '../../../harness/atlas-search-fake';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  seedArticle,
  seedSource,
  seedTopic,
  seedTopicLink,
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

const AMSTERDAM: StoryPlace = {
  level: 'city',
  name: 'Amsterdam',
  code: 'NL',
  names: ['Mokum'],
};
const NETHERLANDS: StoryPlace = {
  level: 'country',
  name: 'Netherlands',
  code: 'NL',
  names: ['Dutch'],
};

/**
 * The generator at the port. The check answers from `verdicts` by article
 * title (`about`, `inPlace`), and leaves out any title it does not list.
 */
class FakeGenerator implements StoryNamesGenerator {
  placeCalls: string[] = [];
  checked: string[] = [];
  place: StoryPlaceOutcome = { status: 'ok', place: AMSTERDAM };
  verdicts: Record<string, [boolean, boolean]> = {};
  check: 'answer' | 'fail' | 'hang' = 'answer';
  generate() {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generatePlaceTerms() {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generateStoryPlace(topicText: string) {
    this.placeCalls.push(topicText);
    return Promise.resolve(this.place);
  }
  checkStoryArticles(
    _text: string,
    _place: StoryPlace | null,
    items: StoryCheckItem[],
  ): Promise<StoryCheckOutcome> {
    this.checked.push(...items.map((i) => i.title));
    if (this.check === 'hang') return new Promise(() => undefined);
    if (this.check === 'fail') {
      return Promise.resolve({ status: 'failed', reason: 'status-500' });
    }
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

interface Art {
  title: string;
  country?: string;
  geo?: { city?: string; countryCode: string; source?: 'url' }[];
}

describe('followed-story place and subject gates', () => {
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  const gen = new FakeGenerator();
  const sources = new Map<string, SeededSource>();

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
    sources.clear();
    gen.placeCalls = [];
    gen.checked = [];
    gen.place = { status: 'ok', place: AMSTERDAM };
    gen.verdicts = {};
    gen.check = 'answer';
  });

  const resolve = async (text: string, strictMatch = true) => {
    const res = await api.gql<Result>(QUERY, {
      query: { topics: [{ text, strictMatch }], limitPerTopic: 20 },
    });
    expect(res.body.errors).toBeUndefined();
    return res.body.data!.articleIdsForPersona.topicResults[0].articleIds;
  };

  const source = async (country = 'NLD') => {
    if (!sources.has(country)) {
      sources.set(
        country,
        await seedSource(api.connection, { country_code: country }),
      );
    }
    return sources.get(country)!;
  };

  const article = async (a: Art, vector?: number[]) =>
    (
      await seedArticle(api.connection, {
        source: await source(a.country),
        vector,
        overrides: {
          title: a.title,
          title_en_internal_only: a.title,
          description_en_internal_only: '',
          ...(a.geo ? { geo_tags: a.geo } : {}),
        },
      })
    ).toString();

  /** A warm topic linked to one article each; returns ids by title. */
  async function warmTopic(text: string, arts: Art[]) {
    const topicId = await seedTopic(api.connection, text);
    const ids: Record<string, string> = {};
    for (const a of arts) {
      ids[a.title] = await article(a);
      await seedTopicLink(
        api.connection,
        topicId,
        new Types.ObjectId(ids[a.title]),
        0.9,
      );
    }
    return ids;
  }

  it('a city story keeps the city: tagged there, named, or placed there by the check', async () => {
    const text = 'Amsterdam art exhibitions';
    gen.verdicts = {
      'Rijksmuseum shows new drawings': [true, true],
      'Arnhem museum opens a show': [true, false],
      'Amsterdam gallery opens': [true, true],
      'Mokum street art tour': [true, true],
      'Amsterdam fair, tagged elsewhere': [true, true],
      'Tagged in Amsterdam': [true, true],
    };
    const ids = await warmTopic(text, [
      { title: 'Rijksmuseum shows new drawings' },
      { title: 'Arnhem museum opens a show' },
      { title: 'Amsterdam gallery opens' },
      { title: 'Mokum street art tour' },
      {
        title: 'Amsterdam fair, tagged elsewhere',
        geo: [{ city: 'Rotterdam', countryCode: 'NL' }],
      },
      {
        title: 'Tagged in Amsterdam',
        geo: [{ city: 'amsterdam', countryCode: 'NL' }],
      },
    ]);

    expect((await resolve(text)).sort()).toEqual(
      [
        ids['Rijksmuseum shows new drawings'],
        ids['Amsterdam gallery opens'],
        ids['Mokum street art tour'],
        ids['Tagged in Amsterdam'],
      ].sort(),
    );
    // A tagged-elsewhere article is out before any check is spent on it.
    expect(gen.checked).not.toContain('Amsterdam fair, tagged elsewhere');

    const row = await api.connection
      .collection('user-topic')
      .findOne({ news_topic_text: text });
    expect(row?.story_gates_version).toBe(STORY_GATES_VERSION);
    expect(row?.story_place).toEqual(AMSTERDAM);
  });

  it('a country story keeps its tags, its name, or an untagged home publisher', async () => {
    const text = 'Netherlands sexual violence crisis';
    gen.place = { status: 'ok', place: NETHERLANDS };
    gen.verdicts = {
      'Data breaches rise': [false, true],
    };
    const ids = await warmTopic(text, [
      { title: 'Rape case in Venlo', country: 'NLD' },
      { title: 'Brussels assault figures', country: 'BEL' },
      { title: 'Dutch parliament acts on abuse', country: 'BEL' },
      {
        title: 'Shelter shortage in Antwerp',
        country: 'NLD',
        geo: [{ countryCode: 'BE' }],
      },
      { title: 'Data breaches rise', country: 'NLD' },
    ]);

    expect((await resolve(text)).sort()).toEqual(
      [ids['Rape case in Venlo'], ids['Dutch parliament acts on abuse']].sort(),
    );
  });

  it('a tag from the address never vetoes a strict story; it only admits', async () => {
    const text = 'Mumbai monsoon';
    gen.place = {
      status: 'ok',
      place: { level: 'city', name: 'Mumbai', code: 'IN', names: [] },
    };
    gen.verdicts = {
      'Mumbai local trains halted as rains lash city': [true, true],
      'Waterlogging on the highway': [true, true],
      'Ferry service suspended': [true, false],
    };
    const desk = [{ city: 'thane', countryCode: 'IN', source: 'url' as const }];
    const ids = await warmTopic(text, [
      {
        title: 'Mumbai local trains halted as rains lash city',
        country: 'IND',
        geo: desk,
      },
      { title: 'Waterlogging on the highway', country: 'IND', geo: desk },
      { title: 'Ferry service suspended', country: 'IND', geo: desk },
      {
        title: 'Rain alert for the weekend',
        country: 'IND',
        geo: [{ city: 'mumbai', countryCode: 'IN', source: 'url' }],
      },
    ]);

    expect((await resolve(text)).sort()).toEqual(
      [
        ids['Mumbai local trains halted as rains lash city'],
        ids['Waterlogging on the highway'],
        ids['Rain alert for the weekend'],
      ].sort(),
    );
  });

  it('a country story reads an address tag as untagged', async () => {
    const text = 'Pakistan floods relief';
    gen.place = {
      status: 'ok',
      place: { level: 'country', name: 'Pakistan', code: 'PK', names: [] },
    };
    const ids = await warmTopic(text, [
      {
        title: 'Pakistan floods displace thousands',
        country: 'IND',
        geo: [{ city: 'delhi', countryCode: 'IN', source: 'url' }],
      },
      {
        title: 'Relief convoys reach the south',
        country: 'PAK',
        geo: [{ city: 'delhi', countryCode: 'IN', source: 'url' }],
      },
      {
        title: 'Relief camps fill up',
        country: 'IND',
        geo: [{ city: 'delhi', countryCode: 'IN', source: 'url' }],
      },
    ]);

    expect((await resolve(text)).sort()).toEqual(
      [
        ids['Pakistan floods displace thousands'],
        ids['Relief convoys reach the south'],
      ].sort(),
    );
  });

  it('a short capital spelling matches only in capitals', async () => {
    const text = 'EU AI Act';
    gen.place = {
      status: 'ok',
      place: {
        level: 'bloc',
        name: 'European Union',
        code: 'EU',
        names: ['EU'],
      },
    };
    const ids = await warmTopic(text, [
      { title: 'EU agrees AI Act fines' },
      { title: 'Rust eu dag over AI' },
      { title: 'Tagged in the bloc', geo: [{ countryCode: 'EU' }] },
    ]);

    expect((await resolve(text)).sort()).toEqual(
      [ids['EU agrees AI Act fines'], ids['Tagged in the bloc']].sort(),
    );
  });

  it('anywhere filters nothing by place; the subject check still applies', async () => {
    const text = 'Tesla layoffs';
    gen.place = {
      status: 'ok',
      place: { level: 'anywhere', name: '', code: '', names: [] },
    };
    gen.verdicts = {
      'Tesla cuts jobs': [true, true],
      'Cyber truck review': [false, true],
    };
    const ids = await warmTopic(text, [
      { title: 'Tesla cuts jobs', country: 'USA' },
      { title: 'Cyber truck review', country: 'USA' },
    ]);

    expect(await resolve(text)).toEqual([ids['Tesla cuts jobs']]);
  });

  it.each([
    ['warm', 'Amsterdam Zuid'],
    ['cold', 'Amsterdam Zuid news'],
  ])(
    'a district follow never matches on a part of its own name (%s)',
    async (path, text) => {
      gen.place = {
        status: 'ok',
        place: {
          ...AMSTERDAM,
          names: ['Amsterdam-Zuid', 'Zuid', 'South Amsterdam'],
        },
      };
      gen.verdicts = {
        'Roads closed in Hengelo-Zuid': [true, false],
        'Carnival duo on Afslag Zuid': [false, false],
        'Vechtstraat shops reopen': [true, true],
        'Oud-Zuid residents protest': [true, true],
      };
      const linked = [
        'Roads closed in Hengelo-Zuid',
        'Vechtstraat shops reopen',
        'Oud-Zuid residents protest',
      ];
      // Found, if at all, by a spelling alone: no vector match, no link.
      const named = [
        'Carnival duo on Afslag Zuid',
        'South Amsterdam tram line opens',
      ];
      const ids: Record<string, string> = {};
      if (path === 'warm') {
        Object.assign(
          ids,
          await warmTopic(
            text,
            linked.map((title) => ({ title })),
          ),
        );
      } else {
        const match = FakeEmbeddingProvider.vectorFor(topicEmbedText(text));
        for (const title of linked)
          ids[title] = await article({ title }, match);
      }
      for (const title of named) ids[title] = await article({ title });

      expect((await resolve(text)).sort()).toEqual(
        [
          ids['Vechtstraat shops reopen'],
          ids['Oud-Zuid residents protest'],
          ids['South Amsterdam tram line opens'],
        ].sort(),
      );
      // The stored place keeps every spelling: only matching leaves some out.
      const row = await api.connection
        .collection('user-topic')
        .findOne({ news_topic_text: text });
      expect(row?.story_place?.names).toContain('Zuid');
    },
  );

  it('a failed check admits on subject, never into a place the article does not name', async () => {
    const text = 'Amsterdam housing protest';
    gen.check = 'fail';
    const ids = await warmTopic(text, [
      { title: 'Amsterdam tenants march' },
      { title: 'Tenants march at city hall' },
    ]);

    expect(await resolve(text)).toEqual([ids['Amsterdam tenants march']]);
  });

  it('a slow check admits on subject', async () => {
    const text = 'Amsterdam canal festival';
    gen.check = 'hang';
    const ids = await warmTopic(text, [{ title: 'Amsterdam canal concert' }]);

    expect(await resolve(text)).toEqual([ids['Amsterdam canal concert']]);
  }, 20_000);

  it('verdicts are cached per normalized text and article', async () => {
    const text = 'Amsterdam jazz week';
    gen.verdicts = { 'Amsterdam jazz club opens': [true, true] };
    const ids = await warmTopic(text, [{ title: 'Amsterdam jazz club opens' }]);
    expect(await resolve(text)).toEqual([ids['Amsterdam jazz club opens']]);

    // Another spelling of the same text: a new classify-cache key and topic
    // row, but the same check key.
    const other = '  amsterdam  JAZZ week ';
    const otherTopic = await seedTopic(api.connection, other);
    await seedTopicLink(
      api.connection,
      otherTopic,
      new Types.ObjectId(ids['Amsterdam jazz club opens']),
      0.9,
    );
    gen.checked = [];
    expect(await resolve(other)).toEqual([ids['Amsterdam jazz club opens']]);
    expect(gen.checked).toEqual([]);
  });

  it('a stored place is used without generating', async () => {
    const text = 'Utrecht tram strike';
    const topicId = await seedTopic(api.connection, text, {
      story_place: { level: 'city', name: 'Utrecht', code: 'NL', names: [] },
      story_gates_version: STORY_GATES_VERSION,
    });
    gen.verdicts = { 'Utrecht trams stop': [true, true] };
    const id = await article({ title: 'Utrecht trams stop' });
    await seedTopicLink(api.connection, topicId, new Types.ObjectId(id), 0.9);

    expect(await resolve(text)).toEqual([id]);
    expect(gen.placeCalls).toEqual([]);
  });

  it('a failed place answers nothing this request and is not cached', async () => {
    const text = 'Port strike in Rotterdam';
    gen.place = { status: 'failed', reason: 'timeout' };
    const ids = await warmTopic(text, [
      { title: 'Rotterdam port strike grows' },
    ]);
    gen.verdicts = { 'Rotterdam port strike grows': [true, true] };

    expect(await resolve(text)).toEqual([]);

    gen.place = {
      status: 'ok',
      place: { level: 'city', name: 'Rotterdam', code: 'NL', names: [] },
    };
    expect(await resolve(text)).toEqual([ids['Rotterdam port strike grows']]);
  });

  it('applies on the cold path too', async () => {
    const text = 'Election recount in Utrecht';
    gen.place = {
      status: 'ok',
      place: { level: 'city', name: 'Utrecht', code: 'NL', names: [] },
    };
    gen.verdicts = {
      'Utrecht recount begins': [true, true],
      'Recount in Zwolle': [true, false],
    };
    const t = FakeEmbeddingProvider.vectorFor(topicEmbedText(text));
    const inside = await article({ title: 'Utrecht recount begins' }, t);
    await article({ title: 'Recount in Zwolle' }, t);

    expect(await resolve(text)).toEqual([inside]);
  });

  it('a loose topic gets no article check, and its place only in the background', async () => {
    const text = 'Cycling in the Netherlands';
    const ids = await warmTopic(text, [
      { title: 'Bike lanes in Ghent', country: 'BEL' },
    ]);

    // Unfiltered while the place is generated; the country filter applies once it is stored.
    expect(await resolve(text, false)).toEqual(Object.values(ids));
    expect(gen.placeCalls).toEqual([text]);
    expect(gen.checked).toEqual([]);
  });

  it('a loose place anchor keeps an article tagged with the place from its address', async () => {
    const text = 'Rajkot water supply';
    const topicId = await seedTopic(api.connection, text, {
      place_terms: ['Rajkot'],
      place_regions: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
    });
    const tagged = await article({
      title: 'Water cuts announced for three days',
      country: 'IND',
      geo: [{ city: 'rajkot', countryCode: 'IN', source: 'url' }],
    });
    const elsewhere = await article({
      title: 'Water tanker strike ends',
      country: 'IND',
    });
    for (const id of [tagged, elsewhere]) {
      await seedTopicLink(api.connection, topicId, new Types.ObjectId(id), 0.9);
    }

    expect(await resolve(text, false)).toEqual([tagged]);
  });

  it('newer articles that only name the country never push out a match of the story', async () => {
    const text = 'Netherlands femicide';
    gen.place = { status: 'ok', place: NETHERLANDS };
    const older = 'Woman killed by her ex in Houten';
    gen.verdicts = { [older]: [true, true] };
    const ids = await warmTopic(text, [{ title: older }]);
    for (let i = 0; i < 200; i++) {
      gen.verdicts[`Dutch report ${i}`] = [false, true];
      await article({ title: `Dutch report ${i}` });
    }
    expect(await resolve(text)).toEqual([ids[older]]);
    // They fill what room is left, so the paid check still covers 200 articles.
    expect(gen.checked).toHaveLength(200);
  });

  it('keeps an older match on the cold path too', async () => {
    const text = 'Netherlands femicide cold';
    gen.place = { status: 'ok', place: NETHERLANDS };
    const older = 'Man jailed for killing his wife in Venlo';
    gen.verdicts = { [older]: [true, true] };
    const [vector] = await new FakeEmbeddingProvider().embed([
      topicEmbedText(text),
    ]);
    const id = await article({ title: older }, vector);
    for (let i = 0; i < 200; i++) {
      gen.verdicts[`Dutch note ${i}`] = [false, true];
      await article({ title: `Dutch note ${i}` });
    }
    expect(await resolve(text)).toEqual([id]);
  });
});
