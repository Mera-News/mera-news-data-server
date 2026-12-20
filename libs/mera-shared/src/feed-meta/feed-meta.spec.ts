import { feedAuthor } from './author';
import { contentKind } from './content-kind';
import { normaliseCredit } from './credit';
import { feedTexts } from './feed-text';
import { topicPathForCategories } from './feed-topic';
import seed from './topic-seed.json';

describe('feedTexts', () => {
  it('reads strings, elements with attributes and Atom terms, without repeats', () => {
    expect(
      feedTexts(
        ['Sport', { _: 'Politics', $: { domain: 'x' } }],
        [{ $: { term: 'Sport' } }, { $: { term: 'Finance' } }, ''],
      ),
    ).toEqual(['Sport', 'Politics', 'Finance']);
  });
});

describe('feedAuthor', () => {
  it('joins every creator and drops addresses', () => {
    expect(feedAuthor(['Ana', { _: 'Ben' }, 'Ana'])).toBe('Ana, Ben');
    expect(feedAuthor(undefined, 'a@b.example (Cara Lee)')).toBe('Cara Lee');
    expect(feedAuthor(undefined, 'a@b.example')).toBeUndefined();
    expect(feedAuthor([], undefined, 'Dan Moe')).toBe('Dan Moe');
  });
});

describe('normaliseCredit', () => {
  it.each([
    ['Foto: Eva Pix', '© Eva Pix'],
    ['Photo: Reuters', '© Reuters'],
    ['© AFP', '© AFP'],
    ['(c) Agency', '© Agency'],
    ['Credit:  Getty   Images', '© Getty Images'],
    ['   ', undefined],
    ['x'.repeat(200), undefined],
  ])('%s', (raw, expected) => {
    expect(normaliseCredit(raw)).toBe(expected);
  });
});

describe('topicPathForCategories', () => {
  it('takes the first category that maps, ignoring case and spacing', () => {
    expect(topicPathForCategories(['News', '  SPORT '])).toBe('/Sports');
    expect(
      topicPathForCategories(['News', 'Crime', 'Opinion']),
    ).toBeUndefined();
  });

  it('ignores names inherited from Object.prototype', () => {
    expect(
      topicPathForCategories(['Constructor', '__proto__', 'toString']),
    ).toBeUndefined();
  });

  it('maps only to level-1 paths that are chip topics', () => {
    const allowed = new Set([
      '/Arts & Entertainment',
      '/Autos & Vehicles',
      '/Beauty & Fitness',
      '/Books & Literature',
      '/Business & Industrial',
      '/Computers & Electronics',
      '/Finance',
      '/Food & Drink',
      '/Games',
      '/Health',
      '/Hobbies & Leisure',
      '/Home & Garden',
      '/Internet & Telecom',
      '/Jobs & Education',
      '/Law & Government',
      '/People & Society',
      '/Pets & Animals',
      '/Real Estate',
      '/Science',
      '/Sensitive Subjects',
      '/Shopping',
      '/Sports',
      '/Travel & Transportation',
    ]);
    for (const path of Object.values(seed as Record<string, string>)) {
      expect(allowed.has(path)).toBe(true);
    }
  });
});

describe('contentKind', () => {
  const base = { media: [], categories: [] };

  it('puts the media type first', () => {
    expect(
      contentKind({
        ...base,
        media: [{ type: 'video/mp4' }],
        categories: ['Opinion'],
      }),
    ).toBe('video');
    expect(contentKind({ ...base, media: [{ medium: 'audio' }] })).toBe(
      'audio',
    );
    expect(
      contentKind({ ...base, media: [{ type: 'image/jpeg' }] }),
    ).toBeUndefined();
  });

  it('matches exact path segments and categories only', () => {
    expect(
      contentKind({ ...base, link: 'https://a.example.test/opinion/x' }),
    ).toBe('opinion');
    expect(
      contentKind({ ...base, link: 'https://a.example.test/opinionated/x' }),
    ).toBeUndefined();
    expect(
      contentKind({ ...base, link: 'https://a.example.test/vid%C3%A9o/1' }),
    ).toBe('video');
    expect(
      contentKind({ ...base, categories: ['Letters to the Editor'] }),
    ).toBe('opinion');
    expect(contentKind({ ...base, categories: ['Analysis'] })).toBeUndefined();
  });

  it('ignores names inherited from Object.prototype', () => {
    expect(
      contentKind({
        ...base,
        link: 'https://a.example.test/f1/constructor/123',
        categories: ['Constructor', '__proto__', 'hasOwnProperty'],
      }),
    ).toBeUndefined();
  });

  it('reads a live title prefix', () => {
    expect(contentKind({ ...base, title: 'EN DIRECT - Tempête' })).toBe('live');
    expect(
      contentKind({ ...base, title: 'Live Nation shares rise' }),
    ).toBeUndefined();
  });

  it('turns audio into a podcast on iTunes fields or a podcast word', () => {
    expect(
      contentKind({ ...base, media: [{ type: 'audio/mpeg' }], itunes: true }),
    ).toBe('podcast');
    expect(
      contentKind({
        ...base,
        media: [{ type: 'audio/mpeg' }],
        link: 'https://a.example.test/podcast-weekly/1',
      }),
    ).toBe('podcast');
  });
});
