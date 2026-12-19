import {
  TOPIC_MATCH_BUDGET,
  createdAtPrefilter,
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

describe('createdAtPrefilter', () => {
  it('is off unless set to true', () => {
    expect(createdAtPrefilter(env({}))).toBe(false);
    expect(
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: '' })),
    ).toBe(false);
    expect(
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: 'true' })),
    ).toBe(true);
    expect(() =>
      createdAtPrefilter(env({ VECTOR_SEARCH_CREATED_AT_FILTER: 'yes' })),
    ).toThrow();
  });
});
