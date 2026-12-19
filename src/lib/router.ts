// Earliest-arrival routing over live train predictions.
//
// This is RAPTOR (round-based public transit routing) run directly on the
// realtime trips rather than on a printed schedule: round 1 finds direct
// trains, round 2 adds one transfer, round 3 a second. Because the search
// space is only what is running right now (about 800 trips), every trip is
// scanned in every round instead of grouping trips into routes.
//
// Arrival labels are kept per platform (stop id such as "127N"), so a change
// to the next train at the same platform can use a shorter minimum than a
// change that crosses the station.

import type { Trip } from './feed.ts';
import type { Network } from './network.ts';

/** Shortest change the router will ever plan, whatever transfers.txt says. */
export const MIN_TRANSFER_SEC = 60;
/** Change to another train at the same platform (same stop id). */
export const SAME_PLATFORM_SEC = 60;

/** A trip prepared for routing: parallel arrays over its remaining stops. */
export interface RTrip {
  routeId: string;
  tripId: string;
  /** NYCT train id. Trip ids repeat in the live feeds, so the pair identifies a train. */
  trainId: string;
  assigned: boolean;
  stopIds: string[];
  /** Platform index per stop, -1 when the stop is not in the network. */
  pl: number[];
  arr: number[];
  dep: number[];
}

export interface TripSet {
  trips: RTrip[];
  /** Platform stop ids seen in the trips. */
  platforms: string[];
  /** Station index of each platform. */
  platformStation: number[];
}

export interface Leg {
  routeId: string;
  tripId: string;
  trainId: string;
  /** False when no physical train has been assigned to the trip yet. */
  assigned: boolean;
  /** Station ids (GTFS parent stop ids). */
  from: string;
  to: string;
  /** Platform stop ids, e.g. "127N". */
  fromStop: string;
  toStop: string;
  /** 'N' or 'S', from the platform stop id. */
  dir: string;
  dep: number;
  arr: number;
  /** Station id of the train's last stop. */
  headsign: string;
  /** Number of stops ridden. */
  stops: number;
}

export interface Journey {
  legs: Leg[];
  dep: number;
  arr: number;
  transfers: number;
}

export interface PlanQuery {
  /** Station ids you can start from (all stations of the origin complex). */
  from: string[];
  /** Station ids that count as arriving. */
  to: string[];
  /** Earliest time you can be on the platform, epoch seconds. */
  ready: number;
  /** Extra seconds added to every transfer. */
  extraTransferSec?: number;
  maxTransfers?: number;
  /** How far past `ready` to look for departures. */
  horizonSec?: number;
  maxResults?: number;
}

export function prepareTrips(net: Network, trips: Trip[]): TripSet {
  const platformIdx = new Map<string, number>();
  const set: TripSet = { trips: [], platforms: [], platformStation: [] };
  for (const t of trips) {
    const n = t.stops.length;
    if (n < 2) continue;
    const r: RTrip = {
      routeId: t.routeId,
      tripId: t.tripId,
      trainId: t.trainId,
      assigned: t.assigned,
      stopIds: new Array(n),
      pl: new Array(n),
      arr: new Array(n),
      dep: new Array(n),
    };
    for (let i = 0; i < n; i++) {
      const s = t.stops[i];
      r.stopIds[i] = s.stopId;
      r.arr[i] = s.arr;
      r.dep[i] = s.dep;
      let p = platformIdx.get(s.stopId);
      if (p === undefined) {
        const station = net.indexOfStop(s.stopId);
        if (station < 0) {
          p = -1;
        } else {
          p = set.platforms.length;
          set.platforms.push(s.stopId);
          set.platformStation.push(station);
        }
        platformIdx.set(s.stopId, p);
      }
      r.pl[i] = p;
    }
    set.trips.push(r);
  }
  return set;
}

function makeLeg(net: Network, set: TripSet, t: RTrip, board: number, alight: number): Leg {
  const fromStop = t.stopIds[board];
  let last = t.pl.length - 1;
  while (last > alight && t.pl[last] < 0) last--;
  const stationId = (i: number) => net.stations[set.platformStation[t.pl[i]]].id;
  return {
    routeId: t.routeId,
    tripId: t.tripId,
    trainId: t.trainId,
    assigned: t.assigned,
    from: stationId(board),
    to: stationId(alight),
    fromStop,
    toStop: t.stopIds[alight],
    dir: fromStop.charAt(fromStop.length - 1),
    dep: t.dep[board],
    arr: t.arr[alight],
    headsign: stationId(last),
    stops: alight - board,
  };
}

