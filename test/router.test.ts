import { describe, expect, it } from 'vitest';
import type { Trip } from '../src/lib/feed.ts';
import { Network } from '../src/lib/network.ts';
import type { ComplexRec, StationData } from '../src/lib/network.ts';
import {
  MIN_TRANSFER_SEC,
  SAME_PLATFORM_SEC,
  departures,
  dominates,
  outclasses,
  plan,
  prepareTrips,
  search,
} from '../src/lib/router.ts';
import type { Journey, TripSet } from '../src/lib/router.ts';
import { loadRecorded, rng } from './helpers.ts';

// ---------------------------------------------------------------------------
// A tiny hand-made network for exact checks.
// ---------------------------------------------------------------------------

function tinyNetwork(): Network {
  const st = (id: string, cx: string, x = 180) => ({ id, cx, name: id, routes: [], n: 'Up', s: 'Down', x });
  const cx = (id: string, stations: string[]) => ({ id, name: id, boro: 'M', lat: 0, lon: 0, routes: [], stations, sel: true });
  const data: StationData = {
    version: 1,
    built: '',
    gtfs: '',
    stations: [st('A', '1'), st('B', '2'), st('C', '3'), st('D', '4'), st('E', '2')],
    complexes: [cx('1', ['A']), cx('2', ['B', 'E']), cx('3', ['C']), cx('4', ['D'])],
    transfers: [
      ['B', 'E', 300],
      ['E', 'B', 300],
    ],
  };
  return new Network(data);
}

let tripCounter = 0;
function trip(routeId: string, stops: [string, number][], assigned = true): Trip {
  return {
    tripId: `${routeId}-${++tripCounter}`,
    routeId,
    startDate: '20261214',
    trainId: 'x',
    assigned,
    stops: stops.map(([stopId, t]) => ({ stopId, arr: t, dep: t })),
  };
}

function run(net: Network, trips: Trip[], from: string, to: string, ready: number, opts: { extra?: number; maxTransfers?: number } = {}) {
  return plan(net, prepareTrips(net, trips), {
    from: [from],
    to: [to],
    ready,
    extraTransferSec: opts.extra,
    maxTransfers: opts.maxTransfers,
  });
}

