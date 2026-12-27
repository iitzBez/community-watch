// A shift as a calendar file, for Apple, Outlook and other calendars. The address holds everything, and nothing in it is about a person,
// so it works without signing in: an iPhone opens it outside the app, where the member is not signed in.
import { areas } from './areas.js';
import { SLOT, DAY, now, notFound } from './util.js';

const stamp = t => new Date(t * 1000).toISOString().replace(/[-:]|\.\d+/g, '');
const safe = s => s.replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
const fold = line => line.match(/.{1,36}/gu).join('\r\n '); // at most 75 bytes a line, also with letters of two bytes

export function shiftFile(query, origin) {
  const id = query.get('section'), from = Number(query.get('from')), to = Number(query.get('to'));
  const area = [...areas.values()].find(a => a.sections.has(id));
  if (!area || ![from, to].every(t => Number.isInteger(t) && t % SLOT === 0) || to <= from || to - from > DAY || Math.abs(from - now()) > 60 * DAY) throw notFound();
  const name = area.sections.get(id).name, where = [name, area.file.name, area.file.suburb, area.file.city].filter(Boolean).join(', ');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Watch It//Shifts//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${id}-${from}@watch-it`, `DTSTAMP:${stamp(now())}`, `DTSTART:${stamp(from)}`, `DTEND:${stamp(to)}`,
    `SUMMARY:${safe(`Patrol: ${name}`)}`, `LOCATION:${safe(where)}`, `DESCRIPTION:${safe(`Check in with Watch It once you are in your section. You can check in 15 minutes early.\n${origin}`)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${safe(`Patrol: ${name}`)}`, 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
  return new Response(lines.map(fold).join('\r\n') + '\r\n', { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="shift.ics"' } });
}
