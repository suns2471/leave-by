// The app: holds what is on screen, reacts to taps, and keeps train data fresh.

import type { Position, Walk } from '../lib/leave.ts';
import { FIRST_WALK_MIN, LINGER_SEC, platformMinutes, resolveWalk, walkMin } from '../lib/leave.ts';
import type { ComplexRec, Network } from '../lib/network.ts';
import type { FeedStatus, TrainSource } from '../lib/realtime.ts';
import type { Journey, TripSet } from '../lib/router.ts';
import { departures, prepareTrips } from '../lib/router.ts';
import { StationSearch } from '../lib/search.ts';
import { estimateWalk, nearbyStations, straightMeters, walkMinutes } from '../lib/walk.ts';
import type { AppData, Place, Settings, TripRef } from '../state.ts';
import { fromBackup, newId, sameTrip, saveData, toBackup } from '../state.ts';
import type { GeoState, MainModel, PlaceRow } from './views.ts';
import {
  DONE,
  esc,
  fromHtml,
  heroHtml,
  notesHtml,
  noticesHtml,
  optionsHtml,
  pickerResultsHtml,
  placeBodyHtml,
  placesBodyHtml,
  settingsBodyHtml,
  sheetFrame,
  routeHtml,
  scrimHtml,
  linksHtml,
  walkBodyHtml,
} from './views.ts';

type Sheet =
  // Adding a route asks for the start, then the end. `from` carries the start into the second step.
  | { kind: 'picker'; field: 'route-from' | 'route-to' | 'place'; query: string; from?: string }
  | { kind: 'walk' }
  | { kind: 'places'; message: string }
  | { kind: 'place'; id: string; confirmDelete: boolean }
  | { kind: 'settings'; message: string };