describe('router on a hand-made network', () => {
  const net = tinyNetwork();
  const first = () => trip('1', [['AN', 100], ['BN', 200], ['CN', 300]]);

  it('finds a direct train', () => {
    const js = run(net, [first()], 'A', 'C', 50);
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({ dep: 100, arr: 300, transfers: 0 });
    expect(js[0].legs[0]).toMatchObject({ from: 'A', to: 'C', fromStop: 'AN', toStop: 'CN', dir: 'N', stops: 2, headsign: 'C' });
  });

  it('does not board a train that leaves before you are on the platform', () => {
    expect(run(net, [first()], 'A', 'C', 101)).toHaveLength(0);
    expect(run(net, [first()], 'A', 'C', 100)).toHaveLength(1);
  });

  it('never rides a train backwards', () => {
    expect(run(net, [first()], 'C', 'A', 0)).toHaveLength(0);
  });

  it('waits the listed minimum for a change inside a station', () => {
    const tooTight = trip('2', [['BS', 379], ['DS', 500]]);
    const justRight = trip('2', [['BS', 380], ['DS', 500]]);
    expect(run(net, [first(), tooTight], 'A', 'D', 0)).toHaveLength(0);
    const js = run(net, [first(), justRight], 'A', 'D', 0);
    expect(js).toHaveLength(1);
    expect(js[0].transfers).toBe(1);
    expect(js[0].legs.map((l) => [l.from, l.to])).toEqual([
      ['A', 'B'],
      ['B', 'D'],
    ]);
  });

  it('allows a shorter change to the next train at the same platform', () => {
    const tooTight = trip('3', [['BN', 200 + SAME_PLATFORM_SEC - 1], ['DN', 400]]);
    const justRight = trip('3', [['BN', 200 + SAME_PLATFORM_SEC], ['DN', 400]]);
    expect(run(net, [first(), tooTight], 'A', 'D', 0)).toHaveLength(0);
    const js = run(net, [first(), justRight], 'A', 'D', 0);
    expect(js).toHaveLength(1);
    expect(js[0].legs[1]).toMatchObject({ fromStop: 'BN', dep: 260, arr: 400 });
  });

  it('uses transfers.txt times between stations of a complex', () => {
    const tooTight = trip('4', [['EN', 499], ['DN', 600]]);
    const justRight = trip('4', [['EN', 500], ['DN', 600]]);
    expect(run(net, [first(), tooTight], 'A', 'D', 0)).toHaveLength(0);
    const js = run(net, [first(), justRight], 'A', 'D', 0);
    expect(js[0].legs.map((l) => [l.from, l.to])).toEqual([
      ['A', 'B'],
      ['E', 'D'],
    ]);
  });

  it('adds the extra transfer allowance to every change', () => {
    const t2 = trip('2', [['BS', 380], ['DS', 500]]);
    expect(run(net, [first(), t2], 'A', 'D', 0, { extra: 0 })).toHaveLength(1);
    expect(run(net, [first(), t2], 'A', 'D', 0, { extra: 60 })).toHaveLength(0);
  });

  it('respects the transfer limit', () => {
    const t2 = trip('2', [['BS', 380], ['DS', 500]]);
    expect(run(net, [first(), t2], 'A', 'D', 0, { maxTransfers: 0 })).toHaveLength(0);
    expect(run(net, [first(), t2], 'A', 'D', 0, { maxTransfers: 1 })).toHaveLength(1);
  });

  it('plans two transfers and reports the legs in order', () => {
    const t2 = trip('2', [['BS', 400], ['DS', 500]]);
    const t3 = trip('5', [['DN', 700], ['CN', 800]]);
    const js = run(net, [trip('1', [['AN', 100], ['BN', 200]]), t2, t3], 'A', 'C', 0);
    expect(js).toHaveLength(1);
    expect(js[0].transfers).toBe(2);
    expect(js[0].legs.map((l) => l.routeId)).toEqual(['1', '2', '5']);
    expect(js[0].arr).toBe(800);
  });

  it('skips stops it does not know and still uses the trip', () => {
    const js = run(net, [trip('1', [['AN', 100], ['ZZZN', 150], ['CN', 300], ['YYN', 350]])], 'A', 'C', 0);
    expect(js).toHaveLength(1);
    expect(js[0].legs[0].headsign).toBe('C');
  });

  it('drops an option that leaves earlier and arrives later', () => {
    const slow = trip('1', [['AN', 100], ['CN', 300]]);
    const fast = trip('9', [['AN', 150], ['CN', 290]]);
    const js = run(net, [slow, fast], 'A', 'C', 0);
    expect(js.map((j) => j.dep)).toEqual([150]);
  });

  it('lists later trains in order of departure', () => {
    const a = trip('1', [['AN', 100], ['CN', 300]]);
    const b = trip('1', [['AN', 400], ['CN', 600]]);
    const c = trip('1', [['AN', 700], ['CN', 900]]);
    expect(run(net, [c, a, b], 'A', 'C', 0).map((j) => j.dep)).toEqual([100, 400, 700]);
  });

  it('carries the unassigned flag through to the leg', () => {
    const js = run(net, [trip('1', [['AN', 100], ['CN', 300]], false)], 'A', 'C', 0);
    expect(js[0].legs[0].assigned).toBe(false);
  });
});

