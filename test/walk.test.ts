import { describe, expect, it } from 'vitest';
import { estimateWalk, gridMeters, nearbyStations, onManhattanGrid, straightMeters, walkMinutes } from '../src/lib/walk.ts';
import type { LatLon } from '../src/lib/walk.ts';
import { loadNetwork } from './helpers.ts';

const RAD = Math.PI / 180;
/** Moves `m` metres from `p` on a compass bearing. */
function move(p: LatLon, bearingDeg: number, m: number): LatLon {
  const north = Math.cos(bearingDeg * RAD) * m;
  const east = Math.sin(bearingDeg * RAD) * m;
  return { lat: p.lat + north / 111320, lon: p.lon + east / (111320 * Math.cos(p.lat * RAD)) };
}

describe('walk distance', () => {
  const midtown = { lat: 40.7536, lon: -73.9832 };

  it('measures straight lines in metres', () => {
    expect(straightMeters(midtown, move(midtown, 0, 500))).toBeCloseTo(500, 0);
    expect(straightMeters(midtown, move(midtown, 90, 500))).toBeCloseTo(500, 0);
  });

  it('measures along avenues and cross streets on the Manhattan grid', () => {
    const upAnAvenue = move(midtown, 29, 400);
    const acrossTown = move(midtown, 119, 300);
    const corner = move(upAnAvenue, 119, 300);
    expect(gridMeters(midtown, upAnAvenue)).toBeCloseTo(400, 0);
    expect(gridMeters(midtown, acrossTown)).toBeCloseTo(300, 0);
    expect(gridMeters(midtown, corner)).toBeCloseTo(700, 0);
    expect(straightMeters(midtown, corner)).toBeCloseTo(500, 0);
  });

  it('applies the grid only in Manhattan north of 14 St', () => {
    expect(onManhattanGrid('M', midtown)).toBe(true);
    expect(onManhattanGrid('M', { lat: 40.7128, lon: -74.0092 })).toBe(false); // Fulton St area
    expect(onManhattanGrid('Bk', { lat: 40.7536, lon: -73.9832 })).toBe(false);
  });

  it('turns distance into whole minutes at the walking speed', () => {
    expect(walkMinutes(400, 80)).toBe(5);
    expect(walkMinutes(430, 80)).toBe(5);
    expect(walkMinutes(450, 80)).toBe(6);
    expect(walkMinutes(10, 80)).toBe(1);
    expect(walkMinutes(400, 100)).toBe(4);
  });
});

describe('walk estimates on the real station data', () => {
  const net = loadNetwork();
  const find = (name: string, route: string) => net.selectable.find((c) => c.name === name && c.routes.includes(route))!;

  it('uses the nearest entrance, not the middle of the station', () => {
    const unionSq = find('14 St-Union Sq', 'L');
    const [lat, lon] = unionSq.ent![0];
    const est = estimateWalk({ lat, lon }, unionSq);
    expect(est.meters).toBeLessThan(1);
    expect(straightMeters({ lat, lon }, unionSq)).toBeGreaterThan(est.straight);
  });

  it('uses the detour factor in Brooklyn', () => {
    const bedford = find('Bedford Av', 'L');
    const from = move({ lat: bedford.ent![0][0], lon: bedford.ent![0][1] }, 200, 400);
    const est = estimateWalk(from, bedford, 1.3);
    expect(est.meters).toBeCloseTo(est.straight * 1.3, 5);
    expect(est.straight).toBeLessThanOrEqual(400.5);
  });

  it('lists the stations around a point, nearest first, with sensible times', () => {
    // Bryant Park, Midtown.
    const near = nearbyStations(net, { lat: 40.7536, lon: -73.9832 });
    expect(near.length).toBeGreaterThan(8);
    expect(near[0].complex.name).toBe('42 St-Bryant Pk/5 Av');
    expect(near[0].minutes).toBeLessThanOrEqual(3);
    for (let i = 1; i < near.length; i++) expect(near[i].meters).toBeGreaterThanOrEqual(near[i - 1].meters);
    const timesSq = near.find((n) => n.complex.name.startsWith('Times Sq'))!;
    expect(timesSq.minutes).toBeGreaterThanOrEqual(3);
    expect(timesSq.minutes).toBeLessThanOrEqual(8);
    expect(near.every((n) => n.straight <= 1200)).toBe(true);
  });
});

describe('station entrances', () => {
  const net = loadNetwork();

  it('keeps every entrance at its own station', () => {
    // The MTA's entrance table filed four Union Sq stairs under Herald Sq and one
    // the other way round. The data build now matches entrances by stop id.
    const stray: string[] = [];
    for (const c of net.selectable) {
      for (const [lat, lon] of c.ent ?? []) {
        const m = straightMeters({ lat, lon }, c);
        if (m > 500) stray.push(`${c.name}: ${Math.round(m)} m`);
      }
    }
    expect(stray).toEqual([]);
  });

  it('does not make Herald Sq a short walk from Union Sq, or the reverse', () => {
    const unionSq = net.selectable.find((c) => c.name === '14 St-Union Sq')!;
    const heraldSq = net.selectable.find((c) => c.name === '34 St-Herald Sq')!;
    expect(estimateWalk(unionSq, heraldSq).straight).toBeGreaterThan(1200);
    expect(estimateWalk(heraldSq, unionSq).straight).toBeGreaterThan(1200);
    expect(nearbyStations(net, unionSq, 80, 1.3).map((n) => n.complex.name)).not.toContain('34 St-Herald Sq');
  });
});
