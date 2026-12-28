import { ConfigModule } from '@nestjs/config';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Logger, type INestApplicationContext } from '@nestjs/common';
import type { Connection } from 'mongoose';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SeedPlacesCommand } from '../../../apps/mera-scripts/src/commands/seed-places/seed-places.command';
import { SeedPlacesModule } from '../../../apps/mera-scripts/src/commands/seed-places/seed-places.module';

const SAMPLE = join(__dirname, '../../fixtures/places/cities-sample.txt');
const fixture = (name: string) =>
  join(__dirname, '../../fixtures/places', name);
const LOCAL = {
  file: fixture('local-cities.txt'),
  admin1File: fixture('local-admin1.txt'),
  alternateNamesFile: fixture('local-alternate-names.txt'),
};
const ATTRIBUTION =
  'Place names from GeoNames (https://www.geonames.org), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).';

describe('seed-places command', () => {
  let app: INestApplicationContext;
  let connection: Connection;
  let lines: string[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true }),
        MongooseModule.forRoot(process.env.MONGODB_URI!),
        SeedPlacesModule,
      ],
    }).compile();
    app = await moduleRef.init();
    connection = app.get<Connection>(getConnectionToken());
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    for (const c of await connection.db!.collections()) await c.deleteMany({});
    lines = [];
    const push = (m: unknown) => lines.push(String(m));
    Logger.overrideLogger({
      log: push,
      error: push,
      warn: push,
      debug: push,
      verbose: push,
    });
    jest.spyOn(console, 'log').mockImplementation(push);
  });

  afterEach(() => {
    Logger.overrideLogger(false);
    jest.restoreAllMocks();
  });

  const run = (options: Record<string, unknown>) =>
    app.get(SeedPlacesCommand).run([], options);
  const places = () => connection.collection('places');

  it('upserts the sample rows with search keys built', async () => {
    await run({ file: SAMPLE });

    expect(await places().countDocuments()).toBe(4);
    const row = await places().findOne({ normalized: 'testford' });
    expect(row).toMatchObject({
      city: 'Testford',
      countryCode: 'XX',
      population: 200000,
      latitude: 11.25,
    });
    expect(row!.search_keys).toEqual(
      expect.arrayContaining(['testford', 'testford-on-sea', 'port testford']),
    );
  });

  it('is safe to run twice', async () => {
    await run({ file: SAMPLE });
    const first = await places().find({}).sort({ normalized: 1 }).toArray();
    await run({ file: SAMPLE });
    const second = await places().find({}).sort({ normalized: 1 }).toArray();

    expect(second).toEqual(first);
  });

  it('writes nothing on --dry-run', async () => {
    await run({ file: SAMPLE, dryRun: true });
    expect(await places().countDocuments()).toBe(0);
  });

  it('honours --limit', async () => {
    await run({ file: SAMPLE, limit: 2 });
    expect(await places().countDocuments()).toBe(2);
  });

  it('fails on a missing file and writes nothing', async () => {
    await expect(run({ file: '/nonexistent/cities.txt' })).rejects.toThrow();
    await expect(run({})).rejects.toThrow(/--file/);
    expect(await places().countDocuments()).toBe(0);
  });

  it('skips rows that are not in the file format and counts them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'places-'));
    const bad = join(dir, 'bad.txt');
    writeFileSync(bad, 'not a places file\n\n1\t\t\t\n');
    await run({ file: bad });

    expect(await places().countDocuments()).toBe(0);
    expect(lines.join('\n')).toMatch(/parsed=0 skipped=2/);
  });

  it('prints counts and the attribution, and no place text', async () => {
    await run({ file: SAMPLE });
    const out = lines.join('\n');

    expect(out).toMatch(/parsed=4 skipped=0/);
    expect(out.split(ATTRIBUTION).length - 1).toBe(1);
    for (const text of ['Testville', 'Testford', 'Sampleton', 'Testbr'])
      expect(out.includes(text)).toBe(false);
  });

  it('stores local names in full with their word suffixes, then the region', async () => {
    await run(LOCAL);
    const names = async (normalized: string) =>
      (await places().findOne({ normalized }))!.local_names as string[];

    expect(await names('bhopal')).toEqual(['भोपाल', 'मध्य प्रदेश', 'प्रदेश']);
    expect(await names('new delhi')).toEqual(['नई दिल्ली', 'दिल्ली']);
    // Two characters are kept; historic, untagged, link and other-language
    // rows are not, nor is a name `search_keys` already holds.
    expect(await names('tokyo')).toEqual(['東京']);
    expect(await names('munich')).toEqual(['münchen', '慕尼黑']);
  });

  it('leaves local names alone without --alternate-names-file', async () => {
    await run(LOCAL);
    const before = await places().findOne({ normalized: 'bhopal' });
    await run({ file: LOCAL.file, admin1File: LOCAL.admin1File });
    const after = await places().findOne({ normalized: 'bhopal' });

    expect(before!.local_names).toContain('भोपाल');
    expect(after!.local_names).toEqual(before!.local_names);
  });

  it('adds no local names field without --alternate-names-file', async () => {
    await run({ file: LOCAL.file });
    const row = await places().findOne({ normalized: 'bhopal' });
    expect(row).not.toHaveProperty('local_names');
  });

  it("caps local names at 150, the town's own first", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'places-'));
    const many = join(dir, 'alternates.txt');
    const rows = (geonameId: number, prefix: string) =>
      Array.from(
        { length: 100 },
        (_, i) => `${i}\t${geonameId}\tde\t${prefix}${i}`,
      );
    // Region rows come first in the file, and still lose to the town's.
    writeFileSync(
      many,
      [...rows(9200001, 'region'), ...rows(9100001, 'town')].join('\n'),
    );
    await run({ ...LOCAL, alternateNamesFile: many });

    const row = await places().findOne({ normalized: 'bhopal' });
    const names = row!.local_names as string[];
    expect(names).toHaveLength(150);
    expect(names.filter((n) => n.startsWith('town'))).toHaveLength(100);
  });

  it('fails on a missing alternate names file and writes nothing', async () => {
    await expect(
      run({ ...LOCAL, alternateNamesFile: '/nonexistent/alt.txt' }),
    ).rejects.toThrow();
    expect(await places().countDocuments()).toBe(0);
  });
});
