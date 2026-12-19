// Everything on screen is built here as HTML strings from plain data, so the
// same input always draws the same page.

import type { Position, Walk } from '../lib/leave.ts';
import { LINGER_SEC, leaveInfo, walkMin } from '../lib/leave.ts';
import type { ComplexRec, Network } from '../lib/network.ts';
import { isExpressVariant, routeLabel } from '../lib/network.ts';
import type { FeedStatus } from '../lib/realtime.ts';
import { STALE_AFTER_SEC } from '../lib/realtime.ts';
import type { Journey, Leg } from '../lib/router.ts';
import { clock, clockSeconds, clockUp, dayAndTime, minutes } from '../lib/time.ts';
import type { AppData, Place, TripRef } from '../state.ts';

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(v: string | number): string {
  return String(v).replace(/[&<>"']/g, (c) => ESC[c]);
}

/** The square line label for a realtime route id such as "6X" or "GS". */
export function lineBox(routeId: string): string {
  const express = isExpressVariant(routeId);
  const label = routeLabel(routeId);
  const said = express ? `${label} express` : label;
  return `<i class="ln${express ? ' exp' : ''}" aria-label="${esc(said)} train">${esc(label)}</i>`;
}

export function lineBoxes(routes: string[]): string {
  return `<span class="lns" aria-label="Lines ${esc(routes.join(' '))}">${routes
    .map((r) => `<i class="ln" aria-hidden="true">${esc(r)}</i>`)
    .join('')}</span>`;
}

const BORO: Record<string, string> = { M: 'Manhattan', Bk: 'Brooklyn', Q: 'Queens', Bx: 'The Bronx', SI: 'Staten Island' };

export function boroName(code: string): string {
  return BORO[code] ?? code;
}

/** "480 m" or "5.7 km" */
export function distance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1)} km`;
}

const fig = (text: string, live = true) => `<b class="fig${live ? '' : ' sched'}">${esc(text)}</b>`;

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export interface MainModel {
  net: Network;
  data: AppData;
  origin?: ComplexRec;
  dest?: ComplexRec;
  walk?: Walk;
  platformMin: number;
  now: number;
  journeys: Journey[];
  /** True once train data has arrived at least once. */
  loaded: boolean;
  loading: boolean;
  loadError: string;
  feeds: FeedStatus[];
  recorded: boolean;
  recordedAt: number;
  storageOk: boolean;
  /** Key of the train whose stops are open, or ''. */
  expanded: string;
  /** True while the list of routes is dropped down from the strip. */
  menuOpen: boolean;
  /** Whether the phone has said where it is. */
  geo: GeoState;
}

/** A stable identity for a journey from one refresh to the next. */
export function journeyKey(j: Journey): string {
  return j.legs.map((l) => `${l.tripId}|${l.trainId}|${l.fromStop}|${l.toStop}`).join('>');
}

/** Trains still on the board: every option whose first train has not left yet. */
export function visibleJourneys(m: MainModel): Journey[] {
  return m.journeys.filter((j) => j.dep > m.now - LINGER_SEC);
}

function quietHero(title: string, body: string): string {
  return `<section class="hero"><p class="big quiet">${esc(title)}</p><p class="plain">${body}</p></section>`;
}

/** Where the walk time comes from and what is added to it, or why there is none. */
export function walkBasis(walk: Walk, platformMin: number, geo: GeoState = 'idle'): string {
  if (walk.kind === 'unknown') {
    if (walk.why === 'place') return `No walk time from ${walk.place?.name ?? 'this place'} to this station`;
    if (walk.why === 'far') return 'You are too far from this station to walk';
    return geo === 'denied' || geo === 'unavailable' ? geoText(geo, null) : 'Finding your location';
  }
  const plat = platformMin === 0 ? '' : `, plus ${platformMin} min to the platform`;
  switch (walk.kind) {
    case 'override':
      return `Set for this trip${plat}`;
    case 'place-set':
      return `${walk.detected ? 'You are at' : 'From'} ${walk.place!.name}${plat}`;
    case 'place-estimate':
      return `Estimated from ${walk.place!.name}${walk.detected ? ', where you are' : ''}${plat}`;
    default:
      return `Estimated from where you are${plat}`;
  }
}

/**
 * The boxes under the strip: where the walk starts. One is always picked,
 * and "Add a place" sits at the far right.
 */
export function fromHtml(m: MainModel): string {
  const picked = m.data.places.some((p) => p.id === m.data.start) ? m.data.start : 'here';
  const box = (id: string, name: string, said: string) =>
    `<button class="chip" role="radio" aria-checked="${picked === id}" data-act="start" data-arg="${esc(
      id,
    )}" aria-label="${esc(said)}">${esc(name)}</button>`;
  const boxes =
    box('here', 'Here', 'Walk from where you are now') +
    m.data.places.map((p) => box(p.id, p.name, `Walk from ${p.name}`)).join('');
  return `<nav class="from" aria-label="Where you walk from"><div class="chips" role="radiogroup" aria-label="Walk from">${boxes}</div><button class="chip add" data-act="places">Add a place</button></nav>`;
}

