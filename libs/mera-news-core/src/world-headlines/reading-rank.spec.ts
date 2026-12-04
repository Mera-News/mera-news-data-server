import { Types } from 'mongoose';
import {
  canonicalLanguage,
  EditionCardLike,
  orderEditionForLanguage,
  pickEditionCard,
  readingRank,
} from './reading-rank';

const ids = new Map<string, Types.ObjectId>();
const id = (name: string): Types.ObjectId => {
  let value = ids.get(name);
  if (!value) {
    value = new Types.ObjectId();
    ids.set(name, value);
  }
  return value;
};
/** A card with an image unless `image` is false. */
const card = (
  name: string,
  lang?: string,
  score?: number,
  image = true,
): EditionCardLike => ({
  articleId: id(name),
  ...(lang !== undefined ? { lang } : {}),
  ...(score !== undefined ? { score } : {}),
  ...(image ? { image } : {}),
});
const entry = (stored: string, cards?: EditionCardLike[]) => ({
  articleId: id(stored),
  story: stored,
  ...(cards ? { cards } : {}),
});
const shown = (entries: { articleId: Types.ObjectId }[]) =>
  entries.map((e) => [...ids].find(([, v]) => v.equals(e.articleId))![0]);

describe('readingRank', () => {
  it('ranks in four tiers, then by score', () => {
    // 1: reader language, 50 or more, image
    expect(readingRank(card('a', 'pt', 50), { language: 'pt' })).toBe(4050);
    // 2: translatable on the phone, image (a reader-language card under 50 included)
    expect(readingRank(card('b', 'pt', 49), { language: 'pt' })).toBe(3049);
    expect(readingRank(card('c', 'hi', 10), { language: 'pt' })).toBe(3010);
    // 3: any language, image
    expect(readingRank(card('d', 'or', 100), { language: 'pt' })).toBe(2100);
    expect(readingRank(card('e', undefined, 100), { language: 'pt' })).toBe(
      2100,
    );
    // 4: no image, in any language
    expect(readingRank(card('f', 'pt', 100, false), { language: 'pt' })).toBe(
      100,
    );
    expect(readingRank(card('g', 'en', 100, false), { language: 'pt' })).toBe(
      100,
    );
  });

  it('counts an unscored report as 0 and never as a reader-language match', () => {
    expect(readingRank(card('u', 'pt'), { language: 'pt' })).toBe(3000);
    expect(readingRank(card('n', 'pt', Number.NaN), { language: 'pt' })).toBe(
      3000,
    );
    expect(
      readingRank(card('x', 'or', undefined, false), { language: 'pt' }),
    ).toBe(0);
  });

  it('treats the older tags language detection uses as translatable', () => {
    for (const lang of ['iw', 'in', 'fil', 'nb', 'nn', 'he', 'tl', 'no']) {
      expect(readingRank(card(lang, lang, 0), { language: 'pt' })).toBe(3000);
    }
  });

  it('counts a card in the reader language the phone cannot translate as readable', () => {
    expect(readingRank(card('or40', 'or', 40), { language: 'or' })).toBe(3040);
    expect(readingRank(card('or40x', 'or', 40), { language: 'pt' })).toBe(2040);
  });
});

describe('canonicalLanguage', () => {
  it('resolves aliases, regions and underscores', () => {
    expect(canonicalLanguage('iw')).toBe('he');
    expect(canonicalLanguage('he-IL')).toBe('he');
    expect(canonicalLanguage('pt_BR')).toBe('pt');
    expect(canonicalLanguage('NB')).toBe('no');
    expect(canonicalLanguage('fil')).toBe('tl');
    expect(canonicalLanguage(null)).toBe('');
  });
});

