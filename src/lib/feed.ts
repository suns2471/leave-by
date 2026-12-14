// Decodes an MTA subway GTFS-realtime feed, including the NYCT extensions
// (field 1001 on FeedHeader, TripDescriptor and StopTimeUpdate).
// Spec: https://mta.info/document/134521

import { Reader } from './pb.ts';

export interface StopEvent {
  /** Platform stop id, e.g. "127N". */
  stopId: string;
  /** Predicted arrival, epoch seconds. Falls back to departure when absent. */
  arr: number;
  /** Predicted departure, epoch seconds. Falls back to arrival when absent. */
  dep: number;
}

export interface Trip {
  tripId: string;
  routeId: string;
  startDate: string;
  /** NYCT train id, e.g. "06 0123+ PEL/BBR". */
  trainId: string;
  /** True once a physical train has been assigned to this scheduled trip. */
  assigned: boolean;
  /** Remaining stops in order. */
  stops: StopEvent[];
}

export interface Feed {
  /** When the MTA generated this feed, epoch seconds. */
  timestamp: number;
  nyctVersion: string;
  trips: Trip[];
}

function readTime(r: Reader): number {
  // StopTimeEvent { delay = 1; time = 2; uncertainty = 3 }
  let time = 0;
  while (r.more()) {
    const f = r.field();
    if (f === 2 && r.wire === 0) time = r.varint();
    else r.skip();
  }
  return time;
}

function readStopTimeUpdate(r: Reader): StopEvent | null {
  let stopId = '';
  let arr = 0;
  let dep = 0;
  let relationship = 0;
  while (r.more()) {
    const f = r.field();
    if (f === 2 && r.wire === 2) arr = readTime(r.sub());
    else if (f === 3 && r.wire === 2) dep = readTime(r.sub());
    else if (f === 4 && r.wire === 2) stopId = r.string();
    else if (f === 5 && r.wire === 0) relationship = r.varint();
    else r.skip();
  }
  // schedule_relationship: 1 = SKIPPED, 2 = NO_DATA
  if (!stopId || relationship === 1 || relationship === 2) return null;
  if (!arr && !dep) return null;
  return { stopId, arr: arr || dep, dep: dep || arr };
}

interface TripDescriptor {
  tripId: string;
  routeId: string;
  startDate: string;
  trainId: string;
  assigned: boolean;
  canceled: boolean;
}

function readNyctTrip(r: Reader, t: TripDescriptor): void {
  // NyctTripDescriptor { train_id = 1; is_assigned = 2; direction = 3 }
  // direction is left out: the B-division feeds omit it for northbound trains,
  // and the N/S suffix of each stop id already carries it.
  while (r.more()) {
    const f = r.field();
    if (f === 1 && r.wire === 2) t.trainId = r.string();
    else if (f === 2 && r.wire === 0) t.assigned = r.varint() !== 0;
    else r.skip();
  }
}

function readTripDescriptor(r: Reader): TripDescriptor {
  const t: TripDescriptor = {
    tripId: '',
    routeId: '',
    startDate: '',
    trainId: '',
    assigned: false,
    canceled: false,
  };
  while (r.more()) {
    const f = r.field();
    if (f === 1 && r.wire === 2) t.tripId = r.string();
    else if (f === 3 && r.wire === 2) t.startDate = r.string();
    else if (f === 4 && r.wire === 0) t.canceled = r.varint() === 3;
    else if (f === 5 && r.wire === 2) t.routeId = r.string();
    else if (f === 1001 && r.wire === 2) readNyctTrip(r.sub(), t);
    else r.skip();
  }
  return t;
}

function readTripUpdate(r: Reader): Trip | null {
  let desc: TripDescriptor | null = null;
  const stops: StopEvent[] = [];
  while (r.more()) {
    const f = r.field();
    if (f === 1 && r.wire === 2) desc = readTripDescriptor(r.sub());
    else if (f === 2 && r.wire === 2) {
      const s = readStopTimeUpdate(r.sub());
      if (s) stops.push(s);
    } else r.skip();
  }
  if (!desc || desc.canceled || !desc.tripId) return null;
  return {
    tripId: desc.tripId,
    routeId: desc.routeId,
    startDate: desc.startDate,
    trainId: desc.trainId,
    assigned: desc.assigned,
    stops,
  };
}

export function decodeFeed(bytes: Uint8Array): Feed {
  const feed: Feed = { timestamp: 0, nyctVersion: '', trips: [] };
  const r = new Reader(bytes);
  while (r.more()) {
    const f = r.field();
    if (f === 1 && r.wire === 2) {
      // FeedHeader { gtfs_realtime_version = 1; incrementality = 2; timestamp = 3; nyct = 1001 }
      const h = r.sub();
      while (h.more()) {
        const hf = h.field();
        if (hf === 3 && h.wire === 0) feed.timestamp = h.varint();
        else if (hf === 1001 && h.wire === 2) {
          const n = h.sub();
          while (n.more()) {
            const nf = n.field();
            if (nf === 1 && n.wire === 2) feed.nyctVersion = n.string();
            else n.skip();
          }
        } else h.skip();
      }
    } else if (f === 2 && r.wire === 2) {
      // FeedEntity { id = 1; is_deleted = 2; trip_update = 3; vehicle = 4; alert = 5 }
      const e = r.sub();
      while (e.more()) {
        const ef = e.field();
        if (ef === 3 && e.wire === 2) {
          const trip = readTripUpdate(e.sub());
          if (trip && trip.stops.length) feed.trips.push(trip);
        } else e.skip();
      }
    } else r.skip();
  }
  return feed;
}