/** The top of the page: the time now and the walk to the station. */
export function heroHtml(m: MainModel): string {
  const { origin, dest, walk } = m;
  if (!origin || !dest) {
    const body = m.data.saved.length
      ? 'Pick one of your routes at the top, or add a new one.'
      : 'Add a route to see the next trains. Any station in Manhattan or Brooklyn works.';
    return `<section class="hero"><p class="big quiet">Where are you going?</p><p class="plain">${body}</p><p class="plain" style="margin-top:14px"><button class="btn small" data-act="route-add">Add a route</button></p></section>`;
  }
  if (origin.id === dest.id) {
    return quietHero('Same station', 'This route starts and ends at the same station. Pick another route at the top.');
  }
  if (!walk) return '';
  const mins = walkMin(walk);
  const sure = walk.kind === 'override' || walk.kind === 'place-set';
  // With no walk time the figure is a dash, never a made-up number.
  const figure =
    mins === null
      ? `<p class="big sched" aria-label="No walk time">&mdash;</p>`
      : `<p class="big${sure ? '' : ' sched'}">${mins} min</p>`;
  return `<section class="hero"><div class="pair"><div><p class="lab">Now</p><p class="big">${esc(
    clock(m.now),
  )}</p></div><div><p class="lab">Walk</p>${figure}</div></div><div class="walkrow"><button class="basis" data-act="walk">${esc(
    walkBasis(walk, m.platformMin, m.geo),
  )}</button><span class="steps"><button class="step" data-act="walk-dec" aria-label="One minute less walk"${
    mins === null || mins <= 0 ? ' disabled' : ''
  }>&minus;</button><button class="step" data-act="walk-inc" aria-label="${
    mins === null ? 'Set a walk time for this trip' : 'One minute more walk'
  }"${mins !== null && mins >= 60 ? ' disabled' : ''}>+</button></span></div></section>`;
}

export function noticesHtml(m: MainModel): string {
  const out: string[] = [];
  if (m.recorded && m.recordedAt) {
    out.push(`Preview. These trains are a recording from ${esc(dayAndTime(m.recordedAt))}, replayed as if it were now.`);
  }
  if (!m.storageOk) out.push('This browser is not saving changes. They will be gone when you close the page.');
  if (m.loaded && m.origin && m.dest) {
    const down = m.feeds.filter((f) => f.timestamp === 0);
    if (down.length) out.push(`No live data for these lines: ${esc(down.map((f) => f.lines).join(', '))}.`);
    const stale = m.feeds.filter((f) => f.timestamp > 0 && m.now - f.timestamp > STALE_AFTER_SEC);
    if (stale.length) {
      const oldest = Math.min(...stale.map((f) => f.timestamp));
      out.push(
        `Train data is ${esc(minutes(m.now - oldest))} old for these lines: ${esc(stale.map((f) => f.lines).join(', '))}.`,
      );
    }
  }
  return out.map((t) => `<p class="notice" role="status">${t}</p>`).join('');
}

