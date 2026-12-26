/**
 * Which towns and provinces a story is news of, from its English headline and
 * description and its address. The word lists and patterns are measured
 * against labelled stories: change them only with a new measurement.
 */
import type { PlaceRow } from '../enrichment/place-gazetteer';
import {
  cityKey,
  foldPlaceName,
  isBareRegionCode,
  regionKey,
} from './place-key';
import { COUNTRY_NAMED_REGIONS, PLACE_NAMESAKES } from './place-namesakes';
import { PLACE_SPELLINGS } from './place-spellings';

const MIN_POPULATION_FOR_ALT_NAMES = 50_000;

/** Town names that are common words: these need a section in the address. */
// prettier-ignore
const STOP = new Set(
  'mobile split bath reading deal march nice victoria university independence liberty union progress hope mercedes santa san saint city north south east west central new prince president commerce republic police media of the and june july may august orange sale best mansfield lincoln york hamilton darwin wellington jackson florence regina laval carmen roma kent essex delta ocean temple marina'.split(' '),
);

const SPORT_PATH =
  /\/(sports?|sporten?|cricket|football|voetbal|soccer|desporto|futebol|fussball|sportnieuws|bundesliga|ipl|nba|nfl|rugby|basketball|college|deportes|esportes?|liga[^/]*)[/-]/i;
const SPORT_HOST =
  /(sport|cricket|football|voetbal|futebol|fussball|soccer|rugby|ojogo|abola|record\.pt|zerozero|kicker|goal\.com|espn)/i;
const SPORT_WORD =
  /(?<![\p{L}\p{N}_])(coach|striker|midfielder|goalkeeper|Premier League|Bundesliga|Eredivisie|Primeira Liga|IPL|Ranji|wicket|batter|innings|matchday|FC|SC|quarterback|touchdown|Champions League|Europa League|World Cup|defender|winger|kick-?off|half-?time|penalty shoot|T20|ODI|tournament|marathon|league match|semi-?finals?|playoffs?|basketball|rebounds|football|soccer|rugby|cricket|tennis|hockey|championship)(?![\p{L}\p{N}_])/iu;
const OTHER_SECTION =
  /\/(entertainment|entertenment|entertanment|bollywood|hollywood|tollywood|sandalwood|kollywood|manoranjan|cinema|movies?|movie-news|film|films|celebrit[^/]*|showbiz|ott|tv|television|web-series|lifestyle|horoscope|astrology|markets?|beursnieuws|recipes?)\//i;
const SECTION =
  /^(?:news |local |city |lokales |nieuws |noticias )?(.*?)(?: news| city| local| area| crime| metro| stadt)?$/;
