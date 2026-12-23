import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { topicFloors } from '@mera/shared/retrieval/topic-floors';
import {
  createdAtPrefilter,
  windowedVectorSearch,
} from '@mera/shared/retrieval/windowed-vector-search';
import { Model } from 'mongoose';
import {
  NewsArticle,
  NewsArticleDocument,
} from '@mera/models/models/news-article.model';

export interface ArticleSearchResult {
  articleId: string;
  score: number;
}

@Injectable()
export class ArticleSearchService {
  private readonly logger = new Logger(ArticleSearchService.name);

  private readonly minScore: number;
  private readonly prefilter: boolean;

  constructor(
    @InjectModel(NewsArticle.name)
    private newsArticleModel: Model<NewsArticleDocument>,
    config: ConfigService,
  ) {
    // The lowest floor any topic kind serves; serving applies each kind's own.
    this.minScore = topicFloors(config).search;
    this.prefilter = createdAtPrefilter(config);
  }

  /**
   * Every article from the last 24 hours that scores at least the floor for
   * the topic (up to `TOPIC_MATCH_BUDGET`, or twice it without the window
   * inside the search), for topic-to-article linking. Topics are served
   * newest first, so linking only the closest few would hide the day's
   * newest matches behind older, closer ones.
   *
   * Requires MongoDB Atlas vector index: embedding_article_data_retrieval_index
   */
  async searchArticlesForTopic(
    topicEmbedding: number[],
  ): Promise<ArticleSearchResult[]> {
    // Processing window: match only articles from the last 24h even though
    // the model TTL retains them for 48h. The 2nd day is a read buffer for
    // user access, not a reprocessing window — linking topics to 25-48h-old
    // articles would surface stale news in personalized suggestions.
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    try {
      const results = await windowedVectorSearch(
        {
          queryVector: topicEmbedding,
          since: twentyFourHoursAgo,
          minScore: this.minScore,
          prefilter: this.prefilter,
        },
        (stages) =>
          this.newsArticleModel
            // Only what callers use; $$ROOT would drag both 768-dim embeddings back.
            .aggregate([...stages, { $project: { _id: 1, score: 1 } }] as any[])
            .exec(),
      );

      return results.map((r: Record<string, unknown>) => ({
        articleId: (r._id as string).toString(),
        score: r.score as number,
      }));
    } catch (error) {
      this.logger.error(
        `Vector search failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }
}