/** One earliest-arrival search. Returns at most one journey per transfer count. */
export function search(
  net: Network,
  set: TripSet,
  from: number[],
  to: number[],
  ready: number,
  extra: number,
  maxTransfers: number,
): Journey[] {
  const trips = set.trips;
  const pStation = set.platformStation;
  const nS = net.stations.length;
  const nP = set.platforms.length;
  const K = maxTransfers + 1;

  // arr[k][p]  earliest arrival at platform p using at most k trains
  // rdy[k][s]  earliest time you can board anywhere in station s after at most k trains
  const arr: Float64Array[] = [new Float64Array(nP).fill(Infinity)];
  const rdy: Float64Array[] = [new Float64Array(nS).fill(Infinity)];
  // How each arrival label was made.
  const viaTrip: Int32Array[] = [new Int32Array(nP).fill(-1)];
  const viaBoard: Int32Array[] = [new Int32Array(nP)];
  const viaAlight: Int32Array[] = [new Int32Array(nP)];
  const viaSame: Uint8Array[] = [new Uint8Array(nP)];
  const viaRound: Int8Array[] = [new Int8Array(nP)];
  // How each ready label was made: the platform arrived at, and in which round.
  const rdyFrom: Int32Array[] = [new Int32Array(nS).fill(-1)];
  const rdyRound: Int8Array[] = [new Int8Array(nS)];

  for (const o of from) rdy[0][o] = ready;

  for (let k = 1; k <= K; k++) {
    const prevArr = arr[k - 1];
    const prevRdy = rdy[k - 1];
    const prevTrip = viaTrip[k - 1];
    const a = (arr[k] = prevArr.slice());
    const vt = (viaTrip[k] = prevTrip.slice());
    const vb = (viaBoard[k] = viaBoard[k - 1].slice());
    const va = (viaAlight[k] = viaAlight[k - 1].slice());
    const vs = (viaSame[k] = viaSame[k - 1].slice());
    const vr = (viaRound[k] = viaRound[k - 1].slice());

    for (let ti = 0; ti < trips.length; ti++) {
      const t = trips[ti];
      const m = t.pl.length;
      let board = -1;
      let same = 0;
      let boardDep = 0;
      for (let i = 0; i < m; i++) {
        const p = t.pl[i];
        if (p < 0) continue;
        if (board >= 0) {
          const at = t.arr[i];
          if (at < a[p] && at >= boardDep) {
            a[p] = at;
            vt[p] = ti;
            vb[p] = board;
            va[p] = i;
            vs[p] = same;
            vr[p] = k;
          }
        } else if (i < m - 1) {
          const d = t.dep[i];
          if (prevRdy[pStation[p]] <= d) {
            board = i;
            same = 0;
            boardDep = d;
          } else if (prevTrip[p] >= 0 && prevTrip[p] !== ti && prevArr[p] + SAME_PLATFORM_SEC + extra <= d) {
            board = i;
            same = 1;
            boardDep = d;
          }
        }
      }
    }

    const r = (rdy[k] = prevRdy.slice());
    const rf = (rdyFrom[k] = rdyFrom[k - 1].slice());
    const rr = (rdyRound[k] = rdyRound[k - 1].slice());
    if (k < K) {
      for (let p = 0; p < nP; p++) {
        const at = a[p];
        if (at >= prevArr[p]) continue;
        const s = pStation[p];
        const own = at + Math.max(net.selfSec[s], MIN_TRANSFER_SEC) + extra;
        if (own < r[s]) {
          r[s] = own;
          rf[s] = p;
          rr[s] = k;
        }
        for (const e of net.transfersFrom[s]) {
          const other = at + Math.max(e.sec, MIN_TRANSFER_SEC) + extra;
          if (other < r[e.to]) {
            r[e.to] = other;
            rf[e.to] = p;
            rr[e.to] = k;
          }
        }
      }
    }
  }

  const isDest = new Uint8Array(nS);
  for (const s of to) isDest[s] = 1;

  const out: Journey[] = [];
  let best = Infinity;
  for (let k = 1; k <= K; k++) {
    let d = -1;
    for (let p = 0; p < nP; p++) {
      if (isDest[pStation[p]] && arr[k][p] < best && (d < 0 || arr[k][p] < arr[k][d])) d = p;
    }
    if (d < 0) continue;
    best = arr[k][d];

    const legs: Leg[] = [];
    let p = d;
    let round = k;
    for (let guard = 0; guard <= K; guard++) {
      const made = viaRound[round][p];
      const ti = viaTrip[round][p];
      if (ti < 0 || made < 1) break;
      const board = viaBoard[round][p];
      legs.unshift(makeLeg(net, set, trips[ti], board, viaAlight[round][p]));
      const boardPlatform = trips[ti].pl[board];
      const before = made - 1;
      if (viaSame[round][p]) {
        p = boardPlatform;
        round = before;
        continue;
      }
      const boardStation = pStation[boardPlatform];
      const walkedIn = rdyRound[before][boardStation];
      if (walkedIn === 0) break; // boarded at the origin
      p = rdyFrom[before][boardStation];
      round = walkedIn;
    }
    if (legs.length) {
      out.push({ legs, dep: legs[0].dep, arr: legs[legs.length - 1].arr, transfers: legs.length - 1 });
    }
  }
  return out;
}

/** True when `a` is at least as good as `b` on every count and better on one. */
export function dominates(a: Journey, b: Journey): boolean {
  return (
    a.dep >= b.dep &&
    a.arr <= b.arr &&
    a.transfers <= b.transfers &&
    (a.dep > b.dep || a.arr < b.arr || a.transfers < b.transfers)
  );
}

