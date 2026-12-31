// The big map: boundary, sections, patrollers and open incidents.
import { S, $, html, icon, section, streetsOf, liveMap, now, ago } from './core.js';
import { who } from './badges.js';
import { canGo } from './links.js';

const L = window.L;
let map, onPick, edge, streets = [], badges = {}, people = {}, pins = [], pinned = '[]', me, around, colours = {}, outline = [];
// Neighbouring sections never share a colour. The same six are in app.css.
const palette = ['#6b4bb8', '#0f7f86', '#b0561c', '#2f62b5', '#a03a77', '#4f7a22'];

export const tiles = m => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
}).addTo(m);

const centres = {};
function assignColours() {
  if (S.area.sections.every(s => colours[s.id])) return; // seen before
  for (const s of S.area.sections) {
    const pts = streetsOf(s.id).flatMap(x => x.lines.flat());
    centres[s.id] = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  }
  const gap = (a, b) => Math.hypot((centres[a][0] - centres[b][0]) * 110574, (centres[a][1] - centres[b][1]) * 100200);
  for (const s of S.area.sections) {
    const nearby = S.area.sections.filter(o => colours[o.id] != null).sort((a, b) => gap(s.id, a.id) - gap(s.id, b.id)).slice(0, 5).map(o => colours[o.id]);
    colours[s.id] = palette.find(c => !nearby.includes(c)) ?? palette[s.number % palette.length];
  }
}
/** The same colour as a class (see app.css), because the page does not allow styles inside its HTML. */
export const hue = id => `hue${palette.indexOf(colours[id])}`;

export function initMap(pick, onLocate) {
  onPick = pick;
  if (map) return;
  map = L.map('map', { zoomControl: false, attributionControl: false, renderer: L.canvas({ tolerance: 8 }) });
  L.control.attribution({ position: 'topright', prefix: false }).addTo(map); // the card covers the bottom of the map
  L.control.zoom({ position: 'topright' }).addTo(map);
  const here = L.control({ position: 'topright' });
  here.onAdd = () => {
    const box = L.DomUtil.create('div', 'leaflet-bar here');
    box.innerHTML = html`<button type="button" title="Show where I am" aria-label="Show where I am">${icon('locate')}</button>`;
    L.DomEvent.disableClickPropagation(box); // a tap on the button must not also choose a section
    box.firstChild.onclick = () => onLocate(box.firstChild);
    return box;
  };
  here.addTo(map);
  tiles(map);
  map.on('click', e => {
    let best = null, min = 45;
    for (const { s, line } of streets) for (const l of line.getLatLngs()) for (let i = 1; i < l.length; i++) {
      const d = L.LineUtil.pointToSegmentDistance(e.layerPoint, map.latLngToLayerPoint(l[i - 1]), map.latLngToLayerPoint(l[i]));
      if (d < min) { min = d; best = s.section; }
    }
    onPick(best);
  });
  showArea();
}
/** Puts S.area on the map, in place of the ward that was there. */
export function showArea() {
  if (!map) return;
  [...outline, ...streets.map(x => x.line), ...Object.values(badges), ...pins, ...Object.values(people), edge].forEach(x => x?.remove());
  streets = []; badges = {}; pins = []; pinned = '[]'; people = {}; edge = null;
  assignColours();
  outline = S.area.boundary.map(r => L.polygon(r, { color: '#6b4bb8', weight: 2, dashArray: '2 7', fill: false, interactive: false }).addTo(map));
  for (const s of S.area.streets) {
    const line = L.polyline(s.lines, { color: colours[s.section], weight: 4, opacity: .75, interactive: false }).addTo(map);
    streets.push({ s, line });
  }
  for (const s of S.area.sections)
    badges[s.id] = L.marker(centres[s.id], { icon: L.divIcon({ className: 'badge', iconSize: [26, 26] }), title: s.name, keyboard: true })
      .addTo(map).on('click', () => onPick(s.id));
  map.fitBounds(L.featureGroup(outline).getBounds(), { padding: [10, 10] });
  drawMap();
}

