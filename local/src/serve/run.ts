import type { Embedder } from '../embed/embedder.ts';
import type { IngestEvent } from '../ingest/ingest.ts';
import { writeLockHolder } from '../ingest/lock.ts';
import { StoreError, type Store } from '../store/store.ts';
import type { Control, IngestNowResult } from './control.ts';
import type { Context } from './graphql.ts';
import { DEFAULT_PORT, startServer } from './http.ts';
import { modelProgress, noteIngestEvent, noteModelEvent, type LocalIngestProgress, type ModelFileEvent, type ModelFiles } from './progress.ts';

export interface ServeOptions {
  store: Store;
  /** Builds the embedder, fetching the model when it is missing; runs after the server listens. */
  loadEmbedder: (onProgress: (event: ModelFileEvent) => void) => Promise<Embedder>;
  /** The model the loader is expected to give, for progress before it has: its id and download size. */
  model: { id: string; downloadBytes?: number };
  /** Runs one ingest with the loaded embedder, reporting through `onEvent`. */
  ingest: (embedder: Embedder, onEvent: (event: IngestEvent) => void) => Promise<unknown>;
  port?: number;
  /** Minutes between ingests; without it, ingests run only when asked. */
  every?: number;
  /** The control plane's settings; without them the control fields are not served. */
  control?: { dbPath: string; allowHosts: string[]; feedFile?: string };
  onEvent: (event: Record<string, unknown>) => void;
  /** Resolves when the server should stop; default a stop signal or the parent dropping its IPC channel. */
  until?: Promise<void>;
}

const stopSignal = () =>
  new Promise<void>((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
    // Started by a parent with an IPC channel: stop when it disconnects or goes away.
    if (process.connected) process.once('disconnect', () => resolve());
  });

/**
 * Serves the store on 127.0.0.1 at once, loads the model in the background, and runs
 * ingests one at a time: `every` minutes after the last one, at start when that time has
 * passed, and when asked.
 */
export async function runServe(options: ServeOptions): Promise<void> {
  const { store, onEvent } = options;
  const until = options.until ?? stopSignal();
  let stopping = false;
  const stopped = until.then(() => {
    stopping = true;
    return null;
  });

  // The model: loading until it resolves and matches the store, failed with a message otherwise.
  let files: ModelFiles = new Map();
  let state: 'loading' | 'ready' | 'failed' = 'loading';
  let message: string | null = null;
  let modelId = options.model.id;
  let embedder!: Promise<Embedder>;
  // Replaced by load() in the same tick the server starts listening, before any request is read.
  const context: Context = { store, embedder: new Promise<Embedder>(() => undefined) };
  const load = () => {
    files = new Map();
    state = 'loading';
    message = null;
    embedder = options
      .loadEmbedder((event) => {
        files = noteModelEvent(files, event);
      })
      .then((e) => {
        store.assertEmbeddingModel({ id: e.model, dims: e.dims });
        modelId = e.model;
        state = 'ready';
        onEvent({ event: 'model_ready', model: e.model });
        return e;
      })
      .catch((error: unknown) => {
        state = 'failed';
        message = (error as Error).message;
        onEvent({ event: 'model_error', code: (error as { code?: string }).code ?? 'error', message });
        throw error;
      });
    embedder.catch(() => undefined);
    context.embedder = embedder;
  };

  // The ingest queue: one run at a time; requests during a run make one more run after it.
  let ingest: LocalIngestProgress | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  // A timer holds at most 24.8 days; a longer one would fire at once, over and over.
  const everyMs = options.every ? Math.min(options.every * 60_000, 2 ** 31 - 1) : null;
  let timer: NodeJS.Timeout | undefined;
  const runOnce = async () => {
    const e = await Promise.race([embedder, stopped]);
    if (!e || stopping) return;
    await options.ingest(e, (event) => {
      ingest = noteIngestEvent(ingest, event);
      onEvent({ ...event });
    });
  };
  const kick = () => {
    // Once stopping, no new run starts: the stop awaits only the run already under way.
    if (stopping) return;
    if (running) {
      again = true;
      return;
    }
    clearTimeout(timer);
    // A failed model is loaded again once for each new run.
    if (state === 'failed') load();
    running = (async () => {
      do {
        again = false;
        try {
          await runOnce();
        } catch (error) {
          onEvent({ event: 'ingest_error', message: (error as Error).message });
        } finally {
          ingest = null;
        }
      } while (again && !stopping);
    })().finally(() => {
      running = null;
      if (everyMs !== null && !stopping) timer = setTimeout(kick, everyMs);
    });
  };

  if (options.control) {
    const { dbPath, allowHosts, feedFile } = options.control;
    const control: Control = {
      store,
      dbPath,
      allowHosts,
      feedFile,
      ingestNow(): IngestNowResult {
        if (!running && writeLockHolder(dbPath) !== null) {
          throw new StoreError('store_busy', 'Another Mera News process is fetching feeds into this store now. Try again when it finishes.', 'mera-news-local status');
        }
        kick();
        return { queued: true, running: true };
      },
      progress: () => {
        const downloading = state === 'loading' && [...files.values()].some((f) => f.total > 0 && f.loaded < f.total);
        return {
          model: modelProgress(modelId, downloading ? 'downloading' : state, files, options.model.downloadBytes ?? 0, message),
          ingest,
        };
      },
    };
    context.control = control;
  }

  const server = await startServer(context, options.port ?? DEFAULT_PORT);
  onEvent({ event: 'serve_start', url: `http://127.0.0.1:${server.port}/graphql`, port: server.port, every: options.every ?? null });
  load();

  if (everyMs !== null) {
    const last = store.lastFullFetchAt();
    const age = last ? Date.now() - Date.parse(last) : Infinity;
    // A restart soon after a fetch asks no publisher again. A time ahead of the clock is no answer.
    if (age >= 0 && age < everyMs) timer = setTimeout(kick, everyMs - age);
    else kick();
  }

  await stopped;
  clearTimeout(timer);
  await running;
  await server.close();
  onEvent({ event: 'serve_stop' });
}
