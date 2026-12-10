import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFakeEmbedder } from '../src/embed/fake.ts';
import { runIngest, type IngestEvent } from '../src/ingest/ingest.ts';
import { parseAllowHosts } from '../src/ingest/shared.ts';
import { startServer, type RunningServer } from '../src/serve/http.ts';
import { type Control } from '../src/serve/control.ts';
import { modelProgress, noteIngestEvent, noteModelEvent, type LocalIngestProgress } from '../src/serve/progress.ts';
import { Store } from '../src/store/store.ts';

const LIST = fileURLToPath(new URL('./fixtures/cli/feeds.json', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'mera-news-local-control-'));
const dbPath = join(dir, 'news.db');
const embedder = createFakeEmbedder(8);
const rss = (n: number) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Harbour Gazette</title><language>en</language>${Array.from(
    { length: n },
    (_, i) => `<item><title>Harbour story number ${i}</title><link>https://harbour.example.test/${i}</link><description>Details of story ${i} at the harbour.</description></item>`,
  ).join('')}</channel></rss>`;

let fixture: Server;
let base = '';
let store: Store;
let server: RunningServer;
let release!: (e: typeof embedder) => void;
let ingest: LocalIngestProgress | null = null;

before(async () => {
  fixture = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/') return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>`);
    if (req.url === '/feed.xml') return void res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(rss(3));
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;
  store = new Store(dbPath);
  store.assertEmbeddingModel({ id: embedder.model, dims: embedder.dims });
  const held = new Promise<typeof embedder>((resolve) => (release = resolve));
  const control: Control = {
    store,
    dbPath,
    allowHosts: [new URL(base).host],
    feedFile: LIST,
    ingestNow() {
      void runIngest({
        store,
        dbPath,
        embedder,
        allowHosts: parseAllowHosts({ get: <T>() => new URL(base).host as T }),
        gapMs: 0,
        onEvent: (e: IngestEvent) => (ingest = noteIngestEvent(ingest, e)),
      });
      return { queued: true, running: true };
    },
    progress: () => ({ model: modelProgress(embedder.model, 'downloading', new Map(), 100), ingest }),
  };
  server = await startServer({ store, embedder: held, control }, 0);
});
after(async () => {
  release(embedder);
  await server.close();
  await new Promise<void>((resolve) => fixture.close(() => resolve()));
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function post(query: string, variables?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: server.port, method: 'POST', path: '/graphql', headers: { host: `127.0.0.1:${server.port}`, 'content-type': 'application/json', ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ query, variables }));
  });
}
const ok = async (query: string, variables?: unknown) => {
  const { body } = await post(query, variables);
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data;
};
const code = async (query: string, variables?: unknown) => (await post(query, variables)).body.errors?.[0]?.extensions?.code;

