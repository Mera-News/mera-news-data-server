import fs from 'fs';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import {
  hoursAgo,
  seedArticle,
  seedCluster,
  seedSource,
  type SeededSource,
} from '../support/fixtures';

const MARKER = 'zq7marker41';

type Page = {
  articlesForPlace: {
    articles: { _id: string }[];
    levels: string[];
    pageInfo: { endCursor: string | null; hasNextPage: boolean };
  };
};

const QUERY = `query($cc: String!, $region: String, $city: String, $first: Int, $after: String) {
  articlesForPlace(countryCode: $cc, region: $region, city: $city, first: $first, after: $after) {
    articles { _id }
    levels
    pageInfo { endCursor hasNextPage }
  }
}`;

const DEVENTER = { cc: 'NL', region: 'Overijssel', city: 'Deventer' };
const TOWN = ['NL|overijssel|deventer', 'NL|overijssel'];
const PROVINCE = ['NL|overijssel'];

/**
 * Everything the Nest logger, stdout, stderr and writes straight to descriptors 1 and 2 receive
 * until `restore()`. The request logger writes to the descriptor, not through `process.stdout`.
 */
function captureLogs() {
  const lines: string[] = [];
  const push = (...args: unknown[]) => {
    lines.push(
      args
        .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' '),
    );
  };
  Logger.overrideLogger({
    log: push,
    error: push,
    warn: push,
    debug: push,
    verbose: push,
    fatal: push,
  });
  const out = jest.spyOn(process.stdout, 'write').mockImplementation((c) => {
    push(String(c));
    return true;
  });
  const err = jest.spyOn(process.stderr, 'write').mockImplementation((c) => {
    push(String(c));
    return true;
  });
  const realWriteSync = fs.writeSync;
  const fdWrite = jest.spyOn(fs, 'writeSync').mockImplementation(((
    fd: number,
    chunk: unknown,
    ...rest: unknown[]
  ) => {
    if (fd !== 1 && fd !== 2) {
      return (realWriteSync as (...a: unknown[]) => number)(fd, chunk, ...rest);
    }
    push(String(chunk));
    return Buffer.byteLength(String(chunk));
  }) as typeof fs.writeSync);
  const realWrite = fs.write;
  const fdWriteAsync = jest.spyOn(fs, 'write').mockImplementation(((
    fd: number,
    ...rest: unknown[]
  ) => {
    if (fd !== 1 && fd !== 2) {
      return (realWrite as (...a: unknown[]) => void)(fd, ...rest);
    }
    push(String(rest[0]));
    const done = rest[rest.length - 1];
    if (typeof done === 'function') {
      (done as (e: null, n: number) => void)(
        null,
        Buffer.byteLength(String(rest[0])),
      );
    }
  }) as unknown as typeof fs.write);
  return {
    lines,
    restore() {
      fdWriteAsync.mockRestore();
      out.mockRestore();
      err.mockRestore();
      fdWrite.mockRestore();
      Logger.overrideLogger(false);
    },
  };
}