const SKIP_LABELS = new Set(['', 'Last Stop', 'Outbound', 'Inbound', 'Northbound', 'Southbound']);

/** "Downtown, toward Crown Hts-Utica Av" */
export function towards(net: Network, leg: Leg): string {
  const st = net.station(leg.from);
  const head = net.station(leg.headsign)?.name ?? '';
  const label = st ? (leg.dir === 'N' ? st.n : st.s) : '';
  const parts: string[] = [];
  if (isExpressVariant(leg.routeId)) parts.push('Express');
  if (!SKIP_LABELS.has(label) && !head.startsWith(label)) parts.push(label);
  parts.push((parts.length ? 'toward ' : 'Toward ') + head);
  return parts.join(', ');
}

const ARROW =
  '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 9h15M11 4l5 5-5 5"/></svg>';

/** "in 6 min", "now", "just passed" or "3 min ago" for a leave-by time. */
export function leaveWhen(slack: number): string {
  if (slack >= 60) return `in ${Math.floor(slack / 60)} min`;
  if (slack >= 0) return 'now';
  if (slack > -60) return 'just passed';
  return `${Math.floor(-slack / 60)} min ago`;
}

/** "in 6 min" or "now" for a train's departure. */
export function trainWhen(sec: number): string {
  return sec >= 60 ? `in ${Math.floor(sec / 60)} min` : 'now';
}

/** The stops of one journey as a short timetable column. */
function stopsHtml(m: MainModel, j: Journey): string {
  const rows: string[] = [];
  j.legs.forEach((leg, i) => {
    const name = m.net.station(leg.from)?.name ?? '';
    const subs: string[] = [];
    if (i > 0) {
      const prev = j.legs[i - 1];
      // Name the arrival station only when it reads differently from the one you board at.
      const arriveAt = m.net.station(prev.to)?.name ?? '';
      const where = arriveAt === name ? '' : ` at ${esc(arriveAt)}`;
      subs.push(`Arrive ${esc(clockUp(prev.arr))}${where}, ${esc(minutes(leg.dep - prev.arr))} to change`);
    }
    subs.push(esc(towards(m.net, leg)));
    rows.push(
      `<li class="stop">${lineBox(leg.routeId)}<span class="nm">${esc(name)}</span><span class="dots"></span>${fig(
        clock(leg.dep),
        leg.assigned,
      )}${subs.map((s) => `<span class="sub">${s}</span>`).join('')}</li>`,
    );
  });
  const last = j.legs[j.legs.length - 1];
  rows.push(
    `<li class="stop"><i class="ln blank" aria-hidden="true"></i><span class="nm">${esc(
      m.net.station(last.to)?.name ?? '',
    )}</span><span class="dots"></span>${fig(clockUp(last.arr), last.assigned)}</li>`,
  );
  return `<ol class="stops">${rows.join('')}</ol>`;
}

/**
 * One train on the board: when to leave, an arrow, the train, and the arrival.
 * `go` marks the one train it is time to leave for.
 */
