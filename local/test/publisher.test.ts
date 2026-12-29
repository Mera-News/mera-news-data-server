// Which publisher an article is served under: a feed that collects links from other sites names
// each outside link by the site it opens; every other feed keeps its own name.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createFakeEmbedder } from '../src/embed/fake.ts';
import { buildLocalSchema, runQuery } from '../src/serve/graphql.ts';
import { searchArticles } from '../src/serve/retrieval.ts';
import { Store } from '../src/store/store.ts';

const dir = mkdtempSync(join(tmpdir(), 'mera-news-local-publisher-'));
const schema = buildLocalSchema();
const embedder = createFakeEmbedder(8);
let store: Store;

interface Added {
  publisherId: string;
  ids: string[];
}
const feeds: Record<string, Added> = {};

async function add(name: string, feedUrl: string, links: string[]) {
  const { id } = store.upsertFeed({ feedUrl, publicationName: name, publicationUrl: null, countryCode: null, feedLanguageCode: 'en', publisher: { name, countryCode: null, websiteUrl: null } });
  const vectors = await embedder.embedPassages(links.map((_, i) => `${name} report ${i}`));
  const written = store.writeFeedFetch(
    id,
    links.map((link, i) => ({
      articleUrl: link,
      fingerprint: link,
      copyKeys: [],
      title: `${name} report ${i}`,
      description: null,
      imageUrl: null,
      languageCode: 'en',
      pubDate: new Date(Date.now() - i * 1000).toISOString(),
      vector: vectors[i]!,
    })),
    { at: new Date().toISOString(), status: 'ok' },
    null,
  );
  feeds[name] = { publisherId: store.listFeeds().find((f) => f.id === id)!.publisher_id, ids: written.inserted.map((a) => a.id) };
}

const many = (n: number, url: (i: number) => string) => Array.from({ length: n }, (_, i) => url(i));

before(async () => {
  store = new Store(join(dir, 'news.db'));
  store.assertEmbeddingModel({ id: embedder.model, dims: embedder.dims });
  await add('Link Board', 'https://news.board.example/rss', [
    'https://www.morningpost.test/a',
    'https://blog.digest.test/a',
    'https://forum.talk.test/a',
    'https://code.forge.test/a',
    'https://daily.example.org/a',
    'https://weekly.example.net/a',
    'https://news.board.example/item?id=1',
    'https://www.morningpost.test/b',
  ]);
  await add('Island Broadcasting', 'https://feeds.island.co.uk/news/rss.xml', [
    ...many(10, (i) => `https://www.island.com/news/${i}`),
    ...many(8, (i) => `https://www.island.co.uk/news/${i}`),
    'https://sport.island.co.uk/1',
  ]);
  await add('Relayed Times', 'https://feeds.relay.test/times', many(8, (i) => `https://www.times.test/${i}`));
  await add('Quiet Weekly', 'https://quiet.test/feed', [
    ...many(20, (i) => `https://quiet.test/${i}`),
    ...many(5, (i) => `https://stray${i}.test/x`),
  ]);
});
after(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function ask<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const { result } = await runQuery(schema, { store, embedder }, { query, variables });
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  // As a client reads it: graphql answers with objects that have no prototype.
  return JSON.parse(JSON.stringify(result.data)) as T;
}

/** Each article of a feed: the link's host and the publisher name the by-ids answer gives it. */
async function served(name: string): Promise<[string, string][]> {
  const data = await ask<any>('query($ids: [ID!]!) { articlesForTopicsByIds(articleIds: $ids) { articles { article_url publication_name } } }', { ids: feeds[name]!.ids });
  return data.articlesForTopicsByIds.articles.map((a: any) => [new URL(a.article_url).hostname, a.publication_name]);
}

const PAGE = 'articles { _id article_url publicationSource { _id newsPublisherId publication_name } publicationSourceId }';

