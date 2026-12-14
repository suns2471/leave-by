import fs from 'node:fs';
import path from 'node:path';
import { decodeFeed } from '../src/lib/feed.ts';
import type { Trip } from '../src/lib/feed.ts';
import { Network } from '../src/lib/network.ts';
import type { StationData } from '../src/lib/network.ts';
import { prepareTrips } from '../src/lib/router.ts';
import type { TripSet } from '../src/lib/router.ts';

const root = path.resolve(__dirname, '..');
export const FIXTURE_DIR = path.join(root, 'test/fixtures/mon-0703');
export const FEED_FILES = ['gtfs', 'gtfs-ace', 'gtfs-bdfm', 'gtfs-g', 'gtfs-jz', 'gtfs-l', 'gtfs-nqrw'];

export function readFixture(name: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(path.join(FIXTURE_DIR, name + '.pb')));
}

export function loadNetwork(): Network {
  const data = JSON.parse(fs.readFileSync(path.join(root, 'public/data/stations.json'), 'utf8')) as StationData;
  return new Network(data);
}

export interface Recorded {
  net: Network;
  trips: Trip[];
  set: TripSet;
  /** Latest feed timestamp in the recording, epoch seconds. */
  now: number;
}

let cached: Recorded | undefined;
export function loadRecorded(): Recorded {
  if (cached) return cached;
  const net = loadNetwork();
  const trips: Trip[] = [];
  let now = 0;
  for (const f of FEED_FILES) {
    const feed = decodeFeed(readFixture(f));
    trips.push(...feed.trips);
    now = Math.max(now, feed.timestamp);
  }
  cached = { net, trips, set: prepareTrips(net, trips), now };
  return cached;
}

/** Small deterministic random generator so test pairs are repeatable. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
