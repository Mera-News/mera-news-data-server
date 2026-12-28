import { foldLocalName } from './fold-local-name';

describe('foldLocalName', () => {
  it.each([
    ['case and outer space', '  МОСКВА ', 'москва'],
    ['full-width letters', 'ＢＢＣ', 'bbc'],
    ['a decomposed accent', 'Mu\u0308nchen', 'münchen'],
    ['a Devanagari nukta', 'न्यूज़', 'न्यूज'],
    // NFKC leaves this one decomposed, so the nukta is still there to remove.
    ['a precomposed nukta letter', '\u095B', 'ज'],
    ['a Bengali nukta', '\u09DC', '\u09A1'],
    ['a Gurmukhi nukta', '\u0A5B', '\u0A1C'],
    ['a Gujarati nukta', '\u0A9C\u0ABC', '\u0A9C'],
    ['harakat and tatweel', 'مُوســكوٰ', 'موسکو'],
    ['alef forms', 'أإآٱ', 'اااا'],
    ['yeh forms', 'يىی', 'ییی'],
    ['kaf', 'ك', 'ک'],
    ['teh marbuta', 'الجزيرة', 'الجزیره'],
    ['joiners', 'می\u200Cخواهم\u200D', 'میخواهم'],
    [
      'the katakana middle dot',
      'ニューヨーク・タイムズ',
      'ニューヨークタイムズ',
    ],
    ['the half-width middle dot', 'ニュー\uFF65ヨーク', 'ニューヨーク'],
    ['spaces and hyphens, which stay', 'Al-Ahram Weekly', 'al-ahram weekly'],
    ['nothing but what is removed', '\u200C\u0640\u093C', ''],
  ])('folds %s', (_, written, folded) => {
    expect(foldLocalName(written)).toBe(folded);
  });
});
