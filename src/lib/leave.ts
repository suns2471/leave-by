// Turns a journey and a walk time into "when do I leave".

import type { ComplexRec } from './network.ts';
import type { Journey } from './router.ts';
import type { AppData, Place } from '../state.ts';
import { AT_PLACE_M, WALK_REACH_M, estimateWalk, straightMeters, walkMinutes } from './walk.ts';

export interface Position {
  lat: number;
  lon: number;
  /** Accuracy radius in metres, as reported by the phone. */
  accuracy: number;
}

export type WalkKind =
  | 'override' // typed in for this trip
  | 'place-set' // typed into a saved place's table
  | 'place-estimate' // estimated from a saved place's coordinates
  | 'here-estimate'; // estimated from the phone's location

/** A walk time, and where it came from. */
export interface KnownWalk {
  kind: WalkKind;
  minutes: number;
  /** The saved place used, if any. */
  place?: Place;
  /** True when the place was picked because the phone is standing at it. */
  detected?: boolean;
  /** Estimated walking distance in metres, when estimated. */
  meters?: number;
}

/**
 * No walk time. No number is made up to stand in for it: the page shows a
 * dash, and leave-by times are left out until there is a real one.
 */
export interface UnknownWalk {
  kind: 'unknown';
  why:
    | 'place' // the place you chose has no time to this station and is too far to estimate
    | 'far' // the phone is too far from this station to walk
    | 'no-location'; // starting from where you are, and the phone has not said where that is
  /** The chosen place, when that is why. */
  place?: Place;
}

export type Walk = KnownWalk | UnknownWalk;

/** The minutes of a walk, or null when there is no walk time. */
export function walkMin(w: Walk | undefined): number | null {
  return w && w.kind !== 'unknown' ? w.minutes : null;
}

/** Where plus starts counting from when there is no walk time. */
export const FIRST_WALK_MIN = 5;

export function placeNear(places: Place[], pos: Position): Place | undefined {
  let best: Place | undefined;
  let bestM = Infinity;
  // Poor accuracy widens the circle, up to a point.
  const reach = AT_PLACE_M + Math.min(pos.accuracy, 250);
  for (const p of places) {
    const m = straightMeters(pos, p);
    if (m <= reach && m < bestM) {
      best = p;
      bestM = m;
    }
  }
  return best;
}

/** True when starting from this place to this station makes sense. */
export function placeInReach(place: Place, origin: ComplexRec): boolean {
  if (place.times[origin.id] !== undefined) return true;
  return estimateWalk(place, origin).straight <= WALK_REACH_M;
}

function fromPlace(place: Place, origin: ComplexRec, data: AppData, detected: boolean): KnownWalk {
  const set = place.times[origin.id];
  if (set !== undefined) return { kind: 'place-set', minutes: set, place, detected };
  const est = estimateWalk(place, origin, data.settings.detour);
  return {
    kind: 'place-estimate',
    minutes: walkMinutes(est.meters, data.settings.speed),
    place,
    meters: est.meters,
    detected,
  };
}

/**
 * Picks the walk time for a trip. First match wins:
 *  1. a value typed in for this trip;
 *  2. the saved place you chose to start from: its own time for this station,
 *     or an estimate when the station is within walking reach;
 *  3. starting from where you are: the saved place the phone is standing at,
 *     or an estimate from the phone's location.
 * Whatever you chose is the only thing used. A place with no time for this
 * station, or a location too far away, gives no walk time; another place is
 * never swapped in, and no stand-in number is made up.
 */
export function resolveWalk(
  data: AppData,
  origin: ComplexRec,
  position: Position | null,
  override: number | null,
): Walk {
  if (override !== null) return { kind: 'override', minutes: override };
  if (data.start !== 'here') {
    const place = data.places.find((p) => p.id === data.start);
    if (place) {
      return placeInReach(place, origin) ? fromPlace(place, origin, data, false) : { kind: 'unknown', why: 'place', place };
    }
  }
  if (!position) return { kind: 'unknown', why: 'no-location' };
  const near = placeNear(data.places, position);
  if (near && placeInReach(near, origin)) return fromPlace(near, origin, data, true);
  const est = estimateWalk(position, origin, data.settings.detour);
  if (est.straight <= WALK_REACH_M) {
    return { kind: 'here-estimate', minutes: walkMinutes(est.meters, data.settings.speed), meters: est.meters };
  }
  return { kind: 'unknown', why: 'far' };
}

export function platformMinutes(data: AppData, origin: ComplexRec): number {
  return data.platform[origin.id] ?? data.settings.platformMin;
}

/** A train stays on the board this long after its predicted departure. */
export const LINGER_SEC = 30;

/**
 * Where you stand against a train's leave-by time. Passing it never removes
 * the train: you may already be on your way, so it stays until it departs.
 */
export type LeaveStatus =
  | 'wait' // two minutes or more in hand
  | 'now' // under two minutes: time to go
  | 'passed'; // the leave-by time has gone, the train has not

export interface LeaveInfo {
  /** Latest time to set off, epoch seconds. */
  leaveBy: number;
  /** Seconds until then. Negative once it has passed. */
  slack: number;
  status: LeaveStatus;
}

export function leaveInfo(j: Journey, walkMin: number, platformMin: number, now: number): LeaveInfo {
  const leaveBy = j.dep - (walkMin + platformMin) * 60;
  const slack = leaveBy - now;
  const status: LeaveStatus = slack < 0 ? 'passed' : slack < 120 ? 'now' : 'wait';
  return { leaveBy, slack, status };
}
