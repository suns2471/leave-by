// The static subway network: stations, complexes and transfer times.
// Built by scripts/build_data.py into public/data/stations.json.

export interface StationRec {
  /** GTFS parent stop id, e.g. "127". Platforms are this plus N or S. */
  id: string;
  /** Complex id. */
  cx: string;
  name: string;
  routes: string[];
  /** Direction label for northbound platforms, e.g. "Uptown". */
  n: string;
  /** Direction label for southbound platforms, e.g. "Downtown". */
  s: string;
  /** Minimum seconds to change trains inside this station. */
  x: number;
}

export interface ComplexRec {
  id: string;
  name: string;
  /** M, Bk, Q, Bx or SI. */
  boro: string;
  lat: number;
  lon: number;
  routes: string[];
  stations: string[];
  /** True when the complex can be picked as a start or end. */
  sel?: boolean;
  /** Entrance coordinates as [lat, lon]. Only on selectable complexes. */
  ent?: [number, number][];
  /** Everyday names that are not in the official name. */
  aka?: string[];
}

export interface StationData {
  version: number;
  built: string;
  gtfs: string;
  complexes: ComplexRec[];
  stations: StationRec[];
  transfers: [string, string, number][];
}

export interface TransferEdge {
  to: number;
  sec: number;
}

export class Network {
  data: StationData;
  stations: StationRec[];
  complexes: ComplexRec[];
  selectable: ComplexRec[];
  private stationIdx = new Map<string, number>();
  private complexMap = new Map<string, ComplexRec>();
  selfSec: number[];
  transfersFrom: TransferEdge[][];

  constructor(data: StationData) {
    this.data = data;
    this.stations = data.stations;
    this.complexes = data.complexes;
    this.selectable = data.complexes.filter((c) => c.sel);
    data.stations.forEach((s, i) => this.stationIdx.set(s.id, i));
    data.complexes.forEach((c) => this.complexMap.set(c.id, c));
    this.selfSec = data.stations.map((s) => s.x);
    this.transfersFrom = data.stations.map(() => []);
    for (const [from, to, sec] of data.transfers) {
      const a = this.stationIdx.get(from);
      const b = this.stationIdx.get(to);
      if (a !== undefined && b !== undefined) this.transfersFrom[a].push({ to: b, sec });
    }
  }

  /** Index of a station by its parent id, or -1. */
  indexOf(stationId: string): number {
    return this.stationIdx.get(stationId) ?? -1;
  }

  /** Index of the station a platform stop id such as "127N" belongs to, or -1. */
  indexOfStop(stopId: string): number {
    const direct = this.stationIdx.get(stopId);
    if (direct !== undefined) return direct;
    const last = stopId.charCodeAt(stopId.length - 1);
    if (last === 78 || last === 83) {
      return this.stationIdx.get(stopId.slice(0, -1)) ?? -1;
    }
    return -1;
  }

  station(id: string): StationRec | undefined {
    const i = this.stationIdx.get(id);
    return i === undefined ? undefined : this.stations[i];
  }

  complex(id: string): ComplexRec | undefined {
    return this.complexMap.get(id);
  }

  complexOfStation(stationId: string): ComplexRec | undefined {
    const s = this.station(stationId);
    return s ? this.complexMap.get(s.cx) : undefined;
  }
}

/** The letter or number shown for a realtime route id. */
export function routeLabel(routeId: string): string {
  switch (routeId) {
    case 'GS':
    case 'FS':
    case 'H':
      return 'S';
    case '6X':
      return '6';
    case '7X':
      return '7';
    case 'FX':
      return 'F';
    case 'SS':
      return 'SI';
    default:
      return routeId;
  }
}

export function isExpressVariant(routeId: string): boolean {
  return routeId === '6X' || routeId === '7X' || routeId === 'FX';
}
