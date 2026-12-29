import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadFeedList, starterSets } from '../src/feeds/catalog.ts';
import { discoverFeed } from '../src/feeds/discover.ts';
import { statusData } from '../src/feeds/status.ts';
import { parseAllowHosts } from '../src/ingest/shared.ts';
import { Store } from '../src/store/store.ts';

const LIST = fileURLToPath(new URL('./fixtures/cli/feeds.json', import.meta.url));
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Harbour Gazette</title><language>en</language>
<item><title>One</title><link>https://harbour.example.test/1</link><description>d</description></item></channel></rss>`;

let server: Server;
let base = '';
let hits: { path: string; at: number }[] = [];
const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => void>();
const send = (body: string, type: string) => (_: IncomingMessage, res: ServerResponse) => res.writeHead(200, { 'content-type': type }).end(body);

before(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? '/';
    hits.push({ path, at: Date.now() });
    const route = routes.get(path);
    if (!route) return void res.writeHead(404).end();
    route(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  hits = [];
  routes.clear();
});
const allowHosts = () => parseAllowHosts({ get: <T>() => new URL(base).host as T });

describe('feed discovery', () => {
  it('follows a page link with a relative href', async () => {
    routes.set('/', send('<html><head><link rel="alternate" type="application/rss+xml" href="/news/feed.xml"></head></html>', 'text/html'));
    routes.set('/news/feed.xml', send(RSS, 'application/rss+xml'));
    const found = await discoverFeed(base, { allowHosts: allowHosts(), gapMs: 0 });
    assert.deepEqual(found, { feedUrl: `${base}/news/feed.xml`, title: 'Harbour Gazette', language: 'en' });
  });

  it('tries the usual paths when the page links none', async () => {
    routes.set('/', send('<html><head></head></html>', 'text/html'));
    routes.set('/rss.xml', send(RSS, 'application/rss+xml'));
    const found = await discoverFeed(base, { allowHosts: allowHosts(), gapMs: 0 });
    assert.equal(found.feedUrl, `${base}/rss.xml`);
    assert.deepEqual(hits.map((h) => h.path), ['/', '/feed', '/rss', '/rss.xml']);
  });

  it('takes a feed address as it is', async () => {
    routes.set('/f', send(RSS, 'application/rss+xml'));
    assert.equal((await discoverFeed(`  ${base}/f `, { allowHosts: allowHosts(), gapMs: 0 })).feedUrl, `${base}/f`);
    assert.equal(hits.length, 1);
  });

  it('gives a bare host the https scheme', async () => {
    // The fixture server speaks plain http: an https request never reaches its handler and fails.
    routes.set('/', send(RSS, 'application/rss+xml'));
    await assert.rejects(discoverFeed(new URL(base).host, { allowHosts: allowHosts(), gapMs: 0 }), { code: 'feed_unreachable' });
    assert.equal(hits.length, 0);
  });

  it('refuses a scheme that is not http or https', async () => {
    await assert.rejects(discoverFeed('ftp://example.test/rss', {}), { code: 'feed_url_invalid' });
  });

  it('says so when nothing is found', async () => {
    routes.set('/', send('<html></html>', 'text/html'));
    await assert.rejects(discoverFeed(base, { allowHosts: allowHosts(), gapMs: 0 }), (e: Error & { code: string }) => {
      assert.equal(e.code, 'feed_not_found');
      assert.match(e.message, /^Mera News found no feed at 127\.0\.0\.1:\d+\. Paste the feed address if the site lists one\.$/);
      return true;
    });
  });

  it('refuses a private address that is not allowed, and says how to allow it', async () => {
    const host = new URL(base).host;
    await assert.rejects(discoverFeed(base, { gapMs: 0 }), {
      code: 'feed_refused',
      message: `Mera News does not fetch ${host}: it is on this computer or your own network. To allow it in a news store you run yourself, use mera-news-local config set feeds.allowHosts ${host}, then restart the store.`,
    });
    assert.equal(hits.length, 0);
  });

  it('spaces requests to one host by the gap', async () => {
    routes.set('/', send('<html></html>', 'text/html'));
    await assert.rejects(discoverFeed(base, { allowHosts: allowHosts(), gapMs: 60 }));
    for (let i = 1; i < hits.length; i++) assert.ok(hits[i]!.at - hits[i - 1]!.at >= 55, `request ${i} came too soon`);
  });
});

