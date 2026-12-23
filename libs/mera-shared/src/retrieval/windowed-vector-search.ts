import { readBool, type ConfigReader } from '../config/env-choice';

/**
 * `VECTOR_SEARCH_CREATED_AT_FILTER`: on (the default) puts a topic search's
 * time window inside `$vectorSearch` as a `filter`, which every index this
 * server creates declares. `false` is for an older index without `createdAt`
 * as a filter field, which rejects the whole search; the search then ranks
 * the whole corpus and costs about four times as much.
 */
export const CREATED_AT_FILTER_KEY = 'VECTOR_SEARCH_CREATED_AT_FILTER';

export function createdAtPrefilter(config: ConfigReader): boolean {
  return readBool(config, CREATED_AT_FILTER_KEY, true);
}

/**
 * The most matches one topic search looks for in its window. Topics are
 * served newest first, so the search has to reach every match in the window,
 * not only the closest few: a busy followed story held about 1,000 articles
 * above the floor over 48 hours, a busy city topic about 120.
 */
export const TOPIC_MATCH_BUDGET = 1000;

/**
 * How many a search asks for first. The database reads the whole article for
 * every row a vector search returns, so asking for the full budget reads 1,000
 * articles to keep the few dozen above the floor.
 */
export const FIRST_MATCH_BATCH = 200;

export interface WindowedSearch {
  queryVector: number[];
  since: Date;
  minScore: number;
  prefilter: boolean;
}

/**
 * The vector search for a topic's matches since `since`: the ANN stage, the
 * score, and a `$match` on the floor and the window.
 *
 * With the pre-filter the ANN spends its whole budget inside the window
 * (`limit` = budget, `numCandidates` twice that). Without it the ANN ranks the
 * whole corpus (48 hours) and the window is applied after, so a 24 hour window
 * keeps about half the hits: the search asks for twice the budget, with
 * `numCandidates` again twice `limit`. That caps one search at 4,000
 * candidates, well under the 10,000 the service allows.
 */
export function windowedVectorStages(
  opts: WindowedSearch,
  firstBatch = false,
): Record<string, any>[] {
  const budget = opts.prefilter ? TOPIC_MATCH_BUDGET : 2 * TOPIC_MATCH_BUDGET;
  return [
    {
      $vectorSearch: {
        index: 'embedding_article_data_retrieval_index',
        path: 'embedding_article_data_retrieval',
        queryVector: opts.queryVector,
        numCandidates: 2 * budget,
        limit: firstBatch ? FIRST_MATCH_BATCH : budget,
        ...(opts.prefilter
          ? { filter: { createdAt: { $gte: opts.since } } }
          : {}),
      },
    },
    { $addFields: { score: { $meta: 'vectorSearchScore' } } },
    {
      $match: {
        score: { $gte: opts.minScore },
        createdAt: { $gte: opts.since },
      },
    },
  ];
}

/**
 * Runs the search for a small batch, and for the full budget only when that
 * batch came back full of matches. Rows arrive best score first from the same
 * candidates, so a batch that ran past the floor already holds every match.
 * `run` must return every row the stages yield: a filter of its own would make
 * a full batch look like one that ran past the floor.
 */
export async function windowedVectorSearch<T>(
  opts: WindowedSearch,
  run: (stages: Record<string, any>[]) => Promise<T[]>,
): Promise<T[]> {
  // Without the pre-filter the window drops rows after the search, so a short
  // batch proves nothing.
  if (opts.prefilter) {
    const first = await run(windowedVectorStages(opts, true));
    // Under 90%, not one short: the index can still name articles deleted a
    // moment ago, and those come back missing.
    if (first.length < FIRST_MATCH_BATCH * 0.9) return first;
  }
  return run(windowedVectorStages(opts));
}
