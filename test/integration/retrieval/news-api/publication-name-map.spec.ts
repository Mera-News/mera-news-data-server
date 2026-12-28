import { getModelToken } from '@nestjs/mongoose';
import mongoose, { type Model } from 'mongoose';
import { PublicationSource } from '@mera/models/models/publication-source.model';
import { seedArticle, seedPublisher, seedSource } from '../support/fixtures';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';

/** The per-language name map is large: no read may load it unasked. */
describe('publication name map', () => {
  let api: NewsApi;
  beforeAll(async () => {
    api = await bootNewsApi();
  });
  afterAll(() => api.close());
  beforeEach(() => api.resetDb());
  afterEach(() => jest.restoreAllMocks());

  /** Records what every query and aggregate answers from now on. */
  function recordReads(): () => string {
    const answers: unknown[] = [];
    type Exec = (...args: unknown[]) => Promise<unknown>;
    for (const proto of [
      mongoose.Query.prototype,
      mongoose.Aggregate.prototype,
    ] as unknown as { exec: Exec }[]) {
      const exec = proto.exec;
      jest.spyOn(proto, 'exec').mockImplementation(async function (
        this: unknown,
        ...args: unknown[]
      ) {
        const answer = await exec.apply(this, args);
        answers.push(answer);
        return answer;
      });
    }
    return () => JSON.stringify(answers);
  }

  async function seed() {
    const publisher = await seedPublisher(api.connection);
    const source = await seedSource(api.connection, {
      newsPublisherId: publisher,
      publication_name_i18n: { hi: 'name-map-marker' },
    });
    const id = String(await seedArticle(api.connection, { source }));
    return { publisher: String(publisher), source: String(source._id), id };
  }

  it('is not loaded with a whole source row', async () => {
    await seed();
    const [row] = await api.app
      .get<Model<unknown>>(getModelToken(PublicationSource.name), {
        strict: false,
      })
      .find()
      .lean();
    expect(row).toHaveProperty('publication_name');
    expect(row).not.toHaveProperty('publication_name_i18n');
  });

  it('is not carried by the article reads that join the source', async () => {
    const { publisher, source, id } = await seed();
    const read = recordReads();
    const queries: [string, Record<string, unknown>][] = [
      [
        'query($id: ID!) { articlesForPublicationSource(publicationSourceId: $id) { articles { _id } } }',
        { id: source },
      ],
      [
        'query($id: ID!) { articlesForPublisher(newsPublisherId: $id) { articles { _id } } }',
        { id: publisher },
      ],
      [
        'query($id: ID!) { articlesForPublisher(newsPublisherId: $id, order: NEWEST) { articles { _id } } }',
        { id: publisher },
      ],
      [
        'query($ids: [ID!]!) { articlesForTopicsByIds(articleIds: $ids) { articles { _id } } }',
        { ids: [id] },
      ],
    ];
    for (const [query, variables] of queries) {
      const res = await api.gql(query, variables);
      expect(res.body.errors).toBeUndefined();
      expect(JSON.stringify(res.body.data)).toContain(id);
    }
    expect(read()).toContain('publication_url');
    expect(read()).not.toContain('name-map-marker');
  });
});
