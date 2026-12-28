// Incident reports. The server passes them on to the Telegram group. Without a connected group the members are alerted, and the reporter can share it on WhatsApp.
import { S, $, html, icon, api, store, toast, now, time } from './core.js';
import { getFix, lastFix } from './geo.js';
import { tiles } from './map.js';
import { shareIncident } from './links.js';

// Keep in step with Types in Incidents.cs
export const TYPES = {
  person: 'Suspicious person', vehicle: 'Suspicious vehicle', breakin: 'Break-in', robbery: 'Robbery or hijacking', theft: 'Theft',
  alarm: 'Alarm going off', fire: 'Fire', medical: 'Medical', infrastructure: 'Light, gate or fence', other: 'Other'
};
const el = $('#report');
let draft, map, marker;
const telegram = () => S.me.telegram; // name of the group, or null
const sosGoes = () => `${telegram() ? `your location and number to ${telegram()} on Telegram, and ` : ''}your location to all watch members`;
const streetNames = () => [...new Set(S.home.streets.map(s => s.name))].sort();
export const newToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

export function openReport() {
  draft = { token: newToken(), photos: [], dropped: [], fix: lastFix(), moved: false };
  el.hidden = false; document.body.classList.add('locked');
  el.innerHTML = html`<form class="page" novalidate>
    <header><button type="button" class="iconbtn" data-r="close" aria-label="Back">${icon('back')}</button><h1>Report an incident</h1></header>
    <button type="button" class="sos" data-r="emergency">${icon('report')}<b>Tap for SOS</b></button>
    <p class="hint soshint">In danger? This sends ${sosGoes()}. No form to fill in.</p>
    <p class="hint">Life in danger? Call <a href="tel:10111">10111</a> (police) or <a href="tel:112">112</a> from a cellphone. Keep your distance.</p>
    <fieldset class="types"><legend>What is happening?</legend>
      ${Object.entries(TYPES).map(([k, v]) => html`<label><input type="radio" name="type" value="${k}"><span>${v}</span></label>`)}</fieldset>
    <label>What did you see?<textarea name="text" rows="3" maxlength="2000" placeholder="For example: two men looking over walls near the park"></textarea></label>
    <div class="field"><span class="label">Photos</span><div class="photos" id="r-photos"></div>
      <div class="pick"><label class="button quiet">${icon('camera')} Take photo<input type="file" accept="image/*" capture="environment" data-r="photo" class="sr"></label>
        <label class="button quiet">${icon('gallery')} Gallery<input type="file" accept="image/*" multiple data-r="photo" class="sr"></label></div></div>
    <label>Street where it is happening<input name="street" list="r-streets" autocomplete="off" maxlength="200" placeholder="For example: 120 Albert Street"></label>
    <datalist id="r-streets">${streetNames().map(n => html`<option value="${n}"></option>`)}</datalist>
    <div class="field"><span class="label">Pin on the map</span><p class="hint" id="r-where"></p><div id="r-map"></div></div>
    <div class="checks"><label><input type="checkbox" name="inProgress"> Happening now</label><label><input type="checkbox" name="weapons"> Weapons seen</label></div>
    <details><summary>People, vehicle and direction</summary>
      <label>People<input name="people" maxlength="500" placeholder="How many, clothing, height"></label>
      <label>Vehicle<input name="vehicle" maxlength="300" placeholder="Make, colour, number plate"></label>
      <label>Which way did they go?<input name="direction" maxlength="300" placeholder="For example: towards Skilpad Road"></label></details>
    <div class="sticky"><button class="danger big">Send report</button></div></form>`;
  map = L.map('r-map', { attributionControl: true, zoomControl: true, scrollWheelZoom: false });
  map.attributionControl.setPrefix(false); tiles(map);
  const c = draft.fix ? [draft.fix.lat, draft.fix.lon] : S.home.boundary[0].reduce((a, p) => [a[0] + p[0] / S.home.boundary[0].length, a[1] + p[1] / S.home.boundary[0].length], [0, 0]);
  map.setView(c, draft.fix ? 17 : 13);
  marker = L.marker(c, { draggable: true, autoPan: true, icon: L.divIcon({ className: 'pin', iconSize: [30, 30], html: '!' }) });
  if (draft.fix) marker.addTo(map);
  const place = ll => { draft.moved = true; draft.fix = { lat: ll.lat, lon: ll.lng, accuracy: 0, at: now() }; marker.setLatLng(ll).addTo(map); where(); };
  marker.on('dragend', () => place(marker.getLatLng()));
  map.on('click', e => place(e.latlng));
  where('Finding your location');
  const mine = draft;
  const use = f => { if (draft !== mine || mine.moved) return; mine.fix = f; if (!map) return; marker.setLatLng([f.lat, f.lon]).addTo(map); map.setView([f.lat, f.lon], 17); where(); };
  getFix(use).then(use).catch(e => { if (draft === mine && !mine.fix) where(`${e.message} You can also tap the map to place the pin.`); });
}
function where(text) {
  const f = draft.fix, p = $('#r-where');
  if (p) p.textContent = f ? draft.moved ? 'Pin placed by you. Tap the map or drag the pin to change it.' : `Your position, accurate to ${f.accuracy} m. Tap the map or drag the pin to move it.` : text;
}
/** True when Back would throw away something the member filled in. */
export function reportStarted() {
  const f = $('form', el);
  return !!f && (draft.photos.length > 0 || draft.moved || [...new FormData(f)].some(([, v]) => typeof v === 'string' && v.trim()));
}
let onClose = () => closeReport();
export const onReportClose = f => { onClose = f; };
export function closeReport() { map?.remove(); map = marker = draft = null; el.hidden = true; el.innerHTML = ''; document.body.classList.remove('locked'); }

