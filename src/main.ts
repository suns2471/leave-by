import './styles.css';
import { Network } from './lib/network.ts';
import type { StationData } from './lib/network.ts';
import { LiveSource, RecordedSource } from './lib/realtime.ts';
import type { AppData } from './state.ts';
import { dayAndTime } from './lib/time.ts';
import { loadData, saveData } from './state.ts';
import { App } from './ui/app.ts';

const VERSION = `1.0.0, built ${dayAndTime(__BUILD_MS__ / 1000)}`;
/** The preview build replays recorded trains, for places the live feeds cannot be reached from. */
const PREVIEW = import.meta.env.VITE_DEMO === '1';

/** Gives the preview something to show on first open. Never runs in the real app. */
function seedPreview(data: AppData, net: Network): void {
  if (data.from || data.to || data.places.length) return;
  const bedford = net.complexOfStation('L08');
  const bryantPark = net.complexOfStation('D16');
  if (!bedford || !bryantPark) return;
  data.places = [
    { id: 'sample-home', name: 'Sample home', lat: 40.7213, lon: -73.9549, times: { [bedford.id]: 7 } },
    { id: 'sample-office', name: 'Sample office', lat: 40.7527, lon: -73.9818, times: {} },
  ];
  data.start = 'sample-home';
  data.from = bedford.id;
  data.to = bryantPark.id;
  data.saved = [
    { from: bedford.id, to: bryantPark.id },
    { from: bryantPark.id, to: bedford.id },
  ];
}

async function boot(): Promise<void> {
  const root = document.getElementById('app')!;
  try {
    const res = await fetch('./data/stations.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const net = new Network((await res.json()) as StationData);
    const data = loadData();
    if (PREVIEW) seedPreview(data, net);
    const storageOk = saveData(data);
    const source = PREVIEW ? new RecordedSource('./demo/recorded.json') : new LiveSource();
    new App(root, net, source, data, storageOk, VERSION).start();
  } catch {
    root.innerHTML =
      '<section class="hero"><p class="big quiet">The station list did not load</p><p class="plain">Check your connection, then close and reopen the app.</p></section>';
  }
  if (!PREVIEW && 'serviceWorker' in navigator) keepCurrent();
}

/**
 * Keeps a copy of the app on the phone, and keeps that copy current.
 *
 * The copy is what opens, so the app starts at once and works underground.
 * Each time the app is opened or comes back to the front it asks the site
 * which build is live. If the site has moved on, the new build is fetched,
 * and the page reloads itself once the new copy is in charge. Nothing has to
 * be closed, reopened or added to the home screen again.
 */
function keepCurrent(): void {
  const sw = navigator.serviceWorker;
  // A change of worker is an update when this page came from the stored copy (a worker
  // was already in charge), or when this page itself asked for a newer build. The first
  // worker taking charge of a page that came straight from the site is not one.
  const fromStore = !!sw.controller;
  let askedForNewer = false;
  let reloadDue = false;
  const reloadWhenFree = () => {
    if (!reloadDue) return;
    // Never pull the page out from under an open sheet, where something may be half typed.
    const sheet = document.getElementById('sheet');
    if (sheet && !sheet.hidden) return;
    reloadDue = false;
    location.reload();
  };
  sw.addEventListener('controllerchange', () => {
    if (!fromStore && !askedForNewer) return;
    reloadDue = true;
    reloadWhenFree();
  });
  window.setInterval(reloadWhenFree, 1500);

  // The worker is always asked for at an address that names its build. The phone
  // has never fetched that address before, so no stored copy can answer for it.
  const install = (build: string) =>
    sw.register('./sw.js?b=' + encodeURIComponent(build), { updateViaCache: 'none' }).catch(() => {
      // Without it the app still works; it just will not open offline.
    });
  void sw.getRegistration().then((reg) => {
    if (!reg) void install(__BUILD__);
  });

  let lastCheck = 0;
  const check = async () => {
    if (Date.now() - lastCheck < 20000) return;
    lastCheck = Date.now();
    try {
      const res = await fetch('./version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const live: unknown = (await res.json()).build;
      if (typeof live === 'string' && live !== __BUILD__) {
        askedForNewer = true;
        await install(live);
      }
    } catch {
      // Offline, or the site did not answer: the stored copy carries on.
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  window.addEventListener('pageshow', () => void check());
  void check();
}

void boot();