function departureHtml(m: MainModel, j: Journey, go: boolean): string {
  const mins = walkMin(m.walk);
  // No walk time, no leave-by: the train is still listed, with a dash where the time would be.
  const info = mins === null ? null : leaveInfo(j, mins, m.platformMin, m.now);
  const first = j.legs[0];
  const last = j.legs[j.legs.length - 1];
  const key = journeyKey(j);
  const open = m.expanded === key;
  const changes = j.transfers === 0 ? 'direct' : j.transfers === 1 ? '1 change' : `${j.transfers} changes`;
  const train = trainWhen(first.dep - m.now);
  const leaveSaid = info ? `Leave by ${clock(info.leaveBy)}, ${leaveWhen(info.slack)}.` : 'No leave-by time.';
  const said = `${leaveSaid} ${routeLabel(first.routeId)} train at ${clock(first.dep)}, ${train}. Arrive ${clockUp(
    last.arr,
  )}, ${changes}.`;
  const cls = `dep${go ? ' go' : ''}${info?.status === 'passed' ? ' passed' : ''}${info ? '' : ' nolv'}`;
  const leaveCell = info
    ? `${fig(clock(info.leaveBy))}<small>${leaveWhen(info.slack)}</small>`
    : `<b class="fig sched">&mdash;</b>`;
  return `<article class="${cls}"><button class="deprow" data-act="toggle" data-arg="${esc(key)}" aria-expanded="${open}" aria-label="${esc(
    said,
  )}"><span class="lv">${leaveCell}</span><span class="arrow">${ARROW}</span><span class="tr"><span>${fig(
    clock(first.dep),
    first.assigned,
  )}${lineBox(first.routeId)}</span><small>${train}</small></span><span class="ar">${fig(
    clockUp(last.arr),
    last.assigned,
  )}<small>${changes}</small></span></button>${open ? stopsHtml(m, j) : ''}</article>`;
}

function stateBlock(title: string, body: string, action = ''): string {
  return `<section class="state"><p class="t">${esc(title)}</p><p class="plain">${body}</p>${action}</section>`;
}

/**
 * The board: the next trains from your stop that get you to the destination,
 * in order of departure. A train stays until it leaves, whether or not its
 * leave-by time has passed.
 */
export function optionsHtml(m: MainModel): string {
  const { origin, dest, walk } = m;
  if (!origin || !dest || origin.id === dest.id || !walk) return '';
  if (!m.loaded) {
    if (m.loadError) {
      return stateBlock(
        'No train times',
        esc(m.loadError),
        `<p class="plain" style="margin-top:14px"><button class="btn small" data-act="retry">Try again</button></p>`,
      );
    }
    return stateBlock('Checking trains', `Getting live times for ${esc(origin.name)}.`);
  }
  const shown = visibleJourneys(m);
  if (!shown.length) {
    const limit = m.data.settings.maxTransfers;
    const how = limit === 0 ? 'without a transfer' : limit === 1 ? 'with one transfer' : `with up to ${limit} transfers`;
    return stateBlock(
      'No trains found',
      `Nothing leaves ${esc(origin.name)} for ${esc(dest.name)} in the next hour ${how}.`,
    );
  }
  // Colour marks one train only: the first one it is time to leave for.
  let marked = false;
  const mins = walkMin(walk);
  const rows = shown.map((j) => {
    const go = !marked && mins !== null && leaveInfo(j, mins, m.platformMin, m.now).status === 'now';
    if (go) marked = true;
    return departureHtml(m, j, go);
  });
  return `<section class="board"><p class="cols" aria-hidden="true"><span>Leave by</span><span></span><span>Train</span><span>Arrive</span></p>${rows.join(
    '',
  )}</section>`;
}

export function notesHtml(m: MainModel): string {
  if (!m.loaded || !m.origin || !m.dest) return '';
  const shown = visibleJourneys(m);
  const lines: string[] = [];
  if (shown.length && m.walk?.kind === 'unknown') {
    lines.push('Leave-by times need a walk time. Pick another place at the top, or tap + to set one for this trip.');
  }
  if (shown.length) lines.push('Tap a train to see its stops.');
  if (shown.some((j) => j.legs.some((l) => !l.assigned))) {
    lines.push(`Light figures such as ${fig('7:13', false)} are scheduled times. No train has been assigned yet.`);
  }
  if (shown.some((j) => j.legs.some((l) => isExpressVariant(l.routeId)))) {
    lines.push('A filled box is an express train.');
  }
  if (!m.recorded) {
    const live = m.feeds.filter((f) => f.timestamp > 0);
    if (live.length) {
      const oldest = Math.min(...live.map((f) => f.timestamp));
      lines.push(`Live as of ${esc(clockSeconds(oldest))}. Checked every 30 seconds while this is open.`);
    }
  }
  return lines.length ? `<section class="notes">${lines.map((l) => `<p>${l}</p>`).join('')}</section>` : '';
}

