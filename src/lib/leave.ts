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
  | 'here-estimate' // estimated from the phone's location
  | 'unknown'; // starting from where you are with no location and no place nearby: a stand-in value

export interface Walk {
  kind: WalkKind;
  minutes: number;
  /** The saved place used, if any. */
  place?: Place;
  /** True when the place was picked because the phone is standing at it. */
  detected?: boolean;
  /** True when the place was assumed: the phone has not said where it is, and this place is the nearest to the station. */
  assumed?: boolean;
  /** Estimated walking distance in metres, when estimated. */
  meters?: number;
}

/** Minutes used when nothing is known about where you are. */
export const UNKNOWN_WALK_MIN = 5;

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

function fromPlace(place: Place, origin: ComplexRec, data: AppData, how: 'chosen' | 'detected' | 'assumed'): Walk {
  const flags = { detected: how === 'detected', assumed: how === 'assumed' };
  const set = place.times[origin.id];
  if (set !== undefined) return { kind: 'place-set', minutes: set, place, ...flags };
  const est = estimateWalk(place, origin, data.settings.detour);
  return {
    kind: 'place-estimate',
    minutes: walkMinutes(est.meters, data.settings.speed),
    place,
    meters: est.meters,
    ...flags,
  };
}

/**
 * Picks the walk time for a trip. There is always a number. First match wins:
 *  1. a value typed in for this trip;
 *  2. the saved place you picked: its own time for this station, or an
 *     estimate from the place's coordinates, however far away the station is;
 *  3. starting from where you are: the saved place the phone is standing at,
 *     or an estimate from the phone's location, however far;
 *  4. starting from where you are before the phone has said where that is:
 *     the saved place nearest the station, if one is within walking reach;
 *  5. a marked stand-in.
 * The place you picked is never swapped for another one.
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
    if (place) return fromPlace(place, origin, data, 'chosen');
  }
  if (position) {
    const near = placeNear(data.places, position);
    if (near) return fromPlace(near, origin, data, 'detected');
    const est = estimateWalk(position, origin, data.settings.detour);
    return { kind: 'here-estimate', minutes: walkMinutes(est.meters, data.settings.speed), meters: est.meters };
  }
  let nearest: Place | undefined;
  let nearestM = Infinity;
  for (const p of data.places) {
    if (!placeInReach(p, origin)) continue;
    const m = estimateWalk(p, origin, data.settings.detour).meters;
    if (m < nearestM) {
      nearest = p;
      nearestM = m;
    }
  }
  if (nearest) return fromPlace(nearest, origin, data, 'assumed');
  return { kind: 'unknown', minutes: UNKNOWN_WALK_MIN };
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
