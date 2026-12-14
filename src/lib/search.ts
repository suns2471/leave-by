// Station search for the picker: forgiving about abbreviations, ordinals,
// nicknames and small typos, and able to narrow by line ("86 4").

import type { ComplexRec, Network } from './network.ts';

const SYNONYMS: Record<string, string> = {
  street: 'st',
  streets: 'st',
  sts: 'st',
  avenue: 'av',
  avenues: 'av',
  ave: 'av',
  aves: 'av',
  avs: 'av',
  square: 'sq',
  center: 'ctr',
  centre: 'ctr',
  park: 'pk',
  parkway: 'pkwy',
  heights: 'hts',
  boulevard: 'blvd',
  junction: 'jct',
  place: 'pl',
  road: 'rd',
  highway: 'hwy',
  west: 'w',
  east: 'e',
  wash: 'washington',
  lex: 'lexington',
  saint: 'st',
  fort: 'ft',
  first: '1',
  second: '2',
  third: '3',
  fourth: '4',
  fifth: '5',
  sixth: '6',
  seventh: '7',
  eighth: '8',
  ninth: '9',
  tenth: '10',
};

export function tokens(text: string): string[] {
  const out: string[] = [];
  const cleaned = text
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return out;
  for (let tok of cleaned.split(' ')) {
    const ordinal = /^(\d+)(st|nd|rd|th)$/.exec(tok);
    if (ordinal) tok = ordinal[1];
    tok = SYNONYMS[tok] ?? tok;
    if (tok === 'and' || tok === 'the') continue;
    out.push(tok);
  }
  return out;
}

/** True when a and b differ by one insertion, deletion, substitution or swap of neighbours. */
export function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

interface Entry {
  complex: ComplexRec;
  name: string[];
  first: string;
  aka: string[][];
  routes: Set<string>;
}

export class StationSearch {
  private entries: Entry[];

  constructor(net: Network) {
    this.entries = net.selectable.map((c) => {
      const name = tokens(c.name);
      const all = new Set(name);
      for (const id of c.stations) for (const t of tokens(net.station(id)?.name ?? '')) all.add(t);
      return {
        complex: c,
        name: [...all],
        first: name[0] ?? '',
        aka: (c.aka ?? []).map(tokens),
        routes: new Set(c.routes.map((r) => r.toLowerCase())),
      };
    });
  }

  find(query: string, limit = 12): ComplexRec[] {
    const q = tokens(query);
    if (!q.length) return [];
    const scored: { c: ComplexRec; score: number }[] = [];
    for (const e of this.entries) {
      let total = 0;
      let ok = true;
      for (let i = 0; i < q.length; i++) {
        const s = scoreToken(q[i], e, i === 0);
        if (s <= 0) {
          ok = false;
          break;
        }
        total += s;
      }
      if (!ok) continue;
      // Bigger hubs first among equals; shorter names slightly ahead.
      total += Math.min(e.complex.routes.length, 8) * 0.25 - e.name.length * 0.05;
      scored.push({ c: e.complex, score: total });
    }
    scored.sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
    return scored.slice(0, limit).map((s) => s.c);
  }
}

function scoreToken(tok: string, e: Entry, isFirstQueryToken: boolean): number {
  let best = 0;
  const numeric = /^\d+$/.test(tok);
  for (const n of e.name) {
    let s = 0;
    if (n === tok) s = 10;
    else if (n.startsWith(tok)) s = numeric ? 4 : 7;
    else if (tok.length >= 4 && n.length >= 4 && nearlyEqual(tok, n)) s = 3;
    if (s && isFirstQueryToken && n === e.first) s += 1.5;
    if (s > best) best = s;
  }
  for (const aka of e.aka) {
    for (const n of aka) {
      let s = 0;
      if (n === tok) s = 9;
      else if (n.startsWith(tok)) s = 6;
      else if (tok.length >= 4 && n.length >= 4 && nearlyEqual(tok, n)) s = 2.5;
      if (s > best) best = s;
    }
  }
  if (tok.length <= 2 && e.routes.has(tok) && best < 6) best = 6;
  return best;
}
