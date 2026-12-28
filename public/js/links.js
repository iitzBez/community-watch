// What Watch It hands to other apps (calendar, maps, WhatsApp) and the weather it shows. Nothing is sent to them until the member taps.
import { S, $, html, icon, api, ask, now, day, time, section } from './core.js';
import { pocketOpen } from './pocket.js';

const out = (href, label, kind = 'primary big') => html`<a class="button ${kind}" href="${href}" target="_blank" rel="noopener noreferrer" data-leave>${label}</a>`;
// The dialog closes once another app is chosen, so it is not in the way afterwards.
$('#dialog').addEventListener('click', e => { if (e.target.closest('[data-leave]')) setTimeout(() => $('#dialog').close('')); });

// ---------------------------------------------------------------- calendar
const stamp = t => new Date(t * 1000).toISOString().replace(/[-:]|\.\d+/g, '');
export function toCalendar({ section: id, start, end }) {
  const { name } = section(id), google = new URLSearchParams({ action: 'TEMPLATE', text: `Patrol: ${name}`, dates: `${stamp(start)}/${stamp(end)}`, location: [name, S.home.name, S.home.suburb, S.home.city].filter(Boolean).join(', '),
    details: `Check in with Watch It once you are in your section. You can check in 15 minutes early.\n${location.origin}` });
  return ask({ title: 'Add to calendar', text: `${name}, ${day(start)}, ${time(start)} to ${time(end)}.`, ok: null, cancel: 'Close',
    body: html`<div class="stack">${out(`https://calendar.google.com/calendar/render?${google}`, 'Google Calendar')}${out(`/api/calendar/shift.ics?${new URLSearchParams({ section: id, from: start, to: end })}`, 'Apple, Outlook or other')}</div>
      <p class="hint">Your calendar does not follow changes. If you cancel this shift here, remove it there too.</p>` });
}

// ---------------------------------------------------------------- directions
export const canGo = i => i.lat != null && !i.closed && !i.mine;
export function takeMeThere(i) {
  if (pocketOpen()) return;
  const at = `${i.lat.toFixed(6)},${i.lon.toFixed(6)}`, google = `https://www.google.com/maps/dir/?api=1&destination=${at}`;
  if ($('#dialog').open) return window.open(google, '_blank', 'noopener,noreferrer'); // something is being filled in there
  return ask({ title: 'Take me there', text: `${i.typeName}${i.street ? `, ${i.street}` : ''}.`, ok: null, cancel: 'Close',
    body: html`<p><b>Keep your distance.</b> Life in danger? Call <a href="tel:10111">10111</a>.</p><div class="stack">${out(google, 'Google Maps')}${out(`https://waze.com/ul?ll=${at}&navigate=yes`, 'Waze')}</div>
      ${S.duty.me && html`<p class="hint">You are on patrol. Your location is not shared while another app is on the screen.</p>`}` });
}

// ---------------------------------------------------------------- WhatsApp
/** The text of a known issue. Photos, ethnicity and who added it stay in the app. */
function issueText(i) {
  const line = (label, ...parts) => parts.some(Boolean) && `${label}: ${parts.filter(Boolean).join(', ')}`;
  return [`*Known issue: ${i.title ?? i.make ?? 'see below'}*`, i.armed && 'May be armed. Keep away.', i.info && (i.info.length > 700 ? `${i.info.slice(0, 700)}…` : i.info), line('Vehicle', i.make, i.colour, i.reg),
    line('Person', i.sex, i.age && `age ${i.age}`, i.height, i.looks), line('Last seen', i.seen), line('Police case number', i.caseNo),
    `From the ${S.area.name} community watch. Being listed does not mean that someone is guilty. Do not approach or follow anyone. Call 10111.`].filter(Boolean).join('\n\n');
}
export const shareIssue = i => out(`https://wa.me/?text=${encodeURIComponent(issueText(i))}`, html`${icon('share')} Share on WhatsApp`, 'quiet small');

/** A report for the ward's own WhatsApp group. Names, descriptions and photos stay in the app. */
function incidentText(i) {
  const sos = i.type === 'emergency';
  return [`*${sos ? 'SOS: help needed now' : i.typeName}*`, [[i.street, section(i.section)?.name].filter(Boolean).join(', '), `${new Date(i.created * 1000).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long' })}, ${time(i.created)}`].filter(Boolean).join('\n'),
    i.lat != null && `Location: https://www.google.com/maps/search/?api=1&query=${i.lat.toFixed(6)},${i.lon.toFixed(6)}`,
    `From the ${S.area.name} community watch. ${sos ? 'Call 10111 or 112.' : 'Life in danger? Call 10111 or 112.'} Keep your distance.`].filter(Boolean).join('\n\n');
}
export const shareIncident = (i, kind = 'quiet small') => out(`https://wa.me/?text=${encodeURIComponent(incidentText(i))}`, html`${icon('share')} Share on WhatsApp`, kind);

// ---------------------------------------------------------------- weather
let asked = 0;
/** Resolves to true when there is something new to show. */
export async function loadWeather() {
  if (now() - asked < 600) return false;
  asked = now();
  const w = await api('/weather').catch(() => null);
  if (w) S.weather = w; else asked = 0;
  return !!w;
}
function weatherFor(from, to) {
  const w = S.weather;
  if (!w?.hours) return null;
  const at = t => (t - w.from) / 3600, hours = w.hours.slice(Math.max(0, Math.floor(at(from))), Math.ceil(at(to)) + 1); // rain counts for the hour before, so the last one belongs to it
  if (!hours.length || at(to) > w.hours.length || hours.some(h => h[0] == null || h[2] == null)) return null;
  const column = n => hours.map(h => h[n] ?? 0), low = Math.min(...column(0)), high = Math.max(...column(0)), rain = Math.max(...column(1)), code = Math.max(...column(2)), storm = code >= 95, gusts = Math.max(...column(3));
  const [picture, text] = storm ? ['storm', 'thunderstorms possible'] : rain >= 60 ? ['rain', `rain likely (${rain}%)`] : rain >= 30 ? ['rain', `rain possible (${rain}%)`]
    : code === 45 || code === 48 ? ['cloud', 'fog'] : code === 3 || code > 48 ? ['cloud', 'cloudy'] : code === 2 ? ['cloud', 'partly cloudy'] : ['clear', 'clear'];
  return { storm, picture, text: `${low === high ? low : `${low} to ${high}`} °C, ${text}${gusts >= 60 ? `, strong wind (${gusts} km/h)` : ''}` };
}
/** One line with the weather between two times, or nothing when it is not known. With advice, a warning follows when storms are possible. */
export function weatherLine(from, to, advice) {
  const w = weatherFor(Math.max(from, Math.min(now(), to - 1)), to);
  return w && html`<p class="wx ${w.storm ? 'storm' : ''}">${icon(w.picture)}<span>${w.text}</span></p>${advice && html`${w.storm && html`<p class="wxwarn"><b>Storm warning.</b> If you hear thunder, go indoors and wait until 30 minutes after the last thunder.</p>`}`}`;
}
/** For someone who is out already: only a storm is worth the space. */
export const stormLine = to => to > now() && weatherFor(now(), to)?.storm && weatherLine(now(), to, true);
/** The licences of the weather data and the ward borders ask for this. It is at the bottom of the profile. */
export const credit = () => html`<p class="credit"><a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Weather data by Open-Meteo.com</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Ward borders by the <a href="https://www.demarcation.org.za/" target="_blank" rel="noopener noreferrer">Municipal Demarcation Board</a>.</p>`;
