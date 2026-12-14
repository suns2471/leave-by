// Everything on screen is built here as HTML strings from plain data, so the
// same input always draws the same page.

import type { Position, Walk } from '../lib/leave.ts';
import { leaveInfo } from '../lib/leave.ts';
import type { ComplexRec, Network } from '../lib/network.ts';
import { isExpressVariant, routeLabel } from '../lib/network.ts';
import type { FeedStatus } from '../lib/realtime.ts';
import { STALE_AFTER_SEC } from '../lib/realtime.ts';
import type { Journey, Leg } from '../lib/router.ts';
import { clock, clockSeconds, clockUp, dayAndTime, minSec, minutes } from '../lib/time.ts';
import type { AppData, Place, TripRef } from '../state.ts';
import { sameTrip } from '../state.ts';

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
}

/** Options still worth showing: everything not missed by more than a minute. */
export function visibleJourneys(m: MainModel): Journey[] {
  if (!m.walk) return [];
  const w = m.walk.minutes;
  return m.journeys.filter((j) => leaveInfo(j, w, m.platformMin, m.now).slack > -60);
}

function quietHero(title: string, body: string, action = ''): string {
  return `<section class="hero"><p class="big quiet">${esc(title)}</p><p class="plain">${body}</p>${action}</section>`;
}

export function walkBasis(walk: Walk, platformMin: number): string {
  const plat = platformMin === 0 ? '' : `, ${platformMin} min to the platform`;
  switch (walk.kind) {
    case 'override':
      return `${walk.minutes} min walk, set for this trip${plat}`;
    case 'place-set':
      return `${walk.minutes} min walk from ${walk.place!.name}${plat}`;
    case 'place-estimate':
      return `About ${walk.minutes} min walk from ${walk.place!.name}${plat}`;
    case 'here-estimate':
      return `About ${walk.minutes} min walk from here${plat}`;
    default:
      return `Walk time not set. Using ${walk.minutes} min${plat ? `, plus ${platformMin} min to the platform` : ''}`;
  }
}