// ---------------------------------------------------------------- photos: shrink, then upload straight away
export async function shrink(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .8)); // re-encoding also removes hidden camera data
  return blob.size > 1.8e6 ? new Promise(r => c.toBlob(r, 'image/jpeg', .5)) : blob;
}
async function addPhotos(files) {
  const d = draft;
  if (files.length > 6 - d.photos.length) toast('A report can have up to 6 photos.', 'bad');
  for (const file of [...files].slice(0, 6 - d.photos.length)) {
    const photo = { id: newToken(), state: 'busy', stop: new AbortController() }; d.photos.push(photo); drawPhotos();
    try {
      photo.blob = await shrink(file);
      if (photo.gone) continue;
      photo.url = URL.createObjectURL(photo.blob);
      drawPhotos();
      upload(d, photo);
    } catch { if (photo.gone) continue; d.photos.splice(d.photos.indexOf(photo), 1); drawPhotos(); toast('That photo could not be read.', 'bad'); }
  }
}
/** The X on a photo. The report also names the photos that were taken out, in case the server could not be told now. */
function removePhoto(id) {
  const d = draft, i = d.photos.findIndex(p => p.id === id), photo = d.photos[i];
  if (!photo) return;
  photo.gone = true; photo.stop.abort(); d.photos.splice(i, 1); d.dropped.push(id);
  if (photo.url) URL.revokeObjectURL(photo.url);
  drawPhotos();
  api(`/incidents/${d.token}/photos/${id}`, undefined, { method: 'DELETE' }).catch(() => {});
}
async function upload(d, photo, tries = 0) {
  if (photo.gone) return;
  photo.state = 'busy';
  try { await api(`/incidents/${d.token}/photos?id=${photo.id}`, photo.blob, { signal: photo.stop.signal }); photo.state = 'done'; }
  catch (e) { if (photo.gone) return; if (e.status >= 400 && e.status < 500 && e.status !== 429) { photo.state = 'failed'; toast(e.message, 'bad'); } else if (tries < 20) setTimeout(() => upload(d, photo, tries + 1), 4000); else photo.state = 'failed'; }
  drawPhotos();
}
function drawPhotos() {
  const box = $('#r-photos'); if (!box || !draft) return;
  box.innerHTML = draft.photos.map((p, i) => html`<figure class="${p.state}">${p.url ? html`<img src="${p.url}" alt="">` : html`<div></div>`}<button type="button" data-r="unphoto" data-id="${p.id}" aria-label="Remove photo ${i + 1}">${icon('close')}</button><figcaption>${{ busy: 'Uploading', done: 'Ready', failed: 'Failed' }[p.state]}</figcaption></figure>`).join('');
}