const WORD =
  /[\p{L}\p{N}\u0900-\u0963\u0966-\u109f]+(?:['\u2019][\p{L}\p{N}]+)?/gu;

interface Town {
  /** The folded `normalized` name, for the STOP list. */
  name: string;
  region: string | null;
  city: string;
  /** Its own district, set only when a name of it is in `namesakes`. */
  district?: string;
}

interface Country {
  /** A town's own names: what headline and description are read for. */
  own: Map<string, Town>;
  /** Other names, read only in address sections. */
  alt: Map<string, Town>;
  /** Names that are also an area elsewhere: alone they do not mean the town. */
  namesakes: Readonly<Record<string, string>>;
  /** Folded region name to the name as the list has it, longest first. */
  regions: Map<string, string>;
  /** Regions named as their country, with the names only they have. */
  countryNamed: Readonly<Record<string, readonly string[]>>;
}

export class PlaceNames {
  private constructor(private readonly countries: Map<string, Country>) {}

  static fromRows(rows: PlaceRow[]): PlaceNames {
    const countries = new Map<string, Country>();
    const sorted = rows
      .filter((r) => r.city && r.countryCode)
      .sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
    const biggest = new Map<string, PlaceRow>();

    for (const row of sorted) {
      let country = countries.get(row.countryCode);
      if (!country) {
        country = {
          own: new Map(),
          alt: new Map(),
          namesakes: PLACE_NAMESAKES[row.countryCode] ?? {},
          regions: new Map(),
          countryNamed: COUNTRY_NAMED_REGIONS[row.countryCode] ?? {},
        };
        countries.set(row.countryCode, country);
      }
      if (!row.region || isBareRegionCode(row.region)) continue;
      const key = foldPlaceName(row.region);
      if (!biggest.has(`${row.countryCode}|${key}`)) {
        biggest.set(`${row.countryCode}|${key}`, row);
      }
      if (key.length < 5) continue;
      for (const name of [key, ...(country.countryNamed[key] ?? [])]) {
        country.regions.set(name, row.region);
      }
    }
    for (const country of countries.values()) {
      country.regions = new Map(
        [...country.regions].sort((a, b) => b[0].length - a[0].length),
      );
    }

    /** A region beats a smaller town of its name. */
    const regionWins = (key: string, row: PlaceRow) =>
      countries.get(row.countryCode)!.regions.has(key) &&
      biggest.get(`${row.countryCode}|${key}`) !== row &&
      (row.population ?? 0) <= 500_000;

    const towns = new Map<PlaceRow, Town>();
    const byName = new Map<string, Town>();
    for (const row of sorted) {
      const normalized = row.normalized || row.city;
      const town: Town = {
        name: foldPlaceName(normalized),
        region: row.region ?? null,
        city: normalized,
      };
      towns.set(row, town);
      const id = `${row.countryCode}|${normalized.toLowerCase()}`;
      if (!byName.has(id)) byName.set(id, town);
      const { own } = countries.get(row.countryCode)!;
      for (const n of [row.city, normalized]) {
        const key = foldPlaceName(n);
        if (key.length < 4 || own.has(key) || regionWins(key, row)) continue;
        own.set(key, town);
      }
    }
    for (const row of sorted) {
      if ((row.population ?? 0) < MIN_POPULATION_FOR_ALT_NAMES) continue;
      const { alt } = countries.get(row.countryCode)!;
      for (const n of row.alt_names ?? []) {
        const key = foldPlaceName(n);
        // eslint-disable-next-line no-control-regex
        const ascii = /^[\x00-\x7f]*$/;
        const allCaps = n === n.toUpperCase() && n !== n.toLowerCase();
        if (
          (ascii.test(key) && key.length < 4) ||
          key.length < 2 ||
          /^\d+$/.test(key) ||
          (ascii.test(n) && allCaps) ||
          alt.has(key) ||
          regionWins(key, row)
        ) {
          continue;
        }
        alt.set(key, towns.get(row)!);
      }
    }
    for (const [cc, spellings] of Object.entries(PLACE_SPELLINGS)) {
      for (const [spelling, name] of Object.entries(spellings)) {
        const town = byName.get(`${cc}|${name}`);
        if (town) countries.get(cc)!.own.set(spelling, town);
      }
    }
    for (const { own, alt, namesakes } of countries.values()) {
      for (const [name, district] of Object.entries(namesakes)) {
        const town = own.get(name) ?? alt.get(name);
        if (town) town.district = district;
      }
    }
    return new PlaceNames(countries);
  }

  country(countryCode: string): Country | undefined {
    return this.countries.get(countryCode);
  }
}

/** A capital first letter, or a script that has none. */
function looksLikeName(word: string): boolean {
  const c = String.fromCodePoint(word.codePointAt(0)!);
  if (c.toLowerCase() !== c.toUpperCase()) return c === c.toUpperCase();
  return c.charCodeAt(0) > 127;
}

/**
 * Towns named in a text, longest name first, up to four words. A name that can
 * only mean the town also puts it in `sure`.
 */
function townsIn(
  text: string,
  { own, namesakes }: Country,
  sure: Set<Town>,
): Town[] {
  const words = text.match(WORD) ?? [];
  const folded = words.map(foldPlaceName);
  const out: Town[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let size = Math.min(4, words.length - i); size > 0; size--) {
      const name = folded.slice(i, i + size).join(' ');
      const town = own.get(name);
      if (town && looksLikeName(words[i])) {
        if (!(name in namesakes)) sure.add(town);
        if (!out.includes(town)) out.push(town);
        i += size - 1;
        break;
      }
    }
  }
  return out;
}

function regionsIn(
  text: string,
  { regions, own, countryNamed }: Country,
  isMeant: (region: string) => boolean,
): string[] {
  let rest = ` ${foldPlaceName(text)} `;
  const out: string[] = [];
  for (const [key, name] of regions) {
    if (!rest.includes(` ${key} `) || own.has(key)) continue;
    rest = rest.replaceAll(` ${key} `, ' | ');
    if (key in countryNamed && !isMeant(name)) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

function sectionTowns(
  path: string,
  { own, alt, namesakes }: Country,
  sure: Set<Town>,
): Town[] {
  const find = (key: string) => {
    const town = own.get(key) ?? alt.get(key);
    if (town && !(key in namesakes)) sure.add(town);
    return town;
  };
  const out: Town[] = [];
  // The last segment is the headline, never a section.
  for (const raw of path.split('/').filter(Boolean).slice(0, -1)) {
    const segment = foldPlaceName(
      raw.replace(/(%[0-9a-f]{2})+/gi, (m) =>
        Buffer.from(m.replaceAll('%', ''), 'hex').toString('utf8'),
      ),
    );
    const town = find(segment) ?? find(SECTION.exec(segment)?.[1] ?? '');
    if (town && !out.includes(town)) out.push(town);
  }
  return out;
}

function addressOf(url: string | null | undefined) {
  try {
    const { pathname, host } = new URL(url ?? '');
    return { path: pathname, host };
  } catch {
    return { path: '', host: '' };
  }
}

/** The `places` keys of a story: its towns, then its provinces. */
export function placesOf(
  names: PlaceNames,
  article: {
    title: string;
    description?: string | null;
    url?: string | null;
    countryCode: string;
  },
): string[] {
  const { title, countryCode } = article;
  const description = article.description ?? '';
  const country = names.country(countryCode);
  if (!country) return [];
  const { path, host } = addressOf(article.url);
  if (
    SPORT_PATH.test(`${path}/`) ||
    OTHER_SECTION.test(`${path}/`) ||
    SPORT_HOST.test(host) ||
    SPORT_WORD.test(`${title} ${description}`)
  ) {
    return [];
  }

  const sure = new Set<Town>();
  const inTitle = townsIn(title, country, sure);
  const inText = [...inTitle, ...townsIn(description, country, sure)];
  const sections = sectionTowns(path, country, sure);

  const all = ` ${foldPlaceName(`${title} ${description} ${path}`)} `;
  const says = (name: string) => all.includes(` ${name} `);
  const saysRegion = (region: string) => {
    const key = foldPlaceName(region);
    return (country.countryNamed[key] ?? [key]).some(says);
  };
  /** Sure of the town, or its own region or district is named as well. */
  const isMeant = (town: Town) =>
    sure.has(town) ||
    (!!town.region &&
      !isBareRegionCode(town.region) &&
      saysRegion(town.region)) ||
    (!!town.district && says(town.district));
  const named = regionsIn(
    title,
    country,
    (region) =>
      saysRegion(region) || [...sure].some((town) => town.region === region),
  );

  const found = sections.filter((town) => inText.includes(town));
  const [only] = inTitle;
  if (
    inTitle.length === 1 &&
    !found.includes(only) &&
    sections.every((town) => town === only) &&
    !STOP.has(only.name)
  ) {
    found.push(only);
  }
  const towns = found.filter(isMeant);

  const regions = towns.map((town) => town.region);
  if (
    !found.length &&
    sections.length === 1 &&
    !named.length &&
    inText.every((town) => town === sections[0]) &&
    isMeant(sections[0])
  ) {
    regions.push(sections[0].region);
  }
  if (named.length === 1) regions.push(named[0]);

  return [
    ...new Set([
      ...towns.map((town) => cityKey(countryCode, town.region, town.city)),
      ...regions.flatMap((region) => regionKey(countryCode, region) ?? []),
    ]),
  ];
}

/** DI token for the worker's shared `LazyPlaceNames`. */
export const PLACE_NAMES = 'PLACE_NAMES';

/** Builds the names once, on first use. A failed load is not kept. */
export class LazyPlaceNames {
  private pending: Promise<PlaceNames> | null = null;

  constructor(private readonly loadRows: () => Promise<PlaceRow[]>) {}

  get(): Promise<PlaceNames> {
    this.pending ??= this.loadRows()
      .then((rows) => PlaceNames.fromRows(rows))
      .catch((err: unknown) => {
        this.pending = null;
        throw err;
      });
    return this.pending;
  }
}