/** Changes a line only when it looks different. Each change makes the phone paint the map again, and that can disturb the sound of a call. */
function style(x, color, weight, opacity) {
  const key = `${color} ${weight} ${opacity}`;
  if (x.key !== key) { x.key = key; x.line.setStyle({ color, weight, opacity }); }
}
/** Redraws everything that depends on state. */
export function drawMap() {
  if (!map) return;
  const live = liveMap() && new Set(S.duty.people.map(p => p.section)), chosen = live ? null : S.section ?? S.duty.me?.section;
  for (const x of streets) {
    const s = x.s, on = s.section === chosen, mine = S.stats[s.section]?.mine;
    const walked = on && S.duty.me?.section === s.section && (S.duty.coverage?.[s.id] ?? 0) >= 60;
    if (live) { const busy = live.has(s.section); style(x, colours[s.section], busy ? 6 : 3, busy ? .9 : .2); continue; }
    style(x, colours[s.section], on ? 7 : mine ? 5 : 4, walked ? .3 : on ? 1 : S.choosing ? .2 : chosen ? .35 : .75);
  }
  for (const s of S.area.sections) {
    const el = badges[s.id].getElement(), st = S.stats[s.id];
    if (!el.firstChild) el.innerHTML = `<b class="${hue(s.id)}">${s.number}</b>`;
    el.classList.toggle('duty', !!st?.onDuty);
    el.classList.toggle('dim', live ? !live.has(s.id) : !!chosen && s.id !== chosen);
  }
  // A white edge makes the section stand out while someone decides whether to walk it.
  edge?.remove(); edge = null;
  if (S.choosing) {
    const own = streets.filter(x => x.s.section === chosen);
    edge = L.polyline(own.flatMap(x => x.s.lines), { color: '#fff', weight: 13, opacity: .95, interactive: false }).addTo(map);
    own.forEach(x => x.line.bringToFront());
  }
  drawPeople();
  const open = S.incidents.filter(i => !i.closed && i.lat != null), key = JSON.stringify(open.map(i => [i.token, i.lat, i.lon, i.typeName, i.text]));
  if (key === pinned) return;
  pinned = key;
  pins.forEach(p => p.remove());
  pins = open.map(i => L.marker([i.lat, i.lon], { icon: L.divIcon({ className: 'pin', iconSize: [26, 26], html: '!' }), zIndexOffset: 800 })
    .addTo(map).bindPopup(() => html`<b>${i.typeName}</b><br>${ago(i.created)}${canGo(i) && html`<br><button class="primary small" data-act="route" data-id="${i.token}">${icon('route')} Take me there</button>`}${i.text && html`<br>${i.text.slice(0, 140)}`}`.toString())
    .on('popupopen', ({ popup }) => { const p = padding(); Object.assign(popup.options, { autoPanPaddingTopLeft: [p.paddingTopLeft[0], 100], autoPanPaddingBottomRight: p.paddingBottomRight }); popup.update(); })); // moves the map until the card no longer covers it
}
/** Only the people on patrol. Used on its own when somebody moves, which happens every few seconds. */
export function drawPeople() {
  if (!map) return;
  const seen = new Set();
  for (const p of S.duty.positions) {
    if (p.user === S.me.id) continue;
    seen.add(p.user);
    const at = [p.position.lat, p.position.lon];
    people[p.user] ??= L.marker(at, { icon: L.divIcon({ className: 'walker', iconSize: [18, 18] }), zIndexOffset: 500 }).addTo(map).bindTooltip('', { permanent: true, direction: 'top', offset: [0, -8] });
    const old = now() - p.position.at > 120;
    const label = html`${who({ name: p.name, badge: S.duty.people.find(x => x.user === p.user)?.badge })}${old ? `, ${ago(p.position.at)}` : ''}`.toString();
    people[p.user].setLatLng(at);
    if (people[p.user].label !== label) people[p.user].setTooltipContent(people[p.user].label = label);
    people[p.user].getElement().classList.toggle('old', old);
  }
  for (const id in people) if (!seen.has(id)) { people[id].remove(); delete people[id]; }
}

export function showMe(fix) {
  if (!map) return;
  if (!fix) { me?.remove(); around?.remove(); me = around = null; return; }
  // The circle shows how sure the phone is: the member is somewhere inside it.
  around ??= L.circle([fix.lat, fix.lon], { radius: fix.accuracy, color: '#2f7bff', weight: 1, opacity: .6, fillOpacity: .12, interactive: false }).addTo(map);
  around.setLatLng([fix.lat, fix.lon]).setRadius(fix.accuracy);
  me ??= L.marker([fix.lat, fix.lon], { icon: L.divIcon({ className: 'walker me', iconSize: [20, 20] }), zIndexOffset: 900 }).addTo(map);
  me.setLatLng([fix.lat, fix.lon]);
}

// On a phone the card covers the lower part of the map, on a wide screen the panel covers the left.
const padding = () => innerWidth >= 900 ? { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] } : { paddingTopLeft: [20, 50], paddingBottomRight: [20, Math.min($('#view').offsetHeight, innerHeight * .6) + 20] };
export function zoomTo(id) {
  if (!map || !section(id)) return;
  map.fitBounds(L.latLngBounds(streetsOf(id).flatMap(s => s.lines.flat())), { ...padding(), maxZoom: 17 });
}
/** Shows everyone who is on patrol. Someone without a position yet is shown by their section. */
export function zoomLive() {
  const at = new Map(S.duty.positions.map(p => [p.user, [[p.position.lat, p.position.lon]]]));
  const points = S.duty.people.flatMap(p => at.get(p.user) ?? streetsOf(p.section).flatMap(s => s.lines.flat()));
  const free = padding();
  free.paddingTopLeft[1] += 50; free.paddingBottomRight[0] += 50; // names and buttons need room too
  if (map) map.fitBounds(L.latLngBounds(points.length ? points : S.area.boundary.flat()), { ...free, maxZoom: 17 });
}
/** Centres on a point in the part of the map that is not covered. */
export const centreOn = ({ lat, lon }) => map?.fitBounds([[lat, lon], [lat, lon]], { ...padding(), maxZoom: Math.max(17, map.getZoom()) });
export const flyTo = (lat, lon) => map?.fitBounds([[lat, lon], [lat, lon]], { ...padding(), maxZoom: 17 });
export const refreshSize = () => map?.invalidateSize();
