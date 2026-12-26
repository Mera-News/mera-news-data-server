/**
 * Writes `libs/mera-shared/src/place/place-namesakes.ts`:
 * - town names that are also the name of an area the town is neither in nor
 *   beside. Vienne is a town near Lyon and a department around Poitiers.
 * - provinces with the name of their own country, and what else they are
 *   called. "Mexico" is the country, "Edomex" the province.
 *
 * Give it a folder with these files, unzipped, of
 * https://download.geonames.org/export/dump/ : cities15000.txt,
 * admin1CodesASCII.txt, admin2Codes.txt, countryInfo.txt and the country file
 * (MX.txt) of each such province; it stops at the first one that is missing.
 *   npx ts-node scripts/place-namesakes.ts <folder>
 *   npx prettier --write libs/mera-shared/src/place/place-namesakes.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldPlaceName } from '../libs/mera-shared/src/place/place-key';

const MIN_POPULATION = 15_000;
const MIN_POPULATION_FOR_ALT_NAMES = 50_000;
/**
 * An area whose nearest listed town is this close surrounds or borders the
 * town (Minsk 15 km, Sofia 44, Vientiane 108); the next is 133 km away.
 */
const BESIDE_KM = 120;
/** The alternate names `seed-places` stores. */
const ALT_NAME = /^[A-Za-z][A-Za-z .'-]{3,}$/;

const OUT = join(__dirname, '../libs/mera-shared/src/place/place-namesakes.ts');

type Point = [number, number];

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('Give the folder with the GeoNames files');

const rowsOf = (file: string) =>
  readFileSync(join(folder, file), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('\t'));

function km([lat1, lon1]: Point, [lat2, lon2]: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) *
      Math.cos(rad(lat2)) *
      Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

const regionRows = rowsOf('admin1CodesASCII.txt');
/** "MX" to "mexico". */
const countryName = new Map(
  rowsOf('countryInfo.txt').map((c) => [c[0], foldPlaceName(c[4])]),
);

/** Area code ("FR.75", "FR.75.86") to its name. */
const areaName = new Map<string, string>();
/** "FR|vienne" to the codes of the areas with that name. */
const areasNamed = new Map<string, Set<string>>();
for (const [code, name, ascii] of [
  ...regionRows,
  ...rowsOf('admin2Codes.txt'),
]) {
  areaName.set(code, ascii);
  for (const n of [name, ascii]) {
    const key = `${code.split('.')[0]}|${foldPlaceName(n)}`;
    areasNamed.set(key, (areasNamed.get(key) ?? new Set()).add(code));
  }
}

const towns = rowsOf('cities15000.txt')
  .map((c) => ({
    names: [c[1], c[2]],
    altNames: c[3].split(',').filter((n) => ALT_NAME.test(n)),
    at: [Number(c[4]), Number(c[5])] as Point,
    country: c[8],
    region: `${c[8]}.${c[10]}`,
    district: `${c[8]}.${c[10]}.${c[11]}`,
    population: Number(c[14]),
  }))
  .filter((t) => t.population >= MIN_POPULATION)
  .sort((a, b) => b.population - a.population);
type Town = (typeof towns)[number];

const townsIn = new Map<string, Point[]>();
for (const { region, district, at } of towns) {
  for (const code of [region, district]) {
    townsIn.set(code, [...(townsIn.get(code) ?? []), at]);
  }
}

function isNamesake(town: Town, key: string, isOwnName: boolean): boolean {
  // The section /panama/ is the country, not Panama City.
  if (!isOwnName && countryName.get(town.country) === key) return true;
  const codes = [...(areasNamed.get(`${town.country}|${key}`) ?? [])];
  const isFirstLevel = (code: string) => code.split('.').length === 2;
  // A code the list does not know says nothing, so the town keeps its name.
  const contains = (code: string) =>
    !areaName.has(town.region) ||
    code === town.region ||
    code === town.district ||
    (code.startsWith(`${town.region}.`) && !areaName.has(town.district)) ||
    (isFirstLevel(code) && !townsIn.has(code));
  // "Partido de Chacabuco" is the district of Chacabuco.
  const ownDistrict = ` ${foldPlaceName(areaName.get(town.district) ?? '')} `;
  if (isOwnName && ownDistrict.includes(` ${key} `)) return false;
  if (codes.some(contains)) return false;
  const elsewhere = codes.filter((c) => !c.startsWith(`${town.region}.`));
  // Only a town's own name can mean it from next door.
  const isBeside = (code: string) =>
    isOwnName &&
    (townsIn.get(code) ?? []).some((at) => km(at, town.at) <= BESIDE_KM);
  return elsewhere.length > 0 && !elsewhere.some(isBeside);
}

const namesakes: Record<string, Record<string, string>> = {};
// As in `PlaceNames`: a name is the biggest town's, own names before others.
const taken = new Set<string>();
for (const isOwnName of [true, false]) {
  for (const town of towns) {
    if (!isOwnName && town.population < MIN_POPULATION_FOR_ALT_NAMES) break;
    for (const name of isOwnName ? town.names : town.altNames) {
      const key = foldPlaceName(name);
      const id = `${town.country}|${key}`;
      if (key.length < 4 || taken.has(id)) continue;
      taken.add(id);
      if (!isNamesake(town, key, isOwnName)) continue;
      (namesakes[town.country] ??= {})[key] = foldPlaceName(
        areaName.get(town.district) ?? '',
      );
    }
  }
}

const countryNamed: Record<string, Record<string, string[]>> = {};
for (const [code, , ascii] of regionRows) {
  const [country, regionCode] = code.split('.');
  const key = foldPlaceName(ascii);
  if (key !== countryName.get(country) || !townsIn.has(code)) continue;
  // The only region is the country, and a town of that name comes first.
  if (regionRows.filter(([c]) => c.startsWith(`${country}.`)).length < 2) {
    continue;
  }
  const isSameName = (n: string) => foldPlaceName(n) === key;
  if (towns.some((t) => t.region === code && t.names.some(isSameName))) {
    continue;
  }
  const rows = rowsOf(`${country}.txt`);
  const namesOf = (row: string[]) =>
    [row[1], ...row[3].split(',')]
      .map((n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
      .filter((n) => ALT_NAME.test(n))
      .map(foldPlaceName);
  const ofCountry = new Set(
    rows.filter((r) => r[7].startsWith('PCL')).flatMap(namesOf),
  );
  const ofRegion = rows
    .filter((r) => r[7] === 'ADM1' && r[10] === regionCode)
    .flatMap(namesOf);
  (countryNamed[country] ??= {})[key] = [...new Set(ofRegion)]
    .filter((n) => n !== key && !ofCountry.has(n))
    .sort();
}

const sorted = <T>(o: Record<string, T>) =>
  Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1));
const quote = (s: string) => `'${s}'`;
const bodyOf = <T>(
  byCountry: Record<string, Record<string, T>>,
  valueOf: (value: T) => string,
) =>
  sorted(byCountry)
    .map(
      ([country, names]) =>
        `  ${country}: {\n${sorted(names)
          .map(
            ([name, value]) =>
              `    ${/^[a-z]+$/.test(name) ? name : quote(name)}: ${valueOf(value)},\n`,
          )
          .join('')}  },\n`,
    )
    .join('');
writeFileSync(
  OUT,
  `// Written by \`scripts/place-namesakes.ts\`; do not edit by hand.
/**
 * Town names that also name an area the town is neither in nor beside, or its
 * country, by country: the folded name, then the town's own district where it
 * is known.
 * Place names from GeoNames (https://www.geonames.org), licensed under CC BY
 * 4.0 (https://creativecommons.org/licenses/by/4.0/).
 */
export const PLACE_NAMESAKES: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
${bodyOf(namesakes, quote)}};

/**
 * Provinces with the name of their own country, by country: the folded name,
 * then the names that can only mean the province.
 */
export const COUNTRY_NAMED_REGIONS: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
${bodyOf(countryNamed, (names) => `[${names.map(quote).join(', ')}]`)}};
`,
);