const CARET =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 5l5 5 5-5"/></svg>';

/** "Bedford Av -> 14 St-Union Sq", each end shortened with an ellipsis when the line is full. */
function routeName(a: ComplexRec, b: ComplexRec): string {
  return `<span class="rt"><span class="end">${esc(a.name)}</span>${ARROW}<span class="end">${esc(b.name)}</span></span>`;
}

function routeRow(m: MainModel, t: TripRef): string {
  const a = m.net.complex(t.from);
  const b = m.net.complex(t.to);
  if (!a || !b) return '';
  const current = t.from === m.data.from && t.to === m.data.to;
  const arg = esc(`${t.from}|${t.to}`);
  return `<div class="route"><button class="go" data-act="trip" data-arg="${arg}"${
    current ? ' aria-current="true"' : ''
  } aria-label="${esc(`${a.name} to ${b.name}${current ? ', showing now' : ''}`)}"><span class="mark"></span>${routeName(
    a,
    b,
  )}</button><button class="link" data-act="unsave-trip" data-arg="${arg}" aria-label="${esc(
    `Remove the route ${a.name} to ${b.name}`,
  )}">Remove</button></div>`;
}

/**
 * The strip at the top: the route on screen. Tapping it drops down the list
 * of your routes, which ends with "Add a route".
 */
export function routeHtml(m: MainModel): string {
  const { origin, dest } = m;
  const have = origin && dest;
  const label = have
    ? routeName(origin, dest)
    : `<span class="rt none">${m.data.saved.length ? 'Choose a route' : 'Add a route'}</span>`;
  const said = `${have ? `Route: ${origin.name} to ${dest.name}. ` : ''}${m.menuOpen ? 'Close the list of routes' : 'Show your routes'}`;
  let out = `<button class="strip" data-act="menu" aria-expanded="${m.menuOpen}" aria-controls="routes" aria-label="${esc(
    said,
  )}">${label}<span class="caret${m.menuOpen ? ' up' : ''}">${CARET}</span></button>`;
  if (m.menuOpen) {
    const rows = m.data.saved.map((t) => routeRow(m, t)).join('');
    const reverse =
      have && origin.id !== dest.id ? `<button class="link" data-act="route-reverse">Reverse this route</button>` : '';
    out += `<div class="menu" id="routes">${
      rows || `<p class="note">No routes yet. Add the trips you take, such as home to work.</p>`
    }<div class="menu-foot"><button class="btn" data-act="route-add">Add a route</button>${reverse}</div></div>`;
  }
  return out;
}

/** Dims the page behind the open list. Tapping it closes the list. */
export function scrimHtml(m: MainModel): string {
  return m.menuOpen ? `<div class="scrim" data-act="menu-close"></div>` : '';
}

