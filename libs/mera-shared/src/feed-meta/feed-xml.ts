// Makes raw feed bytes and parsed feed values safe to read. Imports only `he`
// and ./feed-text, so it can be used without the server's framework.
import { decode } from 'he';
import { feedText } from './feed-text';

const ENCODING_ALIASES: Record<string, string> = {
  'latin-1': 'iso-8859-1',
  latin1: 'iso-8859-1',
  cp1252: 'windows-1252',
  ascii: 'utf-8',
  'us-ascii': 'utf-8',
};

/**
 * The charset of a feed: its byte order mark, else the Content-Type header,
 * else the XML prolog, else UTF-8.
 */
export function feedEncoding(
  bytes: Uint8Array,
  contentType: string | null | undefined,
): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';

  // The XML declaration is ASCII-safe, so the first 200 bytes are enough.
  const declared =
    contentType?.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1] ??
    new TextDecoder('latin1')
      .decode(bytes.subarray(0, 200))
      .match(/<\?xml[^>]+encoding\s*=\s*["']([^"']+)["']/i)?.[1] ??
    'utf-8';
  const encoding = declared.toLowerCase();
  return ENCODING_ALIASES[encoding] ?? encoding;
}

// The first two branches step over CDATA and comments, so a title tag quoted
// inside one is never rewritten.
const TITLE_OR_OPAQUE =
  /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<!--[\s\S]*?(?:-->|$)|(<title(?:\s[^<>]*)?(?<!\/)>)((?:(?!<title)[\s\S]){0,2000}?)<\/title>/g;

/**
 * Makes a title holding tags read as text. The XML parser otherwise turns it
 * into an object and loses the words inside the tags and their order.
 */
export function keepTitleMarkupAsText(xml: string): string {
  return xml.replace(
    TITLE_OR_OPAQUE,
    (match: string, open?: string, body?: string) =>
      open && body?.includes('<') && !/<!\[CDATA\[|\]\]>/.test(body)
        ? `${open}<![CDATA[${body}]]></title>`
        : match,
  );
}

/** Longest feed string kept, in characters; dates get their own, shorter one. */
const MAX_TEXT = 32_000;
const MAX_DATE_TEXT = 200;
const MAX_COMMENT_OPENERS = 50;
const DATE_KEYS = new Set(['pubDate', 'isoDate', 'date']);

/**
 * rss-parser's tag stripping with the same result, in one pass over the text.
 * Its own patterns rescan to the end from every "<" that never closes.
 */
export function stripFeedHtml(html: string): string {
  return html
    .replace(
      // Also consumes a run that cannot match, so it is never scanned twice.
      /([^\n])<\/?(?:h|br|p|ul|ol|li|blockquote|section|table|tr|div)(?:[^>\r\u2028\u2029]+|>(?=\n))*(?:>([^\n]))?/g,
      (match: string, before: string, after?: string) =>
        after === undefined ? match : `${before}\n${after}`,
    )
    .replace(/<[^>\r\u2028\u2029]*(>)?/g, (match: string, closed?: string) =>
      closed ? '' : match,
    );
}

/**
 * Cuts one feed string to a safe size. Text sanitising slows with every comment
 * or CDATA opener times its length, and it decodes entities until none are
 * left, so a string with a flood of openers is dropped.
 */
function boundText(text: string, max: number): string {
  const cut = text.slice(0, max);
  let plain = cut;
  for (let pass = 0; plain.includes('&'); pass++) {
    const next = decode(plain);
    if (next === plain) break;
    if (pass === 5) return '';
    plain = next;
  }
  const openers = plain.split(/<!(?=--|\[CDATA\[)/).length - 1;
  return openers > MAX_COMMENT_OPENERS ? '' : cut;
}

/** Bounds every string of a parsed item, in place. */
export function boundValue(value: unknown, max: number = MAX_TEXT): unknown {
  if (typeof value === 'string') return boundText(value, max);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      record[key] = boundValue(
        record[key],
        DATE_KEYS.has(key) ? MAX_DATE_TEXT : max,
      );
    }
  }
  return value;
}

/** Item fields the readers take to be strings. */
const TEXT_FIELDS = [
  'title',
  'link',
  'pubDate',
  'description',
  'summary',
  'contentSnippet',
  'creator',
];

/**
 * Bounds every string of the parsed items, in place, and turns a text field
 * that parsed as an element into its text, or `undefined` when it has none.
 */
export function cleanItems(items: Record<string, unknown>[]): void {
  boundValue(items);
  for (const item of items) {
    for (const key of TEXT_FIELDS) {
      if (item[key] !== undefined && typeof item[key] !== 'string') {
        item[key] = feedText(item[key]);
      }
    }
  }
}
