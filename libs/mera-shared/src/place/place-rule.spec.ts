import type { PlaceRow } from '../enrichment/place-gazetteer';
import { LazyPlaceNames, PlaceNames, placesOf } from './place-rule';

const row = (
  countryCode: string,
  city: string,
  region: string,
  population: number,
  alt_names?: string[],
): PlaceRow => ({
  city,
  normalized: city.toLowerCase(),
  region,
  countryCode,
  population,
  alt_names,
});

const names = PlaceNames.fromRows([
  row('NL', 'Deventer', 'Overijssel', 100_000),
  row('NL', 'Zwolle', 'Overijssel', 130_000, ['Zwollum']),
  row('NL', 'Utrecht', 'Utrecht', 360_000),
  row('DE', 'Koeln', 'North Rhine-Westphalia', 1_000_000),
  row('DE', 'Halle', 'Saxony-Anhalt', 230_000),
  row('DE', 'Dresden', 'Saxony', 550_000),
  row('FR', 'Nice', 'Provence', 340_000),
  row('GB', 'Leeds', 'England', 500_000),
  row('GB', 'Dundee', 'Scotland', 150_000),
]);

const of = (
  title: string,
  opts: { description?: string; path?: string; cc?: string } = {},
) =>
  placesOf(names, {
    title,
    description: opts.description,
    url: opts.path ? `https://example.test${opts.path}` : null,
    countryCode: opts.cc ?? 'NL',
  });

const DEVENTER = ['NL|overijssel|deventer', 'NL|overijssel'];

describe('placesOf', () => {
  it('takes a town that has a section and is named in the text', () => {
    expect(of('Bridge closed', { path: '/deventer/bridge' })).toEqual([
      'NL|overijssel',
    ]);
    expect(
      of('Bridge closed', {
        description: 'The bridge in Deventer is shut.',
        path: '/news/deventer-news/bridge',
      }),
    ).toEqual(DEVENTER);
  });

  it('takes the one town a headline names, not two', () => {
    expect(of('Deventer bridge closed')).toEqual(DEVENTER);
    expect(of('Deventer and Zwolle share a bridge')).toEqual([]);
  });

  it('refuses a headline town when another town has the section', () => {
    expect(of('Deventer bridge closed', { path: '/zwolle/bridge' })).toEqual(
      [],
    );
  });

  it('never reads the last part of an address as a section', () => {
    expect(of('Bridge closed', { path: '/news/deventer' })).toEqual([]);
  });

  it('asks for a section when the town is a common word', () => {
    expect(of('Nice new bridge', { cc: 'FR' })).toEqual([]);
    expect(of('Nice bridge', { cc: 'FR', path: '/nice/bridge' })).toEqual([
      'FR|provence|nice',
      'FR|provence',
    ]);
  });

  it('reads only the own name in the text, and a capital one', () => {
    expect(of('Zwollum bridge closed')).toEqual([]);
    expect(of('deventer bridge closed')).toEqual([]);
  });

  it('knows a usual English spelling', () => {
    expect(of('Cologne bridge closed', { cc: 'DE' })).toEqual([
      'DE|north rhine westphalia|koeln',
      'DE|north rhine westphalia',
    ]);
  });

  it('reads the longest region name first', () => {
    expect(of('Saxony-Anhalt passes a budget', { cc: 'DE' })).toEqual([
      'DE|saxony anhalt',
    ]);
  });

  it('keeps a region that is also a town name as the town', () => {
    expect(of('Utrecht bridge closed')).toEqual([
      'NL|utrecht|utrecht',
      'NL|utrecht',
    ]);
  });

  it('gives only the region for a section alone', () => {
    expect(of('Bridge closed', { path: '/zwolle/bridge' })).toEqual([
      'NL|overijssel',
    ]);
  });

  it('leaves out sport', () => {
    expect(of('Deventer striker scores twice')).toEqual([]);
    expect(of('Deventer wins', { path: '/sport/deventer-wins' })).toEqual([]);
  });

  it('counts only towns of the publication country', () => {
    expect(of('Deventer bridge closed', { cc: 'DE' })).toEqual([]);
  });

  it('gives an English town its town key only, a Scottish one both', () => {
    expect(of('Leeds bridge closed', { cc: 'GB' })).toEqual([
      'GB|england|leeds',
    ]);
    expect(of('Dundee bridge closed', { cc: 'GB' })).toEqual([
      'GB|scotland|dundee',
      'GB|scotland',
    ]);
  });

  it('treats a missing or broken address as none', () => {
    for (const url of [undefined, 'not an address', 'http://[']) {
      expect(
        placesOf(names, {
          title: 'Deventer bridge closed',
          url,
          countryCode: 'NL',
        }),
      ).toEqual(DEVENTER);
    }
    expect(of('Deventer bridge closed', { path: '/%E0%A4%A/x' })).toEqual(
      DEVENTER,
    );
  });

  it('loads the names once and retries after a failure', async () => {
    let calls = 0;
    const lazy = new LazyPlaceNames(() => {
      calls++;
      return calls === 1
        ? Promise.reject(new Error('down'))
        : Promise.resolve([]);
    });
    await expect(lazy.get()).rejects.toThrow('down');
    await lazy.get();
    await lazy.get();
    expect(calls).toBe(2);
  });
});
