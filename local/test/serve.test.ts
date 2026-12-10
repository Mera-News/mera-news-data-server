import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFakeEmbedder } from '../src/embed/fake.ts';
import { MAX_REQUEST_BYTES, startServer, type RunningServer } from '../src/serve/http.ts';
import { runServe } from '../src/serve/run.ts';
import { Store } from '../src/store/store.ts';

const dir = mkdtempSync(join(tmpdir(), 'mera-news-local-serve-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const embedder = createFakeEmbedder(8);
let store: Store;
let server: RunningServer;

before(async () => {
  store = new Store(join(dir, 'news.db'));
  store.assertEmbeddingModel({ id: embedder.model, dims: embedder.dims });
  server = await startServer({ store, embedder }, 0);
});
after(async () => {
  await server.close();
  store.close();
});

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(options: { method?: string; path?: string; host?: string; headers?: Record<string, string>; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: options.method ?? 'POST',
        path: options.path ?? '/graphql',
        headers: { host: options.host ?? `127.0.0.1:${server.port}`, 'content-type': 'application/json', ...options.headers },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(options.body ?? JSON.stringify({ query: '{ allCountries }' }));
  });
}

describe('the local GraphQL endpoint', () => {
  it('listens on 127.0.0.1 only', () => {
    assert.equal((server.server.address() as AddressInfo).address, '127.0.0.1');
  });

  it('answers a plain POST from this machine, by address or by localhost, with no CORS headers', async () => {
    for (const host of [`127.0.0.1:${server.port}`, `localhost:${server.port}`]) {
      const reply = await send({ host });
      assert.equal(reply.status, 200);
      assert.deepEqual(JSON.parse(reply.body), { data: { allCountries: [] } });
      assert.equal(Object.keys(reply.headers).some((h) => h.startsWith('access-control-')), false);
    }
  });

  it('refuses another Host, as a page on a rebinding domain would send', async () => {
    const reply = await send({ host: `evil.example.test:${server.port}` });
    assert.equal(reply.status, 403);
    assert.equal((await send({ host: `127.0.0.1:${server.port + 1}` })).status, 403);
  });

  it('refuses any request that carries an Origin', async () => {
    assert.equal((await send({ headers: { origin: 'https://evil.example.test' } })).status, 403);
    assert.equal((await send({ headers: { origin: 'null' } })).status, 403);
  });

  it('takes GraphQL only as a JSON POST', async () => {
    assert.equal((await send({ method: 'GET', path: '/graphql?query=%7BallCountries%7D' })).status, 405);
    assert.equal((await send({ headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await send({ headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await send({ body: 'not json' })).status, 400);
  });

  it('refuses a body over the limit', async () => {
    assert.equal((await send({ body: JSON.stringify({ query: `{ allCountries } #${'x'.repeat(MAX_REQUEST_BYTES)}` }) })).status, 413);
  });

  it('answers introspection, which a pod uses to check the schema', async () => {
    const reply = await send({ body: JSON.stringify({ query: '{ __schema { queryType { name } } }' }) });
    assert.deepEqual(JSON.parse(reply.body).data, { __schema: { queryType: { name: 'Query' } } });
  });

  it('refuses a query deeper than the full server allows', async () => {
    const deep = `{ __schema { types { fields { type { ofType { ofType { ofType { ofType { ofType { ofType { ofType { ofType { name } } } } } } } } } } } } }`;
    const reply = await send({ body: JSON.stringify({ query: deep.replace('__schema', 'articlesForCountry').replace('types', 'articles { publicationSource') + ' }' }) });
    assert.equal(reply.status, 400);
  });

  it('answers health on GET, with the same Host and Origin checks', async () => {
    assert.equal((await send({ method: 'GET', path: '/health/ready' })).status, 200);
    assert.equal((await send({ method: 'GET', path: '/health/ready', headers: { origin: 'https://evil.example.test' } })).status, 403);
  });
});

const post = (port: number, query: string) =>
  fetch(`http://127.0.0.1:${port}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) }).then(
    (r) => r.json() as Promise<{ data?: any; errors?: { extensions: { code: string } }[] }>,
  );

/** Starts runServe on a fresh store and resolves once it listens. */
async function serveOn(name: string, options: Partial<Parameters<typeof runServe>[0]> = {}) {
  const own = new Store(join(dir, name));
  let stop!: () => void;
  const until = new Promise<void>((resolve) => (stop = resolve));
  const events: Record<string, unknown>[] = [];
  let listening!: (port: number) => void;
  const port = new Promise<number>((resolve) => (listening = resolve));
  const done = runServe({
    store: own,
    loadEmbedder: async () => embedder,
    model: { id: embedder.model },
    ingest: async () => undefined,
    port: 0,
    control: { dbPath: join(dir, name), allowHosts: [] },
    until,
    ...options,
    onEvent: (e) => {
      events.push(e);
      if (e.event === 'serve_start') listening(e.port as number);
    },
  });
  const finished = done.finally(() => own.close());
  return { own, events, port: await port, finished, stop: async () => (stop(), await finished) };
}

describe('serve', () => {
  it('runs an ingest at start and again after the interval, and stops cleanly', async () => {
    let runs = 0;
    let second!: () => void;
    const twice = new Promise<void>((resolve) => (second = resolve));
    const s = await serveOn('every.db', {
      every: 0.001,
      ingest: async () => {
        if (++runs === 2) second();
      },
    });
    await twice;
    await s.stop();
    assert.ok(runs >= 2);
    assert.deepEqual(s.events.map((e) => e.event).filter((e) => e !== 'model_ready'), ['serve_start', 'serve_stop']);
  });

  it('answers before the model has loaded, and reports the model loading then ready', async () => {
    let release!: (e: typeof embedder) => void;
    const loading = new Promise<typeof embedder>((resolve) => (release = resolve));
    const s = await serveOn('early.db', { loadEmbedder: () => loading, model: { id: 'fake-8', downloadBytes: 1000 } });
    try {
      const early = await post(s.port, '{ allCountries searchNews(query: "harbour") { _id } localStatus { model { id state totalBytes } } }');
      assert.deepEqual(early.data, { allCountries: [], searchNews: [], localStatus: { model: { id: 'fake-8', state: 'loading', totalBytes: 1000 } } });
      release(embedder);
      await loading;
      await new Promise((r) => setImmediate(r));
      assert.equal((await post(s.port, '{ localStatus { model { state } } }')).data.localStatus.model.state, 'ready');
    } finally {
      await s.stop();
    }
  });

  it('marks the model failed when it does not match the store, and loads it again on the next ingest', async () => {
    const pre = new Store(join(dir, 'wrong.db'));
    pre.assertEmbeddingModel({ id: embedder.model, dims: embedder.dims });
    pre.close();
    let loads = 0;
    let ran!: () => void;
    const ingested = new Promise<void>((resolve) => (ran = resolve));
    const s = await serveOn('wrong.db', {
      loadEmbedder: async () => (++loads === 1 ? createFakeEmbedder(16) : embedder),
      ingest: async (e) => {
        assert.equal(e.model, 'fake-8');
        ran();
      },
    });
    try {
      await new Promise((r) => setImmediate(r));
      const failed = (await post(s.port, '{ localStatus { model { state message } } }')).data.localStatus.model;
      assert.equal(failed.state, 'failed');
      assert.match(failed.message, /fake-8/);
      await post(s.port, 'mutation { ingestNow { queued } }');
      await ingested;
      assert.equal(loads, 2);
      assert.equal((await post(s.port, '{ localStatus { model { state } } }')).data.localStatus.model.state, 'ready');
    } finally {
      await s.stop();
    }
  });

  it('coalesces ingest requests made during a run into one more run', async () => {
    let runs = 0;
    let open!: () => void;
    let gate = new Promise<void>((resolve) => (open = resolve));
    const s = await serveOn('queue.db', {
      ingest: async () => {
        runs++;
        await gate;
      },
    });
    try {
      for (let i = 0; i < 3; i++) assert.deepEqual((await post(s.port, 'mutation { ingestNow { queued running } }')).data, { ingestNow: { queued: true, running: true } });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(runs, 1);
      const first = open;
      gate = Promise.resolve();
      first();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(runs, 2);
    } finally {
      await s.stop();
    }
  });

  it('starts no ingest for a request that arrives while it is stopping', async () => {
    let runs = 0;
    const s = await serveOn('late.db', { ingest: async () => void runs++ });
    // The model has loaded, so only the stop can keep a late run from starting.
    await new Promise((r) => setImmediate(r));
    const body = JSON.stringify({ query: 'mutation { ingestNow { queued } }' });
    const req = request({ host: '127.0.0.1', port: s.port, method: 'POST', path: '/graphql', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
    const reply = new Promise<void>((resolve, reject) => {
      req.on('response', (res) => res.resume().on('end', resolve));
      req.on('error', reject);
    });
    req.write(body.slice(0, 5));
    // Let the server read the start of the request before the stop begins.
    await new Promise((r) => setTimeout(r, 30));
    const stopping = s.stop();
    // The rest arrives once the stop has begun; the server waits for it before closing.
    setTimeout(() => req.end(body.slice(5)), 30);
    await reply;
    await stopping;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 0);
  });

  it('refuses ingestNow with STORE_BUSY while another process holds the write lock', async () => {
    const s = await serveOn('busy.db');
    try {
      writeFileSync(join(dir, 'busy.db.lock'), `${process.ppid}\n`);
      const reply = await post(s.port, 'mutation { ingestNow { queued } }');
      assert.equal(reply.errors?.[0]?.extensions.code, 'STORE_BUSY');
    } finally {
      rmSync(join(dir, 'busy.db.lock'), { force: true });
      await s.stop();
    }
  });

  it('a forked child serving the store exits 0 when its parent disconnects', async () => {
    const script = `
      import { runServe } from './src/serve/run.ts';
      import { Store } from './src/store/store.ts';
      import { createFakeEmbedder } from './src/embed/fake.ts';
      const store = new Store(process.env.SERVE_DB);
      await runServe({ store, loadEmbedder: async () => createFakeEmbedder(8), model: { id: 'fake-8' }, ingest: async () => undefined, port: 0, onEvent: (e) => process.stderr.write(JSON.stringify(e) + '\\n') });
      store.close();`;
    const child = spawn(process.execPath, ['--import', './scripts/register.mjs', '--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, SERVE_DB: join(dir, 'child.db') },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let err = '';
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    await new Promise<void>((resolve, reject) => {
      child.stderr!.on('data', (c) => {
        err += c;
        if (err.includes('"serve_start"')) resolve();
      });
      void exited.then(() => reject(new Error(`exited early: ${err}`)));
    });
    child.disconnect();
    assert.equal(await exited, 0, err);
    assert.match(err, /"serve_stop"/);
  });
});
