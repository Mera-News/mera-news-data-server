import { BadRequestException } from '@nestjs/common';

/** The reader's language as the app sends it: a base tag of two or three letters. Null when absent or empty. */
export function parseReaderLanguage(
  value: string | null | undefined,
): string | null {
  if (value == null || value.trim() === '') return null;
  const tag = value.trim().toLowerCase();
  if (!/^[a-z]{2,3}$/.test(tag)) {
    throw new BadRequestException(
      'language must be a base language tag of two or three letters',
    );
  }
  return tag;
}

/** The most countries a reader may send. */
export const MAX_READER_COUNTRIES = 10;

/**
 * The reader's countries as the app sends them: alpha-3 codes, at most
 * MAX_READER_COUNTRIES. Null when absent or empty. A refusal names the limit,
 * never the value.
 */
export function parseReaderCountries(
  values: readonly string[] | null | undefined,
): ReadonlySet<string> | null {
  if (values == null || values.length === 0) return null;
  if (values.length > MAX_READER_COUNTRIES) {
    throw new BadRequestException(
      `countries takes at most ${MAX_READER_COUNTRIES} codes`,
    );
  }
  const codes = new Set<string>();
  for (const value of values) {
    const code = value.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) {
      throw new BadRequestException(
        'countries must be alpha-3 country codes of three letters',
      );
    }
    codes.add(code);
  }
  return codes;
}
