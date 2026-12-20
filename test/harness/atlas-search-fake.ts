import mongoose from 'mongoose';
// Relative imports, which resolve under every jest config here.
import { embeddingDims } from '../../libs/mera-shared/src/embedding-provider/embedding-config';
import {
  NEWS_ARTICLE_COLLECTION,
  TEXT_INDEX_NAME,
  retrievalIndexDefinition,
  textIndexDefinition,
} from '../../libs/mera-models/src/search-index/retrieval-index';
import type {
  ListedSearchIndex,
  SearchIndexAdmin,
  SearchIndexSpec,
} from '../../libs/mera-models/src/search-index/search-index-admin.port';

/**
 * An in-memory stand-in for MongoDB `$vectorSearch`. The in-memory database has
 * no search index, so this wraps `Aggregate.exec`, ranks the candidates itself
 * (exact cosine, no approximation) and rewrites the stage into plain operators.
 * It refuses everything the real service would treat differently.
 */
export interface VectorSearchCall {
  collection: string;
  index: string;
  path: string;
  limit: number;
  numCandidates: number;
  filter: unknown;
}

interface IndexField {
  type: string;
  path: string;
  numDimensions?: number;
  similarity?: string;
}
interface IndexDefinition {
  collection: string;
  name: string;
  definition: { fields: IndexField[] };
}

const STAGE_KEYS = [
  'index',
  'path',
  'queryVector',
  'numCandidates',
  'limit',
  'filter',
];
// The vector search filter grammar: logical operators over field conditions,
// and comparison operators on scalar values only.
const LOGICAL_OPERATORS = new Set(['$and', '$or', '$nor']);
const COMPARISON_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$exists',
  '$not',
]);
const FORBIDDEN_STAGES = ['$searchMeta', '$listSearchIndexes'];
// `$meta` kinds that only a search index produces. Other kinds (textScore,
// randVal, ...) are plain MongoDB and pass through.
const SEARCH_META = new Set([
  'vectorSearchScore',
  'searchScore',
  'searchScoreDetails',
  'searchHighlights',
  'searchSequenceToken',
]);

// The one definition the server creates, at the harness's configured size.
const indexes: IndexDefinition[] = [
  {
    collection: NEWS_ARTICLE_COLLECTION,
    ...retrievalIndexDefinition(
      embeddingDims({ get: (key) => process.env[key] as never }),
    ),
  },
];

type Exec = typeof mongoose.Aggregate.prototype.exec;
type Pipeline = Record<string, any>[];

let installed: Exec | undefined;

function refuse(reason: string): never {
  throw new Error(
    `atlas-search-fake: ${reason}. Cover this case in the end-to-end tests that run against a real database.`,
  );
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' &&
  v !== null &&
  Object.getPrototypeOf(v) === Object.prototype;

/**
 * Throws on a search `$meta` other than `vectorSearchScore`; returns whether
 * `vectorSearchScore` is present.
 */
function scanMeta(node: unknown): boolean {
  if (Array.isArray(node)) return node.map(scanMeta).some(Boolean);
  if (!isPlainObject(node)) return false;
  let found = false;
  for (const [key, value] of Object.entries(node)) {
    if (key === '$meta') {
      if (value === 'vectorSearchScore') found = true;
      else if (SEARCH_META.has(value as string))
        refuse(`$meta ${JSON.stringify(value)} is not supported`);
    } else found = scanMeta(value) || found;
  }
  return found;
}

function replaceMeta(node: unknown, score: unknown): unknown {
  if (Array.isArray(node)) return node.map((n) => replaceMeta(n, score));
  if (!isPlainObject(node)) return node;
  if (node.$meta === 'vectorSearchScore') return score;
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [k, replaceMeta(v, score)]),
  );
}

/** A filter document: logical operators and declared filter fields only. */
function checkFilter(node: unknown, filterPaths: Set<string>): void {
  if (!isPlainObject(node)) refuse('filter must be an object');
  for (const [key, value] of Object.entries(node)) {
    if (LOGICAL_OPERATORS.has(key)) {
      if (!Array.isArray(value) || value.length === 0)
        refuse(`${key} needs a non-empty array`);
      value.forEach((n) => checkFilter(n, filterPaths));
    } else if (key.startsWith('$')) {
      refuse(`filter operator ${key} is not supported here`);
    } else if (!filterPaths.has(key)) {
      refuse(
        `filter field "${key}" is not declared as a filter field in the index`,
      );
    } else {
      checkCondition(key, value);
    }
  }
}