describe('readingRank for reader countries', () => {
  const reader = { language: 'en', countries: new Set(['IND', 'NLD']) };
  const at = (
    name: string,
    lang: string,
    score: number | undefined,
    country: string | undefined,
    image = true,
  ): EditionCardLike => ({ ...card(name, lang, score, image), country });

  it('puts a reader-country report in the reader language first, an image above none', () => {
    expect(readingRank(at('a', 'en', 60, 'IND'), reader)).toBe(6260);
    expect(readingRank(at('b', 'en', 90, 'IND', false), reader)).toBe(6090);
  });

  it('puts a reader-country report in a phone-translatable language second', () => {
    expect(readingRank(at('c', 'hi', 60, 'IND'), reader)).toBe(5260);
    expect(readingRank(at('d', 'nl', 50, 'NLD', false), reader)).toBe(5050);
  });

  it('gives no country step under 50, outside the countries, or in an untranslatable language', () => {
    expect(readingRank(at('e', 'en', 49, 'IND'), reader)).toBe(3049);
    expect(readingRank(at('f', 'en', 90, 'USA'), reader)).toBe(4090);
    expect(readingRank(at('g', 'or', 90, 'IND'), reader)).toBe(2090);
    expect(readingRank(at('h', 'en', 90, undefined), reader)).toBe(4090);
  });

  it('ranks country cards like any other without reader countries', () => {
    expect(readingRank(at('i', 'en', 60, 'IND'), { language: 'en' })).toBe(
      4060,
    );
  });
});

describe('pickEditionCard', () => {
  it('keeps the stored article without a language or without cards', () => {
    const cards = [card('en70', 'en', 70), card('fr60', 'fr', 60)];
    expect(pickEditionCard(entry('rep', cards), null)).toEqual(id('rep'));
    expect(pickEditionCard(entry('rep'), 'fr')).toEqual(id('rep'));
  });

  it('shows a reader-language report of 50 or more over a score-100 one in another language', () => {
    const e = entry('o100', [card('o100', 'en', 100), card('r50', 'fr', 50)]);
    expect(pickEditionCard(e, 'fr')).toEqual(id('r50'));
  });

  it('gives a reader-language report under 50 no head start', () => {
    const e = entry('r49', [card('r49', 'fr', 49), card('o70', 'en', 70)]);
    expect(pickEditionCard(e, 'fr')).toEqual(id('o70'));
    const low = entry('o30', [card('o30', 'en', 30), card('r45', 'fr', 45)]);
    expect(pickEditionCard(low, 'fr')).toEqual(id('r45'));
  });

  it('prefers a phone-translatable report with an image over a better-scored one the phone cannot translate', () => {
    const e = entry('or95', [card('or95', 'or', 95), card('hi40', 'hi', 40)]);
    expect(pickEditionCard(e, 'pt')).toEqual(id('hi40'));
  });

  it('prefers any report with an image over a better-scored one without', () => {
    const e = entry('en99', [
      card('en99', 'en', 99, false),
      card('pt90', 'pt', 90, false),
      card('or10', 'or', 10),
    ]);
    expect(pickEditionCard(e, 'pt')).toEqual(id('or10'));
  });

  it('falls to the best score when no report has an image', () => {
    const e = entry('en30', [
      card('en30', 'en', 30, false),
      card('or60', 'or', 60, false),
    ]);
    expect(pickEditionCard(e, 'pt')).toEqual(id('or60'));
  });

  it('keeps the stored card order on equal ranks', () => {
    const a = card('a70', 'en', 70);
    const b = card('b70', 'de', 70);
    expect(pickEditionCard(entry('a70', [a, b]), 'fr')).toEqual(id('a70'));
    expect(pickEditionCard(entry('b70', [b, a]), 'fr')).toEqual(id('b70'));
  });

  it('keeps the first card when nothing is scored and every card ties', () => {
    const e = entry('x', [card('x', 'fr'), card('y', 'de')]);
    expect(pickEditionCard(e, 'de')).toEqual(id('x'));
  });

  it('matches the reader language across aliases', () => {
    const e = entry('en90', [card('en90', 'en', 90), card('iw80', 'iw', 80)]);
    expect(pickEditionCard(e, 'he')).toEqual(id('iw80'));
    const ordered = orderEditionForLanguage(
      [entry('first', [card('first', 'en', 10)]), e],
      'he',
    );
    expect(shown(ordered)).toEqual(['iw80', 'first']);
    const nb = entry('nb60', [card('en99', 'en', 99), card('nb60', 'nb', 60)]);
    expect(pickEditionCard(nb, 'no')).toEqual(id('nb60'));
  });

  it('shows a reader-country copy over a better-scored one with an image', () => {
    const countries = new Set(['IND', 'NLD']);
    const usa = { ...card('usa90', 'en', 90), country: 'USA' };
    const indEn = { ...card('indEn60', 'en', 60, false), country: 'IND' };
    const indHi = { ...card('indHi60', 'hi', 60), country: 'IND' };
    expect(
      pickEditionCard(entry('usa90', [usa, indHi, indEn]), 'en', countries),
    ).toEqual(id('indEn60'));
    expect(
      pickEditionCard(entry('usa90', [usa, indHi]), 'en', countries),
    ).toEqual(id('indHi60'));
    expect(pickEditionCard(entry('usa90', [usa, indHi]), 'en')).toEqual(
      id('usa90'),
    );
    const nl40 = { ...card('nl40', 'nl', 40), country: 'NLD' };
    expect(
      pickEditionCard(entry('usa90', [usa, nl40]), 'en', countries),
    ).toEqual(id('usa90'));
  });

  it('treats a card from an edition built before the image flag as imageless', () => {
    const e = entry('old', [
      { articleId: id('old'), lang: 'en', score: 40 },
      { articleId: id('oldFr'), lang: 'fr', score: 90 },
    ]);
    expect(pickEditionCard(e, 'fr')).toEqual(id('oldFr'));
  });
});

