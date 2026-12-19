import { describe, expect, it } from 'vitest';
import { LINGER_SEC } from '../src/lib/leave.ts';
import type { Leg } from '../src/lib/router.ts';
import { emptyData } from '../src/state.ts';
import type { MainModel } from '../src/ui/views.ts';
import { heroHtml, journeyKey, leaveWhen, optionsHtml, trainWhen, visibleJourneys } from '../src/ui/views.ts';
import { loadNetwork } from './helpers.ts';

const net = loadNetwork();
const bedford = net.selectable.find((c) => c.name === 'Bedford Av' && c.routes.includes('L'))!;
const unionSq = net.selectable.find((c) => c.name === '14 St-Union Sq')!;
const NOW = 1797640000;

function train(depIn: number, id: string): { legs: Leg[]; dep: number; arr: number; transfers: number } {
  const dep = NOW + depIn;
  const leg: Leg = {
    routeId: 'L',
    tripId: id,
    trainId: id,
    assigned: true,
    from: 'L08',
    to: 'L03',
    fromStop: 'L08N',
    toStop: 'L03N',
    dir: 'N',
    dep,
    arr: dep + 420,
    headsign: 'L01',
    stops: 4,
  };
  return { legs: [leg], dep, arr: dep + 420, transfers: 0 };
}

function model(over: Partial<MainModel> = {}): MainModel {
  return {
    net,
    data: emptyData(),
    origin: bedford,
    dest: unionSq,
    walk: { kind: 'override', minutes: 5 },
    platformMin: 2,
    now: NOW,
    journeys: [],
    loaded: true,
    loading: false,
    loadError: '',
    feeds: [],
    recorded: false,
    recordedAt: 0,
    storageOk: true,
    expanded: '',
    ...over,
  };
}

/** The class list of each train row, in order. */
const rowClasses = (html: string) => [...html.matchAll(/<article class="([^"]*)"/g)].map((m) => m[1]);

describe('the board', () => {
  it('keeps a train whose leave-by time has passed until the train itself leaves', () => {
    // Walk 5 + platform 2 = 7 min. A train in 2 min was due to be left for 5 min ago.
    const m = model({ journeys: [train(120, 'a'), train(600, 'b')] });
    expect(visibleJourneys(m).map((j) => j.legs[0].tripId)).toEqual(['a', 'b']);
    const html = optionsHtml(m);
    expect(rowClasses(html)).toEqual(['dep passed', 'dep']);
    expect(html).toContain('5 min ago');
    expect(html).toContain('in 2 min');
  });

  it('drops a train only once it has departed', () => {
    const gone = train(-LINGER_SEC - 1, 'gone');
    const due = train(-LINGER_SEC + 5, 'due');
    const m = model({ journeys: [gone, due, train(300, 'next')] });
    expect(visibleJourneys(m).map((j) => j.legs[0].tripId)).toEqual(['due', 'next']);
  });

  it('marks only the first train it is time to leave for', () => {
    // Leave-by is 7 min before each train: 30 s and 90 s away for the first two.
    const m = model({ journeys: [train(450, 'a'), train(510, 'b'), train(900, 'c')] });
    expect(rowClasses(optionsHtml(m))).toEqual(['dep go', 'dep', 'dep']);
  });

  it('does not mark anything while every leave-by is two minutes or more away', () => {
    const m = model({ journeys: [train(600, 'a'), train(900, 'b')] });
    expect(rowClasses(optionsHtml(m))).toEqual(['dep', 'dep']);
  });

  it('shows the stops of the train that was tapped, and only that one', () => {
    const a = train(600, 'a');
    const closed = optionsHtml(model({ journeys: [a, train(900, 'b')] }));
    expect(closed).not.toContain('class="stops"');
    const open = optionsHtml(model({ journeys: [a, train(900, 'b')], expanded: journeyKey(a) }));
    expect(open.match(/class="stops"/g)).toHaveLength(1);
    expect(open).toContain('Bedford Av');
    expect(open).toContain('aria-expanded="true"');
  });

  it('words the time left for leave-by and for the train', () => {
    expect(leaveWhen(400)).toBe('in 6 min');
    expect(leaveWhen(60)).toBe('in 1 min');
    expect(leaveWhen(59)).toBe('now');
    expect(leaveWhen(0)).toBe('now');
    expect(leaveWhen(-1)).toBe('just passed');
    expect(leaveWhen(-60)).toBe('1 min ago');
    expect(leaveWhen(-299)).toBe('4 min ago');
    expect(trainWhen(125)).toBe('in 2 min');
    expect(trainWhen(59)).toBe('now');
    expect(trainWhen(-10)).toBe('now');
  });

  it('says so when no train is coming, and while trains are loading', () => {
    expect(optionsHtml(model())).toContain('No trains found');
    expect(optionsHtml(model({ loaded: false }))).toContain('Checking trains');
    expect(optionsHtml(model({ loaded: false, loadError: 'This phone is offline.' }))).toContain('Try again');
  });
});

describe('the top of the page', () => {
  it('shows the time now and the walk, before any train has loaded', () => {
    const html = heroHtml(model({ loaded: false }));
    expect(html).toContain('>Now<');
    expect(html).toContain('>Walk<');
    expect(html).toContain('5 min');
    expect(html).toContain('Set for this trip, plus 2 min to the platform');
    expect(html).toMatch(/class="big">\d{1,2}:\d{2}</);
  });

  it('sets an estimated walk light and a walk you set bold', () => {
    expect(heroHtml(model({ walk: { kind: 'here-estimate', minutes: 8 } }))).toContain('class="big sched">8 min');
    expect(heroHtml(model({ walk: { kind: 'override', minutes: 8 } }))).toContain('class="big">8 min');
  });

  it('asks for a trip when none is chosen', () => {
    expect(heroHtml(model({ origin: undefined }))).toContain('Where are you going?');
  });
});
