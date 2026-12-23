import {
  FIRST_MATCH_BATCH,
  TOPIC_MATCH_BUDGET,
  createdAtPrefilter,
  windowedVectorSearch,
  windowedVectorStages,
} from './windowed-vector-search';

const env = (values: Record<string, string>) => ({
  get: (key: string) => values[key] as never,
});

describe('windowedVectorStages', () => {
  const since = new Date('2026-12-18T12:00:00Z');
  const base = { queryVector: [0.1, 0.2], since, minScore: 0.78 };

  it('without the pre-filter widens the search and filters the window after it', () => {
    const [search, , match] = windowedVectorStages({
      ...base,
      prefilter: false,
    });
    expect(search.$vectorSearch).toMatchObject({
      limit: 2 * TOPIC_MATCH_BUDGET,
      numCandidates: 4 * TOPIC_MATCH_BUDGET,
    });
    expect(search.$vectorSearch).not.toHaveProperty('filter');
    expect(match.$match).toEqual({
      score: { $gte: 0.78 },
      createdAt: { $gte: since },
    });
  });

  it('with the pre-filter puts the window inside the search', () => {
    const [search] = windowedVectorStages({ ...base, prefilter: true });
    expect(search.$vectorSearch).toMatchObject({
      limit: TOPIC_MATCH_BUDGET,
      numCandidates: 2 * TOPIC_MATCH_BUDGET,
      filter: { createdAt: { $gte: since } },
    });
  });
});

describe('windowedVectorSearch', () => {
  const base = { queryVector: [0.1], since: new Date(), minScore: 0.78 };
  /** A collection holding `matches` rows above the floor, `missing` of them deleted. */
  const search = async (matches: number, prefilter = true, missing = 0) => {
    const limits: number[] = [];
    const candidates: number[] = [];
    const rows = await windowedVectorSearch(
      { ...base, prefilter },
      ([stage]) => {
        const { limit, numCandidates } = stage.$vectorSearch;
        limits.push(limit);
        candidates.push(numCandidates);
        const size = Math.min(matches, limit) - missing;
        return Promise.resolve(Array.from({ length: size }, (_, i) => i));
      },
    );
    return { rows: rows.length, limits, candidates };
  };

  it('reads one small batch when it already holds every match', async () => {
    expect(await search(74)).toEqual({
      rows: 74,
      limits: [FIRST_MATCH_BATCH],
      candidates: [2 * TOPIC_MATCH_BUDGET],
    });
  });

  it('asks for the full budget, over the same candidates, when the batch is full of matches', async () => {
    expect(await search(546)).toEqual({
      rows: 546,
      limits: [FIRST_MATCH_BATCH, TOPIC_MATCH_BUDGET],
      candidates: [2 * TOPIC_MATCH_BUDGET, 2 * TOPIC_MATCH_BUDGET],
    });
    expect((await search(FIRST_MATCH_BATCH)).limits).toHaveLength(2);
  });

  it('still asks for the full budget when a few of a full batch were just deleted', async () => {
    expect((await search(546, true, 3)).limits).toHaveLength(2);
  });

  it('goes straight to the full budget without the pre-filter', async () => {
    expect((await search(74, false)).limits).toEqual([2 * TOPIC_MATCH_BUDGET]);
  });
});

describe('createdAtPrefilter', () => {
  it('is on unless set to false', () => {
    expect(createdAtPrefilter(env({}))).toBe(true);
    expect(
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: '' })),
    ).toBe(true);
    expect(
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: 'false' })),
    ).toBe(false);
    expect(() =>
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: 'yes' })),
    ).toThrow();
  });
});
