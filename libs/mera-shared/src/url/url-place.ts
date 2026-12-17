import type { GeoTag } from '../enrichment/article-enrichment-provider.port';
import type { PlaceGazetteer } from '../enrichment/place-gazetteer';
import { toPlaceCountryCode } from '../enrichment/place-gazetteer';

/** Path segments after which a publisher names a local desk's place. */
const MARKERS = new Set([
  'city',
  'cities',
  'local',
  'local-news',
  'regio',
  'region',
]);

/**
 * The place an article's address names, in the publication's own country, or
 * null. Only the one or two segments after a marker segment are read, and
 * each must be a real city or region of that country; a city beats a region.
 * The tag is the desk's place, which can differ from where the story happens.
 *
 * shortcut: marker list only; matching every segment needs a measured sample of
 * real addresses first, or ordinary words become places.
 */
export function urlPlace(
  url: string,
  publicationAlpha3: string | null | undefined,
  gazetteer: PlaceGazetteer,
): GeoTag | null {
  const alpha2 = toPlaceCountryCode(publicationAlpha3);
  if (!alpha2) return null;
  let segments: string[];
  try {
    segments = new URL(url).pathname
      .split('/')
      .map((s) => decodeURIComponent(s).toLowerCase());
  } catch {
    return null;
  }

  let region: GeoTag | null = null;
  for (let i = 0; i < segments.length; i++) {
    if (!MARKERS.has(segments[i])) continue;
    for (const segment of segments.slice(i + 1, i + 3)) {
      if (!segment) continue;
      const tag = gazetteer.strictLookup(segment.replace(/-/g, ' '), alpha2);
      if (tag?.city) return { ...tag, source: 'url' };
      if (tag && !region) region = { ...tag, source: 'url' };
    }
  }
  return region;
}
