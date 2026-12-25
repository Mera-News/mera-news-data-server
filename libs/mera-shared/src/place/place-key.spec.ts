import { cityKey, foldPlaceName, regionKey } from './place-key';

describe('place keys', () => {
  it('folds accents, case and signs', () => {
    expect(foldPlaceName("'s-Hertogenbosch")).toBe('s hertogenbosch');
    expect(foldPlaceName('  Île-de-France ')).toBe('ile de france');
    expect(foldPlaceName('Łódź_Straße')).toBe('lodz strase');
    expect(foldPlaceName('मुंबई')).toBe('मुंबई');
  });

  it('builds a region key only for a named region', () => {
    expect(regionKey('NL', 'Overijssel')).toBe('NL|overijssel');
    expect(regionKey('NL', null)).toBeNull();
    expect(regionKey('FR', '60')).toBeNull();
    expect(regionKey('GB', 'ENG')).toBeNull();
    expect(regionKey('GB', 'England')).toBeNull();
    expect(regionKey('GB', 'Scotland')).toBe('GB|scotland');
  });

  it('builds a town key, keeping England and leaving out a bare code', () => {
    expect(cityKey('NL', 'Overijssel', 'deventer')).toBe(
      'NL|overijssel|deventer',
    );
    expect(cityKey('SG', '00', 'singapore')).toBe('SG||singapore');
    expect(cityKey('SG', undefined, 'singapore')).toBe('SG||singapore');
    expect(cityKey('GB', 'England', 'leeds')).toBe('GB|england|leeds');
  });
});
