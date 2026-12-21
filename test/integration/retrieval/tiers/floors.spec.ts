import { Types } from 'mongoose';
import {
  PLACE_TERMS_PROMPT_VERSION,
  STORY_NAMES_GENERATOR,
  STORY_NAMES_PROMPT_VERSION,
} from '@mera/shared/story-names/story-names.port';
import type {
  StoryCheckOutcome,
  StoryNamesGenerator,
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

/** No names, no place, and the article check gives no verdict (admits). */
class QuietGenerator implements StoryNamesGenerator {
  generate() {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generatePlaceTerms() {
    return Promise.resolve({ status: 'ok' as const, names: [] });
  }
  generateStoryPlace() {
    return Promise.resolve({
      status: 'ok' as const,
      place: { level: 'anywhere' as const, name: '', code: '', names: [] },
    });
  }
  checkStoryArticles(): Promise<StoryCheckOutcome> {
    return Promise.resolve({ status: 'ok', verdicts: [] });
  }
}

describe('score floors per kind of topic (base 0.78)', () => {
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  let source: SeededSource;

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    api = await bootNewsApi({
      override: (b) =>
        b
          .overrideProvider(STORY_NAMES_GENERATOR)
          .useValue(new QuietGenerator()),
    });
  });
  afterAll(async () => {
    await api.close();
    fake.uninstall();
  });
  beforeEach(async () => {
    await api.resetDb();
    source = await seedSource(api.connection);
  });

  const resolve = async (text: string, strictMatch = false) => {
    const res = await api.gql<Result>(QUERY, {
      query: { topics: [{ text, strictMatch }], limitPerTopic: 40 },
    });
    expect(res.body.errors).toBeUndefined();
    return res.body.data!.articleIdsForPersona.topicResults[0].articleIds;
  };

  const article = async (
    title: string,
    hours: number,
    topic: string,
    score: number,
    from: SeededSource = source,
  ) =>
    (
      await seedArticle(api.connection, {
        source: from,
        createdAt: hoursAgo(hours),
        vector: vectorWithScore(topic, score),
        overrides: {
          title,
          title_en_internal_only: title,
          description_en_internal_only: title,
          geo_tags: [],
        },
      })
    ).toString();

  const story = (text: string, mustMatch: string[] = []) =>
    seedTopic(api.connection, text, {
      must_match: mustMatch,
      must_match_version: STORY_NAMES_PROMPT_VERSION,
      story_place: null,
      story_gates_version: STORY_GATES_VERSION,
    });

  it('a fact topic keeps matches from the base, 0.78, up', async () => {
    const text = 'Dutch housing prices';
    const high = await article('Rents climb again', 1, text, 0.8);
    const edge = await article('Mortgage rules change', 2, text, 0.785);
    await article('Weather around Europe', 3, text, 0.775);

    expect(await resolve(text)).toEqual([high, edge]);
  });

  it('a followed story keeps 0.74 to 0.78 only when the article names two of its words', async () => {
    const text = 'Epstein files release Congress vote';
    await story(text);
    const named = await article(
      'Congress votes to release Epstein papers',
      1,
      text,
      0.76,
    );
    await article('Weather around Europe', 2, text, 0.76);
    await article('Epstein Congress hearing recap', 3, text, 0.73);
    const high = await article('Washington late night', 4, text, 0.79);

    expect(await resolve(text, true)).toEqual([named, high]);
  });

  it('a warm followed story applies the same floors to its link scores', async () => {
    const text = 'Gaza ceasefire talks Cairo';
    const topicId = await story(text);
    const named = await article('Cairo hosts ceasefire round', 1, text, 0.75);
    const unnamed = await article('Oil prices steady', 2, text, 0.75);
    const high = await article('Envoys meet overnight', 3, text, 0.8);
    for (const [id, score] of [
      [named, 0.75],
      [unnamed, 0.75],
      [high, 0.8],
    ] as const) {
      await seedTopicLink(
        api.connection,
        topicId,
        new Types.ObjectId(id),
        score,
      );
    }

    expect(await resolve(text, true)).toEqual([named, high]);
  });

  it("a story's name passes on any distinctive word of it", async () => {
    const text = 'Epstein Files Bill Law Congress Veto';
    await story(text, ['Epstein Files Bill']);
    const oneWord = await article(
      'Epstein documents published by House panel',
      1,
      text,
      0.85,
    );
    // "Files" and "Bill" are common words: they never show the name alone.
    await article('Senator files bill on Congress veto rules', 2, text, 0.85);

    expect(await resolve(text, true)).toEqual([oneWord]);
  });

  it('a fact topic about a country keeps only articles there', async () => {
    const text = 'Netherlands rental housing shortage';
    await seedTopic(api.connection, text, {
      place_terms: [],
      place_regions: [],
      place_terms_version: PLACE_TERMS_PROMPT_VERSION,
      story_place: {
        level: 'country',
        name: 'Netherlands',
        code: 'NL',
        names: ['Nederland', 'Dutch'],
      },
      story_gates_version: STORY_GATES_VERSION,
    });
    const belgian = await seedSource(api.connection, { country_code: 'BEL' });
    const dutch = await article('Rents climb in Utrecht', 1, text, 0.8);
    const naming = await article(
      'Dutch tenants cross the border',
      2,
      text,
      0.8,
      belgian,
    );
    await article('Brussels rents climb', 3, text, 0.8, belgian);

    expect(await resolve(text)).toEqual([dutch, naming]);
  });
});