/** The condition on one field: a scalar, or comparison operators on scalars. */
function checkCondition(field: string, value: unknown): void {
  if (!isPlainObject(value)) return checkScalar(field, value);
  for (const [op, operand] of Object.entries(value)) {
    if (!COMPARISON_OPERATORS.has(op))
      refuse(
        op.startsWith('$')
          ? `filter operator ${op} is not supported`
          : `filter field "${field}" compares to an object, which vector search does not support`,
      );
    if (op === '$not') checkCondition(field, operand);
    else if (op === '$in' || op === '$nin') {
      if (!Array.isArray(operand)) refuse(`${op} needs an array`);
      operand.forEach((v) => checkScalar(field, v));
    } else checkScalar(field, operand);
  }
}

function checkScalar(field: string, value: unknown): void {
  const ok =
    value === null ||
    ['string', 'number', 'boolean'].includes(typeof value) ||
    value instanceof Date ||
    value instanceof mongoose.Types.ObjectId;
  if (!ok)
    refuse(
      `filter field "${field}" compares to a ${Array.isArray(value) ? 'array' : typeof value}, which vector search does not support`,
    );
}

function cosine(a: number[], b: number[]): number | undefined {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? undefined : dot / Math.sqrt(na * nb);
}

async function rewrite(
  aggregate: mongoose.Aggregate<unknown>,
  calls: VectorSearchCall[],
) {
  const pipeline = aggregate.pipeline() as Pipeline;
  const model = aggregate.model() as mongoose.Model<unknown> | undefined;
  if (!model)
    refuse('an aggregate with $vectorSearch must be bound to a model');
  const collection = model.collection.collectionName;

  const stage: unknown = pipeline[0].$vectorSearch;
  if (!isPlainObject(stage)) refuse('$vectorSearch must be an object');
  for (const key of Object.keys(stage)) {
    if (!STAGE_KEYS.includes(key))
      refuse(`$vectorSearch key "${key}" is not supported`);
  }

  const index = indexes.find((i) => i.name === stage.index);
  if (!index || index.collection !== collection) {
    refuse(
      `index ${JSON.stringify(stage.index)} is not defined for collection ${collection}`,
    );
  }
  const vectorField = index.definition.fields.find((f) => f.type === 'vector')!;
  if (vectorField.similarity !== 'cosine')
    refuse(`similarity ${vectorField.similarity} is not supported`);
  if (stage.path !== vectorField.path)
    refuse(
      `path ${JSON.stringify(stage.path)} is not the indexed vector field`,
    );

  const query = stage.queryVector;
  if (
    !Array.isArray(query) ||
    query.length !== vectorField.numDimensions ||
    !query.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    refuse(`queryVector must be ${vectorField.numDimensions} finite numbers`);
  }
  const { limit, numCandidates } = stage;
  if (!Number.isInteger(limit) || (limit as number) < 1)
    refuse('limit must be a positive integer');
  if (
    !Number.isInteger(numCandidates) ||
    (numCandidates as number) < (limit as number) ||
    (numCandidates as number) > 10000
  ) {
    refuse('numCandidates must be an integer from limit to 10000');
  }
  const filterPaths = new Set(
    index.definition.fields
      .filter((f) => f.type === 'filter')
      .map((f) => f.path),
  );
  if (stage.filter !== undefined) checkFilter(stage.filter, filterPaths);

  const path = stage.path as string;
  const docs = await model.collection
    .find(
      {
        $and: [(stage.filter as object) ?? {}, { [path]: { $type: 'array' } }],
      },
      { projection: { _id: 1, [path]: 1 } },
    )
    .toArray();
  const ranked = docs
    .flatMap((doc) => {
      const vector = doc[path] as unknown;
      if (!Array.isArray(vector) || vector.length !== query.length) return [];
      const cos = cosine(query as number[], vector as number[]);
      return cos === undefined
        ? []
        : [{ id: doc._id, hex: String(doc._id), score: (1 + cos) / 2 }];
    })
    .sort(
      (a, b) =>
        b.score - a.score || (a.hex < b.hex ? -1 : a.hex > b.hex ? 1 : 0),
    )
    .slice(0, limit as number);

  const ids = ranked.map((r) => r.id);
  const lookup = {
    $arrayElemAt: [
      { $literal: ranked.map((r) => r.score) },
      { $indexOfArray: [{ $literal: ids }, '$_id'] },
    ],
  };
  const rest = replaceMeta(pipeline.slice(1), lookup) as Pipeline;
  pipeline.splice(
    0,
    pipeline.length,
    { $match: { _id: { $in: ids } } },
    { $set: { __fakeRank: { $indexOfArray: [{ $literal: ids }, '$_id'] } } },
    { $sort: { __fakeRank: 1 } },
    { $unset: '__fakeRank' },
    ...rest,
  );
  calls.push({
    collection,
    index: index.name,
    path,
    limit: limit as number,
    numCandidates: numCandidates as number,
    filter: stage.filter,
  });
}

