import { registerEnumType } from '@nestjs/graphql';

/** Ordering for `articlesForPublisher` and `articlesForCountry`. */
export enum PublisherArticleOrder {
  /** Last 24h (a quiet publisher: 48h), top stories first (see the registered description). */
  TOP_HEADLINES = 'TOP_HEADLINES',
  /** Newest first across all of the scope's feeds, 48h, deduped by URL. */
  NEWEST = 'NEWEST',
}

registerEnumType(PublisherArticleOrder, {
  name: 'PublisherArticleOrder',
  description: 'Ordering for articlesForPublisher and articlesForCountry.',
  valuesMap: {
    TOP_HEADLINES: {
      description:
        'Last 24h, top stories first. A publisher: the last 48h when it has none in 24h, one article per story, ranked by how many publications carry it. A country: ranked by largest cluster size.',
    },
    NEWEST: {
      description:
        'Newest first across all feeds over 48h, deduped by canonical URL, at most 50 per page.',
    },
  },
});