export function heroHtml(m: MainModel): string {
  const { origin, dest, walk } = m;
  if (!origin || !dest) {
    return quietHero('Where are you going?', 'Pick a start and an end below. Any station in Manhattan or Brooklyn works.');
  }
  if (origin.id === dest.id) {
    return quietHero('Same station', 'The start and the end are the same. Change one of them below.');
  }
  if (!m.loaded) {
    if (m.loadError) {
      return quietHero(
        'No train times',
        esc(m.loadError),
        `<p class="plain" style="margin-top:14px"><button class="btn small" data-act="retry">Try again</button></p>`,
      );
    }
    return quietHero('Checking trains', `Getting live times for ${esc(origin.name)}.`);
  }
  const options = visibleJourneys(m);
  const next = walk
    ? options.find((j) => leaveInfo(j, walk.minutes, m.platformMin, m.now).status !== 'missed')
    : undefined;
  if (!walk || !next) {
    const limit = m.data.settings.maxTransfers;
    const how = limit === 0 ? 'without a transfer' : limit === 1 ? 'with one transfer' : `with up to ${limit} transfers`;
    return quietHero(
      'No trains found',
      `Nothing you can catch leaves ${esc(origin.name)} for ${esc(dest.name)} in the next hour ${how}.`,
    );
  }

  const info = leaveInfo(next, walk.minutes, m.platformMin, m.now);
  const leg = next.legs[0];
  const station = m.net.station(leg.from)?.name ?? origin.name;
  const train = `${fig(clock(leg.dep), leg.assigned)} ${lineBox(leg.routeId)} at ${esc(station)}`;
  const basis = `<button class="basis" data-act="walk">${esc(walkBasis(walk, m.platformMin))}</button>`;

  if (info.status === 'wait') {
    const n = Math.floor(info.slack / 60);
    return `<section class="hero"><p class="lab">Leave in</p><p class="big">${n} min</p><p class="for">for the ${train}</p>${basis}</section>`;
  }
  const word = info.status === 'now' ? 'Leave now' : 'Hurry';
  return `<section class="hero move"><p class="big words">${word}</p><p class="for">${fig(minSec(info.slack))} to spare for the ${train}</p>${basis}</section>`;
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

function optionHtml(m: MainModel, j: Journey): string {
  const info = leaveInfo(j, m.walk!.minutes, m.platformMin, m.now);
  const missed = info.status === 'missed';
  const changes = j.transfers === 0 ? 'direct' : j.transfers === 1 ? '1 change' : `${j.transfers} changes`;
  const head = missed
    ? `<span>Missed. You had to leave by ${fig(clock(info.leaveBy))}</span>`
    : `<span>Leave by ${fig(clock(info.leaveBy))}</span>`;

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

  return `<article class="opt${missed ? ' missed' : ''}"><p class="head">${head}<span class="sum">${esc(
    minutes(j.arr - j.dep),
  )}, ${changes}</span></p><ol>${rows.join('')}</ol></article>`;
}

export function optionsHtml(m: MainModel): string {
  if (!m.walk || !m.loaded) return '';
  return visibleJourneys(m)
    .map((j) => optionHtml(m, j))
    .join('');
}

export function notesHtml(m: MainModel): string {
  if (!m.loaded || !m.origin || !m.dest) return '';
  const shown = visibleJourneys(m);
  const lines: string[] = [];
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

function tripRow(net: Network, t: TripRef, saved: boolean): string {
  const a = net.complex(t.from);
  const b = net.complex(t.to);
  if (!a || !b) return '';
  const arg = esc(`${t.from}|${t.to}`);
  return `<div class="trip"><button class="go" data-act="trip" data-arg="${arg}"><span>${esc(a.name)}</span><span class="to">to ${esc(
    b.name,
  )}</span></button><button class="link" data-act="${saved ? 'unsave-trip' : 'save-trip'}" data-arg="${arg}">${
    saved ? 'Remove' : 'Save'
  }</button></div>`;
}

export function tripsHtml(m: MainModel): string {
  const saved = m.data.saved.map((t) => tripRow(m.net, t, true)).join('');
  const recent = m.data.recent
    .filter((t) => !m.data.saved.some((s) => sameTrip(s, t)))
    .map((t) => tripRow(m.net, t, false))
    .join('');
  let out = '';
  if (saved) out += `<section class="trips"><h2>Saved trips</h2>${saved}</section>`;
  if (recent) out += `<section class="trips"><h2>Recent trips</h2>${recent}</section>`;
  return (
    out +
    `<nav class="links"><button class="link" data-act="places">Places and walk times</button><button class="link" data-act="settings">Settings</button></nav>`
  );
}

const SWAP_ICON =
  '<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M7 19V4M7 4L3 8M7 4l4 4M15 3v15M15 18l-4-4M15 18l4-4"/></svg>';

export function dockHtml(m: MainModel): string {
  const val = (c: ComplexRec | undefined, empty: string) =>
    c ? `<span class="v">${esc(c.name)}</span>` : `<span class="v empty">${empty}</span>`;
  let walk = `<span class="v empty">Pick a start first</span>`;
  if (m.walk && m.origin) {
    const w = m.walk;
    const sure = w.kind === 'override' || w.kind === 'place-set';
    const rest =
      w.kind === 'override'
        ? 'set for this trip'
        : w.kind === 'place-set'
          ? `from ${w.place!.name}`
          : w.kind === 'place-estimate'
            ? `from ${w.place!.name}`
            : w.kind === 'here-estimate'
              ? 'from here'
              : 'not set';
    const joint = w.kind === 'unknown' ? ', ' : ' ';
    walk = `<span class="v"><b${sure ? '' : ' class="sched"'}>${w.minutes} min</b>${joint}${esc(rest)}</span>`;
  }
  const off = m.walk && m.origin ? '' : ' disabled';
  return `<div class="dock">
<button class="field" data-act="pick" data-arg="from"><span class="k">From</span>${val(m.origin, 'Choose a station')}</button>
<button class="swap" data-act="swap" aria-label="Swap start and end">${SWAP_ICON}</button>
<button class="field" data-act="pick" data-arg="to"><span class="k">To</span>${val(m.dest, 'Choose a station')}</button>
<button class="field walk" data-act="walk"${off}><span class="k">Walk</span>${walk}</button>
<div class="steps"><button class="step" data-act="walk-dec" aria-label="One minute less walk"${off}>&minus;</button><button class="step" data-act="walk-inc" aria-label="One minute more walk"${off}>+</button></div>
</div>`;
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
  data: AppData;
  origin: ComplexRec;
  walk: Walk;
  platformMin: number;
  override: number | null;
  geo: GeoState;
  position: Position | null;
  /** The walk without any value set for this trip. */
  usual: Walk;
  /** What "Where I am now" gives, ignoring the chosen place. */
  hereWalk: Walk;
  /** What each saved place gives. `walk` is null when the place is too far from this station. */
  placeWalks: { place: Place; walk: Walk | null; meters: number }[];
}

function stepper(dec: string, inc: string, arg = '', decOff = false, incOff = false): string {
  const a = arg ? ` data-arg="${esc(arg)}"` : '';
  return `<span class="steps"><button class="step" data-act="${dec}"${a} aria-label="Less"${decOff ? ' disabled' : ''}>&minus;</button><button class="step" data-act="${inc}"${a} aria-label="More"${incOff ? ' disabled' : ''}>+</button></span>`;
}

export function walkBodyHtml(w: WalkSheetModel): string {
  const sure = (x: Walk) => x.kind === 'place-set' || x.kind === 'override';
  const side = (x: Walk) => (x.kind === 'unknown' ? '' : `<b class="fig${sure(x) ? '' : ' sched'}">${x.minutes} min</b>`);
  const here = w.hereWalk;
  let hereNote = esc(geoText(w.geo, w.position));
  if (here.detected && here.place) {
    hereNote = `You are at ${esc(here.place.name)}, so its times are used`;
  } else if (here.assumed && here.place) {
    const why = w.position
      ? 'You are too far from this station to walk'
      : w.geo === 'denied' || w.geo === 'unavailable'
        ? esc(geoText(w.geo, null))
        : 'No location yet';
    hereNote = `${why}, so ${esc(here.place.name)} is assumed`;
  } else if (here.kind === 'unknown' && w.position) {
    hereNote = 'You are too far from this station to walk';
  }
  // The chosen start only counts when it is the one actually in use.
  const chosen = w.usual.place && !w.usual.detected && !w.usual.assumed ? w.usual.place.id : 'here';
  let out = `<h2 class="sec">Start from</h2><div role="radiogroup" aria-label="Start from">`;
  out += `<button class="row" role="radio" aria-checked="${chosen === 'here'}" data-act="start" data-arg="here"><span class="mark"></span><span class="main"><span class="t">Where I am now</span><span class="d">${hereNote}</span></span><span class="side">${side(
    here,
  )}</span></button>`;
  for (const { place, walk, meters } of w.placeWalks) {
    if (!walk) {
      out += `<button class="row" role="radio" aria-checked="false" disabled><span class="mark"></span><span class="main"><span class="t">${esc(
        place.name,
      )}</span><span class="d">Too far from this station, ${esc(distance(meters))} on foot</span></span></button>`;
      continue;
    }
    const note = walk.kind === 'place-set' ? 'Your time' : `Estimate, ${distance(walk.meters ?? 0)} on foot`;
    out += `<button class="row" role="radio" aria-checked="${chosen === place.id}" data-act="start" data-arg="${esc(
      place.id,
    )}"><span class="mark"></span><span class="main"><span class="t">${esc(place.name)}</span><span class="d">${esc(note)}</span></span><span class="side">${side(walk)}</span></button>`;
  }
  out += `</div>`;

  const cur = w.walk;
  let tripNote = 'Changing it here applies to this trip only.';
  if (w.override !== null) {
    tripNote = `<button class="link" data-act="walk-reset">Go back to ${
      w.usual.kind === 'unknown' ? 'not set' : `${w.usual.minutes} min`
    }</button>`;
    if (w.usual.place) {
      tripNote += ` &nbsp; <button class="link" data-act="walk-keep">Keep ${w.override} min for ${esc(w.usual.place.name)}</button>`;
    }
  }
  out += `<h2 class="sec">This trip</h2>`;
  out += `<div class="adj"><span class="main"><span class="t">Walk to the station</span><span class="d">${tripNote}</span></span><span class="val${
    sure(cur) ? '' : ' sched'
  }">${cur.minutes} min</span>${stepper('walk-dec', 'walk-inc', '', cur.minutes <= 0, cur.minutes >= 60)}</div>`;
  out += `<div class="adj"><span class="main"><span class="t">Street to platform</span><span class="d">At ${esc(
    w.origin.name,
  )}. Kept for this station.</span></span><span class="val">${w.platformMin} min</span>${stepper(
    'plat-dec',
    'plat-inc',
    '',
    w.platformMin <= 0,
    w.platformMin >= 15,
  )}</div>`;
  out += `<p class="note"><button class="link" data-act="places">Add or edit places</button></p>`;
  return out;
}

export function placesBodyHtml(data: AppData, geo: GeoState, position: Position | null, message: string): string {
  let out = '';
  for (const p of data.places) {
    const n = Object.keys(p.times).length;
    const note = n === 0 ? 'Estimates only' : n === 1 ? '1 walk time set' : `${n} walk times set`;
    out += `<button class="row" data-act="place" data-arg="${esc(p.id)}"><span class="main"><span class="t">${esc(
      p.name,
    )}</span><span class="d">${note}</span></span><span class="side">Edit</span></button>`;
  }
  const canHere = geo === 'on' && position !== null;
  out += `<div class="block"><h2 class="sec" style="padding:4px 0 8px">Add a place</h2>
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
