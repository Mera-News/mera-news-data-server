export interface OffsetCursor {
  offset: number;
  builtAt?: string;
}

/**
 * Encode an offset-based cursor. The materialized editions (and a publisher's
 * cached top-headline list) are ordered arrays, so paging is a simple offset — the keyset cursors in `@mera/shared` are
 * sort-key-shaped and don't fit, hence this tiny local codec. Only a
 * per-headline cursor carries `builtAt`; `pageInfo` cursors never do, so
 * shipped clients keep paging across a rebuild.
 */
export function encodeOffsetCursor(
  offset: number,
  builtAt?: Date | null,
): string {
  const payload: OffsetCursor = builtAt
    ? { offset, builtAt: new Date(builtAt).toISOString() }
    : { offset };
  return Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64');
}

/** Decode an offset cursor. Returns null on any malformed/invalid input. */
export function decodeOffsetCursor(cursor: string): OffsetCursor | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64').toString('utf-8'),
    ) as { offset?: unknown; builtAt?: unknown };
    if (
      typeof parsed.offset === 'number' &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0 &&
      (parsed.builtAt === undefined || typeof parsed.builtAt === 'string')
    ) {
      return parsed.builtAt === undefined
        ? { offset: parsed.offset }
        : { offset: parsed.offset, builtAt: parsed.builtAt };
    }
    return null;
  } catch {
    return null;
  }
}