describe('orderEditionForLanguage', () => {
  it('returns the same list without a language', () => {
    const plain = [
      entry('p1', [card('p1', 'en')]),
      entry('p2', [card('p2', 'fr')]),
    ];
    expect(orderEditionForLanguage(plain, null)).toBe(plain);
  });

  it('serves a legacy edition without cards in its stored order and reports', () => {
    const legacy = [entry('l1'), entry('l2')];
    expect(shown(orderEditionForLanguage(legacy, 'fr'))).toEqual(['l1', 'l2']);
  });

  it('puts reader-language stories first and keeps edition order in both groups', () => {
    const edition = [
      entry('big', [card('big', 'en', 10)]),
      entry('other100', [card('other100', 'de', 100)]),
      entry('frLow', [card('frLow', 'fr', 40), card('enLow', 'en', 30)]),
      entry('fr55', [card('fr55', 'fr', 55)]),
      entry('legacy'),
      entry('enRep', [card('enRep', 'en', 20), card('fr95', 'fr', 95)]),
      entry('frNoImage', [card('frNoImage', 'fr', 99, false)]),
    ];
    const ordered = orderEditionForLanguage(edition, 'fr');
    expect(ordered.map((e) => e.story)).toEqual([
      'fr55',
      'enRep',
      'big',
      'other100',
      'frLow',
      'legacy',
      'frNoImage',
    ]);
    expect(shown(ordered)).toEqual([
      'fr55',
      'fr95',
      'big',
      'other100',
      'frLow',
      'legacy',
      'frNoImage',
    ]);
  });

  it('moves reader-country stories up with the reader-language ones, in edition order', () => {
    const countries = new Set(['IND']);
    const edition = [
      entry('usLow', [{ ...card('usLow', 'en', 30), country: 'USA' }]),
      entry('ind', [
        { ...card('us90', 'en', 90), country: 'USA' },
        { ...card('indHi', 'hi', 70, false), country: 'IND' },
      ]),
      entry('en80', [{ ...card('en80', 'en', 80), country: 'GBR' }]),
    ];
    const ordered = orderEditionForLanguage(edition, 'en', countries);
    expect(ordered.map((e) => e.story)).toEqual(['ind', 'en80', 'usLow']);
    expect(shown(ordered)).toEqual(['indHi', 'en80', 'usLow']);
  });

  it('copies entries and leaves the input as it was', () => {
    const edition = [
      entry('en', [card('en', 'en', 20)]),
      entry('stored', [card('stored', 'en', 10), card('fr80', 'fr', 80)]),
    ];
    const before = edition.map((e) => ({ ...e }));
    const ordered = orderEditionForLanguage(edition, 'fr');
    expect(edition).toEqual(before);
    expect(ordered[0]).not.toBe(edition[1]);
    expect(shown(ordered)).toEqual(['fr80', 'en']);
  });
});
