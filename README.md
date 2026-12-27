# Leave By

Tells you when to leave to catch a New York subway train. Pick any two stations in Manhattan or Brooklyn; it reads the MTA's live feeds, routes the trip (up to 2 transfers), and subtracts your walk to the station.

It is a static web app. All routing runs on the phone. There is no server, no API key and no account, and your places never leave the phone.

## Run it

```
npm install
npm run dev        # http://127.0.0.1:5173
npm run check      # type-check and 121 tests
npm run build      # the app, in dist/
```

Location only works over HTTPS or on `localhost`.

## Put it on your phone

The app is a folder of static files (`dist/`), so any static host works.

**GitHub Pages (workflow included)**

1. Push this folder to a GitHub repository, on the `main` branch.
2. In the repository: Settings, Pages, Source: "GitHub Actions".
3. The workflow in `.github/workflows/deploy.yml` tests, rebuilds the station data, builds and publishes. It reruns every Monday so station data follows the MTA's schedule changes.

Free GitHub Pages needs a public repository. Nothing private is in the code. GitHub turns scheduled workflows off after 60 days without a commit; re-enable it from the Actions tab if that happens.

**Cloudflare Pages** works with a private repository: build command `python3 scripts/build_data.py && npm run build`, output folder `dist`.

**Then on the iPhone:** open the address in Safari, Share, "Add to Home Screen". It opens full screen and works without a network for everything except live train times.

**Updates:** the installed app keeps a copy of itself on the phone and opens from that copy. Each time it is opened or comes back to the front it reads `version.json` from the site; if the site has a newer build it fetches it and reloads itself, unless a sheet is open, in which case it waits for the sheet to close. Nothing needs to be closed twice or added to the home screen again. Settings shows when the running copy was built.

GitHub Pages lets a browser reuse any file for ten minutes (`cache-control: max-age=600`). Until 18 Dec 2026 a new worker filled its store through that ten-minute copy, so a deploy soon after the app was opened left the old `index.html` in the new store and the app stuck on the old build. The worker now fetches everything it stores from the network, and is registered at an address that names its build.

## What the screen means

A thin strip at the top names the route on screen. Tap it to drop down your routes and pick another; the list ends with "Add a route", which asks for a start and then an end. "Reverse this route" gives you the trip back.

Under the strip is a row of boxes that picks where the walk starts: "Here" for the phone's location, then one box per saved place, with "Add a place" at the right. The picked box is filled.

Below the boxes are the time now and your walk to the station, with − and + to change the walk for now. Below that is the board: the next five trains from your stop that get you to the destination, in order of departure.

- Each row reads left to right: when to leave, an arrow, the train, and when you arrive. Tap a row to see its stops and transfers.
- A train stays on the board until it departs. If its leave-by time has passed, the leave-by goes grey and counts up ("3 min ago"), but the train and its countdown stay, because you may already be walking.
- **Yellow** marks one row only: the first train whose leave-by is under two minutes away.
- **Bold figures** are trains on the move. **Light figures** are scheduled times: the MTA has not assigned a train yet, and the word "scheduled" sits under the time. The same rule applies to walk times: bold is a time you set, light is an estimate.
- A black bar means something you should not trust blindly: a feed is missing or more than 90 seconds old.

## Walk times

The walk is always a number. The box you pick decides where it starts:

1. A time set with the − and + buttons always wins, until you switch route or place.
2. A saved place uses its own minutes for the station. A station you have not set uses an estimate from the place's coordinates, however far away it is, so a place across town shows a long walk in light figures. Another place is never swapped in.
3. "Here" uses the phone's location. Standing within about 150 m of a saved place uses that place's times; otherwise the walk is estimated from where you are.
4. "Here" before the phone has said where it is uses the saved place nearest the station, if one is within 2 km, and says so. With none, it assumes 5 minutes and says so.

To give a place your own time for a station that is not in its list, set it with − and +, then tap the line under the walk and choose "Keep ... for" the place.

Estimates measure to the nearest station entrance. In Manhattan north of 14 St the distance follows the street grid (29° off true north). Elsewhere it is the straight line times a detour factor (1.3). Walking speed defaults to 80 m a minute. Speed, detour (shown as a percentage), street-to-platform time and extra transfer time are all in Settings.

Street-to-platform time (2 minutes unless you change it per station) is added on top of the walk.

## Where the data comes from

