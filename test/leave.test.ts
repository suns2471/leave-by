import { describe, expect, it } from 'vitest';
import { leaveInfo, placeNear, platformMinutes, resolveWalk, walkMin } from '../src/lib/leave.ts';
import type { Journey } from '../src/lib/router.ts';
import { emptyData, fromBackup, sanitize, toBackup } from '../src/state.ts';
import type { Place } from '../src/state.ts';
import { loadNetwork } from './helpers.ts';

const net = loadNetwork();
const bedford = net.selectable.find((c) => c.name === 'Bedford Av' && c.routes.includes('L'))!;
const entrance = { lat: bedford.ent![0][0], lon: bedford.ent![0][1] };
// About 480 m south of the Bedford Av entrance.
const home: Place = { id: 'home', name: 'Home', lat: entrance.lat - 480 / 111320, lon: entrance.lon, times: {} };
const at = (p: { lat: number; lon: number }, accuracy = 10) => ({ lat: p.lat, lon: p.lon, accuracy });

describe('walk time for a trip', () => {
  it('prefers a value typed in for this trip', () => {
    const data = { ...emptyData(), places: [{ ...home, times: { [bedford.id]: 9 } }], start: 'home' };
    expect(resolveWalk(data, bedford, at(home), 4)).toMatchObject({ kind: 'override', minutes: 4 });
  });

  it("uses the saved place's own minutes when you start from it", () => {
    const data = { ...emptyData(), places: [{ ...home, times: { [bedford.id]: 9 } }], start: 'home' };
    expect(resolveWalk(data, bedford, null, null)).toMatchObject({ kind: 'place-set', minutes: 9, detected: false });
  });

  it("estimates from the place's coordinates when no minutes were typed in", () => {
    const data = { ...emptyData(), places: [home], start: 'home' };
    const w = resolveWalk(data, bedford, null, null);
    expect(w.kind).toBe('place-estimate');
    // 480 m x 1.3 detour at 80 m/min is 7.8 minutes.
    expect(walkMin(w)).toBe(8);
  });

  it('switches to a saved place when the phone is standing at it', () => {
    const data = { ...emptyData(), places: [{ ...home, times: { [bedford.id]: 9 } }] };
    const nearby = { lat: home.lat + 100 / 111320, lon: home.lon };
    expect(resolveWalk(data, bedford, at(nearby), null)).toMatchObject({ kind: 'place-set', minutes: 9, detected: true });
    const farther = { lat: home.lat - 400 / 111320, lon: home.lon };
    expect(resolveWalk(data, bedford, at(farther), null).kind).toBe('here-estimate');
  });

  it('widens the circle when the location fix is poor', () => {
    const fuzzy = { lat: home.lat + 300 / 111320, lon: home.lon };
    expect(placeNear([home], at(fuzzy, 10))).toBeUndefined();
    expect(placeNear([home], at(fuzzy, 200))?.id).toBe('home');
  });

  it('estimates from the current location otherwise', () => {
    const w = resolveWalk(emptyData(), bedford, at(entrance), null);
    expect(w).toMatchObject({ kind: 'here-estimate', minutes: 1 });
  });

  it('gives no walk time when the chosen place has none for this station, and never swaps in another place', () => {
    const office: Place = { id: 'office', name: 'Office', lat: 40.7527, lon: -73.9818, times: {} };
    const bryantPark = net.selectable.find((c) => c.name === '42 St-Bryant Pk/5 Av')!;
    // Home is chosen, but the trip starts in Midtown. The office is right there and is not used.
    const data = { ...emptyData(), places: [home, office], start: 'home' };
    const w = resolveWalk(data, bryantPark, null, null);
    expect(w).toMatchObject({ kind: 'unknown', why: 'place' });
    expect(w.place?.id).toBe('home');
    expect(walkMin(w)).toBeNull();
    // Standing at the office does not change it either: the chosen place decides.
    expect(resolveWalk(data, bryantPark, at(office), null)).toMatchObject({ kind: 'unknown', why: 'place' });
    // Choosing the office gives its estimate.
    const fromOffice = resolveWalk({ ...data, start: 'office' }, bryantPark, null, null);
    expect(fromOffice).toMatchObject({ kind: 'place-estimate', detected: false });
    expect(walkMin(fromOffice)).toBeLessThan(10);
    // A time typed in for that station keeps even a far place usable.
    const typed = { ...home, times: { [bryantPark.id]: 45 } };
    expect(resolveWalk({ ...data, places: [typed] }, bryantPark, null, null)).toMatchObject({ kind: 'place-set', minutes: 45 });
  });

  it('gives no walk time from a location that is too far from the station to walk', () => {
    const bryantPark = net.selectable.find((c) => c.name === '42 St-Bryant Pk/5 Av')!;
    expect(resolveWalk(emptyData(), bryantPark, at(home), null)).toEqual({ kind: 'unknown', why: 'far' });
  });

  it('gives no walk time from where you are until the phone says where that is', () => {
    // A saved place nearby is not assumed: only a chosen place or a real location counts.
    const data = { ...emptyData(), places: [home] };
    expect(resolveWalk(data, bedford, null, null)).toEqual({ kind: 'unknown', why: 'no-location' });
    expect(resolveWalk(emptyData(), bedford, null, null)).toEqual({ kind: 'unknown', why: 'no-location' });
  });

  it('still takes a value typed in for this trip when there is no walk time', () => {
    const data = { ...emptyData(), places: [home], start: 'home' };
    const bryantPark = net.selectable.find((c) => c.name === '42 St-Bryant Pk/5 Av')!;
    expect(resolveWalk(data, bryantPark, null, 12)).toEqual({ kind: 'override', minutes: 12 });
  });

  it('reads street-to-platform minutes per station, then the default', () => {
    const data = emptyData();
    expect(platformMinutes(data, bedford)).toBe(2);
    data.platform[bedford.id] = 4;
    expect(platformMinutes(data, bedford)).toBe(4);
  });
});