describe('the feed list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mera-news-local-feeds-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('loads a country and counts new feeds, and says which sets exist', () => {
    const store = new Store(join(dir, 'a.db'));
    const first = loadFeedList(store, { only: ['country:GBR'], file: LIST });
    assert.deepEqual(first, { loaded: 1, created: 1, updated: 0 });
    assert.deepEqual(loadFeedList(store, { only: ['country:gbr'], file: LIST }), { loaded: 1, created: 0, updated: 1 });
    assert.equal(statusData(store, join(dir, 'a.db')).feeds.total, 1);
    assert.throws(() => loadFeedList(store, { only: [], file: LIST }), { code: 'feeds_choose' });
    assert.throws(() => loadFeedList(store, { only: ['country:FRA'], file: LIST }), { code: 'selector_invalid' });
    assert.ok(loadFeedList(store, { only: ['all'], file: LIST }).warning);
    store.close();
  });

  it('lists starter sets by size, counting only usable feeds', () => {
    const sets = starterSets(LIST);
    assert.deepEqual(sets[0], { selector: 'language:en', kind: 'language', code: 'en', publications: 2 });
    assert.deepEqual(sets.slice(1).map((s) => s.selector).sort(), ['country:GBR', 'country:JPN', 'language:ja']);
    assert.ok(sets.slice(1).every((s) => s.publications === 1 && s.selector === `${s.kind}:${s.code}`));
  });

  it('counts a set as the publications its load takes', () => {
    const store = new Store(join(dir, 'b.db'));
    for (const set of starterSets(LIST)) assert.equal(loadFeedList(store, { only: [set.selector], file: LIST }).loaded, set.publications, set.selector);
    store.close();
  });

  it('offers one set per language and country, whatever the list calls it', () => {
    const file = join(dir, 'spellings.json');
    const pub = (name: string, language_code: string) => ({
      publication_name: name,
      publication_rss_feed_uris: [{ uri: `https://${encodeURIComponent(name)}.example.test/rss`, language_code }],
    });
    const codes = ['en', '\n\t EN \n', 'en_US', 'es', 'es_ES', 'spa', 'ger', 'nb', 'no', 'nag', 'urf', 'gp', 'the korea herald', 'ср'];
    writeFileSync(file, JSON.stringify({ GLOBAL: codes.map((c, i) => pub(`p${i}`, c)) }));
    const sets = starterSets(file);
    assert.deepEqual(
      sets.map((s) => `${s.selector} ${s.code} ${s.publications}`).sort(),
      ['country:WLD GLOBAL 14', 'language:de de 1', 'language:en en 3', 'language:es es 3', 'language:nag nag 1', 'language:no no 2', 'language:sr sr 1'],
    );
    const store = new Store(join(dir, 'c.db'));
    for (const set of sets) {
      assert.match(set.selector, /^(country:[A-Z]{3}|language:[a-z]{2,3}(-[A-Za-z0-9]{2,8})?)$/);
      assert.equal(loadFeedList(store, { only: [set.selector], file }).loaded, set.publications, set.selector);
    }
    // Stored as the code, not as the list spelled it.
    assert.deepEqual([...new Set(store.listFeeds().map((f) => f.feed_language_code))].sort(), ['de', 'en', 'es', 'nag', 'no', 'sr', null].sort());
    // The command's older spelling still loads.
    assert.equal(loadFeedList(store, { only: ['country:GLOBAL'], file }).loaded, 14);
    store.close();
  });
});
