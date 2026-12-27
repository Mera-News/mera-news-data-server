import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { bootNewsApi, type NewsApi } from '../support/boot-news-api';
import { hoursAgo, seedArticle, seedSource } from '../support/fixtures';

const QUERY = `query($cc: String!, $region: String, $city: String, $after: String) {
  articlesForPlace(countryCode: $cc, region: $region, city: $city, first: 200, after: $after) {
    articles { _id } levels pageInfo { endCursor hasNextPage }
  }
}`;

describe('articlesForPlace caps', () => {
  let api: NewsApi;
  beforeAll(async () => {
    api = await bootNewsApi();
    await api.connection.model('NewsArticle').init();
  });
  afterAll(() => api.close());
  beforeEach(async () => {
    await api.resetDb();
    await (api.app.get(CACHE_MANAGER) as { clear(): Promise<unknown> }).clear();
  });

  it('lists at most 200 of the town, 100 of the province, 200 without a town', async () => {
    const source = await seedSource(api.connection);
    const seed = async (n: number, places: string[], from: number) => {
      const ids: string[] = [];
      for (let i = 0; i < n; i++) {
        ids.push(
          String(
            await seedArticle(api.connection, {
              source,
              createdAt: hoursAgo(from + i / 1000),
              overrides: { places },
            }),
          ),
        );
      }
      return ids;
    };
    const town = await seed(
      205,
      ['NL|overijssel|deventer', 'NL|overijssel'],
      1,
    );
    const province = await seed(105, ['NL|overijssel'], 2);

    const list = async (city?: string) => {
      const ids: string[] = [];
      const levels: string[] = [];
      let after: any = null;
      do {
        const res: any = await api.gql<any>(QUERY, {
          cc: 'NL',
          region: 'Overijssel',
          city,
          after,
        });
        const page: any = res.body.data!.articlesForPlace;
        ids.push(...page.articles.map((a: any) => a._id));
        levels.push(...page.levels);
        after = page.pageInfo.endCursor;
      } while (after);
      return { ids, levels };
    };
    const { ids, levels } = await list('Deventer');
    // The town's copies are tagged with the province too, and are newer.
    expect((await list()).ids).toEqual(town.slice(0, 200));

    expect(ids.slice(0, 200)).toEqual(town.slice(0, 200));
    expect(levels.filter((l) => l === 'CITY')).toHaveLength(200);
    expect(ids.slice(200)).toEqual(province.slice(0, 100));
  });

  it('accepts a region the place list left as a number', async () => {
    const source = await seedSource(api.connection);
    const id = await seedArticle(api.connection, {
      source,
      overrides: { places: ['SG||telok blangah'] },
    });
    const res = await api.gql<any>(QUERY, {
      cc: 'SG',
      region: '00',
      city: 'Telok Blangah',
    });
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data!.articlesForPlace.articles).toEqual([
      { _id: String(id) },
    ]);
  });
});