describe('leave-by', () => {
  const j = (dep: number): Journey => ({ legs: [], dep, arr: dep + 600, transfers: 0 });

  it('subtracts the walk and the street-to-platform time from the departure', () => {
    const info = leaveInfo(j(10000), 6, 2, 9000);
    expect(info.leaveBy).toBe(10000 - 8 * 60);
    expect(info.slack).toBe(520);
    expect(info.status).toBe('wait');
  });

  it('moves from wait to now to passed, and never drops the train', () => {
    const leaveBy = 10000 - 8 * 60;
    expect(leaveInfo(j(10000), 6, 2, leaveBy - 120).status).toBe('wait');
    expect(leaveInfo(j(10000), 6, 2, leaveBy - 119).status).toBe('now');
    expect(leaveInfo(j(10000), 6, 2, leaveBy).status).toBe('now');
    expect(leaveInfo(j(10000), 6, 2, leaveBy + 1).status).toBe('passed');
    // Four minutes into the walk the leave-by is long gone, but it is still reported.
    expect(leaveInfo(j(10000), 6, 2, leaveBy + 240)).toMatchObject({ status: 'passed', slack: -240, leaveBy });
  });
});

describe('stored data', () => {
  it('survives a round trip through a backup file', () => {
    const data = emptyData();
    data.places.push({ ...home, times: { [bedford.id]: 9 } });
    data.platform[bedford.id] = 3;
    data.saved.push({ from: bedford.id, to: '602' });
    data.settings.speed = 90;
    data.start = 'home';
    expect(fromBackup(toBackup(data))).toEqual(data);
  });

  it('refuses files that are not backups', () => {
    expect(() => fromBackup('not json')).toThrow(/not valid JSON/);
    expect(() => fromBackup('{"hello":1}')).toThrow(/not a Leave By backup/);
  });

  it('repairs damaged or hostile values instead of trusting them', () => {
    const d = sanitize({
      settings: { speed: 9999, detour: 'x', platformMin: -5, maxTransfers: 7 },
      places: [{ name: 'A', lat: 'no', lon: 1 }, { id: 'p', name: 'B', lat: 40.7, lon: -73.9, times: { '1': 500, '2': 'x' } }],
      saved: [{ from: 'a' }, { from: 'a', to: 'b' }],
      start: 'missing-place',
    });
    expect(d.settings).toEqual({ speed: 140, detour: 1.3, platformMin: 0, extraTransferMin: 0, maxTransfers: 2 });
    expect(d.places).toHaveLength(1);
    expect(d.places[0].times).toEqual({ '1': 60 });
    expect(d.saved).toEqual([{ from: 'a', to: 'b' }]);
    expect(d.start).toBe('here');
    expect(sanitize(null)).toEqual(emptyData());
  });

  it('turns recent trips from older versions into routes, with the trip on screen among them', () => {
    const d = sanitize({
      from: 'x',
      to: 'y',
      saved: [{ from: 'a', to: 'b' }],
      recent: [{ from: 'c', to: 'd' }, { from: 'a', to: 'b' }, { from: 'e', to: 'e' }],
    });
    expect(d.saved).toEqual([
      { from: 'x', to: 'y' },
      { from: 'a', to: 'b' },
      { from: 'c', to: 'd' },
    ]);
    expect('recent' in d).toBe(false);
  });
});
