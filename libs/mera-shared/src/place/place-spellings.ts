/**
 * Usual English spellings of towns, by country: the spelling, then the name the
 * place list holds. Both folded, except apostrophes the list itself carries.
 */
export const PLACE_SPELLINGS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  AL: { vlora: 'vlore' },
  BE: { bruges: 'brugge', ghent: 'gent' },
  BY: { gomel: "homyel'", grodno: 'hrodna' },
  CZ: { plzen: 'pilsen' },
  DE: { cologne: 'koeln', frankfurt: 'frankfurt am main' },
  EG: {
    benha: 'banha',
    'beni suef': 'bani suwayf',
    fayoum: 'al fayyum',
    helwan: 'halwan',
  },
  ES: { jerez: 'jerez de la frontera', seville: 'sevilla' },
  GR: { heraklion: 'irakleion', larissa: 'larisa', patras: 'patra' },
  IN: {
    bangalore: 'bengaluru',
    'chhatrapati sambhajinagar': 'aurangabad',
    chikkamagaluru: 'chikmagalur',
    gurgaon: 'gurugram',
    shahjahanpur: 'shahjanpur',
    solapur: 'sholapur',
    trichy: 'tiruchirappalli',
    tumakuru: 'tumkur',
    visakhapatnam: 'visakhapatnam',
  },
  IR: { urmia: 'orumiyeh' },
  KR: {
    ansan: 'ansan-si',
    cheongju: 'cheongju-si',
    gimpo: 'gimpo-si',
    goyang: 'goyang-si',
    gyeongsan: 'gyeongsan-si',
    hwaseong: 'hwaseong-si',
    jinju: 'chinju',
    seongnam: 'seongnam-si',
  },
  MA: { marrakech: 'marrakesh' },
  MX: { ecatepec: 'ecatepec de morelos' },
  NL: { 'den bosch': "'s-hertogenbosch" },
  RU: {
    arkhangelsk: "arkhangel'sk",
    'nizhny novgorod': 'nizhniy novgorod',
    oryol: 'orel',
    stavropol: 'stavropol',
  },
  TW: { chiayi: 'chiayi city', 'new taipei': 'new taipei city' },
  UA: { 'kryvyi rih': 'kryvyy rih' },
  US: { 'washington d c': 'washington', 'washington dc': 'washington' },
  VN: { 'ho chi minh': 'ho chi minh city', 'quy nhon': 'qui nhon' },
  XK: { prishtina: 'pristina' },
  YE: { 'sana a': 'sanaa' },
};