describe('articlesForPlace', () => {
  let api: NewsApi;
  let source: SeededSource;

  beforeAll(async () => {
    api = await bootNewsApi({ env: { LOG_LEVEL: 'info' } });
    await api.connection.model('NewsArticle').init();
  });
  afterAll(() => api.close());
  beforeEach(async () => {
    await api.resetDb();
    await (api.app.get(CACHE_MANAGER) as { clear(): Promise<unknown> }).clear();
    source = await seedSource(api.connection);
  });

  const at = (
    hours: number,
    places: string[],
    more: { insecure?: boolean; overrides?: Record<string, unknown> } = {},
  ) =>
    seedArticle(api.connection, {
      source,
      createdAt: hoursAgo(hours),
      insecure: more.insecure,
      overrides: { places, ...more.overrides },
    });

  async function ask(variables: Record<string, unknown>) {
    const res = await api.gql<Page>(QUERY, variables);
    expect(res.body.errors).toBeUndefined();
    const page = res.body.data!.articlesForPlace;
    return {
      ids: page.articles.map((a) => a._id),
      levels: page.levels,
      ...page.pageInfo,
    };
  }

  it('lists the town, then the province, and pages across the join', async () => {
    const t = [await at(1, TOWN), await at(2, TOWN), await at(3, TOWN)];
    const p = [await at(0.5, PROVINCE), await at(4, PROVINCE)];
    const all = [...t, ...p].map(String);

    const whole = await ask(DEVENTER);
    expect(whole.ids).toEqual(all);
    expect(whole.levels).toEqual(['CITY', 'CITY', 'CITY', 'REGION', 'REGION']);
    expect(whole.hasNextPage).toBe(false);

    const paged: string[] = [];
    const levels: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 4; i++) {
      const page = await ask({ ...DEVENTER, first: 2, after });
      paged.push(...page.ids);
      levels.push(...page.levels);
      after = page.endCursor;
      if (!page.hasNextPage) break;
    }
    expect(paged).toEqual(all);
    expect(levels).toEqual(whole.levels);
    const bad = await api.gql(QUERY, { ...DEVENTER, after: 'nonsense' });
    expect(bad.body.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
  });

  it("lists a province's stories alone when no town is asked, sharing its cache", async () => {
    await at(1, TOWN);
    await at(2, PROVINCE);
    await at(49, PROVINCE);
    const set = jest.spyOn(
      api.app.get(CACHE_MANAGER) as { set(k: string): Promise<unknown> },
      'set',
    );
    const vars = { cc: 'NL', region: 'Overijssel' };

    const whole = await ask(vars);
    expect(whole.ids).toHaveLength(2);
    expect(whole.levels).toEqual(['REGION', 'REGION']);
    expect((await ask({ ...vars, city: ' ' })).ids).toEqual(whole.ids);

    const first = await ask({ ...vars, first: 1 });
    const second = await ask({ ...vars, first: 1, after: first.endCursor });
    expect([...first.ids, ...second.ids]).toEqual(whole.ids);
    expect(second.hasNextPage).toBe(false);

    await ask(DEVENTER);
    expect(set.mock.calls.map((c) => c[0]).sort()).toEqual([
      'place-top:NL|overijssel',
      'place-top:NL|overijssel|deventer',
    ]);
    set.mockRestore();
  });

  it('shows a story once, under the town', async () => {
    const key = new Types.ObjectId();
    const town = await at(3, TOWN, { overrides: { story_key: key } });
    await at(1, PROVINCE, { overrides: { story_key: key } });
    const clustered = await at(4, TOWN);
    const copy = await at(2, PROVINCE);
    await seedCluster(api.connection, [clustered, copy]);
    const other = await at(5, PROVINCE);

    const page = await ask(DEVENTER);
    expect(page.ids).toEqual([clustered, town, other].map(String));
    expect(page.levels).toEqual(['CITY', 'CITY', 'REGION']);
  });

  it('takes whichever part has stories, and answers empty when neither has', async () => {
    const province = await at(1, PROVINCE);
    expect(await ask(DEVENTER)).toMatchObject({
      ids: [String(province)],
      levels: ['REGION'],
    });

    const lone = await at(1, ['SG||singapore']);
    expect(
      await ask({ cc: 'SG', region: null, city: 'Singapore' }),
    ).toMatchObject({ ids: [String(lone)], levels: ['CITY'] });

    const town = await at(1, ['NL|utrecht|zeist']);
    expect(
      await ask({ cc: 'NL', region: 'Utrecht', city: 'Zeist' }),
    ).toMatchObject({ ids: [String(town)], levels: ['CITY'] });

    for (const none of [
      { cc: 'NL', region: 'Zeeland', city: 'Goes' },
      { cc: 'NL', city: 'Nowhere' },
    ]) {
      expect(await ask(none)).toEqual({
        ids: [],
        levels: [],
        endCursor: null,
        hasNextPage: false,
      });
    }
  });

  it('shows no national story, nothing old or insecure and no namesake abroad', async () => {
    const own = await at(1, TOWN);
    await at(1, ['NL|zeeland']);
    await at(1, []);
    await at(49, TOWN);
    await at(1, TOWN, { insecure: true });
    await at(1, ['US|overijssel|deventer', 'US|overijssel']);

    expect((await ask(DEVENTER)).ids).toEqual([String(own)]);
  });

  it('leaves England out as a province', async () => {
    const leeds = await at(1, ['GB|england|leeds']);
    await at(1, ['GB|england']);

    expect(
      await ask({ cc: 'GB', region: 'England', city: 'Leeds' }),
    ).toMatchObject({ ids: [String(leeds)], levels: ['CITY'] });
  });

  it('puts the last 24h before older stories that more publications carry', async () => {
    const fresh = await at(20, TOWN);
    const older = await at(30, TOWN);
    await seedCluster(api.connection, [older], { clusterSize: 9 });

    expect((await ask(DEVENTER)).ids).toEqual([fresh, older].map(String));
  });

  it('ranks from the index alone', async () => {
    await at(1, TOWN);
    await at(2, PROVINCE);
    const db = api.connection.db!;
    await db.command({ profile: 2 });
    try {
      await ask(DEVENTER);
      await db.command({ profile: 0 });
      const ranking = await db
        .collection('system.profile')
        .find({ 'command.pipeline.0.$match.places': { $exists: true } })
        .toArray();
      expect(ranking.map((r) => r.docsExamined)).toEqual([0, 0]);
      expect(ranking.map((r) => r.planSummary)).toEqual([
        expect.stringContaining('places: 1'),
        expect.stringContaining('places: 1'),
      ]);
    } finally {
      await db.command({ profile: 0 });
      await db.collection('system.profile').drop();
    }
  });

  it('caches by the place alone and never an empty list', async () => {
    const set = jest.spyOn(
      api.app.get(CACHE_MANAGER) as { set(k: string): Promise<unknown> },
      'set',
    );
    const vars = { cc: 'NL', region: MARKER, city: MARKER };
    await ask(vars);
    expect(set).not.toHaveBeenCalled();

    await at(1, [`NL|${MARKER}|${MARKER}`, `NL|${MARKER}`]);
    expect((await ask(vars)).ids).toHaveLength(1);
    expect(set.mock.calls.map((c) => c[0]).sort()).toEqual([
      `place-top:NL|${MARKER}`,
      `place-top:NL|${MARKER}|${MARKER}`,
    ]);
    set.mockRestore();
  });

  it('refuses a bad place and logs no place text either way', async () => {
    await at(1, [`NL|${MARKER}|${MARKER}`]);
    const bad = [
      { cc: MARKER, city: MARKER },
      { cc: 'NL', city: MARKER.repeat(10) },
      { cc: 'NL', city: MARKER, region: MARKER.repeat(10) },
      { cc: 'NL', city: '123' },
      { cc: 'NL' },
      { cc: 'NL', city: '  ' },
      { cc: 'NL', region: '03' },
      { cc: 'GB', region: 'England' },
      { cc: MARKER, region: MARKER },
      { cc: 'NL', region: MARKER.repeat(10) },
    ];
    const capture = captureLogs();
    try {
      expect(
        (await ask({ cc: 'NL', region: MARKER, city: MARKER })).ids,
      ).toHaveLength(1);
      for (const variables of bad) {
        const res = await api.gql(QUERY, variables);
        expect(res.body.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
        expect(res.body.errors?.[0].message).not.toContain(MARKER);
      }
      // The logger writes after the response is sent.
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      capture.restore();
    }

    expect(
      capture.lines.filter((l) => l.includes('"/graphql')).length,
    ).toBeGreaterThanOrEqual(bad.length + 1);
    expect(capture.lines.filter((l) => l.includes(MARKER))).toEqual([]);
  });
});
