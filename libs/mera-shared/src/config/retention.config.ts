/**
 * Declarative retention rules consumed by the `data-retention-sweep` BullMQ
 * processor. Replaces blind Mongo TTL indexes — defining `cascade` here is the
 * one place to wire "when parent expires, also delete these dependents".
 *
 * Model names match the mongoose model names registered in `ModelsNewsModule`
 * (i.e. the `<Class>.name` strings).
 */
export interface RetentionCascade {
  model: string;
  foreignKey: string;
}

export interface RetentionRule {
  model: string;
  ageField: string;
  maxAgeMs: number;
  cascade?: RetentionCascade[];
  /**
   * OPTIONAL PREDICATE narrowing WHICH rows this age applies to. Absent ⇒ the
   * rule is a plain age sweep over the whole collection, byte-identical to
   * before this field existed.
   *
   * It exists so one collection can carry TWO lifetimes that depend on the
   * CONTENT of the row rather than only on its age (the `UserTopic` rule below
   * uses it to exempt canonical rows). The alternative was a
   * bespoke second sweeper for one collection; a predicate on the generic rule
   * keeps the sweeper a single query and keeps the policy declarative, in the
   * one file that is meant to answer "what is deleted, and when".
   *
   * ⚠️ The sweeper applies this filter TWICE — once to select and once again on
   * the `deleteMany` — because it is read-then-delete and a row can change in
   * between. See `data-retention-sweep.service.ts`.
   *
   * ⚠️ Two rules on the SAME model are legal (that is the point) but they share
   * the job's `overrideMaxAgeMs`, which overrides EVERY rule in the run. So a
   * manual `{onlyModels: [model], overrideMaxAgeMs: X}` applies X to every rule
   * on that model, including an unfiltered one. Manual overrides were always
   * blunt; with two rules on one model they are blunter.
   */
  filter?: Record<string, unknown>;
  /**
   * OPTIONAL CAP on how many expired rows ONE run deletes for this rule.
   * Absent ⇒ unbounded, exactly as before this field existed.
   *
   * For a rule added to a collection that already holds a large backlog: the
   * sweep loads every expired `_id` into memory before deleting, and one
   * failing rule aborts the whole run (every later rule and the orphan phase
   * with it). A cap makes the first backlog drain over several hourly runs
   * instead of one giant pass, and keeps the steady state unchanged because a
   * day's expiry is far below it.
   */
  maxPerRun?: number;
}

const HOURS = 3600_000;
const DAYS = 24 * HOURS;

const DEFAULT_STORY_KEEP_MAX_AGE_HOURS = 168;
const ARTICLE_MAX_AGE_MS = 48 * HOURS;

/**
 * How long an article a followed story linked is kept (`STORY_KEEP_MAX_AGE_HOURS`,
 * default a week), and how far back a followed story reads. Never below the
 * 48h every article gets. Read on each call: this file loads before the
 * config module has read `.env`.
 */
export function storyKeepMaxAgeMs(): number {
  const hours = Number(process.env.STORY_KEEP_MAX_AGE_HOURS);
  const ms =
    (Number.isFinite(hours) && hours > 0
      ? hours
      : DEFAULT_STORY_KEEP_MAX_AGE_HOURS) * HOURS;
  return Math.max(ms, ARTICLE_MAX_AGE_MS);
}

const ARTICLE_CASCADE: RetentionCascade[] = [
  { model: 'ClusterArticleLink', foreignKey: 'articleId' },
  { model: 'TopicArticleLink', foreignKey: 'articleId' },
];

export const RETENTION_RULES: RetentionRule[] = [
  // Two lifetimes for articles. `story_kept` is set by the topic linker on an
  // article it links to a topic a followed story asked for within the keep
  // age; every other article goes at 48h. The linker only links articles under
  // 24h old, so a row this 48h rule selects can never gain the flag between
  // the select and the delete.
  {
    model: 'NewsArticle',
    ageField: 'createdAt',
    maxAgeMs: ARTICLE_MAX_AGE_MS,
    filter: { story_kept: { $ne: true } },
    cascade: ARTICLE_CASCADE,
  },
  {
    model: 'NewsArticle',
    ageField: 'createdAt',
    // A getter, so the setting is read when the sweep runs, not at import.
    get maxAgeMs() {
      return storyKeepMaxAgeMs();
    },
    cascade: ARTICLE_CASCADE,
  },
  {
    model: 'NewsCluster',
    ageField: 'createdAt',
    maxAgeMs: 48 * HOURS,
    cascade: [
      { model: 'TopicClusterLink', foreignKey: 'clusterId' },
      { model: 'ClusterArticleLink', foreignKey: 'clusterId' },
    ],
  },
  {
    model: 'ArticleFingerprint',
    ageField: 'createdAt',
    maxAgeMs: 90 * DAYS,
  },
  // Transient job-tracking records — only the latest-per-source is ever read
  // (change detection); historic rows are an audit trail that grows unbounded.
  {
    model: 'StateMachineFetchPublication',
    ageField: 'createdAt',
    maxAgeMs: 14 * DAYS,
  },
  {
    model: 'StateMachineLinkTopicsToClusters',
    ageField: 'createdAt',
    maxAgeMs: 7 * DAYS,
  },
  // ===========================================================================
  // The ANONYMOUS topic cache. `UserTopic` is keyed by `news_topic_text` and
  // shared across all clients. Nothing links a topic
  // to a user, so it can no longer be kept alive by a persona reference and
  // needs its own age-based lifecycle.
  //
  // 7 days is a deliberate product decision: a topic nobody has asked for in
  // a week is dropped, and it regenerates transparently through the cold
  // path (embed + $vectorSearch) the next time someone requests it. The
  // `lastRequestedAt` clock is refreshed (throttled) on every feed request in
  // `articles-for-topics.service.ts`.
  //
  // `sweepRule` matches `{ [ageField]: { $lt: cutoff } }`, which never matches
  // a row MISSING `lastRequestedAt` (rows written before the field existed).
  // The second rule ages those by `createdAt`; any request stamps the field, so
  // an unstamped row has not been asked for since it was created.
  {
    model: 'UserTopic',
    ageField: 'lastRequestedAt',
    maxAgeMs: 7 * DAYS,
    // Canonical category rows are seeded, not requested: never swept.
    filter: { is_canonical: { $ne: true } },
    cascade: [
      { model: 'TopicArticleLink', foreignKey: 'topicId' },
      { model: 'TopicClusterLink', foreignKey: 'topicId' },
    ],
  },
  {
    model: 'UserTopic',
    ageField: 'createdAt',
    maxAgeMs: 7 * DAYS,
    filter: {
      is_canonical: { $ne: true },
      lastRequestedAt: { $exists: false },
    },
    // A backlog of unstamped rows can carry hundreds of links each.
    maxPerRun: 500,
    cascade: [
      { model: 'TopicArticleLink', foreignKey: 'topicId' },
      { model: 'TopicClusterLink', foreignKey: 'topicId' },
    ],
  },
];