/** An extra transfer has to save at least this much time to be worth showing. */
export const TRANSFER_WORTH_SEC = 480;
/** Leaving this much earlier is better than adding a transfer to arrive at the same time. */
export const TRANSFER_HEADSTART_SEC = 300;

/**
 * True when `b` is not worth showing next to `a`, although neither strictly
 * dominates the other:
 *  - `b` has fewer transfers but arrives much later than `a`, which leaves no earlier;
 *  - `b` adds transfers only to leave a few minutes later and arrive no sooner.
 */
export function outclasses(a: Journey, b: Journey): boolean {
  if (a.transfers > b.transfers) {
    return a.dep >= b.dep && a.arr + TRANSFER_WORTH_SEC * (a.transfers - b.transfers) <= b.arr;
  }
  if (a.transfers < b.transfers) {
    return a.arr <= b.arr && a.dep >= b.dep - TRANSFER_HEADSTART_SEC * (b.transfers - a.transfers);
  }
  return false;
}

/**
 * The options worth showing, in order of departure: every journey that no
 * other journey beats on departure, arrival and transfers at once, minus the
 * ones that trade badly between time and transfers.
 */
export function plan(net: Network, set: TripSet, q: PlanQuery): Journey[] {
  const from = q.from.map((id) => net.indexOf(id)).filter((i) => i >= 0);
  const to = q.to.map((id) => net.indexOf(id)).filter((i) => i >= 0);
  if (!from.length || !to.length) return [];
  const extra = q.extraTransferSec ?? 0;
  const maxTransfers = q.maxTransfers ?? 2;
  const end = q.ready + (q.horizonSec ?? 3600);
  const maxResults = q.maxResults ?? 6;

  const found = new Map<string, Journey>();
  let t = q.ready;
  for (let i = 0; i < 24 && t <= end; i++) {
    const js = search(net, set, from, to, t, extra, maxTransfers);
    if (!js.length) break;
    let earliest = Infinity;
    for (const j of js) {
      const key = j.dep + '|' + j.arr + '|' + j.transfers;
      if (!found.has(key)) found.set(key, j);
      if (j.dep < earliest) earliest = j.dep;
    }
    t = earliest + 1;
  }

  const all = [...found.values()].filter((j) => j.dep <= end);
  const pareto = all.filter((j) => !all.some((o) => o !== j && dominates(o, j)));
  const kept = pareto.filter((j) => !pareto.some((o) => o !== j && outclasses(o, j)));
  kept.sort((x, y) => x.dep - y.dep || x.arr - y.arr || x.transfers - y.transfers);
  return kept.slice(0, maxResults);
}

/**
 * The next trains to board at the origin, in order of departure: the board.
 *
 * Each row answers "if I am on the platform just before this train leaves,
 * is it the one to take, and when do I arrive?". Unlike `plan`, an earlier
 * train is kept even when a later one reaches the same connection, because
 * someone already on the way wants to see every train they could still step
 * onto. A train is left out only when boarding it is never the quickest way
 * (a local that the next express overtakes), or when it saves a transfer at
 * too high a cost in time.
 */
export function departures(net: Network, set: TripSet, q: PlanQuery): Journey[] {
  const from = q.from.map((id) => net.indexOf(id)).filter((i) => i >= 0);
  const to = q.to.map((id) => net.indexOf(id)).filter((i) => i >= 0);
  if (!from.length || !to.length) return [];
  const extra = q.extraTransferSec ?? 0;
  const maxTransfers = q.maxTransfers ?? 2;
  const end = q.ready + (q.horizonSec ?? 3600);
  const maxResults = q.maxResults ?? 5;

  // Best journey per first train. Trip ids repeat in the feeds, so the train id is part of the key.
  const byTrain = new Map<string, Journey>();
  let t = q.ready;
  for (let i = 0; i < 40 && t <= end; i++) {
    const js = search(net, set, from, to, t, extra, maxTransfers);
    if (!js.length) break;
    let earliest = Infinity;
    for (const j of js) {
      const first = j.legs[0];
      const key = first.tripId + '|' + first.trainId + '|' + first.fromStop;
      const held = byTrain.get(key);
      if (!held || j.arr < held.arr || (j.arr === held.arr && j.transfers < held.transfers)) byTrain.set(key, j);
      if (j.dep < earliest) earliest = j.dep;
    }
    // Everything leaving up to `earliest` is now settled. Stop once enough rows are.
    let settled = 0;
    for (const j of byTrain.values()) if (j.dep <= earliest) settled++;
    if (settled >= maxResults + 2) break;
    t = earliest + 1;
  }

  const all = [...byTrain.values()].filter((j) => j.dep <= end);
  const kept = all.filter(
    (b) =>
      !all.some(
        (a) =>
          a !== b &&
          a.transfers > b.transfers &&
          a.dep >= b.dep &&
          a.arr + TRANSFER_WORTH_SEC * (a.transfers - b.transfers) <= b.arr,
      ),
  );
  kept.sort((x, y) => x.dep - y.dep || x.arr - y.arr || x.transfers - y.transfers);
  return kept.slice(0, maxResults);
}
