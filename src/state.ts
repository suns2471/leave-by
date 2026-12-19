// Everything the app remembers. It lives in this phone's browser storage and
// nowhere else; Settings can export and restore it as a JSON file.

import { DEFAULT_DETOUR, DEFAULT_SPEED_M_PER_MIN } from './lib/walk.ts';

export interface Place {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Walk minutes you typed in, by station complex id. Stations not listed use the estimate. */
  times: Record<string, number>;
}

export interface TripRef {
  /** Complex ids. */
  from: string;
  to: string;
}

export interface Settings {
  /** Walking speed in metres per minute. */
  speed: number;
  /** Straight-line multiplier used outside the Manhattan grid. */
  detour: number;
  /** Minutes from the street to the platform when a station has no value of its own. */
  platformMin: number;
  /** Extra minutes added to every transfer. */
  extraTransferMin: number;
  maxTransfers: number;
}

export interface AppData {
  v: 1;
  settings: Settings;
  places: Place[];
  /** Street-to-platform minutes by station complex id. */
  platform: Record<string, number>;
  /** Your routes, in the order you added them. */
  saved: TripRef[];
  recentStations: string[];
  from: string;
  to: string;
  /** 'here' or a place id. */
  start: string;
}

export const DEFAULT_SETTINGS: Settings = {
  speed: DEFAULT_SPEED_M_PER_MIN,
  detour: DEFAULT_DETOUR,
  platformMin: 2,
  extraTransferMin: 0,
  maxTransfers: 2,
};

export function emptyData(): AppData {
  return {
    v: 1,
    settings: { ...DEFAULT_SETTINGS },
    places: [],
    platform: {},
    saved: [],
    recentStations: [],
    from: '',
    to: '',
    start: 'here',
  };
}

const KEY = 'leaveby:v1';

const num = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function minutesMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isObj(v)) {
    for (const [k, m] of Object.entries(v)) {
      if (typeof m === 'number' && Number.isFinite(m)) out[k] = Math.min(60, Math.max(0, Math.round(m)));
    }
  }
  return out;
}

function trips(v: unknown): TripRef[] {
  if (!Array.isArray(v)) return [];
  const out: TripRef[] = [];
  for (const t of v) {
    if (isObj(t) && typeof t.from === 'string' && typeof t.to === 'string' && t.from && t.to) {
      out.push({ from: t.from, to: t.to });
    }
  }
  return out;
}

/** Builds valid app data from anything: stored JSON, an imported backup, or junk. */
export function sanitize(raw: unknown): AppData {
  const d = emptyData();
  if (!isObj(raw)) return d;
  const s = isObj(raw.settings) ? raw.settings : {};
  d.settings = {
    speed: num(s.speed, DEFAULT_SETTINGS.speed, 40, 140),
    detour: num(s.detour, DEFAULT_SETTINGS.detour, 1, 2),
    platformMin: num(s.platformMin, DEFAULT_SETTINGS.platformMin, 0, 15),
    extraTransferMin: num(s.extraTransferMin, DEFAULT_SETTINGS.extraTransferMin, 0, 10),
    maxTransfers: Math.round(num(s.maxTransfers, DEFAULT_SETTINGS.maxTransfers, 0, 2)),
  };
  if (Array.isArray(raw.places)) {
    for (const p of raw.places) {
      if (!isObj(p) || typeof p.lat !== 'number' || typeof p.lon !== 'number') continue;
      d.places.push({
        id: str(p.id) || newId(),
        name: str(p.name).slice(0, 40) || 'Place',
        lat: p.lat,
        lon: p.lon,
        times: minutesMap(p.times),
      });
    }
  }
  d.platform = minutesMap(raw.platform);
  // Earlier versions kept recent trips in a list of their own. They are routes now.
  const routes: TripRef[] = [];
  for (const t of [...trips(raw.saved), ...trips(raw.recent)]) {
    if (t.from !== t.to && !routes.some((r) => sameTrip(r, t))) routes.push(t);
  }
  d.saved = routes.slice(0, 30);
  d.recentStations = Array.isArray(raw.recentStations)
    ? raw.recentStations.filter((x): x is string => typeof x === 'string').slice(0, 8)
    : [];
  d.from = str(raw.from);
  d.to = str(raw.to);
  d.start = str(raw.start) || 'here';
  if (d.start !== 'here' && !d.places.some((p) => p.id === d.start)) d.start = 'here';
  // The trip on screen is always one of the routes.
  const current: TripRef = { from: d.from, to: d.to };
  if (d.from && d.to && d.from !== d.to && !d.saved.some((r) => sameTrip(r, current))) d.saved.unshift(current);
  return d;
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function loadData(): AppData {
  try {
    const text = localStorage.getItem(KEY);
    if (text) return sanitize(JSON.parse(text));
  } catch {
    // Storage can be unavailable or hold something unreadable; start clean.
  }
  return emptyData();
}

export function saveData(d: AppData): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
    return true;
  } catch {
    return false;
  }
}

export function sameTrip(a: TripRef, b: TripRef): boolean {
  return a.from === b.from && a.to === b.to;
}

/** A backup file: the app data plus a marker so other JSON is not mistaken for one. */
export function toBackup(d: AppData): string {
  return JSON.stringify({ app: 'leaveby', exported: new Date().toISOString(), data: d }, null, 2);
}

export function fromBackup(text: string): AppData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That is not a backup file: it is not valid JSON.');
  }
  if (!isObj(parsed) || parsed.app !== 'leaveby' || !isObj(parsed.data)) {
    throw new Error('That JSON is not a Leave By backup.');
  }
  return sanitize(parsed.data);
}