export function linksHtml(): string {
  return `<nav class="links"><button class="link" data-act="settings">Settings</button></nav>`;
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------

export function sheetFrame(title: string, intro: string, body: string, foot: string, headExtra = ''): string {
  return `<header class="sheet-head"><h1 id="sheet-title">${esc(title)}</h1>${intro ? `<p>${intro}</p>` : ''}${headExtra}</header>
<div class="sheet-body" id="sheet-body">${body}</div>
<footer class="sheet-foot">${foot}</footer>`;
}

export const DONE = `<button class="btn solid" data-act="close">Done</button>`;

export function stationRow(c: ComplexRec, side = ''): string {
  return `<button class="row" data-act="choose" data-arg="${esc(c.id)}"><span class="main"><span class="t">${esc(
    c.name,
  )}</span>${lineBoxes(c.routes)}</span><span class="side">${side || esc(boroName(c.boro))}</span></button>`;
}

export interface NearRow {
  complex: ComplexRec;
  minutes: number;
  /** True when the minutes were typed in, not estimated. */
  sure: boolean;
}

export interface PickerModel {
  query: string;
  results: ComplexRec[];
  near: NearRow[];
  nearLabel: string;
  recent: ComplexRec[];
}

export function pickerResultsHtml(p: PickerModel): string {
  if (p.query.trim()) {
    if (!p.results.length) {
      return `<p class="note">No station in Manhattan or Brooklyn matches “${esc(p.query.trim())}”. Try the street, a line, or a landmark.</p>`;
    }
    return p.results.map((c) => stationRow(c)).join('');
  }
  let out = '';
  if (p.near.length) {
    out += `<h2 class="sec">${esc(p.nearLabel)}</h2>`;
    out += p.near
      .slice(0, 5)
      .map((n) => stationRow(n.complex, `<b class="fig${n.sure ? '' : ' sched'}">${n.minutes} min</b><br>walk`))
      .join('');
  }
  if (p.recent.length) {
    out += `<h2 class="sec">Recent</h2>` + p.recent.map((c) => stationRow(c)).join('');
  }
  if (!out) out = `<p class="note">Type a station name, a cross street, a line, or a landmark such as “Barclays” or “86 4”.</p>`;
  return out;
}

export type GeoState = 'idle' | 'asking' | 'on' | 'denied' | 'unavailable';

export function geoText(geo: GeoState, pos: Position | null): string {
  switch (geo) {
    case 'on':
      return pos ? `Located to within ${Math.round(pos.accuracy)} m` : 'Finding your location';
    case 'asking':
      return 'Finding your location';
    case 'denied':
      return 'Location is off for this app';
    case 'unavailable':
      return 'Location is not available here';
    default:
      return 'Uses your location while the app is open';
  }
}

export interface WalkSheetModel {
  origin: ComplexRec;
  walk: Walk;
  platformMin: number;
  override: number | null;
  geo: GeoState;
  /** The walk without any value set for this trip. */
  usual: Walk;
}

function stepper(dec: string, inc: string, arg = '', decOff = false, incOff = false): string {
  const a = arg ? ` data-arg="${esc(arg)}"` : '';
  return `<span class="steps"><button class="step" data-act="${dec}"${a} aria-label="Less"${decOff ? ' disabled' : ''}>&minus;</button><button class="step" data-act="${inc}"${a} aria-label="More"${incOff ? ' disabled' : ''}>+</button></span>`;
}

/** The walk for this trip. Where it starts is picked with the boxes on the main page. */
export function walkBodyHtml(w: WalkSheetModel): string {
  const cur = w.walk;
  const mins = walkMin(cur);
  const sure = cur.kind === 'place-set' || cur.kind === 'override';
  const usualMin = walkMin(w.usual);
  let tripNote = `${esc(walkBasis(w.usual, 0, w.geo))}. Changing it here applies to this trip only.`;
  if (w.override !== null) {
    tripNote = `<button class="link" data-act="walk-reset">Go back to ${
      usualMin === null ? 'no walk time' : `${usualMin} min`
    }</button>`;
    if (w.usual.place) {
      tripNote += ` &nbsp; <button class="link" data-act="walk-keep">Keep ${w.override} min for ${esc(w.usual.place.name)}</button>`;
    }
  }
  let out = `<div class="adj"><span class="main"><span class="t">Walk to the station</span><span class="d">${tripNote}</span></span><span class="val${
    sure ? '' : ' sched'
  }"${mins === null ? ' aria-label="No walk time"' : ''}>${mins === null ? '&mdash;' : `${mins} min`}</span>${stepper(
    'walk-dec',
    'walk-inc',
    '',
    mins === null || mins <= 0,
    mins !== null && mins >= 60,
  )}</div>`;
  out += `<div class="adj"><span class="main"><span class="t">Street to platform</span><span class="d">At ${esc(
    w.origin.name,
  )}. Kept for this station.</span></span><span class="val">${w.platformMin} min</span>${stepper(
    'plat-dec',
    'plat-inc',
    '',
    w.platformMin <= 0,
    w.platformMin >= 15,
  )}</div>`;
  const place = w.usual.place;
  const edit = place
    ? `<button class="link" data-act="place" data-arg="${esc(place.id)}">Edit walk times from ${esc(place.name)}</button> &nbsp; `
    : '';
  out += `<p class="note">${edit}<button class="link" data-act="places">All places</button></p>`;
  return out;
}

export function placesBodyHtml(data: AppData, geo: GeoState, position: Position | null, message: string): string {
  const canHere = geo === 'on' && position !== null;
  let out = `<div class="block"><h2 class="sec" style="padding:4px 0 8px">Add a place</h2>
<label class="visually-hidden" for="place-name">Name of the place</label>
<input class="textin" id="place-name" maxlength="40" autocomplete="off" placeholder="Name, such as Home">
<div class="btns"><button class="btn" data-act="place-add-here"${canHere ? '' : ' disabled'}>Add where I am now</button><button class="btn" data-act="place-add-station">Add at a station</button></div>
<p class="msg">${
    message
      ? esc(message)
      : canHere
        ? 'Stand at the place and add it, or put it at the nearest station and set the minutes yourself.'
        : esc(geoText(geo, position)) + '. You can still put the place at the nearest station and set the minutes yourself.'
  }</p></div>`;
  if (data.places.length) out += `<h2 class="sec">Your places</h2>`;
  for (const p of data.places) {
    const n = Object.keys(p.times).length;
    const note = n === 0 ? 'Estimates only' : n === 1 ? '1 walk time set' : `${n} walk times set`;
    out += `<button class="row" data-act="place" data-arg="${esc(p.id)}"><span class="main"><span class="t">${esc(
      p.name,
    )}</span><span class="d">${note}</span></span><span class="side">Edit</span></button>`;
  }
  return out;
}

export interface PlaceRow {
  complex: ComplexRec;
  estimate: number;
  set: number | undefined;
}

export function placeBodyHtml(place: Place, rows: PlaceRow[], canMove: boolean, confirmDelete: boolean): string {
  let out = `<div class="block"><label class="sec" style="display:block;padding:0 0 6px" for="place-rename">Name</label><input class="textin" id="place-rename" maxlength="40" autocomplete="off" value="${esc(
    place.name,
  )}"></div>`;
  if (!rows.length) {
    out += `<p class="note">No Manhattan or Brooklyn station is within a 15-minute walk of this spot.</p>`;
  }
  for (const r of rows) {
    const isSet = r.set !== undefined;
    const value = isSet ? r.set! : r.estimate;
    const note = isSet
      ? `<button class="link" data-act="pt-reset" data-arg="${esc(r.complex.id)}">Use the estimate, ${r.estimate} min</button>`
      : 'Estimate';
    out += `<div class="adj"><span class="main"><span class="t">${esc(r.complex.name)}</span>${lineBoxes(
      r.complex.routes,
    )}<span class="d">${note}</span></span><span class="val${isSet ? '' : ' sched'}">${value} min</span>${stepper(
      'pt-dec',
      'pt-inc',
      r.complex.id,
      value <= 1,
      value >= 60,
    )}</div>`;
  }
  out += `<div class="block"><div class="btns"><button class="btn" data-act="place-move"${
    canMove ? '' : ' disabled'
  }>Move to where I am now</button><button class="btn" data-act="place-del">${
    confirmDelete ? 'Tap again to delete' : 'Delete place'
  }</button></div></div>`;
  return out;
}

export function settingsBodyHtml(
  data: AppData,
  net: Network,
  feeds: FeedStatus[],
  now: number,
  recorded: boolean,
  message: string,
  version: string,
): string {
  // The preview runs where a page cannot save files, so it only offers Copy.
  const download = recorded ? '' : '<button class="btn" data-act="backup-download">Download backup</button>';
  const s = data.settings;
  const mph = ((s.speed * 60) / 1609.34).toFixed(1);
  const adj = (key: string, title: string, note: string, value: string, lo: boolean, hi: boolean) =>
    `<div class="adj"><span class="main"><span class="t">${title}</span><span class="d">${note}</span></span><span class="val">${value}</span>${stepper(
      'set-dec',
      'set-inc',
      key,
      lo,
      hi,
    )}</div>`;
  let out = '';
  out += adj('speed', 'Walking speed', `${mph} mph. Used for estimates, not for times you set.`, `${s.speed} m/min`, s.speed <= 40, s.speed >= 140);
  out += adj('platformMin', 'Street to platform', 'For stations without a value of their own.', `${s.platformMin} min`, s.platformMin <= 0, s.platformMin >= 15);
  out += adj('extraTransferMin', 'Extra time per transfer', 'Added on top of the MTA’s minimum for each change.', `${s.extraTransferMin} min`, s.extraTransferMin <= 0, s.extraTransferMin >= 10);
  out += adj('maxTransfers', 'Most transfers', 'Trips with more changes are left out.', String(s.maxTransfers), s.maxTransfers <= 0, s.maxTransfers >= 2);
  out += adj(
    'detour',
    'Detour factor',
    'Estimates multiply the straight line by this, except on Manhattan’s grid above 14 St.',
    `&times;${s.detour.toFixed(2)}`,
    s.detour <= 1,
    s.detour >= 2,
  );

  out += `<h2 class="sec">Backup</h2><div class="block" style="padding-top:0">
<p class="msg" style="margin-top:0">Places, walk times and saved trips live only on this phone. A backup is a small file you can restore from.</p>
<div class="btns">${download}<button class="btn" data-act="backup-copy">Copy backup</button></div>
<label class="sec" style="display:block;padding:16px 0 6px" for="restore-text">Restore</label>
<textarea class="textin" id="restore-text" spellcheck="false" placeholder="Paste a backup here, or choose a file"></textarea>
<div class="btns"><button class="btn" data-act="restore-text">Restore from the text</button><label class="btn" style="cursor:pointer">Choose a file<input type="file" id="restore-file" accept="application/json,.json" class="visually-hidden"></label></div>
<p class="msg" role="status">${esc(message)}</p></div>`;

  out += `<h2 class="sec">Train data</h2><div class="block" style="padding-top:0">`;
  if (recorded) {
    out += `<p class="msg" style="margin-top:0">This preview replays recorded trains. The installed app reads the MTA’s live feeds.</p>`;
  } else if (!feeds.length) {
    out += `<p class="msg" style="margin-top:0">Nothing fetched yet. Feeds load once a trip is chosen.</p>`;
  } else {
    out += `<table class="feeds"><tbody>${feeds
      .map((f) => {
        const state = f.timestamp ? `${Math.max(0, Math.round(now - f.timestamp))} s old` : 'no data';
        return `<tr><td>${esc(f.lines)}</td><td>${state}${f.error ? ', last try failed' : ''}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  }
  out += `<p class="msg">Stations and transfer times were built on ${esc(net.data.built)} from MTA schedule ${esc(
    net.data.gtfs,
  )}.</p><p class="msg">Train times come from the MTA’s public feeds. This app is not affiliated with or endorsed by the MTA.</p><p class="msg">Leave By ${esc(
    version,
  )}</p></div>`;
  return out;
}