describe('the board of next trains', () => {
  const net = tinyNetwork();
  const board = (trips: Trip[], from: string, to: string, ready: number, maxResults = 5) =>
    departures(net, prepareTrips(net, trips), { from: [from], to: [to], ready, maxResults });

  it('lists every train that feeds the same connection, earliest first', () => {
    // Three trains from A reach B before the one onward train to D.
    const feeders = [100, 160, 220].map((t) => trip('1', [['AN', t], ['BN', t + 60]]));
    const onward = trip('3', [['BN', 400], ['DN', 500]]);
    const js = board([...feeders, onward], 'A', 'D', 0);
    expect(js.map((j) => j.dep)).toEqual([100, 160, 220]);
    expect(js.every((j) => j.arr === 500 && j.transfers === 1)).toBe(true);
    // `plan` keeps only the last one, which is why the board does not use it.
    expect(run(net, [...feeders, onward], 'A', 'D', 0).map((j) => j.dep)).toEqual([220]);
  });

  it('lists direct trains in order of departure', () => {
    const trains = [700, 100, 400].map((t) => trip('1', [['AN', t], ['CN', t + 200]]));
    expect(board(trains, 'A', 'C', 0).map((j) => j.dep)).toEqual([100, 400, 700]);
  });

  it('leaves out a train that a later one overtakes', () => {
    const local = trip('1', [['AN', 100], ['CN', 900]]);
    const express = trip('9', [['AN', 200], ['CN', 500]]);
    expect(board([local, express], 'A', 'C', 0).map((j) => j.legs[0].routeId)).toEqual(['9']);
  });

  it('starts from the given time and stops at the row limit', () => {
    const trains = [100, 200, 300, 400, 500, 600, 700].map((t) => trip('1', [['AN', t], ['CN', t + 50]]));
    expect(board(trains, 'A', 'C', 250).map((j) => j.dep)).toEqual([300, 400, 500, 600, 700]);
    expect(board(trains, 'A', 'C', 0, 3).map((j) => j.dep)).toEqual([100, 200, 300]);
  });

  it('keeps a slower direct train only when the transfer it saves is worth the time', () => {
    const feeder = trip('1', [['AN', 100], ['BN', 200]]);
    const onward = trip('3', [['BN', 300], ['DN', 400]]);
    const slowDirect = trip('7', [['AN', 100], ['DN', 2000]]);
    const okDirect = trip('7', [['AN', 100], ['DN', 700]]);
    expect(board([feeder, onward, slowDirect], 'A', 'D', 0).map((j) => j.transfers)).toEqual([1]);
    expect(board([feeder, onward, okDirect], 'A', 'D', 0).map((j) => j.transfers).sort()).toEqual([0, 1]);
  });
});

describe('option filters', () => {
  const j = (dep: number, arr: number, transfers: number): Journey => ({ legs: [], dep, arr, transfers });

  it('dominates only when no worse on every count', () => {
    expect(dominates(j(10, 50, 0), j(10, 60, 0))).toBe(true);
    expect(dominates(j(10, 50, 0), j(5, 50, 0))).toBe(true);
    expect(dominates(j(10, 50, 0), j(10, 50, 1))).toBe(true);
    expect(dominates(j(10, 50, 0), j(10, 50, 0))).toBe(false);
    expect(dominates(j(10, 50, 1), j(10, 60, 0))).toBe(false);
    expect(dominates(j(5, 40, 0), j(10, 50, 0))).toBe(false);
  });

  it('hides a much slower option that only saves a transfer', () => {
    const quick = j(600, 1900, 2);
    expect(outclasses(quick, j(360, 4600, 1))).toBe(true); // 45 min later for one transfer fewer
    expect(outclasses(quick, j(600, 2200, 1))).toBe(false); // 5 min later: worth offering
  });

  it('hides an option that adds transfers to leave a little later', () => {
    const direct = j(600, 4200, 0);
    expect(outclasses(direct, j(720, 4200, 2))).toBe(true); // 2 min later, two more transfers
    expect(outclasses(direct, j(1500, 4200, 2))).toBe(false); // 15 min later: a real alternative
    expect(outclasses(direct, j(720, 4000, 2))).toBe(false); // arrives sooner
  });
});

// ---------------------------------------------------------------------------
// Recorded live feeds (Mon 14 Dec 2026, 7:03 AM).
// ---------------------------------------------------------------------------

