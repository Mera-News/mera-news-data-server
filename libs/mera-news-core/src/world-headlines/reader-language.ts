import { BadRequestException } from '@nestjs/common';
import { normPublicationName } from '@mera/shared';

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

/** The most names one publication list takes, and the longest name. */
export const MAX_READER_PUBLICATIONS = 200;
export const MAX_PUBLICATION_NAME_LENGTH = 200;

export interface ReaderPublications {
  preferredPublications: string[];
  subscribedPublications: string[];
}

function parseNames(
  field: keyof ReaderPublications,
  values: readonly string[] | null | undefined,
): string[] {
  if (values == null) return [];
  if (values.length > MAX_READER_PUBLICATIONS) {
    throw new BadRequestException(
      `${field} takes at most ${MAX_READER_PUBLICATIONS} names`,
    );
  }
  return values.flatMap((value) => {
    if (value.length > MAX_PUBLICATION_NAME_LENGTH) {
      throw new BadRequestException(
        `${field} takes names of at most ${MAX_PUBLICATION_NAME_LENGTH} characters`,
      );
    }
    return normPublicationName(value) ?? [];
  });
}

/**
 * The publications the reader prefers and subscribes to, as normalized names.
 * Null when both lists are absent or empty. A refusal names the limit, never
 * the value.
 */
export function parseReaderPublications(
  preferred: readonly string[] | null | undefined,
  subscribed: readonly string[] | null | undefined,
): ReaderPublications | null {
  const preferredPublications = parseNames('preferredPublications', preferred);
  const subscribedPublications = parseNames(
    'subscribedPublications',
    subscribed,
  );
  return preferredPublications.length || subscribedPublications.length
    ? { preferredPublications, subscribedPublications }
    : null;
}
