// The page behind the link in the Telegram or WhatsApp message.
import { OFFSET } from './util.js';

// Keep in step with TYPES in public/js/report.js
export const TYPES = {
  emergency: 'Emergency: help needed now', person: 'Suspicious person', vehicle: 'Suspicious vehicle', breakin: 'Break-in or burglary', robbery: 'Robbery or hijacking', theft: 'Theft',
  alarm: 'Alarm going off', fire: 'Fire', medical: 'Medical emergency', infrastructure: 'Street light, gate or fence', other: 'Other'
};

const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};
const page = (title, body, status = 200) => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${E(title)}</title>
<link rel="stylesheet" href="/css/report.css"><main>${body}</main></html>`, { status, headers: HEADERS });

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function when(t) {
  const d = new Date((t + OFFSET) * 1000);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${d.toISOString().slice(11, 16)}`;
}

export function reportPage(i, extra) {
  if (!i) return page('Report not found', '<h1>Report not available yet</h1><p>The phone that sent this may still be uploading. Reload in a minute. Links stop working after 30 days.</p>', 404);
  const { by, area, photos } = extra, pos = i.lat != null && i.lon != null ? `${i.lat.toFixed(6)},${i.lon.toFixed(6)}` : null;
  const rows = [
    ['Status', i.closed ? `Closed. ${i.outcome ?? ''}` : i.in_progress ? 'Happening now' : 'Open'], ['Weapons', i.weapons ? 'Weapons seen' : null], ['Section', area.sections.get(i.section_id)?.name],
    ['Street', i.street], ['People', i.people], ['Vehicle', i.vehicle], ['Heading', i.direction], ['Reported by', `${by}, ${area.file.name} community watch`]
  ];
  return page(TYPES[i.type], `<p class="when">${when(i.created)}</p><h1>${E(TYPES[i.type])}</h1>${i.text && `<p class="text">${E(i.text)}</p>`}`
    + (pos ? `<a class="go" href="https://www.google.com/maps/dir/?api=1&amp;destination=${pos}">Get directions</a><p class="when">${pos}</p>` : '<p>No location was sent.</p>')
    + `<dl>${rows.filter(r => r[1]).map(([label, value]) => `<dt>${label}</dt><dd>${E(value)}</dd>`).join('')}</dl>`
    + photos.map((p, n) => `<a href="/i/${i.token}/${p}"><img src="/i/${i.token}/${p}" alt="Photo ${n + 1} of the incident"></a>`).join(''));
}
