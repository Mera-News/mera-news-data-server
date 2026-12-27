import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GraphQLObjectType,
  GraphQLSchema,
  buildSchema,
  lexicographicSortSchema,
  parse,
  printSchema,
  validate,
} from 'graphql';
import {
  InternalNewsPublisherFieldResolver,
  InternalNewsResolver,
} from './internal-news.resolver';
import { NewsClusterArticlesResolver } from './news-cluster-articles.resolver';
import { NewsArticleClustersResolver } from './news-article-clusters.resolver';
import { NewsSearchResolver } from './news-search.resolver';
import { WorldHeadlinesResolver } from './world-headlines.resolver';
import { CanonicalTopicsResolver } from './canonical-topics.resolver';
import { PublicSourceResolver } from '@mera/news-core/source-url/source-url.resolvers';
import { CLIENT_DOCUMENTS } from './client-documents';

/**
 * The news client and the Mera News app send these documents as compile-time
 * constants on their side of the wire. A dropped field or argument here shows
 * up for them as GraphQL errors and a thin feed, so each document must keep
 * validating against the schema this API generates.
 */

const EXPECTED_OPERATIONS = [
  'AllCountries',
  'ClusterMembershipsForArticles',
  'GetArticleById',
  'GetArticleByIdBylined',
  'GetArticleIdsForPersona',
  'GetArticleIdsForPersonaCheck',
  'GetArticleIdsForPersonaForLanguage',
  'GetArticlesForCountry',
  'GetArticlesForCountryOrdered',
  'GetArticlesForPlace',
  'GetArticlesForPublisher',
  'GetArticlesForPublisherNoOrder',
  'GetArticlesForRegion',
  'GetArticlesForStories',
  'GetArticlesForStoriesBylined',
  'GetArticlesForStoriesLegacy',
  'GetArticlesForStoriesScored',
  'GetArticlesForTopicsByIds',
  'GetArticlesForTopicsByIdsBylined',
  'GetArticlesForTopicsByIdsLegacy',
  'GetArticlesForTopicsByIdsScored',
  'GetCanonicalTopics',
  'GetNewsClusterForArticle',
  'GetNewsPublishers',
  'GetRecentArticleCount',
  'GetRelatedArticlesPage',
  'GetRelatedArticlesPageFiltered',
  'GetRelatedArticlesPageLegacy',
  'GetTopHeadlinesForCountry',
  'GetTopHeadlinesForCountryWindowed',
  'GetWorldHeadlines',
  'GetWorldHeadlinesCounted',
  'GetWorldHeadlinesForLanguage',
  'GetWorldHeadlinesForReader',
  'NewsServerStatus',
  'PlaceSearch',
  'PublicationProfile',
  'PublicationProfileLegacy',
  'PublicationSourcesForNewsPublisher',
  'SearchNews',
  'SearchNewsPage',
  'SearchPublishers',
];

describe('client and app news documents against the news API schema', () => {
  jest.setTimeout(60_000);

  let schema: GraphQLSchema;

  beforeAll(async () => {
    const app = await NestFactory.create(GraphQLSchemaBuilderModule, {
      logger: false,
    });
    await app.init();
    try {
      schema = await app
        .get(GraphQLSchemaFactory)
        .create([
          InternalNewsResolver,
          InternalNewsPublisherFieldResolver,
          PublicSourceResolver,
          NewsClusterArticlesResolver,
          NewsArticleClustersResolver,
          WorldHeadlinesResolver,
          NewsSearchResolver,
          CanonicalTopicsResolver,
        ]);
    } finally {
      await app.close();
    }
  });

  it.each(Object.keys(CLIENT_DOCUMENTS))('validates %s', (key) => {
    const errors = validate(schema, parse(CLIENT_DOCUMENTS[key]));
    expect(errors.map((error) => error.message)).toEqual([]);
  });

  it('pins the list of documents', () => {
    expect(Object.keys(CLIENT_DOCUMENTS).sort()).toEqual(EXPECTED_OPERATIONS);
  });

  it('matches the committed schema.gql', () => {
    const committed = readFileSync(join(__dirname, '..', 'schema.gql'), 'utf8');
    expect(printSchema(lexicographicSortSchema(schema))).toEqual(
      printSchema(lexicographicSortSchema(buildSchema(committed))),
    );
  });

  // Written only by the enrichment step, which is off.
  it.each([
    [
      'NewsArticle',
      [
        'content_categories',
        'content_category',
        'country',
        'genre',
        'geo_scope',
        'significance',
        'tone',
      ],
    ],
    [
      'ArticleWithClusters',
      ['content_categories', 'genre', 'geo_scope', 'significance', 'tone'],
    ],
  ])('%s no longer serves the dropped fields', (type, gone) => {
    const fields = (schema.getType(type) as GraphQLObjectType).getFields();
    expect(gone.filter((name) => name in fields)).toEqual([]);
  });

  const ENRICHMENT_ONLY = 'Filled only when article enrichment runs.';
  it.each([
    ['NewsArticle', 'entities', ENRICHMENT_ONLY],
    ['NewsArticle', 'event_type', ENRICHMENT_ONLY],
    ['NewsArticle', 'category', 'Not populated.'],
    ['ArticleWithClusters', 'entities', ENRICHMENT_ONLY],
    ['ArticleWithClusters', 'event_type', ENRICHMENT_ONLY],
  ])('%s.%s stays, deprecated', (type, name, reason) => {
    const field = (schema.getType(type) as GraphQLObjectType).getFields()[name];
    expect(field?.deprecationReason).toBe(reason);
  });
});
