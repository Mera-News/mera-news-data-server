import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  UserTopic,
  UserTopicDocument,
} from '@mera/models/models/user-topic.model';
import {
  TopicClusterLink,
  TopicClusterLinkDocument,
} from '@mera/models/models/topic-cluster-link.model';
import {
  TopicArticleLink,
  TopicArticleLinkDocument,
} from '@mera/models/models/topic-article-link.model';
import {
  ClusterArticleLink,
  ClusterArticleLinkDocument,
} from '@mera/models/models/cluster-article-link.model';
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
  clustersLinked: number;
  processedAt: string;
}

@Injectable()
export class LinkTopicToClusterService {
  private readonly logger = new Logger(LinkTopicToClusterService.name);

  constructor(
    @InjectModel(UserTopic.name)
    private readonly userTopicModel: Model<UserTopicDocument>,
    @InjectModel(TopicClusterLink.name)
    private readonly topicClusterLinkModel: Model<TopicClusterLinkDocument>,
    @InjectModel(TopicArticleLink.name)
    private readonly topicArticleLinkModel: Model<TopicArticleLinkDocument>,
    @InjectModel(ClusterArticleLink.name)
    private readonly clusterArticleLinkModel: Model<ClusterArticleLinkDocument>,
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
        clustersLinked: 0,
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
          clustersLinked: 0,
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

      // Get clusters that contain these articles via ClusterArticleLink
      const clusterArticleLinks = await this.clusterArticleLinkModel
        .find({ articleId: { $in: articleIds } })
        .select('clusterId articleId')
        .lean()
        .exec();

      // Compute per-cluster max confidence from article scores
      const clusterIds: Types.ObjectId[] = [];
      const clusterMaxScores = new Map<string, number>();
      for (const link of clusterArticleLinks) {
        const clusterId = link.clusterId.toString();
        const score = articleScoreMap.get(link.articleId.toString());

        if (!clusterMaxScores.has(clusterId)) {
          clusterIds.push(new Types.ObjectId(clusterId));
          clusterMaxScores.set(clusterId, 0);
        }

        if (
          score !== undefined &&
          score > (clusterMaxScores.get(clusterId) ?? 0)
        ) {
          clusterMaxScores.set(clusterId, score);
        }
      }

      // As for the article links: only clusters not linked yet.
      const linkedClusters = new Set(
        (
          await this.topicClusterLinkModel
            .find({ topicId: topicObjectId, clusterId: { $in: clusterIds } })
            .select('clusterId')
            .lean()
            .exec()
        ).map((l) => l.clusterId.toString()),
      );
      const newClusterIds = clusterIds.filter(
        (id) => !linkedClusters.has(id.toString()),
      );
      if (newClusterIds.length > 0) {
        const clusterLinkOps = newClusterIds.map((clusterId) => ({
          updateOne: {
            filter: { topicId: topicObjectId, clusterId },
            update: {
              $setOnInsert: {
                topicId: topicObjectId,
                clusterId,
                confidence: clusterMaxScores.get(clusterId.toString()) ?? 0,
              },
            },
            upsert: true,
          },
        }));
        await this.topicClusterLinkModel.bulkWrite(clusterLinkOps);
      }

      this.logger.debug(
        `Topic ${topicId}: linked ${articleIds.length} articles → ${clusterIds.length} clusters`,
      );

      return {
        success: true,
        topicId,
        topicText: topic.news_topic_text,
        articlesLinked: articleIds.length,
        clustersLinked: clusterIds.length,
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