/** How often to fetch the feeds while the app is on screen. */
const REFRESH_SEC = 30;
/** Ignore location updates smaller than this. */
const MOVE_M = 15;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class App {
  private root: HTMLElement;
  private net: Network;
  private search: StationSearch;
  private source: TrainSource;
  private data: AppData;
  private storageOk: boolean;
  private version: string;

  private set: TripSet | null = null;
  private feeds: FeedStatus[] = [];
  private loaded = false;
  private loading = false;
  private loadError = '';
  private lastAttempt = 0;
  private journeys: Journey[] = [];

  private position: Position | null = null;
  private geo: GeoState = 'idle';
  private watchId: number | null = null;

  /** Walk minutes typed in for the current trip, if any. */
  private override: number | null = null;
  /** Key of the train whose stops are open on the board, or ''. */
  private expanded = '';
  /** True while the list of routes is dropped down from the strip. */
  private menuOpen = false;
  private sheet: Sheet | null = null;
  private pendingPlaceName = '';
  private scrollBefore = 0;

  private page!: HTMLElement;
  private routeEl!: HTMLElement;
  private sheetEl!: HTMLElement;
  private drawn = new Map<string, string>();

  constructor(root: HTMLElement, net: Network, source: TrainSource, data: AppData, storageOk: boolean, version: string) {
    this.root = root;
    this.net = net;
    this.search = new StationSearch(net);
    this.source = source;
    this.data = data;
    this.storageOk = storageOk;
    this.version = version;
  }

  start(): void {
    this.root.innerHTML = `<header id="route"></header><div id="scrim"></div><main id="page"><div id="s-from"></div><div id="s-hero"></div><div id="s-notices"></div><div id="s-options"></div><div id="s-notes"></div><div id="s-links"></div></main><div id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden></div>`;
    this.page = this.root.querySelector('#page')!;
    this.routeEl = this.root.querySelector('#route')!;
    this.sheetEl = this.root.querySelector('#sheet')!;

    // Drop stations that are no longer in the data.
    if (this.data.from && !this.net.complex(this.data.from)?.sel) this.data.from = '';
    if (this.data.to && !this.net.complex(this.data.to)?.sel) this.data.to = '';

    this.root.addEventListener('click', (e) => this.onClick(e));
    this.root.addEventListener('input', (e) => this.onInput(e));
    this.root.addEventListener('change', (e) => this.onChange(e));
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('visibilitychange', () => this.onVisibility());

    this.render();
    if (this.tripReady()) {
      void this.load();
      if (this.data.start === 'here') this.watchLocation();
    }
    window.setInterval(() => this.tick(), 1000);
  }

  // ---- derived state -------------------------------------------------------

  private origin(): ComplexRec | undefined {
    return this.data.from ? this.net.complex(this.data.from) : undefined;
  }

  private dest(): ComplexRec | undefined {
    return this.data.to ? this.net.complex(this.data.to) : undefined;
  }

  private tripReady(): boolean {
    return !!this.data.from && !!this.data.to && this.data.from !== this.data.to;
  }

  private walk(): Walk | undefined {
    const o = this.origin();
    return o ? resolveWalk(this.data, o, this.position, this.override) : undefined;
  }

  private model(): MainModel {
    const origin = this.origin();
    return {
      net: this.net,
      data: this.data,
      origin,
      dest: this.dest(),
      walk: this.walk(),
      platformMin: origin ? platformMinutes(this.data, origin) : this.data.settings.platformMin,
      now: this.source.now(),
      journeys: this.journeys,
      loaded: this.loaded,
      loading: this.loading,
      loadError: this.loadError,
      feeds: this.feeds,
      recorded: this.source.recorded,
      recordedAt: this.source.recordedAt,
      storageOk: this.storageOk,
      expanded: this.expanded,
      menuOpen: this.menuOpen,
      geo: this.geo,
    };
  }

  // ---- drawing -------------------------------------------------------------

  /** Puts the HTML in place if it differs from what is there. Returns true when it did. */
  private draw(id: string, html: string): boolean {
    if (this.drawn.get(id) === html) return false;
    this.drawn.set(id, html);
    const el = this.root.querySelector('#' + id);
    if (el) el.innerHTML = html;
    return true;
  }

  private renderMain(): void {
    const m = this.model();
    // Redrawing the place boxes must not jump a row that was scrolled sideways,
    // and the picked box must not be left out of sight.
    const boxes = () => this.page.querySelector<HTMLElement>('.chips');
    const across = boxes()?.scrollLeft ?? 0;
    if (this.draw('s-from', fromHtml(m))) {
      const row = boxes();
      const picked = row?.querySelector<HTMLElement>('[aria-checked="true"]');
      if (row && picked) {
        row.scrollLeft = across;
        const edge = row.getBoundingClientRect();
        const box = picked.getBoundingClientRect();
        // 5px is the row's own padding, which keeps the focus ring whole.
        if (box.left < edge.left + 5) row.scrollLeft -= edge.left + 5 - box.left;
        else if (box.right > edge.right - 5) row.scrollLeft += box.right - (edge.right - 5);
      }
    }
    this.draw('s-hero', heroHtml(m));
    this.draw('s-notices', noticesHtml(m));
    this.draw('s-options', optionsHtml(m));
    this.draw('s-notes', notesHtml(m));
    this.draw('s-links', linksHtml());
    this.draw('route', routeHtml(m));
    this.draw('scrim', scrimHtml(m));
  }

  private render(): void {
    this.renderMain();
    this.renderSheetBody();
  }

  // ---- trains --------------------------------------------------------------

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.lastAttempt = this.source.now();
    if (!this.loaded) this.loadError = '';
    try {
      const snap = await this.source.load();
      this.feeds = snap.feeds;
      if (snap.trips.length) {
        this.set = prepareTrips(this.net, snap.trips);
        this.loaded = true;
        this.loadError = '';
      } else {
        this.set = null;
        this.loaded = false;
        this.loadError = navigator.onLine === false
          ? 'This phone is offline. Train times need a connection.'
          : 'The MTA feeds did not answer. Check your connection and try again.';
      }
    } catch {
      this.loadError = 'The train data could not be read. Try again in a moment.';
    } finally {
      this.loading = false;
      this.replan();
      this.render();
    }
  }

  /** Works out the options again from the trains already in hand. */
  private replan(): void {
    const o = this.origin();
    const d = this.dest();
    if (!o || !d || o.id === d.id || !this.set) {
      this.journeys = [];
      return;
    }
    const now = this.source.now();
    // Every train that has not left yet, whatever its leave-by time: you may
    // already be walking, so a passed leave-by must not hide the train.
    this.journeys = departures(this.net, this.set, {
      from: o.stations,
      to: d.stations,
      ready: now - LINGER_SEC,
      extraTransferSec: this.data.settings.extraTransferMin * 60,
      maxTransfers: this.data.settings.maxTransfers,
      maxResults: 5,
    });
  }

  private tick(): void {
    if (document.visibilityState !== 'visible') return;
    if (this.tripReady() && !this.loading && this.source.now() - this.lastAttempt >= REFRESH_SEC) {
      void this.load();
    }
    if (!this.sheet) this.renderMain();
  }

  private onVisibility(): void {
    if (document.visibilityState === 'visible') {
      if (this.tripReady() && this.source.now() - this.lastAttempt >= 15) void this.load();
      if (this.data.start === 'here' && this.origin()) this.watchLocation();
      this.render();
    } else {
      this.stopLocation();
    }
  }

  // ---- location ------------------------------------------------------------

  private watchLocation(): void {
    if (this.watchId !== null || this.geo === 'denied' || this.geo === 'unavailable') return;
    if (!('geolocation' in navigator)) {
      this.geo = 'unavailable';
      return;
    }
    this.geo = this.position ? 'on' : 'asking';
    try {
      this.watchId = navigator.geolocation.watchPosition(
        (p) => this.onPosition({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            this.geo = 'denied';
            this.position = null;
            this.stopLocation();
            this.replan();
            this.render();
          }
        },
        { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 },
      );
    } catch {
      this.geo = 'unavailable';
    }
  }

  private stopLocation(): void {
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }

  private onPosition(p: Position): void {
    const first = this.position === null;
    if (!first && straightMeters(this.position!, p) < MOVE_M && Math.abs(this.position!.accuracy - p.accuracy) < 20) {
      return;
    }
    const before = walkMin(this.walk());
    this.position = p;
    this.geo = 'on';
    if (walkMin(this.walk()) !== before) this.replan();
    this.render();
  }

  // ---- saving --------------------------------------------------------------

  private persist(): void {
    this.storageOk = saveData(this.data);
  }

  private setTrip(from: string, to: string): void {
    const changed = from !== this.data.from || to !== this.data.to;
    this.data.from = from;
    this.data.to = to;
    if (changed) {
      this.override = null;
      this.journeys = [];
      this.expanded = '';
    }
    if (this.tripReady()) {
      // The trip on screen is always one of your routes.
      const t: TripRef = { from, to };
      if (!this.data.saved.some((r) => sameTrip(r, t))) this.data.saved.push(t);
    }
    this.persist();
    this.replan();
    this.render();
    if (this.tripReady()) {
      if (this.data.start === 'here') this.watchLocation();
      if (!this.loaded || this.source.now() - this.lastAttempt >= 15) void this.load();
    }
  }

  private place(id: string): Place | undefined {
    return this.data.places.find((p) => p.id === id);
  }

  // ---- sheets --------------------------------------------------------------

  private open(sheet: Sheet): void {
    if (!this.sheet) this.scrollBefore = window.scrollY;
    this.sheet = sheet;
    this.menuOpen = false;
    this.page.hidden = true;
    this.routeEl.hidden = true;
    this.sheetEl.hidden = false;
    this.sheetEl.innerHTML = this.sheetHtml();
    const body = this.sheetEl.querySelector<HTMLElement>('#sheet-body');
    if (body) body.scrollTop = 0;
    if (sheet.kind === 'picker') {
      this.watchLocation();
      this.sheetEl.querySelector<HTMLInputElement>('#q')?.focus();
    } else {
      this.sheetEl.querySelector<HTMLElement>('#sheet-title')?.focus();
    }
  }

  private close(): void {
    this.sheet = null;
    this.sheetEl.hidden = true;
    this.sheetEl.innerHTML = '';
    this.page.hidden = false;
    this.routeEl.hidden = false;
    this.renderMain();
    window.scrollTo(0, this.scrollBefore);
  }

  private sheetHtml(): string {
    const s = this.sheet!;
    switch (s.kind) {
      case 'picker': {
        const title = s.field === 'place' ? 'Put the place at a station' : 'Add a route';
        const start = s.from ? this.net.complex(s.from) : undefined;
        const intro =
          s.field === 'route-from'
            ? 'Where does it start?'
            : s.field === 'route-to'
              ? `From ${esc(start?.name ?? '')}. Where does it go?`
              : '';
        const input = `<label class="visually-hidden" for="q">Station, line or landmark</label><input class="search" id="q" type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" placeholder="Station, line or landmark" value="${esc(
          s.query,
        )}">`;
        return sheetFrame(title, intro, this.sheetBodyHtml(), `<button class="btn" data-act="close">Cancel</button>`, input);
      }
      case 'walk':
        return sheetFrame(
          `Walk to ${this.origin()?.name ?? 'the station'}`,
          'A bold time is one you set. A light time is an estimate. Where the walk starts is picked with the boxes at the top of the main page.',
          this.sheetBodyHtml(),
          DONE,
        );
      case 'places':
        return sheetFrame(
          'Places',
          'A place is somewhere you start from, such as home or the office. Each one keeps its own walk times.',
          this.sheetBodyHtml(),
          DONE,
        );
      case 'place':
        return sheetFrame(
          this.place(s.id)?.name ?? 'Place',
          'Walk times from here. Set the ones you know. Bold times are yours and light times are estimates.',
          this.sheetBodyHtml(),
          `<button class="btn" data-act="places">All places</button>${DONE}`,
        );
      case 'settings':
        return sheetFrame('Settings', '', this.sheetBodyHtml(), DONE);
    }
  }

  private sheetBodyHtml(): string {
    const s = this.sheet!;
    const st = this.data.settings;
    switch (s.kind) {
      case 'picker': {
        const startPlace = this.data.start !== 'here' ? this.place(this.data.start) : undefined;
        // Stations near you only help when choosing where a route starts.
        const forEnd = s.field === 'route-to';
        const spot = forEnd ? null : (startPlace ?? this.position);
        const usePlace = forEnd ? undefined : startPlace;
        // A route cannot end where it starts.
        const allowed = (c: ComplexRec) => c.id !== s.from;
        const near =
          spot && !s.query.trim()
            ? nearbyStations(this.net, spot, st.speed, st.detour)
                .filter((n) => allowed(n.complex))
                .map((n) => {
                  const set = usePlace?.times[n.complex.id];
                  return { complex: n.complex, minutes: set ?? n.minutes, sure: set !== undefined };
                })
            : [];
        return pickerResultsHtml({
          query: s.query,
          results: this.search.find(s.query).filter(allowed),
          near,
          nearLabel: usePlace ? `Near ${usePlace.name}` : 'Near you',
          recent: this.data.recentStations
            .map((id) => this.net.complex(id))
            .filter((c): c is ComplexRec => !!c && !!c.sel && allowed(c)),
        });
      }
      case 'walk': {
        const origin = this.origin();
        if (!origin) return '';
        return walkBodyHtml({
          origin,
          walk: this.walk()!,
          platformMin: platformMinutes(this.data, origin),
          override: this.override,
          geo: this.geo,
          usual: resolveWalk(this.data, origin, this.position, null),
        });
      }
      case 'places':
        return placesBodyHtml(this.data, this.geo, this.position, s.message);
      case 'place': {
        const place = this.place(s.id);
        if (!place) return '';
        const rows: PlaceRow[] = nearbyStations(this.net, place, st.speed, st.detour).map((n) => ({
          complex: n.complex,
          estimate: n.minutes,
          set: place.times[n.complex.id],
        }));
        // A time set for a station that is now out of range still shows.
        for (const id of Object.keys(place.times)) {
          const c = this.net.complex(id);
          if (c && !rows.some((r) => r.complex.id === id)) {
            rows.push({
              complex: c,
              estimate: walkMinutes(estimateWalk(place, c, st.detour).meters, st.speed),
              set: place.times[id],
            });
          }
        }
        return placeBodyHtml(place, rows, this.geo === 'on' && this.position !== null, s.confirmDelete);
      }
      case 'settings':
        return settingsBodyHtml(this.data, this.net, this.feeds, this.source.now(), this.source.recorded, s.message, this.version);
    }
  }

  /** Redraws the open sheet's contents without touching what is being typed. */
  private renderSheetBody(): void {
    if (!this.sheet) return;
    const body = this.sheetEl.querySelector<HTMLElement>('#sheet-body');
    if (!body) return;
    const keep = new Map<string, string>();
    const active = document.activeElement?.id ?? '';
    body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[id], textarea[id]').forEach((el) => {
      if (el.type !== 'file') keep.set(el.id, el.value);
    });
    const top = body.scrollTop;
    body.innerHTML = this.sheetBodyHtml();
    keep.forEach((value, id) => {
      const el = body.querySelector<HTMLInputElement | HTMLTextAreaElement>('#' + id);
      if (el) el.value = value;
    });
    if (active && keep.has(active)) body.querySelector<HTMLElement>('#' + active)?.focus();
    body.scrollTop = top;
  }

  // ---- events --------------------------------------------------------------

  private onClick(e: Event): void {
    const el = (e.target as Element).closest<HTMLElement>('[data-act]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    this.act(el.dataset.act ?? '', el.dataset.arg ?? '');
  }

  private onInput(e: Event): void {
    const t = e.target as HTMLInputElement;
    if (t.id === 'q' && this.sheet?.kind === 'picker') {
      this.sheet.query = t.value;
      this.renderSheetBody();
    } else if (t.id === 'place-rename' && this.sheet?.kind === 'place') {
      const place = this.place(this.sheet.id);
      if (place) {
        place.name = t.value.trim().slice(0, 40) || 'Place';
        this.persist();
        const title = this.sheetEl.querySelector('#sheet-title');
        if (title) title.textContent = place.name;
      }
    }
  }

  private onChange(e: Event): void {
    const t = e.target as HTMLInputElement;
    if (t.id === 'restore-file' && t.files && t.files[0]) {
      const file = t.files[0];
      file
        .text()
        .then((text) => this.restore(text))
        .catch(() => this.settingsMessage('That file could not be read.'));
      t.value = '';
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.sheet) {
      this.close();
    } else if (e.key === 'Escape' && this.menuOpen) {
      this.menuOpen = false;
      this.renderMain();
    } else if (e.key === 'Enter' && (e.target as HTMLElement).id === 'q' && this.sheet?.kind === 'picker') {
      const taken = this.sheet.from;
      const first = this.search.find(this.sheet.query).filter((c) => c.id !== taken)[0];
      if (first) this.choose(first.id);
    }
  }

  private act(name: string, arg: string): void {
    const origin = this.origin();
    switch (name) {
      case 'menu':
        this.menuOpen = !this.menuOpen;
        this.renderMain();
        return;
      case 'menu-close':
        this.menuOpen = false;
        this.renderMain();
        return;
      case 'route-add':
        this.open({ kind: 'picker', field: 'route-from', query: '' });
        return;
      case 'route-reverse':
        this.menuOpen = false;
        if (this.tripReady()) this.setTrip(this.data.to, this.data.from);
        else this.renderMain();
        return;
      case 'choose':
        this.choose(arg);
        return;
      case 'close':
        this.close();
        return;
      case 'toggle':
        this.expanded = this.expanded === arg ? '' : arg;
        this.renderMain();
        return;
      case 'retry':
        void this.load();
        this.renderMain();
        return;
      case 'trip': {
        const [from, to] = arg.split('|');
        this.menuOpen = false;
        if (this.net.complex(from)?.sel && this.net.complex(to)?.sel) {
          this.setTrip(from, to);
          window.scrollTo(0, 0);
        } else {
          this.renderMain();
        }
        return;
      }
      case 'unsave-trip': {
        const [from, to] = arg.split('|');
        const t: TripRef = { from, to };
        this.data.saved = this.data.saved.filter((s) => !sameTrip(s, t));
        if (sameTrip(t, { from: this.data.from, to: this.data.to })) {
          // The route on screen was removed: show the first one left, or none.
          const next = this.data.saved[0];
          this.setTrip(next?.from ?? '', next?.to ?? '');
        } else {
          this.persist();
          this.renderMain();
        }
        return;
      }

      // ---- walk ----
      case 'walk':
        if (origin) {
          if (this.data.start === 'here') this.watchLocation();
          this.open({ kind: 'walk' });
        }
        return;
      case 'walk-dec':
      case 'walk-inc': {
        const w = this.walk();
        if (!w) return;
        const cur = walkMin(w);
        if (cur === null) {
          // Nothing to count from: plus starts a walk time for this trip, minus has nothing to do.
          if (name === 'walk-dec') return;
          this.override = FIRST_WALK_MIN;
        } else {
          this.override = clamp(cur + (name === 'walk-inc' ? 1 : -1), 0, 60);
        }
        break;
      }
      case 'walk-reset':
        this.override = null;
        break;
      case 'walk-keep': {
        if (!origin || this.override === null) return;
        const place = resolveWalk(this.data, origin, this.position, null).place;
        if (!place) return;
        place.times[origin.id] = clamp(this.override, 1, 60);
        this.override = null;
        break;
      }
      case 'start':
        if (arg !== 'here' && !this.place(arg)) return;
        this.data.start = arg;
        this.override = null;
        if (arg === 'here') this.watchLocation();
        break;
      case 'plat-dec':
      case 'plat-inc':
        if (!origin) return;
        this.data.platform[origin.id] = clamp(
          platformMinutes(this.data, origin) + (name === 'plat-inc' ? 1 : -1),
          0,
          15,
        );
        break;

      // ---- places ----
      case 'places':
        this.watchLocation();
        this.open({ kind: 'places', message: '' });
        return;
      case 'place':
        if (this.place(arg)) this.open({ kind: 'place', id: arg, confirmDelete: false });
        return;
      case 'place-add-here': {
        if (!this.position) return;
        const place = this.addPlace(this.typedPlaceName(), this.position.lat, this.position.lon);
        this.open({ kind: 'place', id: place.id, confirmDelete: false });
        return;
      }
      case 'place-add-station':
        this.pendingPlaceName = this.typedPlaceName();
        this.open({ kind: 'picker', field: 'place', query: '' });
        return;
      case 'place-move': {
        const place = this.sheet?.kind === 'place' ? this.place(this.sheet.id) : undefined;
        if (!place || !this.position) return;
        place.lat = this.position.lat;
        place.lon = this.position.lon;
        break;
      }
      case 'place-del': {
        if (this.sheet?.kind !== 'place') return;
        if (!this.sheet.confirmDelete) {
          this.sheet.confirmDelete = true;
          this.renderSheetBody();
          return;
        }
        const id = this.sheet.id;
        this.data.places = this.data.places.filter((p) => p.id !== id);
        if (this.data.start === id) {
          // The picked place is gone: the walk starts from where you are again.
          this.data.start = 'here';
          this.override = null;
          this.watchLocation();
        }
        this.persist();
        this.replan();
        this.open({ kind: 'places', message: '' });
        return;
      }
      case 'pt-dec':
      case 'pt-inc':
      case 'pt-reset': {
        const place = this.sheet?.kind === 'place' ? this.place(this.sheet.id) : undefined;
        const c = this.net.complex(arg);
        if (!place || !c) return;
        if (name === 'pt-reset') {
          delete place.times[arg];
        } else {
          const st = this.data.settings;
          const cur = place.times[arg] ?? walkMinutes(estimateWalk(place, c, st.detour).meters, st.speed);
          place.times[arg] = clamp(cur + (name === 'pt-inc' ? 1 : -1), 1, 60);
        }
        break;
      }

      // ---- settings ----
      case 'settings':
        this.open({ kind: 'settings', message: '' });
        return;
      case 'set-dec':
      case 'set-inc': {
        const s = this.data.settings;
        const up = name === 'set-inc' ? 1 : -1;
        const key = arg as keyof Settings;
        if (key === 'speed') s.speed = clamp(s.speed + 5 * up, 40, 140);
        else if (key === 'platformMin') s.platformMin = clamp(s.platformMin + up, 0, 15);
        else if (key === 'extraTransferMin') s.extraTransferMin = clamp(s.extraTransferMin + up, 0, 10);
        else if (key === 'maxTransfers') s.maxTransfers = clamp(s.maxTransfers + up, 0, 2);
        else if (key === 'detour') s.detour = clamp(Math.round((s.detour + 0.05 * up) * 100) / 100, 1, 2);
        else return;
        break;
      }
      case 'backup-download':
        this.downloadBackup();
        return;
      case 'backup-copy':
        this.copyBackup();
        return;
      case 'restore-text': {
        const text = this.sheetEl.querySelector<HTMLTextAreaElement>('#restore-text')?.value ?? '';
        if (!text.trim()) {
          this.settingsMessage('Paste a backup into the box first, or choose a file.');
        } else {
          this.restore(text);
        }
        return;
      }
      default:
        return;
    }
    // Shared tail for everything that changes a stored value or the walk.
    this.persist();
    this.replan();
    this.render();
  }

  private choose(id: string): void {
    const c = this.net.complex(id);
    if (!c || !c.sel || this.sheet?.kind !== 'picker') return;
    const field = this.sheet.field;
    if (field === 'place') {
      const place = this.addPlace(this.pendingPlaceName || c.name, c.lat, c.lon);
      this.pendingPlaceName = '';
      this.open({ kind: 'place', id: place.id, confirmDelete: false });
      return;
    }
    this.data.recentStations = [id, ...this.data.recentStations.filter((x) => x !== id)].slice(0, 6);
    if (field === 'route-from') {
      this.persist();
      this.open({ kind: 'picker', field: 'route-to', query: '', from: id });
      return;
    }
    const from = this.sheet.from ?? '';
    if (!from || from === id) return;
    this.close();
    this.setTrip(from, id);
    window.scrollTo(0, 0);
  }

  private typedPlaceName(): string {
    return (this.sheetEl.querySelector<HTMLInputElement>('#place-name')?.value ?? '').trim().slice(0, 40);
  }

  private addPlace(name: string, lat: number, lon: number): Place {
    const place: Place = { id: newId(), name: name || `Place ${this.data.places.length + 1}`, lat, lon, times: {} };
    this.data.places.push(place);
    this.persist();
    return place;
  }

  // ---- backup --------------------------------------------------------------

  private settingsMessage(message: string): void {
    if (this.sheet?.kind === 'settings') {
      this.sheet.message = message;
      this.renderSheetBody();
    }
  }

  private downloadBackup(): void {
    try {
      const url = URL.createObjectURL(new Blob([toBackup(this.data)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `leave-by-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      this.settingsMessage('Backup file made. If nothing was saved, use Copy backup instead.');
    } catch {
      this.settingsMessage('This browser blocked the download. Use Copy backup instead.');
    }
  }

  private copyBackup(): void {
    const text = toBackup(this.data);
    const fallback = () => {
      const box = this.sheetEl.querySelector<HTMLTextAreaElement>('#restore-text');
      if (box) {
        box.value = text;
        box.select();
      }
      this.settingsMessage('Copying was blocked. The backup is in the box below: select it and copy it.');
    };
    if (!navigator.clipboard) {
      fallback();
      return;
    }
    navigator.clipboard.writeText(text).then(() => this.settingsMessage('Backup copied.'), fallback);
  }

  private restore(text: string): void {
    try {
      const data = fromBackup(text);
      this.data = data;
      if (this.data.from && !this.net.complex(this.data.from)?.sel) this.data.from = '';
      if (this.data.to && !this.net.complex(this.data.to)?.sel) this.data.to = '';
      this.override = null;
      this.journeys = [];
      this.persist();
      this.replan();
      const box = this.sheetEl.querySelector<HTMLTextAreaElement>('#restore-text');
      if (box) box.value = '';
      const places = data.places.length === 1 ? '1 place' : `${data.places.length} places`;
      const trips = data.saved.length === 1 ? '1 saved trip' : `${data.saved.length} saved trips`;
      this.settingsMessage(`Restored ${places} and ${trips}.`);
      if (this.tripReady()) void this.load();
    } catch (err) {
      this.settingsMessage(err instanceof Error ? err.message : 'That backup could not be read.');
    }
  }
}