describe('the publisher an article is served under', () => {
  it('names a collected link by the site it opens, and a link on the feed’s own site by the feed', async () => {
    for (const [host, publisher] of await served('Link Board')) {
      assert.equal(publisher, host === 'news.board.example' ? 'Link Board' : host.replace(/^www\./, ''));
    }
  });

  it('keeps the name of a publication whose links use its other domain, another host, or stray outside', async () => {
    for (const name of ['Island Broadcasting', 'Relayed Times', 'Quiet Weekly']) {
      assert.deepEqual([...new Set((await served(name)).map(([, publisher]) => publisher))], [name]);
    }
  });

  it('agrees in newest articles, one article and search', async () => {
    const newest = await ask<any>(`{ articlesForCountry(first: 100) { ${PAGE} } }`);
    const post = newest.articlesForCountry.articles.find((a: any) => a.article_url === 'https://www.morningpost.test/a');
    assert.equal(post.publicationSource.publication_name, 'morningpost.test');
    assert.notEqual(post.publicationSource.newsPublisherId, feeds['Link Board']!.publisherId);
    assert.equal(post.publicationSource._id, post.publicationSourceId);
    const one = await ask<any>('query($id: ID!) { articleById(id: $id) { publicationSource { publication_name newsPublisherId } } }', { id: post._id });
    assert.deepEqual(one.articleById.publicationSource, { publication_name: 'morningpost.test', newsPublisherId: post.publicationSource.newsPublisherId });
    const { hits } = await searchArticles(store, embedder, 'Link Board report 0', { limit: 25 });
    assert.equal(hits.find((h) => h.articleUrl === 'https://www.morningpost.test/a')!.publicationName, 'morningpost.test');
  });

  it('has a publication page for a linked site, found by its name', async () => {
    const { publicationProfile: p } = await ask<any>('{ publicationProfile(name: "morningpost.test") { newsPublisherId name homepageUrl sourceNames } }');
    assert.equal(p.name, 'morningpost.test');
    assert.equal(p.homepageUrl, 'https://morningpost.test');
    assert.deepEqual(p.sourceNames, ['morningpost.test']);
    const again = await ask<any>('query($id: ID!) { publicationProfile(newsPublisherId: $id) { name } }', { id: p.newsPublisherId });
    assert.equal(again.publicationProfile.name, 'morningpost.test');

    const page = await ask<any>(`query($id: ID!) { articlesForPublisher(newsPublisherId: $id) { ${PAGE} } }`, { id: p.newsPublisherId });
    assert.deepEqual(page.articlesForPublisher.articles.map((a: any) => [a.article_url, a.publicationSource.publication_name]), [
      ['https://www.morningpost.test/a', 'morningpost.test'],
      ['https://www.morningpost.test/b', 'morningpost.test'],
    ]);
    const sources = await ask<any>('query($id: ID!) { publicationSourcesForNewsPublisher(publisherId: $id) { publicationSources { publication_name newsPublisherId } } }', { id: p.newsPublisherId });
    assert.deepEqual(sources.publicationSourcesForNewsPublisher.publicationSources, [{ publication_name: 'morningpost.test', newsPublisherId: p.newsPublisherId }]);
    // A site an ordinary publication strays to is not a publisher of its own.
    assert.equal((await ask<any>('{ publicationProfile(name: "stray0.test") { name } }')).publicationProfile, null);
  });

  it('lists linked sites among the publishers a search finds', async () => {
    const names = async (query: string) =>
      (await ask<any>('query($q: String!) { searchPublishers(query: $q) { publishers { name matchingSources { publication_name } } } }', { q: query })).searchPublishers.publishers;
    assert.deepEqual(await names('MorningPost'), [{ name: 'morningpost.test', matchingSources: [{ publication_name: 'morningpost.test' }] }]);
    assert.deepEqual((await names('island')).map((p: any) => p.name), ['Island Broadcasting']);
  });
});
