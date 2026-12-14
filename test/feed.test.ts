import { describe, expect, it } from 'vitest';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { decodeFeed } from '../src/lib/feed.ts';
import { FEED_FILES, readFixture } from './helpers.ts';

const num = (v: unknown): number => (v == null ? 0 : Number(v));

describe('feed decoder', () => {
  for (const name of FEED_FILES) {
    it(`matches the reference GTFS-realtime decoder on ${name}`, () => {
      const bytes = readFixture(name);
      const mine = decodeFeed(bytes);
      const ref = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(bytes);
      expect(mine.timestamp).toBe(num(ref.header.timestamp));

      const expected = [];
      for (const e of ref.entity) {
        const tu = e.tripUpdate;
        if (!tu || !tu.trip.tripId) continue;
        if (tu.trip.scheduleRelationship === 3) continue;
        const stops = [];
        for (const u of tu.stopTimeUpdate ?? []) {
          const arr = num(u.arrival?.time);
          const dep = num(u.departure?.time);
          if (!u.stopId || u.scheduleRelationship === 1 || u.scheduleRelationship === 2) continue;
          if (!arr && !dep) continue;
          stops.push({ stopId: u.stopId, arr: arr || dep, dep: dep || arr });
        }
        if (!stops.length) continue;
        expected.push({
          tripId: tu.trip.tripId,
          routeId: tu.trip.routeId ?? '',
          startDate: tu.trip.startDate ?? '',
          stops,
        });
      }
      expect(mine.trips.length).toBe(expected.length);
      expect(mine.trips.length).toBeGreaterThan(10);
      const got = mine.trips.map((t) => ({ tripId: t.tripId, routeId: t.routeId, startDate: t.startDate, stops: t.stops }));
      expect(got).toEqual(expected);
    });

    it(`reads the NYCT extensions on ${name}`, () => {
      const feed = decodeFeed(readFixture(name));
      expect(feed.nyctVersion).toBe('1.0');
      expect(feed.trips.every((t) => t.trainId.length > 0)).toBe(true);
      expect(feed.trips.some((t) => t.assigned)).toBe(true);
      expect(feed.trips.some((t) => !t.assigned)).toBe(true);
    });
  }

  it('rejects a truncated feed instead of returning partial data', () => {
    const bytes = readFixture('gtfs-g');
    expect(() => decodeFeed(bytes.subarray(0, bytes.length - 7))).toThrow();
  });

  it('returns an empty feed for empty input', () => {
    expect(decodeFeed(new Uint8Array(0)).trips).toEqual([]);
  });
});