/** Brute-force earliest arrival with at most one transfer, written without labels or rounds. */
function oracle(net: Network, set: TripSet, from: number[], to: number[], ready: number): number {
  const origins = new Set(from);
  const dests = new Set(to);
  const events: { p: number; s: number; time: number }[] = [];
  let best = Infinity;
  for (const t of set.trips) {
    const m = t.pl.length;
    for (let i = 0; i < m - 1; i++) {
      const p = t.pl[i];
      if (p < 0 || !origins.has(set.platformStation[p]) || t.dep[i] < ready) continue;
      for (let k = i + 1; k < m; k++) {
        const q = t.pl[k];
        if (q < 0 || t.arr[k] < t.dep[i]) continue;
        const s = set.platformStation[q];
        events.push({ p: q, s, time: t.arr[k] });
        if (dests.has(s) && t.arr[k] < best) best = t.arr[k];
      }
      break; // the router boards at the first origin stop of a trip
    }
  }
  const byPlatform = new Map<number, number>();
  const readyAt = new Map<number, number>();
  const lower = (m: Map<number, number>, k: number, v: number) => {
    const cur = m.get(k);
    if (cur === undefined || v < cur) m.set(k, v);
  };
  for (const e of events) {
    lower(byPlatform, e.p, e.time + SAME_PLATFORM_SEC);
    lower(readyAt, e.s, e.time + Math.max(net.selfSec[e.s], MIN_TRANSFER_SEC));
    for (const x of net.transfersFrom[e.s]) lower(readyAt, x.to, e.time + Math.max(x.sec, MIN_TRANSFER_SEC));
  }
  for (const t of set.trips) {
    const m = t.pl.length;
    let boardDep = -1;
    for (let i = 0; i < m; i++) {
      const p = t.pl[i];
      if (p < 0) continue;
      const s = set.platformStation[p];
      if (boardDep >= 0) {
        if (dests.has(s) && t.arr[i] >= boardDep && t.arr[i] < best) best = t.arr[i];
      } else if (i < m - 1) {
        const d = t.dep[i];
        if ((readyAt.get(s) ?? Infinity) <= d || (byPlatform.get(p) ?? Infinity) <= d) boardDep = d;
      }
    }
  }
  return best;
}

function checkJourney(net: Network, set: TripSet, j: Journey, from: string[], to: string[], ready: number): void {
  // Trip ids repeat in the live feeds; the train id tells the trains apart.
  const tripByKey = new Map(set.trips.map((t) => [t.tripId + '|' + t.trainId, t]));
  expect(j.legs.length).toBeGreaterThan(0);
  expect(j.legs.length).toBe(j.transfers + 1);
  expect(j.dep).toBe(j.legs[0].dep);
  expect(j.arr).toBe(j.legs[j.legs.length - 1].arr);
  expect(j.dep).toBeGreaterThanOrEqual(ready);
  expect(from).toContain(j.legs[0].from);
  expect(to).toContain(j.legs[j.legs.length - 1].to);

  j.legs.forEach((leg, i) => {
    // The leg exists in the feed exactly as reported.
    const t = tripByKey.get(leg.tripId + '|' + leg.trainId)!;
    const b = t.stopIds.indexOf(leg.fromStop);
    const a = t.stopIds.indexOf(leg.toStop);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(a).toBeGreaterThan(b);
    expect(t.dep[b]).toBe(leg.dep);
    expect(t.arr[a]).toBe(leg.arr);
    expect(leg.arr).toBeGreaterThanOrEqual(leg.dep);
    expect(leg.stops).toBe(a - b);
    expect(net.indexOfStop(leg.fromStop)).toBe(net.indexOf(leg.from));
    expect(net.indexOfStop(leg.toStop)).toBe(net.indexOf(leg.to));

    if (i === 0) return;
    const prev = j.legs[i - 1];
    expect(prev.tripId + prev.trainId).not.toBe(leg.tripId + leg.trainId);
    let need: number;
    if (prev.toStop === leg.fromStop) {
      need = SAME_PLATFORM_SEC;
    } else if (prev.to === leg.from) {
      need = Math.max(net.selfSec[net.indexOf(leg.from)], MIN_TRANSFER_SEC);
    } else {
      const edge = net.transfersFrom[net.indexOf(prev.to)].find((e) => e.to === net.indexOf(leg.from));
      expect(edge, `no transfer listed from ${prev.to} to ${leg.from}`).toBeDefined();
      need = Math.max(edge!.sec, MIN_TRANSFER_SEC);
    }
    expect(leg.dep - prev.arr).toBeGreaterThanOrEqual(need);
  });
}

