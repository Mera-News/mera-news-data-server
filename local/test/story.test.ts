// A followed story (a topic with `strictMatch`) has nothing rating its articles afterwards, so the
// server itself leaves out what is not about it. An ordinary topic keeps every nearest article.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Embedder } from '../src/embed/embedder.ts';
import { buildLocalSchema, runQuery } from '../src/serve/graphql.ts';
import { Store } from '../src/store/store.ts';

const schema = buildLocalSchema();
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mera-news-local-story-'));
  store = new Store(join(dir, 'news.db'));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Every topic points along the first axis; an article's vector sits at the similarity it is given. */
const at = (similarity: number) => Float32Array.from([similarity, Math.sqrt(1 - similarity ** 2)]);
const embedder = (model: string): Embedder => ({
  model,
  dims: 2,
  embedQuery: async () => at(1),
  embedPassages: async (texts: string[]) => texts.map(() => at(1)),
});

type Item = [title: string, similarity: number, description?: string];

/** Titles the topic gets from a server holding `items`, in the order served. */
async function titles(items: Item[], topic: { text: string; strictMatch?: boolean; limit?: number }, model = 'e5-small'): Promise<string[]> {
  store.assertEmbeddingModel({ id: model, dims: 2 });
  const feed = store.upsertFeed({
    feedUrl: 'https://harbour.example.test/rss',
    publicationName: 'Harbour Gazette',
    publicationUrl: 'https://harbour.example.test',
    feedLanguageCode: 'en',
    countryCode: 'GBR',
    publisher: { name: 'Harbour Gazette', countryCode: 'GBR', websiteUrl: 'https://harbour.example.test' },
  });
  const now = new Date().toISOString();
  const run = store.startRun();
  const { inserted } = store.writeFeedFetch(
    feed.id,
    items.map(([title, similarity, description], i) => ({
      articleUrl: `https://harbour.example.test/${i}`,
      fingerprint: `url:${i}`,
      copyKeys: [],
      title,
      description: description ?? null,
      imageUrl: null,
      languageCode: 'en',
      pubDate: now,
      vector: at(similarity),
    })),
    { at: now, status: 'ok' },
    run,
  );
  store.finishRun(run, { feedsOk: 1, feedsFailed: 0, articlesNew: inserted.length });
  const { result } = await runQuery(schema, { store, embedder: embedder(model) }, {
    query: 'query($q: PersonaQueryInput!) { articleIdsForPersona(query: $q) { topicResults { articleIds } } }',
    variables: { q: { topics: [{ limit: 200, ...topic }], limitPerTopic: 40 } },
  });
  assert.equal(result.errors, undefined);
  const ids: string[] = (result.data as any).articleIdsForPersona.topicResults[0].articleIds;
  return ids.map((id) => (store.db.prepare('SELECT title FROM articles WHERE id = ?').get(id) as { title: string }).title);
}

const STORM: Item[] = [
  ['Thousands without power after gales', 0.88],
  ['Eric: storm closes schools', 0.8],
  ['Ferries cancelled in the storm', 0.86],
  ['Fire breaks out in a tower block', 0.86],
  ['Council sets budget', 0.79],
];

test('a followed story keeps close articles and those that name it, nearest first', async () => {
  assert.deepEqual(await titles(STORM, { text: 'Storm Eric', strictMatch: true }), ['Thousands without power after gales', 'Eric: storm closes schools']);
});

test('an ordinary topic still gets every nearest article', async () => {
  assert.equal((await titles(STORM, { text: 'Storm Eric' })).length, STORM.length);
});

test('a followed story with nothing about it is empty', async () => {
  assert.deepEqual(await titles(STORM.slice(1), { text: 'Moon landing', strictMatch: true }), []);
});

test('an article that names most of the words needs less closeness than one that does not', async () => {
  const items: Item[] = [
    ['Bank of England holds rates', 0.855],
    ['Lenders cut mortgage rates', 0.855],
    ['The bank of a river in England', 0.84],
  ];
  assert.deepEqual(await titles(items, { text: 'Bank of England decision', strictMatch: true }), ['Bank of England holds rates']);
});

test('words count in the description, whatever their case or accents, and only whole', async () => {
  const items: Item[] = [
    ['Hermes shares rise', 0.8],
    ['Luxury shares rise', 0.79, 'HERMÈS led the gains.'],
    ['Hermeston wins the cup', 0.78],
  ];
  assert.deepEqual(await titles(items, { text: 'Hermès', strictMatch: true }), ['Hermes shares rise', 'Luxury shares rise']);
});

test('a Hindi word is not cut at its vowel signs', async () => {
  const items: Item[] = [
    ['दिल्ली में प्रदूषण बढ़ा', 0.8],
    ['दिल में प्रदूषण का असर', 0.79],
  ];
  assert.deepEqual(await titles(items, { text: 'दिल्ली प्रदूषण', strictMatch: true }), ['दिल्ली में प्रदूषण बढ़ा']);
});

test('a Japanese name is found inside the sentence', async () => {
  const items: Item[] = [
    ['昨夜、沖縄県の知事が会見', 0.78],
    ['沖縄の天気', 0.77],
  ];
  assert.deepEqual(await titles(items, { text: '沖縄 知事', strictMatch: true }), ['昨夜、沖縄県の知事が会見']);
});

test('the limit counts kept articles, so a named one is found below many near ones', async () => {
  const items: Item[] = [...Array.from({ length: 300 }, (_, i): Item => [`Other news ${i}`, 0.84]), ['Liverpool win', 0.8], ['Liverpool sign a striker', 0.79]];
  assert.deepEqual(await titles(items, { text: 'Liverpool', strictMatch: true, limit: 1 }), ['Liverpool win']);
});

test('a model with no measured floors keeps only articles that hold every word', async () => {
  assert.deepEqual(await titles(STORM, { text: 'Storm Eric', strictMatch: true }, 'unmeasured'), ['Eric: storm closes schools']);
});

test('a followed text with no words keeps only close articles', async () => {
  assert.deepEqual(await titles(STORM, { text: '?!', strictMatch: true }), ['Thousands without power after gales']);
});

test('a name with an ampersand is one word, not its letters', async () => {
  const items: Item[] = [
    ['AT&T cuts prices', 0.8],
    ["Shoppers can't agree at the till", 0.79],
  ];
  assert.deepEqual(await titles(items, { text: 'AT&T', strictMatch: true }), ['AT&T cuts prices']);
});

test('a Korean name is found with a particle on it, and not inside a longer name', async () => {
  const items: Item[] = [
    ['인도에서 총선 시작', 0.8],
    ['인도, 달 탐사선 발사', 0.79],
    ['인도네시아 지진', 0.78],
  ];
  assert.deepEqual(await titles(items, { text: '인도', strictMatch: true }), ['인도에서 총선 시작', '인도, 달 탐사선 발사']);
});

test('a Japanese name is not found inside a longer one in the same script', async () => {
  const items: Item[] = [
    ['来月インドで総選挙', 0.8],
    ['インドネシアで地震', 0.79],
  ];
  assert.deepEqual(await titles(items, { text: 'インド', strictMatch: true }), ['来月インドで総選挙']);
});
