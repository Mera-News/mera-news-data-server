import { categoryKey } from './feed-topic';

export type ContentKind = 'video' | 'audio' | 'podcast' | 'live' | 'opinion';

/**
 * Exact link path segments and lowercased item categories that mark a kind.
 * Kept to words that mean the kind in every feed seen; ambiguous ones
 * ("analysis", "watch", "tv", "trailer") are left out on purpose.
 */
const KIND_WORDS: Readonly<Record<string, ContentKind>> = {
  // opinion
  opinion: 'opinion',
  opinions: 'opinion',
  opinión: 'opinion',
  opiniones: 'opinion',
  opinião: 'opinion',
  opiniao: 'opinion',
  opinio: 'opinion',
  editorial: 'opinion',
  editorials: 'opinion',
  column: 'opinion',
  columns: 'opinion',
  columnist: 'opinion',
  columnists: 'opinion',
  columnistas: 'opinion',
  columnas: 'opinion',
  coluna: 'opinion',
  colunas: 'opinion',
  colunistas: 'opinion',
  commentary: 'opinion',
  comment: 'opinion',
  commentisfree: 'opinion',
  'op-ed': 'opinion',
  letters: 'opinion',
  'letters to the editor': 'opinion',
  viewpoint: 'opinion',
  views: 'opinion',
  voices: 'opinion',
  tribune: 'opinion',
  chroniques: 'opinion',
  debatt: 'opinion',
  debat: 'opinion',
  ledare: 'opinion',
  leder: 'opinion',
  insandare: 'opinion',
  insändare: 'opinion',
  meninger: 'opinion',
  meiningar: 'opinion',
  leserinnlegg: 'opinion',
  kommentar: 'opinion',
  meinung: 'opinion',
  kolumne: 'opinion',
  kolumni: 'opinion',
  pääkirjoitus: 'opinion',
  'pääkirjoitus & mielipide': 'opinion',
  'paakirjoitus-mielipide': 'opinion',
  arvamus: 'opinion',
  'jiný pohled': 'opinion',
  'jiny-pohled': 'opinion',
  мнения: 'opinion',
  // video
  video: 'video',
  videos: 'video',
  vídeo: 'video',
  vídeos: 'video',
  vidéo: 'video',
  vidéos: 'video',
  videot: 'video',
  видео: 'video',
  youtube: 'video',
  reels: 'video',
  'viral video': 'video',
  'weather video': 'video',
  'exklusiv-videos': 'video',
  'صوت وصورة': 'video',
  // audio and podcast
  audio: 'audio',
  sounds: 'audio',
  episode: 'audio',
  episodes: 'audio',
  podcast: 'podcast',
  podcasts: 'podcast',
  podkast: 'podcast',
  podcasty: 'podcast',
  // live
  live: 'live',
  liveblog: 'live',
  'live-blog': 'live',
  liveticker: 'live',
  'ao-vivo': 'live',
  liverapportering: 'live',
};
// A Map, so a word such as "constructor" never reaches Object.prototype.
const KIND_BY_WORD: ReadonlyMap<string, ContentKind> = new Map(
  Object.entries(KIND_WORDS),
);

const PODCAST_WORD = /pod(?:cast|kast)/i;
const LIVE_TITLE =
  /^\s*(?:live\s*[:|]|en direct\b|liveblog\b|live blog\b|live-?ticker\b|ao vivo\s*:|en vivo\s*:|direkt\s*:)/i;

export interface KindSignals {
  /** Media types and `medium` values of the item's enclosure and media elements. */
  media: readonly { type?: string; medium?: string }[];
  link?: string;
  categories: readonly string[];
  title?: string;
  /** The item carries iTunes episode fields. */
  itunes?: boolean;
}

function mediaKind(m: {
  type?: string;
  medium?: string;
}): ContentKind | undefined {
  const type = m.type?.toLowerCase() ?? '';
  const medium = m.medium?.toLowerCase();
  if (type.startsWith('video/') || medium === 'video') return 'video';
  if (type.startsWith('audio/') || medium === 'audio') return 'audio';
  return undefined;
}

function linkSegments(link: string | undefined): string[] {
  if (!link) return [];
  try {
    return new URL(link).pathname
      .split('/')
      .filter(Boolean)
      .map((s) => {
        try {
          return decodeURIComponent(s).toLowerCase();
        } catch {
          return s.toLowerCase();
        }
      });
  } catch {
    return [];
  }
}

/**
 * The item's kind, judged per item: media type first, then an exact link path
 * segment, then an exact category, then a live title prefix. Audio becomes a
 * podcast when the item carries iTunes episode fields or a podcast word.
 */
export function contentKind(s: KindSignals): ContentKind | undefined {
  const segments = linkSegments(s.link);
  const categories = s.categories.map(categoryKey);
  let kind: ContentKind | undefined;
  for (const m of s.media) kind ??= mediaKind(m);
  for (const w of segments) kind ??= KIND_BY_WORD.get(w);
  for (const w of categories) kind ??= KIND_BY_WORD.get(w);
  if (!kind && s.title && LIVE_TITLE.test(s.title)) kind = 'live';
  if (
    kind === 'audio' &&
    (s.itunes || [...segments, ...categories].some((w) => PODCAST_WORD.test(w)))
  ) {
    kind = 'podcast';
  }
  return kind;
}