// The text index's mapped string fields: the only paths a phrase may name.
const TEXT_PATHS = new Set(
  Object.entries(
    (
      textIndexDefinition().definition as {
        mappings: { fields: Record<string, { type: string }> };
      }
    ).mappings.fields,
  )
    .filter(([, f]) => f.type === 'string')
    .map(([path]) => path),
);

/** Word tokens as the standard tokenizer splits them, lower-cased. No stemming. */
const tokens = (text: unknown) =>
  typeof text === 'string'
    ? text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
    : [];

const containsRun = (hay: string[], run: string[]) =>
  run.length > 0 && hay.some((_, i) => run.every((w, j) => hay[i + j] === w));

function onlyKeys(o: Record<string, unknown>, keys: string[], what: string) {
  for (const k of Object.keys(o))
    if (!keys.includes(k)) refuse(`${what} key "${k}" is not supported`);
}

/**
 * `$search` in one shape only: `compound.should` of exact `phrase`s (slop 0)
 * over mapped string fields, a `createdAt` range filter, and a newest-first
 * sort. Every other operator is refused.
 */
async function rewriteSearch(
  aggregate: mongoose.Aggregate<unknown>,
  searches: string[][],
) {
  const pipeline = aggregate.pipeline() as Pipeline;
  const model = aggregate.model() as mongoose.Model<unknown> | undefined;
  if (!model) refuse('an aggregate with $search must be bound to a model');
  const stage: unknown = pipeline[0].$search;
  if (!isPlainObject(stage)) refuse('$search must be an object');
  onlyKeys(stage, ['index', 'compound', 'sort'], '$search');
  if (
    stage.index !== TEXT_INDEX_NAME ||
    model.collection.collectionName !== NEWS_ARTICLE_COLLECTION
  )
    refuse(`index ${JSON.stringify(stage.index)} is not defined here`);
  if (JSON.stringify(stage.sort) !== JSON.stringify({ createdAt: -1 }))
    refuse('only a { createdAt: -1 } sort is supported');
  const compound = stage.compound;
  if (!isPlainObject(compound)) refuse('only compound is supported');
  onlyKeys(compound, ['should', 'filter', 'minimumShouldMatch'], 'compound');
  if (compound.minimumShouldMatch !== 1) refuse('minimumShouldMatch must be 1');
  const should = compound.should;
  if (!Array.isArray(should) || should.length === 0)
    refuse('should needs a non-empty array');
  const phrases = should.map((clause: unknown) => {
    if (!isPlainObject(clause) || !isPlainObject(clause.phrase))
      refuse('only phrase is supported in should');
    const phrase = clause.phrase;
    onlyKeys(phrase, ['query', 'path'], 'phrase');
    if (typeof phrase.query !== 'string') refuse('phrase query must be text');
    const paths = (
      Array.isArray(phrase.path) ? phrase.path : [phrase.path]
    ) as string[];
    for (const p of paths)
      if (!TEXT_PATHS.has(p))
        refuse(`path ${JSON.stringify(p)} is not a mapped string field`);
    return { query: phrase.query, run: tokens(phrase.query), paths };
  });
  const createdAt: Record<string, Date> = {};
  for (const f of (compound.filter ?? []) as unknown[]) {
    if (!isPlainObject(f) || !isPlainObject(f.range))
      refuse('only range is supported in filter');
    const { path, ...bounds } = f.range;
    if (path !== 'createdAt') refuse('range is supported on createdAt only');
    for (const [op, v] of Object.entries(bounds)) {
      if (!['gte', 'lte', 'gt', 'lt'].includes(op) || !(v instanceof Date))
        refuse(`range ${op} must compare to a date`);
      createdAt[`$${op}`] = v;
    }
  }
  const docs = await model.collection
    .find(Object.keys(createdAt).length > 0 ? { createdAt } : {})
    .sort({ createdAt: -1, _id: -1 })
    .project<Record<string, unknown>>({
      _id: 1,
      ...Object.fromEntries([...TEXT_PATHS].map((p) => [p, 1])),
    })
    .toArray();
  const ids = docs
    .filter((doc) =>
      phrases.some((p) =>
        p.paths.some((path) => containsRun(tokens(doc[path]), p.run)),
      ),
    )
    .map((doc) => doc._id);
  searches.push(phrases.map((p) => p.query));
  pipeline.splice(
    0,
    1,
    { $match: { _id: { $in: ids } } },
    { $set: { __fakeRank: { $indexOfArray: [{ $literal: ids }, '$_id'] } } },
    { $sort: { __fakeRank: 1 } },
    { $unset: '__fakeRank' },
  );
}

