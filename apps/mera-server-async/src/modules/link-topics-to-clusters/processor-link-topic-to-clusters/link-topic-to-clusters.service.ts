import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  UserTopic,
  UserTopicDocument,
} from '@mera/models/models/user-topic.model';
import {
  TopicArticleLink,
  TopicArticleLinkDocument,
} from '@mera/models/models/topic-article-link.model';
import {
  NewsArticle,
  NewsArticleDocument,
} from '@mera/models/models/news-article.model';
import { storyKeepMaxAgeMs } from '@mera/shared';
import { ArticleSearchService } from '../../shared-utilities/article-search/article-search.service';

export interface LinkTopicToClusterResult {
  success: boolean;
  topicId: string;
  topicText: string;
  articlesLinked: number;
  processedAt: string;
}

@Injectable()
export class LinkTopicToClusterService {
  private readonly logger = new Logger(LinkTopicToClusterService.name);

  constructor(
    @InjectModel(UserTopic.name)
    private readonly userTopicModel: Model<UserTopicDocument>,
    @InjectModel(TopicArticleLink.name)
    private readonly topicArticleLinkModel: Model<TopicArticleLinkDocument>,
    @InjectModel(NewsArticle.name)
    private readonly newsArticleModel: Model<NewsArticleDocument>,
    private readonly articleSearchService: ArticleSearchService,
  ) {}

  async linkTopicToClusters(
    topicId: string,
  ): Promise<LinkTopicToClusterResult> {
    const topicObjectId = new Types.ObjectId(topicId);

    // Fetch the topic document
    const topic = await this.userTopicModel.findById(topicObjectId).exec();

    if (!topic) {
      this.logger.warn(`Topic ${topicId} not found, may have been deleted`);
      return {
        success: true,
        topicId,
        topicText: 'DELETED',
        articlesLinked: 0,
        processedAt: new Date().toISOString(),
      };
    }

    try {
      // Every article above the floor in the last 24 hours.
      const searchResults =
        await this.articleSearchService.searchArticlesForTopic(
          topic.news_topic_embed,
        );

      if (searchResults.length === 0) {
        return {
          success: true,
          topicId,
          topicText: topic.news_topic_text,
          articlesLinked: 0,
          processedAt: new Date().toISOString(),
        };
      }

      // Build articleId -> score map from search results
      const articleScoreMap = new Map<string, number>();
      for (const r of searchResults) {
        articleScoreMap.set(r.articleId, r.score);
      }

      // Extract unique article IDs
      const articleIds = searchResults.map(
        (r) => new Types.ObjectId(r.articleId),
      );

      // Write only links the topic does not hold yet: a run finds most of the
      // previous run's matches again, and an upsert per match would cost a
      // write per match per hour. Still an upsert, for a concurrent run.
      const linked = new Set(
        (
          await this.topicArticleLinkModel
            .find({ topicId: topicObjectId, articleId: { $in: articleIds } })
            .select('articleId')
            .lean()
            .exec()
        ).map((l) => l.articleId.toString()),
      );
      const newArticleIds = articleIds.filter(
        (id) => !linked.has(id.toString()),
      );
      if (newArticleIds.length > 0) {
        const articleLinkOps = newArticleIds.map((articleId) => ({
          updateOne: {
            filter: { topicId: topicObjectId, articleId },
            update: {
              $setOnInsert: {
                topicId: topicObjectId,
                articleId,
                confidence: articleScoreMap.get(articleId.toString()) ?? 0,
              },
            },
            upsert: true,
          },
        }));
        await this.topicArticleLinkModel.bulkWrite(articleLinkOps);
      }

      // A followed story asked for this text recently: keep what it matches past
      // 48h. Every match, not only the new links, since the follow may be newer
      // than the links.
      const storyAt = topic.story_requested_at?.getTime();
      if (
        storyAt !== undefined &&
        storyAt >= Date.now() - storyKeepMaxAgeMs()
      ) {
        await this.newsArticleModel.updateMany(
          { _id: { $in: articleIds }, story_kept: { $ne: true } },
          { $set: { story_kept: true } },
        );
      }

      this.logger.debug(
        `Topic ${topicId}: linked ${articleIds.length} articles`,
      );

      return {
        success: true,
        topicId,
        topicText: topic.news_topic_text,
        articlesLinked: articleIds.length,
        processedAt: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to link topic ${topicId}: ${errorMessage}`);
      throw error;
    }
  }
}
