import type { StoryPlace } from '@mera/shared/story-names/story-names.port';
import {
  followPlace,
  isPlaceOnlyFollow,
  placeNameMatcher,
  placeNameRegexSource,
} from './place-names';

const NIEUW_WEST: StoryPlace = {
  level: 'city',
  name: 'Amsterdam',
  code: 'NL',
  names: ['Nieuw-West', 'Amsterdam Nieuw-West'],
};

describe('placeNameMatcher', () => {
  const matches = (names: string[], title: string) =>
    placeNameMatcher(names)({ titleEn: title, descriptionEn: '' });

  it.each([
    'Man dies after falling ill at a party at Radion in Amsterdam Nieuw-West',
    'Shooting in Nieuw West overnight',
    'NIEUW–WEST council meets',
  ])('matches "%s"', (title) => {
    expect(matches(['Nieuw-West'], title)).toBe(true);
  });

  it('ignores accents on either side', () => {
    expect(matches(['Zürich'], 'Zurich votes on rents')).toBe(true);
    expect(matches(['Malmo'], 'Malmö harbour reopens')).toBe(true);
    expect(matches(['Łódź'], 'Lodz tram strike')).toBe(true);
  });

  it('needs a word boundary', () => {
    expect(matches(['West'], 'Westminster votes')).toBe(false);
    expect(matches(['Amsterdam'], 'Amsterdammers protest')).toBe(false);
  });

  it('reads the description too, and nothing with no names', () => {
    expect(
      placeNameMatcher(['Nieuw-West'])({
        titleEn: 'Party ends in death',
        descriptionEn: 'A man died at Radion in Nieuw-West.',
      }),
    ).toBe(true);
    expect(placeNameMatcher([])({ titleEn: 'Nieuw-West' })).toBe(false);
  });

  it('keeps a short all-capitals name case-sensitive', () => {
    expect(matches(['EU'], 'EU leaders meet')).toBe(true);
    expect(matches(['EU'], 'Paris eu un accident')).toBe(false);
  });
});

describe('placeNameRegexSource', () => {
  // The database pre-filter must never miss what the matcher accepts.
  it.each([
    ['Nieuw-West', 'Radion in Amsterdam Nieuw West'],
    ['Zurich', 'Zürich votes'],
    ['Malmö', 'Malmo harbour'],
  ])('%s finds "%s"', (name, title) => {
    expect(new RegExp(placeNameRegexSource([name])!, 'iu').test(title)).toBe(
      true,
    );
  });

  it('keeps a short all-capitals name case-sensitive under the i option', () => {
    const re = new RegExp(placeNameRegexSource(['US', 'Ohio'])!, 'iu');
    expect(re.test('US jobs report')).toBe(true);
    expect(re.test('Join us tonight')).toBe(false);
    expect(re.test('OHIO votes')).toBe(true);
  });

  it('is null with no usable name', () => {
    expect(placeNameRegexSource([])).toBeNull();
    expect(placeNameRegexSource(['--'])).toBeNull();
  });
});

describe('isPlaceOnlyFollow', () => {
  it.each([
    'Niew west Amsterdam',
    'Nieuw-West news',
    'Amsterdam',
    'Latest news in Amsterdam Nieuw-West',
  ])('"%s" is only the place', (text) => {
    expect(isPlaceOnlyFollow(text, NIEUW_WEST)).toBe(true);
  });

  it.each([
    'Amsterdam housing protests',
    'Nieuw-West shooting trial',
    'Ajax Amsterdam',
  ])('"%s" has a subject', (text) => {
    expect(isPlaceOnlyFollow(text, NIEUW_WEST)).toBe(false);
  });

  it('is never true without a place', () => {
    expect(isPlaceOnlyFollow('Amsterdam', null)).toBe(false);
    expect(
      isPlaceOnlyFollow('Epstein files', {
        level: 'anywhere',
        name: '',
        code: '',
        names: [],
      }),
    ).toBe(false);
  });
});

describe('followPlace', () => {
  const place = (name: string, names: string[]) => ({
    level: 'city' as const,
    name,
    code: '',
    names,
  });

  it.each([
    // What the spelling leaves out is the stored city: it names somewhere else.
    ['Amsterdam Zuid', 'Amsterdam', ['Zuid', 'Zuidas'], ['Zuidas']],
    [
      'Zuid Amsterdam news',
      'Amsterdam',
      ['Zuid', 'South Amsterdam'],
      ['South Amsterdam'],
    ],
    ['Washington DC', 'Washington', ['DC'], []],
    ['東京 渋谷', '東京', ['渋谷'], []],
    // Otherwise it is a short name of the same place.
    ['New Delhi', 'New Delhi', ['Delhi'], ['Delhi']],
    [
      'नई दिल्ली',
      'New Delhi',
      ['नई दिल्ली', 'दिल्ली'],
      ['नई दिल्ली', 'दिल्ली'],
    ],
    ['Frankfurt am Main', 'Frankfurt am Main', ['Frankfurt'], ['Frankfurt']],
    [
      'Newcastle upon Tyne',
      'Newcastle upon Tyne',
      ['Newcastle'],
      ['Newcastle'],
    ],
    ['Rio de Janeiro', 'Rio de Janeiro', ['Rio'], ['Rio']],
    ['Osaka Prefecture', 'Osaka Prefecture', ['Osaka'], ['Osaka']],
    ['Shibuya Ward', 'Shibuya Ward', ['Shibuya'], ['Shibuya']],
    ['Bengaluru Urban', 'Bengaluru Urban', ['Bengaluru'], ['Bengaluru']],
    ['New York City news', 'New York City', ['New York'], ['New York']],
    // The stored name is the district itself: nothing says which part is
    // the city, so the spelling stays.
    ['Amsterdam Zuid', 'Amsterdam-Zuid', ['Zuid'], ['Zuid']],
  ])('"%s", stored %s %j', (text, name, names, kept) => {
    const matched = followPlace(text, place(name, names));
    expect(matched?.names).toEqual(kept);
    expect(isPlaceOnlyFollow(text, matched)).toBe(true);
  });

  it('leaves a follow with a subject alone', () => {
    const netherlands = place('Netherlands', ['Dutch']);
    expect(followPlace('Dutch femicide cases', netherlands)).toBe(netherlands);
  });
});
