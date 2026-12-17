import { PlaceGazetteer, type PlaceRow } from '../enrichment/place-gazetteer';
import { urlPlace } from './url-place';

const rows: PlaceRow[] = [
  {
    city: 'Rajkot',
    region: 'Gujarat',
    countryCode: 'IN',
    population: 1_300_000,
    geonameId: 1258847,
  },
  {
    city: 'New Delhi',
    region: 'Delhi',
    countryCode: 'IN',
    population: 300_000,
  },
  {
    city: 'Kraków',
    normalized: 'krakow',
    region: 'Lesser Poland',
    countryCode: 'PL',
    population: 800_000,
  },
  {
    city: 'Reading',
    region: 'England',
    countryCode: 'GB',
    population: 200_000,
  },
];
const gaz = PlaceGazetteer.fromRows(rows);

describe('urlPlace', () => {
  it('reads the city after a city marker', () => {
    expect(
      urlPlace(
        'https://timesofindia.indiatimes.com/city/rajkot/man-held-for-fraud/articleshow/1234.cms',
        'IND',
        gaz,
      ),
    ).toEqual({
      city: 'rajkot',
      region: 'gujarat',
      countryCode: 'IN',
      geonameId: 1258847,
      source: 'url',
    });
  });

  it('keeps the city over the region before it', () => {
    expect(
      urlPlace(
        'https://www.bhaskar.com/local/gujarat/rajkot/news/some-story-1234.html',
        'IND',
        gaz,
      ),
    ).toMatchObject({ city: 'rajkot', countryCode: 'IN', source: 'url' });
  });

  it('takes a region when no city follows the marker', () => {
    expect(
      urlPlace('https://example.test/local/gujarat/news/x.html', 'IND', gaz),
    ).toEqual({ countryCode: 'IN', region: 'gujarat', source: 'url' });
  });

  it('turns hyphens into spaces and folds accents', () => {
    expect(
      urlPlace('https://example.test/city/new-delhi/story', 'IND', gaz),
    ).toMatchObject({ city: 'new delhi' });
    expect(
      urlPlace('https://example.test/regio/krakow/story', 'POL', gaz),
    ).toMatchObject({ city: 'krakow', countryCode: 'PL' });
  });

  it('never makes a place of a word that is not one', () => {
    expect(urlPlace('https://example.test/city/news/x', 'IND', gaz)).toBeNull();
  });

  it('skips a stoplisted name', () => {
    expect(
      urlPlace('https://example.test/local/reading/x', 'GBR', gaz),
    ).toBeNull();
  });

  it('skips a city in another country than the publication', () => {
    expect(
      urlPlace('https://example.test/city/rajkot/x', 'PAK', gaz),
    ).toBeNull();
  });

  it('needs a whole-segment marker, a known country and a valid address', () => {
    expect(
      urlPlace('https://example.test/cityrajkot/x', 'IND', gaz),
    ).toBeNull();
    expect(urlPlace('https://example.test/rajkot/x', 'IND', gaz)).toBeNull();
    expect(
      urlPlace('https://example.test/city/rajkot/x', 'GLOBAL', gaz),
    ).toBeNull();
    expect(
      urlPlace('https://example.test/city/rajkot/x', null, gaz),
    ).toBeNull();
    expect(urlPlace('not a url', 'IND', gaz)).toBeNull();
  });
});

describe('PlaceGazetteer.strictLookup', () => {
  it('answers only a real city or region of that country', () => {
    expect(gaz.strictLookup('Rajkot', 'IN')).toMatchObject({ city: 'rajkot' });
    expect(gaz.strictLookup('Gujarat', 'IN')).toEqual({
      countryCode: 'IN',
      region: 'gujarat',
    });
    expect(gaz.strictLookup('news', 'IN')).toBeNull();
    expect(gaz.strictLookup('Rajkot', 'PK')).toBeNull();
  });
});
