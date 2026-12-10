// Pure reducers behind the control plane's progress fields: the model download as
// the model library reports it, and an ingest run as the ingest library reports it.
import type { IngestEvent } from '../ingest/ingest.ts';

export interface LocalModelProgress {
  id: string;
  state: 'downloading' | 'loading' | 'ready' | 'failed';
  doneBytes: number;
  totalBytes: number | null;
  message: string | null;
}

export interface LocalIngestProgress {
  startedAt: string;
  feedsTotal: number;
  feedsDone: number;
  articlesNew: number;
}

export interface ModelFileEvent {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
}

/** Bytes seen so far for each file of the model, keyed by file name. */
export type ModelFiles = ReadonlyMap<string, { loaded: number; total: number }>;

/** Folds one library event into the per-file bytes. Events without a file change nothing. */
export function noteModelEvent(files: ModelFiles, event: ModelFileEvent): ModelFiles {
  if (!event.file) return files;
  const known = files.get(event.file);
  const next = new Map(files);
  if (event.status === 'progress') {
    next.set(event.file, { loaded: event.loaded ?? known?.loaded ?? 0, total: event.total ?? known?.total ?? 0 });
  } else if (event.status === 'done' && known) {
    next.set(event.file, { loaded: known.total, total: known.total });
  } else if (event.status === 'initiate' && !known) {
    next.set(event.file, { loaded: 0, total: 0 });
  }
  return next;
}

/** `downloadBytes` is the registry's size for the model; the larger of it and the known totals is the total. */
export function modelProgress(
  id: string,
  state: LocalModelProgress['state'],
  files: ModelFiles,
  downloadBytes = 0,
  message: string | null = null,
): LocalModelProgress {
  let done = 0;
  let known = 0;
  for (const f of files.values()) {
    done += f.loaded;
    known += f.total;
  }
  const total = Math.max(known, downloadBytes);
  return { id, state, doneBytes: done, totalBytes: total > 0 ? total : null, message };
}

/** The run under way after one more ingest event; null when none is, or when the event ends it. */
export function noteIngestEvent(current: LocalIngestProgress | null, event: IngestEvent, now = new Date()): LocalIngestProgress | null {
  if (event.event === 'ingest_start') return { startedAt: now.toISOString(), feedsTotal: event.feeds, feedsDone: 0, articlesNew: 0 };
  if (event.event === 'ingest_end' || !current) return null;
  return { ...current, feedsDone: current.feedsDone + 1, articlesNew: current.articlesNew + event.new };
}
