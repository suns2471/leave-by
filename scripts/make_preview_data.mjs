// Turns a folder of recorded feed files (*.pb) into the JSON the preview
// build replays. Usage:
//   node --experimental-strip-types scripts/make_preview_data.mjs <feed folder> <out.json>
import fs from 'node:fs';
import path from 'node:path';
import { decodeFeed } from '../src/lib/feed.ts';

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
  console.error('usage: make_preview_data.mjs <feed folder> <out.json>');
  process.exit(1);
}
const feeds = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.pb'))
  .sort()
  .map((f) => ({ id: f.replace(/\.pb$/, ''), feed: decodeFeed(new Uint8Array(fs.readFileSync(path.join(dir, f)))) }));
const base = Math.max(...feeds.map((f) => f.feed.timestamp));
const lines = [JSON.stringify({ kind: 'header', timestamp: base })];
for (const { id, feed } of feeds) {
  for (const t of feed.trips) {
    lines.push(
      JSON.stringify({
        f: id,
        r: t.routeId,
        id: t.tripId,
        tr: t.trainId,
        a: t.assigned ? 1 : 0,
        s: t.stops.map((s) => [s.stopId, s.arr - base, s.dep - base]),
      }),
    );
  }
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, '[\n' + lines.join(',\n') + '\n]\n');
console.log(`${lines.length - 1} trips from ${feeds.length} feeds, recorded ${new Date(base * 1000).toISOString()}`);