describe('the control plane', () => {
  it('reports the model download while the model is not ready', async () => {
    const { localStatus } = await ok('{ localStatus { articles fetching model { id state doneBytes totalBytes } ingest { feedsDone } feeds { total } } }');
    assert.deepEqual(localStatus.model, { id: embedder.model, state: 'downloading', doneBytes: 0, totalBytes: 100 });
    assert.equal(localStatus.ingest, null);
  });

  it('answers the search fields empty on an empty store while the model loads', async () => {
    const data = await ok('{ articleIdsForPersona(query: { topics: [{ text: "harbour" }], limitPerTopic: 5 }) { topicResults { articleIds } } searchNews(query: "harbour") { _id } searchNewsPage(query: "harbour") { hits { _id } nextCursor } }');
    assert.deepEqual(JSON.parse(JSON.stringify(data)), { articleIdsForPersona: { topicResults: [{ articleIds: [] }] }, searchNews: [], searchNewsPage: { hits: [], nextCursor: null } });
  });

  it('adds a feed by site address and fills its name and language from the feed, and lists it as not fetched', async () => {
    const { addFeed } = await ok('mutation($a: String!) { addFeed(address: $a) { url name languageCode status articles } }', { a: base });
    assert.deepEqual(addFeed, { url: `${base}/feed.xml`, name: 'Harbour Gazette', languageCode: 'en', status: 'not_fetched', articles: 0 });
    const { feeds } = await ok('{ feeds { url status articles } }');
    assert.deepEqual(feeds, [{ url: `${base}/feed.xml`, status: 'not_fetched', articles: 0 }]);
  });

  it('fills articles on ingestNow, then drops them on removeFeed', async () => {
    assert.deepEqual((await ok('mutation { ingestNow { queued running } }')).ingestNow, { queued: true, running: true });
    for (let i = 0; i < 100 && store.articleCount() === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(store.articleCount(), 3);
    const { feeds } = await ok('{ feeds { name status articles languageCode } }');
    assert.deepEqual(feeds, [{ name: 'Harbour Gazette', status: 'ok', articles: 3, languageCode: 'en' }]);
    // Queries that need the model now wait for it, and it is released here.
    release(embedder);
    const found = await ok('{ searchNews(query: "harbour story") { _id } }');
    assert.equal(found.searchNews.length, 3);
    const url = `${base}/feed.xml`;
    assert.equal((await ok('mutation($u: String!) { removeFeed(url: $u) }', { u: url })).removeFeed, true);
    assert.equal((await ok('mutation($u: String!) { removeFeed(url: $u) }', { u: url })).removeFeed, false);
    assert.equal(store.articleCount(), 0);
  });

  it('loads a starter set by selector and refuses all', async () => {
    assert.deepEqual((await ok('mutation { loadFeeds(only: ["country:GBR"]) { loaded created updated } }')).loadFeeds, { loaded: 1, created: 1, updated: 0 });
    assert.equal(await code('mutation { loadFeeds(only: ["all"]) { loaded } }'), 'FEEDS_CHOOSE');
    assert.equal(await code('mutation { loadFeeds(only: ["country:FRA"]) { loaded } }'), 'SELECTOR_INVALID');
    assert.equal((await ok('{ starterSets { selector publications } }')).starterSets[0].selector, 'language:en');
  });

  it('refuses an address it cannot use with a code', async () => {
    assert.equal(await code('mutation { addFeed(address: "ftp://example.test/rss") { id } }'), 'FEED_URL_INVALID');
    assert.equal(await code('mutation($a: String!) { addFeed(address: $a, countryCode: "uk") { id } }', { a: base }), 'FEED_URL_INVALID');
    assert.equal(await code('mutation { loadFeeds(only: []) { loaded } }'), 'FEEDS_CHOOSE');
    assert.doesNotMatch((await post('mutation { loadFeeds(only: []) { loaded } }')).body.errors[0].message, /--only/);
  });

  it('keeps a given name when the same feed is added again without one', async () => {
    const add = 'mutation($a: String!, $n: String) { addFeed(address: $a, name: $n) { name } }';
    assert.equal((await ok(add, { a: base, n: 'My Harbour' })).addFeed.name, 'My Harbour');
    assert.equal((await ok(add, { a: base })).addFeed.name, 'My Harbour');
    const profile = await ok('{ publicationProfile(name: "My Harbour") { sourceNames } }');
    assert.deepEqual(profile.publicationProfile.sourceNames, ['My Harbour']);
    await ok('mutation($u: String!) { removeFeed(url: $u) }', { u: `${base}/feed.xml` });
  });

  it('refuses requests from a web page', async () => {
    const { status } = await post('mutation { ingestNow { queued } }', undefined, { origin: 'https://evil.example.test' });
    assert.equal(status, 403);
  });

  it('answers NOT_IN_LOCAL_MODE for control fields without a control', async () => {
    const bare = await startServer({ store, embedder }, 0);
    try {
      const res = await fetch(`http://127.0.0.1:${bare.port}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ feeds { id } }' }) });
      assert.equal(((await res.json()) as any).errors[0].extensions.code, 'NOT_IN_LOCAL_MODE');
    } finally {
      await bare.close();
    }
  });
});

describe('progress reducers', () => {
  it('sums model files and takes the larger of known and registry totals', () => {
    let files = noteModelEvent(new Map(), { status: 'progress', file: 'a.onnx', loaded: 10, total: 40 });
    files = noteModelEvent(files, { status: 'progress', file: 'b.json', loaded: 5, total: 10 });
    assert.deepEqual(modelProgress('m', 'downloading', files), { id: 'm', state: 'downloading', doneBytes: 15, totalBytes: 50, message: null });
    assert.equal(modelProgress('m', 'downloading', files, 200).totalBytes, 200);
    files = noteModelEvent(files, { status: 'done', file: 'a.onnx' });
    assert.equal(modelProgress('m', 'loading', files).doneBytes, 45);
    assert.equal(modelProgress('m', 'downloading', new Map()).totalBytes, null);
  });

  it('follows an ingest run from start to end', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    let run = noteIngestEvent(null, { event: 'feed', feed: 'x', status: 'ok', new: 2, duplicates: 0 });
    assert.equal(run, null);
    run = noteIngestEvent(run, { event: 'ingest_start', run: 'r', feeds: 2 }, at);
    run = noteIngestEvent(run, { event: 'feed', feed: 'x', status: 'ok', new: 2, duplicates: 0 });
    assert.deepEqual(run, { startedAt: at.toISOString(), feedsTotal: 2, feedsDone: 1, articlesNew: 2 });
    assert.equal(noteIngestEvent(run, { event: 'ingest_end', run: 'r', feedsOk: 2, feedsFailed: 0, articlesNew: 2 }), null);
  });
});