describe('router on recorded live feeds', () => {
  const { net, set, now } = loadRecorded();
  const ready = now + 300;
  const cx = (name: string, route?: string): ComplexRec => {
    const c = net.selectable.find((c) => c.name === name && (!route || c.routes.includes(route)));
    if (!c) throw new Error('no complex ' + name);
    return c;
  };
  const go = (a: ComplexRec, b: ComplexRec) => plan(net, set, { from: a.stations, to: b.stations, ready });
  const minutes = (j: Journey) => (j.arr - j.dep) / 60;

  it('has a usable recording', () => {
    expect(set.trips.length).toBeGreaterThan(500);
    expect(net.selectable.length).toBeGreaterThan(250);
  });

  it('Times Sq to Union Sq is a short direct ride on the Broadway line', () => {
    const js = go(cx('Times Sq-42 St/Port Authority Bus Terminal'), cx('14 St-Union Sq'));
    expect(js.length).toBeGreaterThanOrEqual(3);
    for (const j of js) {
      expect(j.transfers).toBe(0);
      expect(['N', 'Q', 'R', 'W']).toContain(j.legs[0].routeId);
      expect(minutes(j)).toBeGreaterThan(3);
      expect(minutes(j)).toBeLessThan(10);
    }
  });

  it('86 St to Fulton St rides the Lexington Av express', () => {
    const js = go(cx('86 St', '4'), cx('Fulton St', '4'));
    expect(js[0].transfers).toBe(0);
    expect(['4', '5']).toContain(js[0].legs[0].routeId);
    expect(js[0].legs[0].dir).toBe('S');
    expect(minutes(js[0])).toBeGreaterThan(12);
    expect(minutes(js[0])).toBeLessThan(28);
  });

  it('Bedford Av to Barclays needs a transfer and starts on the L', () => {
    const js = go(cx('Bedford Av', 'L'), cx('Atlantic Av-Barclays Ctr'));
    expect(js.length).toBeGreaterThan(0);
    for (const j of js) {
      expect(j.transfers).toBeGreaterThanOrEqual(1);
      expect(j.legs[0].routeId).toBe('L');
      expect(minutes(j)).toBeGreaterThan(15);
      expect(minutes(j)).toBeLessThan(50);
    }
  });

  it('Grand Central to Times Sq offers the shuttle or the 7', () => {
    const js = go(cx('Grand Central-42 St'), cx('Times Sq-42 St/Port Authority Bus Terminal'));
    const routes = new Set(js.map((j) => j.legs[0].routeId));
    expect(js.every((j) => j.transfers === 0)).toBe(true);
    expect([...routes].every((r) => ['7', '7X', 'GS'].includes(r))).toBe(true);
  });

  it('Franklin Av to Prospect Park uses the Franklin Av shuttle from the BDFM feed', () => {
    const js = go(cx('Franklin Av', 'C'), cx('Prospect Park'));
    expect(js[0].legs[0].routeId).toBe('FS');
  });

  it('every option on 300 random trips is valid, ordered and not beaten by another', () => {
    const rand = rng(20261214);
    const pick = () => net.selectable[Math.floor(rand() * net.selectable.length)];
    let withResults = 0;
    for (let i = 0; i < 300; i++) {
      const a = pick();
      const b = pick();
      if (a.id === b.id) continue;
      const js = go(a, b);
      if (js.length) withResults++;
      for (const j of js) checkJourney(net, set, j, a.stations, b.stations, ready);
      for (let k = 1; k < js.length; k++) expect(js[k].dep).toBeGreaterThanOrEqual(js[k - 1].dep);
      for (const x of js) for (const y of js) if (x !== y) expect(dominates(x, y)).toBe(false);
      expect(js.length).toBeLessThanOrEqual(6);
    }
    // At 7 AM on a weekday nearly every pair of stations is reachable within two transfers.
    expect(withResults).toBeGreaterThan(270);
  });

  it('agrees with a brute-force search for trips with up to one transfer', () => {
    const rand = rng(7);
    const pick = () => net.selectable[Math.floor(rand() * net.selectable.length)];
    let compared = 0;
    for (let i = 0; i < 150; i++) {
      const a = pick();
      const b = pick();
      if (a.id === b.id) continue;
      const from = a.stations.map((s) => net.indexOf(s));
      const to = b.stations.map((s) => net.indexOf(s));
      const expected = oracle(net, set, from, to, ready);
      const js = search(net, set, from, to, ready, 0, 1);
      const got = js.length ? Math.min(...js.map((j) => j.arr)) : Infinity;
      expect(got, `${a.name} to ${b.name}`).toBe(expected);
      if (expected < Infinity) compared++;
    }
    expect(compared).toBeGreaterThan(100);
  });

  it('the board on 200 random trips is valid, ordered, and one row per train', () => {
    const rand = rng(99);
    const pick = () => net.selectable[Math.floor(rand() * net.selectable.length)];
    let rows = 0;
    for (let i = 0; i < 200; i++) {
      const a = pick();
      const b = pick();
      if (a.id === b.id) continue;
      const js = departures(net, set, { from: a.stations, to: b.stations, ready: now });
      rows += js.length;
      expect(js.length).toBeLessThanOrEqual(5);
      for (const j of js) checkJourney(net, set, j, a.stations, b.stations, now);
      for (let k = 1; k < js.length; k++) expect(js[k].dep).toBeGreaterThanOrEqual(js[k - 1].dep);
      const trains = js.map((j) => j.legs[0].tripId + '|' + j.legs[0].trainId);
      expect(new Set(trains).size).toBe(trains.length);
      // The first row is the earliest way there from now.
      if (js.length) {
        const best = Math.min(...search(net, set, a.stations.map((s) => net.indexOf(s)), b.stations.map((s) => net.indexOf(s)), now, 0, 2).map((j) => j.arr));
        expect(Math.min(...js.map((j) => j.arr))).toBe(best);
      }
    }
    expect(rows).toBeGreaterThan(600);
  });

  it('the board shows consecutive L trains from Bedford Av, not only the last one for each connection', () => {
    const js = departures(net, set, {
      from: cx('Bedford Av', 'L').stations,
      to: cx('42 St-Bryant Pk/5 Av').stations,
      ready: now,
    });
    expect(js).toHaveLength(5);
    expect(js.every((j) => j.legs[0].routeId === 'L')).toBe(true);
    // Rush-hour L trains run a few minutes apart: five of them leave within 25 minutes.
    expect(js[4].dep - js[0].dep).toBeLessThan(25 * 60);
  });

  it('a later start never gives an earlier arrival', () => {
    const a = cx('Bedford Av', 'L');
    const b = cx('Atlantic Av-Barclays Ctr');
    let last = 0;
    for (let dt = 0; dt <= 1800; dt += 300) {
      const js = plan(net, set, { from: a.stations, to: b.stations, ready: now + dt });
      const best = Math.min(...js.map((j) => j.arr));
      expect(best).toBeGreaterThanOrEqual(last);
      last = best;
    }
  });

  it('plans a trip in a few milliseconds', () => {
    const a = cx('Inwood-207 St');
    const b = cx('Coney Island-Stillwell Av');
    go(a, b);
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) go(a, b);
    expect((performance.now() - t0) / 10).toBeLessThan(100);
  });
});
