import { ObjectType, Field } from '@nestjs/graphql';
import { NewsArticle } from '@mera/models/models/news-article.model';
import { CursorPageInfo } from '../../dto/pagination.dto';

@ObjectType()
export class ArticlesForPlaceResponse {
  @Field(() => [NewsArticle])
  articles!: NewsArticle[];

  @Field(() => [String], {
    description:
      "One per article, in the same order: CITY for the town's own stories, REGION for its province's.",
  })
  levels!: ('CITY' | 'REGION')[];

  @Field(() => CursorPageInfo)
  pageInfo!: CursorPageInfo;
}
