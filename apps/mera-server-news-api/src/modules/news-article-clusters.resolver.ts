import { Context, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { ClusterMembership, NewsClusterService } from '@mera/news-core';

type Batch = {
  ids: Set<string>;
  result: Promise<Map<string, ClusterMembership[]>>;
};

/**
 * `NewsArticle.clusters`. Every article a request resolves joins one batch per
 * request context, read with a single `clusterMembershipsForArticles` call, so
 * a page of articles costs one membership read, not one per article.
 */
@Resolver(() => NewsArticle)
export class NewsArticleClustersResolver {
  private readonly batches = new WeakMap<object, Batch>();

  constructor(private readonly newsClusterService: NewsClusterService) {}

  @ResolveField(() => [ClusterMembership], {
    name: 'clusters',
    description:
      "The article's cluster memberships from the newest complete clustering generation, the same as clusterMembershipsForArticles. Empty when the article is in no cluster, or while a regroup leaves its membership unknown.",
  })
  async clusters(
    @Parent() article: NewsArticle & { _id: unknown },
    @Context() context: object,
  ): Promise<ClusterMembership[]> {
    const id = String(article._id).toLowerCase();
    const byArticle = await this.batchFor(context, id);
    return byArticle.get(id) ?? [];
  }

  private batchFor(
    context: object,
    id: string,
  ): Promise<Map<string, ClusterMembership[]>> {
    let batch = this.batches.get(context);
    if (!batch) {
      const ids = new Set<string>();
      // Flush after every field of this execution pass has asked for its id.
      const result = new Promise<Map<string, ClusterMembership[]>>(
        (resolve, reject) =>
          setImmediate(() => {
            this.batches.delete(context);
            this.newsClusterService
              .clusterMembershipsForArticles([...ids])
              .then(
                (rows) => new Map(rows.map((r) => [r.articleId, r.clusters])),
              )
              .then(resolve, reject);
          }),
      );
      batch = { ids, result };
      this.batches.set(context, batch);
    }
    batch.ids.add(id);
    return batch.result;
  }
}
