/**
 * Folds the spellings readers mix up, for the names stored in `local_names`
 * and the queries matched against them. Never for `search_keys` or `name`.
 * NFKC comes first: it leaves the precomposed Devanagari nukta letters
 * decomposed, so their nukta is removed like any other.
 */
export function foldLocalName(text: string): string {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      // Nukta, Arabic harakat and tatweel, the katakana middle dot.
      .replace(/[\u093C\u09BC\u0A3C\u0ABC\u064B-\u0652\u0670\u0640\u30FB]/g, '')
      .replace(/\u200C|\u200D/g, '') // zero-width joiners
      .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627') // alef forms
      .replace(/[\u064A\u0649]/g, '\u06CC') // yeh, alef maksura
      .replace(/\u0643/g, '\u06A9') // kaf
      .replace(/\u0629/g, '\u0647') // teh marbuta
      .trim()
  );
}
