import { describe, expect, it } from 'vitest';
import { StationSearch, nearlyEqual, tokens } from '../src/lib/search.ts';
import { loadNetwork } from './helpers.ts';

describe('station search', () => {
  const net = loadNetwork();
  const search = new StationSearch(net);
  const top = (q: string) => {
    const r = search.find(q);
    return r.length ? `${r[0].name} (${r[0].routes.join(' ')})` : '';
  };

  it('normalises abbreviations and ordinals', () => {
    expect(tokens('West 4th Street')).toEqual(['w', '4', 'st']);
    expect(tokens('Times Square-42nd St')).toEqual(['times', 'sq', '42', 'st']);
    expect(tokens("Macy's")).toEqual(['macys']);
  });

  it('forgives one typo', () => {
    expect(nearlyEqual('bedford', 'bedfrod')).toBe(true);
    expect(nearlyEqual('bedford', 'bedfor')).toBe(true);
    expect(nearlyEqual('bedford', 'bedfordd')).toBe(true);
    expect(nearlyEqual('bedford', 'medford')).toBe(true);
    expect(nearlyEqual('bedford', 'bradford')).toBe(false);
  });

  it.each([
    ['86 4', '86 St (4 5 6)'],
    ['86 q', '86 St (Q)'],
    ['union sq', '14 St-Union Sq (4 5 6 L N Q R W)'],
    ['Union Square', '14 St-Union Sq (4 5 6 L N Q R W)'],
    ['barclays', 'Atlantic Av-Barclays Ctr (2 3 4 5 B D N Q R)'],
    ['herald sq', '34 St-Herald Sq (B D F M N Q R W)'],
    ['fulton', 'Fulton St (2 3 4 5 A C J Z)'],
    ['times square', 'Times Sq-42 St/Port Authority Bus Terminal (1 2 3 7 A C E N Q R W S)'],
    ['port authority', 'Times Sq-42 St/Port Authority Bus Terminal (1 2 3 7 A C E N Q R W S)'],
    ['west 4th', 'W 4 St-Wash Sq (A C E B D F M)'],
    ['washington square', 'W 4 St-Wash Sq (A C E B D F M)'],
    ['bedford l', 'Bedford Av (L)'],
    ['bedfrod', 'Bedford Av (L)'],
    ['grand central', 'Grand Central-42 St (4 5 6 7 S)'],
    ['jay st', 'Jay St-MetroTech (A C F R)'],
    ['dumbo', 'High St (A C)'],
    ['coney island', 'Coney Island-Stillwell Av (D F N Q)'],
    ['lexington 59', 'Lexington Av/59 St (4 5 6 N R W)'],
    ['world trade', 'Chambers St/WTC/Park Place/Cortlandt St (2 3 A C E R W)'],
    ['cortlandt', 'Chambers St/WTC/Park Place/Cortlandt St (2 3 A C E R W)'],
    ['columbus circle', '59 St-Columbus Circle (1 A C B D)'],
  ])('"%s" finds %s first', (q, expected) => {
    expect(top(q)).toBe(expected);
  });

  it('offers both Penn Station complexes', () => {
    const names = search.find('penn').slice(0, 2).map((c) => c.name);
    expect(names).toEqual(['34 St-Penn Station', '34 St-Penn Station']);
  });

  it('only offers stations in Manhattan and Brooklyn', () => {
    expect(search.find('flushing main')).toEqual([]);
    expect(search.find('yankee')).toEqual([]);
    for (const c of search.find('st', 50)) expect(['M', 'Bk']).toContain(c.boro);
  });

  it('returns nothing for an empty or unmatched query', () => {
    expect(search.find('')).toEqual([]);
    expect(search.find('   ')).toEqual([]);
    expect(search.find('zzzz')).toEqual([]);
  });
});