describe('a followed story on its own floor (topics 0.76, stories 0.78)', () => {
  let api: NewsApi;
  let fake: ReturnType<typeof installAtlasSearchFake>;
  let source: SeededSource;

  beforeAll(async () => {
    fake = installAtlasSearchFake();
    api = await bootNewsApi({
      env: { VECTOR_MIN_SCORE: '0.76', STORY_MIN_SCORE: '0.78' },
      override: (b) =>
        b
          .overrideProvider(STORY_NAMES_GENERATOR)
          .useValue(new QuietGenerator()),
    });
  });
  afterAll(async () => {
    await api.close();
    fake.uninstall();
  });
  beforeEach(async () => {
    await api.resetDb();
    source = await seedSource(api.connection);
  });

  const resolve = async (text: string, strictMatch: boolean) => {
    const res = await api.gql<Result>(QUERY, {
      query: { topics: [{ text, strictMatch }], limitPerTopic: 40 },
    });
    expect(res.body.errors).toBeUndefined();
    return res.body.data!.articleIdsForPersona.topicResults[0].articleIds;
  };

  const article = async (
    title: string,
    hours: number,
    topic: string,
    score: number,
  ) =>
    (
      await seedArticle(api.connection, {
        source,
        createdAt: hoursAgo(hours),
        vector: vectorWithScore(topic, score),
        overrides: {
          title,
          title_en_internal_only: title,
          description_en_internal_only: title,
          geo_tags: [],
        },
      })
    ).toString();

  it('a fact topic keeps 0.77 while a followed story of the same text does not', async () => {
    const text = 'Dutch housing prices';
    const high = await article('Rents climb again', 1, text, 0.79);
    const mid = await article('Mortgage rules change', 2, text, 0.77);
    await article('Weather around Europe', 3, text, 0.75);
    expect(await resolve(text, false)).toEqual([high, mid]);

    const story = 'Amsterdam canal ring heritage';
    await seedTopic(api.connection, story, {
      must_match: [],
      must_match_version: STORY_NAMES_PROMPT_VERSION,
      story_place: null,
      story_gates_version: STORY_GATES_VERSION,
    });
    const kept = await article('Late night in the city', 1, story, 0.79);
    await article('Ferry timetable shifts', 2, story, 0.77);
    const named = await article(
      'Canal heritage plan for Amsterdam',
      3,
      story,
      0.75,
    );
    await article('Canal heritage talk', 4, story, 0.73);
    expect(await resolve(story, true)).toEqual([kept, named]);
  });
});