// ---------------------------------------------------------------- SOS: one tap, no form
/** Sends an alert with the current location after 5 s, which leave time to cancel a wrong tap and to find the position. */
export async function sos() {
  if (draft?.skip) return draft.skip(); // tapped again during the countdown
  if (!$('form', el)) draft = { token: newToken(), photos: [], dropped: [], moved: false }; // always a new alert, unless a report is being written
  el.hidden = false; document.body.classList.add('locked');
  const mine = draft, street = $('[name=street]', el)?.value.trim() ?? '';
  map?.remove(); map = marker = null;
  const end = Date.now() + 5000, left = () => Math.max(1, Math.ceil((end - Date.now()) / 1000));
  el.innerHTML = html`<div class="page done"><header><h1>Sending SOS in <span id="r-count">${left()}</span></h1></header>
    <p>This sends ${sosGoes()}.</p>
    <button class="danger big" data-r="now">Send now</button><button class="quiet big" data-r="close">Cancel</button></div>`;
  const tick = setInterval(() => { const c = $('#r-count'); if (c && draft === mine) c.textContent = left(); }, 200);
  // Putting the phone away does not stop the alert: a hidden page may be paused, so send at once.
  const hidden = () => { if (document.hidden) mine.skip?.(); };
  document.addEventListener('visibilitychange', hidden);
  const best = f => { mine.best = f; };
  if (!mine.moved) getFix(best).then(best, () => {});
  await new Promise(done => { mine.skip = done; setTimeout(done, 5000); });
  clearInterval(tick); document.removeEventListener('visibilitychange', hidden); mine.skip = null;
  if (draft !== mine) return; // cancelled
  if (!mine.moved) mine.fix = mine.best ?? lastFix(Infinity);
  send({ token: mine.token, type: 'emergency', text: '', street, inProgress: true, weapons: false, ...located() });
}

// ---------------------------------------------------------------- sending
/** Keeps the report on the phone until the server has it. "at" and "age" let the group see how old a late report or position is. */
function queue(r) {
  r.dropped = draft.dropped; r.by = S.me.id; r.at = now(); r.placed = draft.moved; r.age = draft.fix && !draft.moved ? Math.max(0, now() - draft.fix.at) : 0;
  store.set('outbox', [...(store.get('outbox') ?? []), r]);
  flush();
}
const queued = token => !!store.get('outbox')?.some(r => r.token === token);

