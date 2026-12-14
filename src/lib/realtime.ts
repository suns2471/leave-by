// Fetches the MTA's live subway feeds straight from the browser.
// The feeds need no API key and allow cross-origin reads
// (access-control-allow-origin: *), so there is no server in between.

import { decodeFeed } from './feed.ts';
import type { Trip } from './feed.ts';

export const FEED_BASE = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2F';

/** One feed per group of lines. The shuttles ride along: 42 St in the first, Franklin Av in BDFM, Rockaway in ACE. */
export const FEEDS: { id: string; lines: string }[] = [
  { id: 'gtfs', lines: '1 2 3 4 5 6 7 S' },
  { id: 'gtfs-ace', lines: 'A C E' },
  { id: 'gtfs-bdfm', lines: 'B D F M' },
  { id: 'gtfs-g', lines: 'G' },
  { id: 'gtfs-jz', lines: 'J Z' },
  { id: 'gtfs-l', lines: 'L' },
  { id: 'gtfs-nqrw', lines: 'N Q R W' },
];

/** A feed older than this is still used, but flagged. */
export const STALE_AFTER_SEC = 90;
/** A feed older than this is not used at all. */
export const DROP_AFTER_SEC = 300;

export interface FeedStatus {
  id: string;
  lines: string;
  /** When the MTA generated the data in use, epoch seconds. 0 when there is none. */
  timestamp: number;
  /** Why the last fetch failed, or '' when it worked. */
  error: string;
}

export interface Snapshot {
  trips: Trip[];
  feeds: FeedStatus[];
}

export interface TrainSource {
  /** True when trains are a recording, not live. */
  readonly recorded: boolean;
  /** When the recording was made, epoch seconds. 0 for live data. */
  recordedAt: number;
  /** Current time in epoch seconds. */
  now(): number;
  load(): Promise<Snapshot>;
}

export class LiveSource implements TrainSource {
  readonly recorded = false;
  recordedAt = 0;
  private last = new Map<string, { timestamp: number; trips: Trip[] }>();

  now(): number {
    return Date.now() / 1000;
  }

  async load(): Promise<Snapshot> {
    const results = await Promise.all(
      FEEDS.map(async (f) => {
        try {
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 12000);
          try {
            const res = await fetch(FEED_BASE + f.id, { cache: 'no-store', signal: ctl.signal });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const feed = decodeFeed(new Uint8Array(await res.arrayBuffer()));
            if (!feed.timestamp) throw new Error('empty feed');
            this.last.set(f.id, { timestamp: feed.timestamp, trips: feed.trips });
            return '';
          } finally {
            clearTimeout(timer);
          }
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      }),
    );

    const now = this.now();
    const trips: Trip[] = [];
    const feeds: FeedStatus[] = FEEDS.map((f, i) => {
      const held = this.last.get(f.id);
      const usable = held && now - held.timestamp <= DROP_AFTER_SEC;
      if (usable) for (const t of held.trips) trips.push(t);
      return { id: f.id, lines: f.lines, timestamp: usable ? held.timestamp : 0, error: results[i] };
    });
    return { trips, feeds };
  }
}

/** One line of a recording: a header first, then one trip per record. */
export type RecordedLine =
  | { kind: 'header'; timestamp: number }
  | { f: string; r: string; id: string; tr: string; a: 0 | 1; s: [string, number, number][] };

/**
 * Replays a recording as if it were happening now. Used for the preview
 * build, which runs where the live feeds cannot be reached.
 */
export class RecordedSource implements TrainSource {
  readonly recorded = true;
  recordedAt = 0;
  private url: string;
  private lines: RecordedLine[] | null = null;
  private anchor = 0;
  /** Start the replay over after this long, so trains do not run out. */
  private loopSec = 600;

  constructor(url: string) {
    this.url = url;
  }

  now(): number {
    return Date.now() / 1000;
  }

  async load(): Promise<Snapshot> {
    if (!this.lines) {
      const res = await fetch(this.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      this.lines = (await res.json()) as RecordedLine[];
    }
    const now = this.now();
    if (!this.anchor || now - this.anchor > this.loopSec) this.anchor = Math.floor(now);
    const header = this.lines[0];
    const base = 'kind' in header ? header.timestamp : 0;
    this.recordedAt = base;
    const shift = this.anchor - base;
    const trips: Trip[] = [];
    for (const line of this.lines) {
      if ('kind' in line) continue;
      trips.push({
        tripId: line.id,
        routeId: line.r,
        startDate: '',
        trainId: line.tr,
        assigned: line.a === 1,
        stops: line.s.map(([stopId, arr, dep]) => ({ stopId, arr: arr + base + shift, dep: dep + base + shift })),
      });
    }
    const feeds = FEEDS.map((f) => ({ id: f.id, lines: f.lines, timestamp: Math.floor(now), error: '' }));
    return { trips, feeds };
  }
}
