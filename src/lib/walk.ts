// Walk-time estimates from a point to a station.
//
// Distance is measured to the nearest entrance. In Manhattan above 14 St it is
// measured along the street grid, which runs 29 degrees east of true north.
// Everywhere else it is the straight line times a detour factor.

import type { ComplexRec, Network } from './network.ts';

export const GRID_BEARING_DEG = 29;
export const DEFAULT_SPEED_M_PER_MIN = 80;
export const DEFAULT_DETOUR = 1.3;
/** Stations farther than this (straight line) are left out of a place's table. */
export const PLACE_RADIUS_M = 1200;
/** Past this (straight line) nobody is walking to the station, so the start is not used. */
export const WALK_REACH_M = 2000;
/** Being this close to a saved place counts as being there. */
export const AT_PLACE_M = 150;

const M_PER_DEG_LAT = 111320;
const RAD = Math.PI / 180;
const SIN = Math.sin(GRID_BEARING_DEG * RAD);
const COS = Math.cos(GRID_BEARING_DEG * RAD);

// A point on 14 St (Union Sq). The grid rule applies north of the street
// through this point.
const GRID_SOUTH_EDGE = { lat: 40.7347, lon: -73.9906 };

export interface LatLon {
  lat: number;
  lon: number;
}

/** Offset from a to b in metres, as distance north and distance east. */
function offset(a: LatLon, b: LatLon): { north: number; east: number } {
  const midLat = ((a.lat + b.lat) / 2) * RAD;
  return {
    north: (b.lat - a.lat) * M_PER_DEG_LAT,
    east: (b.lon - a.lon) * M_PER_DEG_LAT * Math.cos(midLat),
  };
}

export function straightMeters(a: LatLon, b: LatLon): number {
  const o = offset(a, b);
  return Math.hypot(o.north, o.east);
}

/** Walking distance along Manhattan's avenues and cross streets. */
export function gridMeters(a: LatLon, b: LatLon): number {
  const o = offset(a, b);
  const alongAvenue = o.north * COS + o.east * SIN;
  const alongStreet = o.east * COS - o.north * SIN;
  return Math.abs(alongAvenue) + Math.abs(alongStreet);
}

/** True for points in Manhattan's regular grid (north of 14 St). */
export function onManhattanGrid(boro: string, p: LatLon): boolean {
  if (boro !== 'M') return false;
  const o = offset(GRID_SOUTH_EDGE, p);
  return o.north * COS + o.east * SIN >= 0;
}

export interface WalkEstimate {
  /** Estimated walking distance in metres. */
  meters: number;
  /** Straight-line distance to the nearest entrance in metres. */
  straight: number;
}

export function estimateWalk(from: LatLon, c: ComplexRec, detour = DEFAULT_DETOUR): WalkEstimate {
  const entrances = c.ent && c.ent.length ? c.ent : [[c.lat, c.lon] as [number, number]];
  const grid = onManhattanGrid(c.boro, c);
  let best: WalkEstimate = { meters: Infinity, straight: Infinity };
  for (const [lat, lon] of entrances) {
    const e = { lat, lon };
    const straight = straightMeters(from, e);
    const meters = grid ? gridMeters(from, e) : straight * detour;
    if (meters < best.meters) best = { meters, straight };
  }
  return best;
}

export function walkMinutes(meters: number, speedMPerMin = DEFAULT_SPEED_M_PER_MIN): number {
  return Math.max(1, Math.round(meters / speedMPerMin));
}

export interface NearbyStation {
  complex: ComplexRec;
  meters: number;
  straight: number;
  minutes: number;
}

/** Selectable stations within `radius` metres (straight line), nearest walk first. */
export function nearbyStations(
  net: Network,
  from: LatLon,
  speed = DEFAULT_SPEED_M_PER_MIN,
  detour = DEFAULT_DETOUR,
  radius = PLACE_RADIUS_M,
): NearbyStation[] {
  const out: NearbyStation[] = [];
  for (const c of net.selectable) {
    // Cheap reject before looking at every entrance.
    if (straightMeters(from, c) > radius + 600) continue;
    const est = estimateWalk(from, c, detour);
    if (est.straight <= radius) {
      out.push({ complex: c, meters: est.meters, straight: est.straight, minutes: walkMinutes(est.meters, speed) });
    }
  }
  out.sort((a, b) => a.meters - b.meters);
  return out;
}
