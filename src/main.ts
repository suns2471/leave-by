import './styles.css';
import { Network } from './lib/network.ts';
import type { StationData } from './lib/network.ts';
import { LiveSource, RecordedSource } from './lib/realtime.ts';
import type { AppData } from './state.ts';
import { loadData, saveData } from './state.ts';
import { App } from './ui/app.ts';

const VERSION = '1.0.0';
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
  if (!PREVIEW && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Without it the app still works; it just will not open offline.
    });
  }
}

void boot();
