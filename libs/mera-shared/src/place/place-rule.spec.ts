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
  row('FR', 'Vienne', 'Auvergne-Rhone-Alpes', 32_293),
  row('FR', 'Poitiers', 'New Aquitaine', 85_960),
  row('FR', 'Paris', 'Ile-de-France', 2_138_551),
  row('ES', 'Madrid', 'Madrid', 3_255_944),
  row('NL', 'Groningen', 'Groningen', 244_807),
  row('BY', 'Minsk', 'Minsk City', 1_742_124),
  row('US', 'Washington', 'District of Columbia', 689_545),
  row('MX', 'Mexico City', 'Mexico City', 12_294_193, ['Mexico']),
  row('AR', 'Chacabuco', 'Buenos Aires', 46_440),
  row('MX', 'Toluca', 'Mexico', 223_876),
  row('PA', 'Panama City', 'Panama', 408_168, ['Panama']),
  row('US', 'Atlanta', 'Georgia', 520_070),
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

  describe('a town whose name is also an area elsewhere', () => {
    const vienne = (title: string, path?: string, description?: string) =>
      of(title, { cc: 'FR', path, description });
    const VIENNE = [
      'FR|auvergne rhone alpes|vienne',
      'FR|auvergne rhone alpes',
    ];

    it('leaves out stories of the department', () => {
      for (const [title, path, description] of [
        ['Craftsmanship in the Vienne: a mixed year', '/vienne/artisanat-1'],
        ['Events in the Vienne this weekend', '/centre-presse/animations-1'],
        ['Farci Poitevin finds a buyer', '/vienne/commune/dissay/farci-1'],
        [
          'Man struck by a train: traffic interrupted south of Poitiers',
          '/vienne/commune/liguge/train-1',
          'The accident happened at Ligugé station in Vienne.',
        ],
      ]) {
        expect(vienne(title, path, description)).toEqual([]);
      }
    });

    it('takes the town when its own region or district is named', () => {
      expect(vienne('Vienne bridge closed', '/isere/vienne/bridge')).toEqual(
        VIENNE,
      );
      expect(
        vienne(
          'Vienne bridge closed',
          undefined,
          'The Auvergne-Rhône-Alpes region pays for the repair.',
        ),
      ).toEqual(VIENNE);
    });

    it('never reads a bare region code as the region', () => {
      const coded = PlaceNames.fromRows([row('FR', 'Vienne', '84', 32_293)]);
      expect(
        placesOf(coded, {
          title: 'Fire in the Vienne: 84 people safe',
          countryCode: 'FR',
        }),
      ).toEqual([]);
    });

    it('takes the town when another of its names is used', () => {
      expect(of('Washington bridge closed', { cc: 'US' })).toEqual([]);
      expect(of('Washington, D.C. bridge closed', { cc: 'US' })).toEqual([
        'US|district of columbia|washington',
        'US|district of columbia',
      ]);
      expect(of('Bridge closed', { cc: 'MX', path: '/mexico/a' })).toEqual([]);
      expect(
        of('Mexico City bridge closed', { cc: 'MX', path: '/mexico/a' }),
      ).toEqual(['MX|mexico city|mexico city', 'MX|mexico city']);
    });

    it('keeps a town that is in the area or beside it', () => {
      for (const [cc, title, key] of [
        ['FR', 'Paris', 'FR|ile de france|paris'],
        ['ES', 'Madrid', 'ES|madrid|madrid'],
        ['NL', 'Groningen', 'NL|groningen|groningen'],
        ['BY', 'Minsk', 'BY|minsk city|minsk'],
        ['AR', 'Chacabuco', 'AR|buenos aires|chacabuco'],
      ]) {
        expect(of(`${title} bridge closed`, { cc })).toContain(key);
      }
    });
  });

  describe('a province with the name of its own country', () => {
    const mexico = (title: string, path?: string, description?: string) =>
      of(title, { cc: 'MX', path, description });

    it('leaves out national news', () => {
      expect(mexico('Mexico enters the top 15 economies')).toEqual([]);
      expect(mexico('Pope to visit Mexico', '/mexico/pope')).toEqual([]);
      expect(mexico('Mexico City bridge closed')).toEqual([
        'MX|mexico city|mexico city',
        'MX|mexico city',
      ]);
      expect(of('Ham prices rise', { cc: 'PA', path: '/panama/a' })).toEqual(
        [],
      );
    });

    it('takes the province by a clear name or by a town in it', () => {
      for (const title of [
        'Five mayors arrested in Edomex',
        'Estado de México closes a bridge',
        'State of Mexico closes a bridge',
      ]) {
        expect(mexico(title)).toEqual(['MX|mexico']);
      }
      expect(
        mexico('Mexico closes a bridge', undefined, 'The mayor of Toluca.'),
      ).toEqual(['MX|mexico']);
    });

    it('leaves a province with the name of another country as it is', () => {
      expect(of('Georgia judge voids a win', { cc: 'US' })).toEqual([
        'US|georgia',
      ]);
      for (const cc of ['GB', 'FR', 'GE']) {
        expect(of('Georgia votes today', { cc })).toEqual([]);
      }
    });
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
