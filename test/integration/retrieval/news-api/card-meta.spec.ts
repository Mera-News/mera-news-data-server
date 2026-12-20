import { seedArticle, seedSource } from '../support/fixtures';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';

const META = {
  creator: 'Ana Ruiz, Ben Ode',
  topic_path: '/Finance',
  content_kind: 'opinion',
  image_credit: '© Eva Pix',
};
const FIELDS = '_id creator topic_path content_kind image_credit';
const NONE = {
  creator: null,
  topic_path: null,
  content_kind: null,
  image_credit: null,
};

type Row = { _id: string } & Record<keyof typeof META, string | null>;

describe('card metadata on served articles', () => {
  let api: NewsApi;
  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());

  async function seed() {
    const source = await seedSource(api.connection);
    const full = await seedArticle(api.connection, { source, overrides: META });
    const bare = await seedArticle(api.connection, { source });
    return { full: String(full), bare: String(bare) };
  }

  it.each(['articlesForTopicsByIds', 'articlesForStories'])(
    '%s serves byline, topic, kind and credit',
    async (field) => {
      const { full, bare } = await seed();
      const res = await api.gql<Record<string, { articles: Row[] }>>(
        `query($ids: [ID!]!) { ${field}(articleIds: $ids) { articles { ${FIELDS} } } }`,
        { ids: [full, bare] },
      );
      expect(res.body.errors).toBeUndefined();
      const by = new Map(res.body.data![field].articles.map((a) => [a._id, a]));
      expect(by.get(full)).toEqual({ _id: full, ...META });
      expect(by.get(bare)).toEqual({ _id: bare, ...NONE });
    },
  );

  it('articleById serves them too', async () => {
    const { full } = await seed();
    const res = await api.gql<{ articleById: Row }>(
      `query($id: ID!) { articleById(id: $id) { ${FIELDS} } }`,
      { id: full },
    );
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data!.articleById).toEqual({ _id: full, ...META });
  });
});
