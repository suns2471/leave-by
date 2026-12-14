// All times are shown in New York time, whatever the phone is set to.

const hm = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const hms = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});
const day = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** "7:13" for a departure: seconds are dropped so you are never told a later minute. */
export function clock(epochSec: number): string {
  return hm.format(new Date(Math.floor(epochSec / 60) * 60000)).replace(/\s?[AP]M$/i, '');
}

/** "7:39" for an arrival: rounded up to the next minute. */
export function clockUp(epochSec: number): string {
  return hm.format(new Date(Math.ceil(epochSec / 60) * 60000)).replace(/\s?[AP]M$/i, '');
}

/** "7:03:19 AM" */
export function clockSeconds(epochSec: number): string {
  return hms.format(new Date(epochSec * 1000));
}

/** "Mon, Dec 14, 7:03 AM" */
export function dayAndTime(epochSec: number): string {
  return day.format(new Date(epochSec * 1000));
}

/** "1:05" for a short countdown in seconds. */
export function minSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/** "25 min" from seconds, rounded up. */
export function minutes(sec: number): string {
  return Math.max(1, Math.ceil(sec / 60)) + ' min';
}
