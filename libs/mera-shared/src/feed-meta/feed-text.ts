/**
 * Text of one parsed XML value: a string, or an element with attributes
 * (`{ _: text, $: {...} }`), or an Atom category (`{ $: { term } }`).
 */
export function feedText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (!value || typeof value !== 'object') return undefined;
  const v = value as { _?: unknown; $?: { term?: unknown } };
  if (typeof v._ === 'string') return v._.trim() || undefined;
  if (typeof v.$?.term === 'string') return v.$.term.trim() || undefined;
  return undefined;
}

/** Every text in one or more parsed lists, in order, without repeats. */
export function feedTexts(...lists: unknown[]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const v of Array.isArray(list) ? list : list == null ? [] : [list]) {
      const t = feedText(v);
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}