| What | Source | Used for |
| --- | --- | --- |
| Live trains | MTA GTFS-realtime, 7 feeds at `api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2F…` | Departures and arrivals |
| Stations, transfers | MTA static GTFS (`stops.txt`, `transfers.txt`) | Network and minimum transfer times |
| Boroughs, lines, direction labels | data.ny.gov `39hk-dx4f`, `5f5g-n3cz` | Picker and labels |
| Entrances | data.ny.gov `i9wp-a4ja` | Walk distance |

Checked on 14 Dec 2026: the feeds need no key, answer with `access-control-allow-origin: *` (so a browser can read them directly), are gzip-compressed (about 135 KB for all seven per refresh), and update every 5 to 10 seconds. The 42 St shuttle is in the numbered feed, the Franklin Av shuttle in the BDFM feed, the Rockaway shuttle in the ACE feed.

`python3 scripts/build_data.py` rebuilds `public/data/stations.json` (standard library only). It reads the data.ny.gov tables through the portal's `/resource/` API; the older `/api/views/<id>/rows.csv` export was retired in December 2026. The file is only written after every check passes.

The entrance table's `complex_id` is wrong on a few rows. On 18 Dec 2026 it filed four 14 St-Union Sq stairs under 34 St-Herald Sq and one Herald Sq stair under Union Sq, which made each look like a one-minute walk from the other. The build takes an entrance's station from the stop id on its row instead, leaves out any entrance more than 600 m from every platform of its station, and prints both lists.

If the weekly refresh fails, the deploy goes ahead with the station data committed here and the run shows a warning.

## How routing works

`src/lib/router.ts` is RAPTOR run on the live trips instead of a printed schedule: round 1 finds direct trains, rounds 2 and 3 add transfers. It only ever uses stops a running train still lists, so reroutes and short-turns are handled by the feed itself.

- Transfers wait the minimum from `transfers.txt`, never less than 60 seconds. A change to the next train at the same platform needs 60 seconds.
- The board lists one row per train at your stop: the quickest way to the destination for someone on the platform just before that train leaves. Earlier trains that reach the same connection are all listed. A train is left out only when boarding it is never the quickest way (a local that the next express overtakes), or when it saves a transfer at a cost of more than 8 minutes each.
- A feed more than 5 minutes old is not used.

The decoder (`src/lib/feed.ts`, `src/lib/pb.ts`) is hand-written for the few fields needed, including the NYCT extension that says whether a train is assigned. Tests compare it field by field with `gtfs-realtime-bindings`.

## Tests

`npm run check` runs 121 tests. The router tests use feeds recorded on Mon 14 Dec 2026 at 7:03 AM (`test/fixtures/mon-0703`):

- every option on 300 random station pairs is checked leg by leg against the raw feed and the transfer rules;
- results for up to one transfer are compared with a separate brute-force search on 150 pairs;
- hand-made networks pin the transfer minimums to the second.

## Not done, or not verified

- The update path was reproduced and tested in desktop Chrome against a local server that sends the same ten-minute cache header as GitHub Pages. It has not been checked in Safari.
- Not run on a real iPhone. Home-screen install, the status-bar colour and location prompts were only exercised in desktop Chrome at phone size.
- Not compared with station countdown clocks or another app at the same moment. The workplan's one-week trial is how to tune walking speed and transfer allowances.
- No service alerts, elevator outages, buses, Staten Island Railway, or "depart at" planning. No walk time at the destination end.
- The MTA's logos and line bullets are not used; the line boxes are this app's own. The MTA licenses its symbols separately from its data.

## Files

```
index.html                 page shell
src/main.ts                start-up
src/state.ts               what is stored on the phone, backup and restore
src/styles.css             the whole look
src/lib/pb.ts feed.ts      protobuf reader, feed decoder
src/lib/realtime.ts        fetching the feeds
src/lib/network.ts         stations, complexes, transfers
src/lib/router.ts          routing
src/lib/walk.ts leave.ts   walk estimates, leave-by
src/lib/search.ts          station search
src/ui/views.ts app.ts     screens and behaviour
scripts/build_data.py      station data build
scripts/icon.html          icon source
public/                    station data, icons, manifest
test/                      tests and recorded feeds
```

`npm run build:preview` makes a second build in `dist-preview/` that replays the recorded feeds with sample places. It exists for looking at the design where the live feeds cannot be reached.
