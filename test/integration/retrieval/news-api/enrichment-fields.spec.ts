import { seedArticle, seedSource } from '../support/fixtures';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';

// Shipped app builds still select these deprecated fields, so they must keep
// answering (null), while the dropped ones are refused at validation.
describe('enrichment fields on served articles', () => {
  let api: NewsApi;
  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());

  async function seed() {
    const source = await seedSource(api.connection);
    return String(await seedArticle(api.connection, { source }));
  }

  it('articleById answers the deprecated fields', async () => {
    const id = await seed();
    const res = await api.gql<{ articleById: Record<string, unknown> }>(
      `query($id: ID!) { articleById(id: $id) { _id category entities event_type } }`,
      { id },
    );
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data!.articleById).toEqual({
      _id: id,
      category: null,
      entities: null,
      event_type: null,
    });
  });

  it.each(['articlesForTopicsByIds', 'articlesForStories'])(
    '%s answers the deprecated fields',
    async (field) => {
      const id = await seed();
      const res = await api.gql<
        Record<string, { articles: Record<string, unknown>[] }>
      >(
        `query($ids: [ID!]!) { ${field}(articleIds: $ids) { articles { _id entities event_type } } }`,
        { ids: [id] },
      );
      expect(res.body.errors).toBeUndefined();
      expect(res.body.data![field].articles).toEqual([
        { _id: id, entities: null, event_type: null },
      ]);
    },
  );

  it.each([
    'geo_scope',
    'genre',
    'tone',
    'significance',
    'content_categories',
    'country',
  ])('articleById refuses %s', async (name) => {
    const id = await seed();
    const res = await api.gql(
      `query($id: ID!) { articleById(id: $id) { _id ${name} } }`,
      { id },
    );
    expect(res.body.errors?.[0]?.extensions?.code).toBe(
      'GRAPHQL_VALIDATION_FAILED',
    );
  });
});