export interface AtlasSearchFake {
  calls: VectorSearchCall[];
  /** The phrase queries of every `$search`, in order. */
  searches: string[][];
  /** When set, every `$search` throws it, as a timed-out read does. */
  searchError?: Error;
  uninstall(): void;
}

export function installAtlasSearchFake(): AtlasSearchFake {
  if (installed) throw new Error('atlas-search-fake: already installed');
  // Always re-applied with the aggregate as `this`.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = mongoose.Aggregate.prototype.exec;
  const calls: VectorSearchCall[] = [];
  installed = original;
  const fake: AtlasSearchFake = {
    calls,
    searches: [],
    uninstall() {
      mongoose.Aggregate.prototype.exec = original;
      installed = undefined;
    },
  };

  mongoose.Aggregate.prototype.exec = async function (
    this: mongoose.Aggregate<unknown>,
    ...args: []
  ) {
    const pipeline = this.pipeline() as Pipeline;
    const keys = (s: Pipeline[number]) => Object.keys(s);
    for (const s of pipeline) {
      for (const forbidden of FORBIDDEN_STAGES) {
        if (keys(s).includes(forbidden))
          refuse(`${forbidden} is not supported`);
      }
    }
    const searchAt = pipeline.findIndex((s) => keys(s).includes('$search'));
    if (searchAt > 0) refuse('$search must be the first stage');
    if (searchAt === 0) {
      if (fake.searchError) throw fake.searchError;
      await rewriteSearch(this, fake.searches);
    }
    const at = pipeline.findIndex((s) => keys(s).includes('$vectorSearch'));
    if (at > 0) refuse('$vectorSearch must be the first stage');
    const hasScore = scanMeta(pipeline);
    if (at < 0) {
      if (hasScore)
        refuse('vectorSearchScore needs $vectorSearch as the first stage');
      return original.apply(this, args) as Promise<unknown>;
    }
    await rewrite(this, calls);
    return original.apply(this, args) as Promise<unknown>;
  } as Exec;

  return fake;
}

export const searchIndexError = (message: string, code: number) =>
  Object.assign(new Error(message), { code });

/**
 * An in-memory stand-in for the search index commands. The in-memory database
 * rejects `$listSearchIndexes`, so the harness binds this instead. A created
 * index is `READY` unless `createdStatus` says otherwise; the `*Error` fields
 * plant the failures a real cluster answers with.
 */
export class InMemorySearchIndexAdmin implements SearchIndexAdmin {
  readonly indexes = new Map<string, ListedSearchIndex>();
  readonly collections = new Set<string>();
  /** Every create call, in order, whether it succeeded or not. */
  readonly createCalls: string[] = [];
  createdStatus = { status: 'READY', queryable: true };
  listError?: Error;
  createError?: Error;
  /** Stores the index, then answers "already exists", as the loser of a race does. */
  createLosesRace = false;

  list(): Promise<ListedSearchIndex[]> {
    if (this.listError) return Promise.reject(this.listError);
    return Promise.resolve([...this.indexes.values()]);
  }

  createCollection(name: string): Promise<void> {
    if (this.collections.has(name)) {
      return Promise.reject(searchIndexError('Collection already exists', 48));
    }
    this.collections.add(name);
    return Promise.resolve();
  }

  create(spec: SearchIndexSpec): Promise<void> {
    this.createCalls.push(spec.name);
    if (this.createError) return Promise.reject(this.createError);
    const exists = this.indexes.has(spec.name);
    if (!exists) {
      this.indexes.set(spec.name, {
        name: spec.name,
        type: spec.type,
        latestDefinition: spec.definition,
        ...this.createdStatus,
      });
    }
    return exists || this.createLosesRace
      ? Promise.reject(searchIndexError('Index already exists', 68))
      : Promise.resolve();
  }

  /** Both indexes this server queries, built and queryable: a healthy deployment. */
  static withReadyIndexes(dims = 768): InMemorySearchIndexAdmin {
    const admin = new InMemorySearchIndexAdmin();
    for (const spec of [
      retrievalIndexDefinition(dims),
      textIndexDefinition(),
    ]) {
      admin.plant({
        name: spec.name,
        type: spec.type,
        latestDefinition: spec.definition,
        status: 'READY',
        queryable: true,
      });
    }
    return admin;
  }

  /** Puts an index in the answer as Atlas would report it. */
  plant(index: ListedSearchIndex) {
    this.indexes.set(index.name, index);
  }

  setStatus(name: string, status: string, queryable: boolean) {
    this.indexes.set(name, { ...this.indexes.get(name)!, status, queryable });
  }
}
