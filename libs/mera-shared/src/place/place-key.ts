/**
 * The one spelling of a place in an article's `places`, shared by the code that
 * writes it and the code that looks it up.
 */

const NOT_WORD = /[^\p{L}\p{N}\u0900-\u0963\u0966-\u109f]+/gu;
const PLAIN: Record<string, string> = {
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ı: 'i',
  ß: 's',
};

/** Accents off, lower case, every other sign a space, single spaces. */
export function foldPlaceName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[øØłŁđĐıß]/g, (c) => PLAIN[c])
    .toLowerCase()
    .replace(NOT_WORD, ' ')
    .trim();
}

/** A region a place list could not name is left as its code ("60", "ENG"). */
export function isBareRegionCode(region: string): boolean {
  return /^[A-Z0-9]{1,4}$/.test(region);
}

function regionName(region: string | null | undefined): string {
  return region && !isBareRegionCode(region) ? foldPlaceName(region) : '';
}

export function regionKey(
  countryCode: string,
  region?: string | null,
): string | null {
  const name = regionName(region);
  // England holds nearly all British towns, so it is the national part, which
  // has its own tab, not a province.
  if (!name || (countryCode === 'GB' && name === 'england')) return null;
  return `${countryCode}|${name}`;
}

export function cityKey(
  countryCode: string,
  region: string | null | undefined,
  city: string,
): string {
  return `${countryCode}|${regionName(region)}|${foldPlaceName(city)}`;
}
