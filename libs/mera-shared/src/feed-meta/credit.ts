import { feedText } from './feed-text';

const LABEL =
  /^(?:photo(?:graph)?|foto|bild|image|imagen|picture|pic|credit|crédit|crédito)s?\s*[:：]\s*/i;
const COPYRIGHT = /^(?:©|\(c\)|copyright)\s*/i;
const MAX_CREDIT_LENGTH = 120;

/** "Foto: Eva Pix" -> "© Eva Pix". Undefined for an empty or overlong credit. */
export function normaliseCredit(raw: unknown): string | undefined {
  let text = feedText(raw)?.replace(/\s+/g, ' ');
  if (!text) return undefined;
  text = text.replace(LABEL, '').replace(COPYRIGHT, '').trim();
  if (!text || text.length > MAX_CREDIT_LENGTH) return undefined;
  return `© ${text}`;
}

/** The first usable `<media:credit>` of a parsed element or item value. */
export function firstCredit(credits: unknown): string | undefined {
  for (const c of Array.isArray(credits) ? credits : [credits]) {
    const credit = normaliseCredit(c);
    if (credit) return credit;
  }
  return undefined;
}