function send(r) {
  const mine = draft, from = Date.now(), sos = r.type === 'emergency', what = sos ? 'SOS' : 'report';
  queue(r);
  map?.remove(); map = marker = null;
  el.innerHTML = html`<div class="page done"><div aria-live="assertive"><header><h1 id="r-title"></h1></header><p id="r-state"></p></div>
    ${sos && html`<a class="button danger big" href="tel:112">${icon('phone')} Call 112</a><a class="button quiet big" href="tel:10111">${icon('phone')} Call the police, 10111</a>`}
    ${shareIncident({ ...r, typeName: TYPES[r.type], created: r.at }, 'quiet big')}<button class="quiet big" data-r="close">Done</button>
    <p class="hint">WhatsApp opens with the message ready. Choose your ward's group and tap Send. Everyone in that group then sees ${sos ? 'your' : 'the'} location.</p>${sos && html`<p class="hint">Sent by mistake, or safe again? Close it under Incidents. Everyone who was told then hears that it is over.</p>`}</div>`;
  const show = (title, text) => { if ($('#r-title').textContent !== title) $('#r-title').textContent = title; if ($('#r-state').textContent !== text) $('#r-state').textContent = text; };
  const states = {
    phone: () => show(`Sending your ${what}`, S.online && navigator.onLine && Date.now() - from < 4000 ? 'One moment.' : `No connection. It is sent by itself as soon as you have signal, so keep the app open.${sos ? ' Call 112 now: that works on any network.' : ''}`),
    waiting: () => show(`Sending your ${what}`, `All watch members have been alerted. ${telegram()} on Telegram has not confirmed it yet, and we keep trying.`),
    sent: at => show(sos ? 'Your SOS was sent' : 'Report sent', `${telegram()} got it on Telegram at ${time(at)}. All watch members have been alerted.`),
    off: () => telegram() ? show('Not sent to Telegram', `All watch members have been alerted in the app, but the Telegram group did not get it.${sos ? ' Call 112 now.' : ' Tell your coordinator.'}`)
      : show(sos ? 'Your SOS was sent' : 'Report sent', sos ? 'It alerts watch members who have the app open or notifications on. Call 112 now, because help from them is not certain.' : 'Watch members see it under Incidents. Coordinators who have notifications on are told right away.'),
    lost: () => show(`Your ${what} was not saved`, sos ? 'Call 112 now.' : 'Please report it again.')
  };
  states.phone();
  (async () => {
    while (draft === mine) {
      const got = queued(r.token) ? { state: 'phone' } : await api(`/incidents/${r.token}/sent`).catch(e => ({ state: e.status === 404 ? 'lost' : 'phone' }));
      if (draft !== mine) return;
      states[got.state](got.at);
      if (!['phone', 'waiting'].includes(got.state)) return;
      await new Promise(next => setTimeout(next, 1500));
    }
  })();
}

let flushing = false;
/** Sends saved reports. Runs again on reconnect, so nothing is lost without signal. */
export async function flush() {
  if (flushing || !S.me) return;
  flushing = true;
  try {
    for (let r; (r = store.get('outbox')?.[0]);) {
      // One left behind by someone else who used this phone must not go out under this member's name.
      try { if (!r.by || r.by === S.me.id) await api('/incidents', { ...r, delay: r.at ? now() - r.at : 0 }, { keepalive: true }); }
      catch (e) { if (!e.status || e.status >= 500 || e.status === 429 || e.status === 401) break; toast(`A report was not saved: ${e.message}`, 'bad'); }
      store.set('outbox', store.get('outbox').filter(x => x.token !== r.token));
    }
  } finally { flushing = false; }
}
addEventListener('online', flush);
setInterval(() => { if (store.get('outbox')?.length) flush(); }, 10000);

const located = () => draft.fix ? { lat: draft.fix.lat, lon: draft.fix.lon, accuracy: draft.fix.accuracy } : {};
el.addEventListener('submit', e => {
  e.preventDefault();
  const f = new FormData(e.target);
  if (!f.get('type')) { $('.types', el).scrollIntoView({ block: 'center' }); return toast('Choose what is happening first.', 'bad'); }
  send({ token: draft.token, type: f.get('type'), text: f.get('text').trim(), street: f.get('street').trim(), people: f.get('people').trim(), vehicle: f.get('vehicle').trim(), direction: f.get('direction').trim(),
    inProgress: f.has('inProgress'), weapons: f.has('weapons'), ...located() });
});
el.addEventListener('change', e => { if (e.target.dataset.r === 'photo') { addPhotos(e.target.files); e.target.value = ''; } });
el.addEventListener('click', e => {
  const button = e.target.closest('[data-r]'), b = button?.dataset.r;
  if (b === 'unphoto') removePhoto(button.dataset.id);
  if (b === 'close') onClose();
  if (b === 'emergency') sos();
  if (b === 'now') draft.skip?.();
});
