// Shared state and small helpers.
export const S = {
  config: null, me: null,
  home: null, area: null, // the ward this member lives in, and the ward on the screen. Only coordinators can have another one on the screen.
  stats: {}, walked: {}, bookings: [], incidents: [],
  duty: { me: null, coverage: null, people: [], positions: [] },
  view: 'map', section: null, online: true
};

// ---- templates: values are escaped unless they come from html`` or raw()
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = s => new Safe(s);
const esc = v => v == null || v === false || v === true ? '' : v instanceof Safe ? v.s : Array.isArray(v) ? v.map(esc).join('')
  : String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const html = (parts, ...values) => new Safe(parts.reduce((out, p, i) => out + esc(values[i - 1]) + p));
export const $ = (sel, el = document) => el.querySelector(sel);

// ---- server
export class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
/** A coordinator is looking at another ward than their own. Requests then say which one. */
export const visiting = () => !!S.home && S.area?.id !== S.home.id;
export async function api(path, body, options = {}) {
  let res;
  const ward = options.ward ?? (visiting() ? S.area.id : null);
  try {
    res = await fetch('/api' + path, {
      method: options.method ?? (body === undefined ? 'GET' : 'POST'), keepalive: options.keepalive, signal: options.signal,
      headers: { 'X-Watch': '1', ...(ward && { 'X-Ward': ward }), ...(body !== undefined && !(body instanceof Blob) && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body)
    });
  } catch { throw new ApiError('No connection. Check your signal and try again.', 0); }
  const data = await res.json().catch(() => null);
  if (body === undefined && !options.method && !options.ward && ward !== (visiting() ? S.area.id : null)) return api(path, body, options); // another ward was opened meanwhile
  if (!res.ok) throw new ApiError(data?.error ?? 'Something went wrong. Please try again.', res.status);
  return data;
}
export const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
};

// ---- time, always shown in South African time
const tz = 'Africa/Johannesburg';
export const SLOT = 1800, EARLY = 900, GRACE = 900; // see server/util.js
const fmt = o => { const f = new Intl.DateTimeFormat('en-ZA', { timeZone: tz, hourCycle: 'h23', ...o }); return t => f.format(new Date(t * 1000)); };
export const now = () => Date.now() / 1000;
export const time = fmt({ hour: '2-digit', minute: '2-digit' });
export const dayLong = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
export const weekday = fmt({ weekday: 'short' });
export const dayNum = fmt({ day: 'numeric' });
const isoParts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
export const iso = t => isoParts.format(new Date(t * 1000));
export const day = t => iso(t) === iso(now()) ? 'Today' : iso(t) === iso(now() + 86400) ? 'Tomorrow' : iso(t) === iso(now() - 86400) ? 'Yesterday' : dayLong(t);
export function ago(t) {
  const s = Math.max(0, now() - t);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 172800 ? 'yesterday' : `${Math.floor(s / 86400)} days ago`;
}
export function left(t) {
  const m = Math.max(0, Math.ceil((t - now()) / 60));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${Math.round(m / 1440)} days`;
}

// ---- area lookups
const wardOf = id => [S.area, S.home].find(a => a?.sections.some(s => s.id === id)); // someone's own shifts stay theirs while they look at another ward
export const section = id => wardOf(id)?.sections.find(s => s.id === id);
export const streetsOf = id => wardOf(id)?.streets.filter(s => s.section === id) ?? [];
/** The patrols of the whole ward are on the map: chosen with Live patrols, and what a coordinator sees first in another ward. */
export const liveMap = () => S.live || visiting() && S.view === 'map' && !S.section && !S.choosing;
/** City and province of a ward. */
export const cityOf = ward => [ward.suburb, ward.city, ward.province].filter(Boolean).join(', ');
export const streetName = s => s.part ? `${s.name} (${s.part})` : s.name;
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// ---- icons
const paths = {
  map: '<path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5V4l-6 2.5L9 4Z"/><path d="M9 4v13M15 6.5v13"/>',
  shifts: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 2.8v4M16 2.8v4"/>',
  report: '<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/>',
  community: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20c.6-4 3-5.800 6.500-5.800s5.900 1.800 6.500 5.800M15.500 5.300a3.500 3.500 0 0 1 0 6.400M17.800 14.800c2.200.7 3.400 2.400 3.700 5.200"/>',
  incidents: '<path d="M5 21V4M5 4.5c5-3 8 3 14 0v9c-6 3-9-3-14 0"/>',
  phone: '<path d="M5 3.5h4l2 5-2.5 1.8a12 12 0 0 0 5.2 5.2L15.500 13l5 2v4a2 2 0 0 1-2.200 2A17 17 0 0 1 3 5.700 2 2 0 0 1 5 3.500Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4.500 4-6.500 8-6.500s7.200 2 8 6.500"/>',
  radio: '<rect x="7" y="8" width="10" height="13" rx="2"/><path d="M9.5 8V2.5M10 12h4M10 15h4"/>', close: '<path d="M5 5l14 14M19 5 5 19"/>', check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>', back: '<path d="M14.500 5 7.500 12l7 7"/>',
  mic: '<rect x="9" y="2.500" width="6" height="12" rx="3"/><path d="M5 11.500a7 7 0 0 0 14 0M12 18.500v3"/>',
  share: '<path d="M12 15.500V3.500M7.500 7.500 12 3l4.500 4.500M5 12.500V20.500h14v-8"/>', route: '<path d="M12 2.500 21.500 12 12 21.500 2.500 12Z"/><path d="M9 15.500v-4h6M12.700 9l2.500 2.500-2.500 2.500"/>',
  clear: '<circle cx="12" cy="12" r="4.200"/><path d="M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300 7 7M17 17l1.700 1.700M18.700 5.300 17 7M7 17l-1.700 1.700"/>', cloud: '<path d="M7 19a4.500 4.500 0 0 1-.500-9 6 6 0 0 1 11.500 1.500A3.800 3.800 0 0 1 17.500 19Z"/>',
  rain: '<path d="M7 15a4.300 4.300 0 0 1-.500-8.500A6 6 0 0 1 18 8a3.600 3.600 0 0 1-.500 7Z"/><path d="M8 18l-1 3M12.500 18l-1 3M17 18l-1 3"/>', storm: '<path d="M7 15a4.300 4.300 0 0 1-.500-8.500A6 6 0 0 1 18 8a3.600 3.600 0 0 1-.500 7"/><path d="M13 11.500l-3 5h4l-2.500 5"/>',
  locate: '<circle cx="12" cy="12" r="6.500"/><circle cx="12" cy="12" r="1.500"/><path d="M12 2v3.500M12 18.500V22M2 12h3.500M18.500 12H22"/>',
  lock: '<rect x="4.500" y="10.500" width="15" height="10.500" rx="2"/><path d="M8 10.500V7a4 4 0 0 1 8 0v3.500"/>',
  eye: '<path d="M2 12C6.500 5 17.500 5 22 12C17.500 19 6.500 19 2 12Z"/><circle cx="12" cy="12" r="3"/>', uneye: '<path d="M2 12C6.500 5 17.500 5 22 12C17.500 19 6.500 19 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M4 20 20 4"/>',
  camera: '<path d="M3 7.500h4.500L9 5h6l1.500 2.500H21V19.500H3V7.500Z"/><circle cx="12" cy="13" r="3.700"/>',
  car: '<path d="M4 16v-4l2-5.5h12L20 12v4zM4 12h16M6 16v2.5M18 16v2.5M7.5 14h1M15.5 14h1"/>', gallery: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.500" cy="9.500" r="1.700"/><path d="M4 18l5.500-5.500 3.500 3.500 3-3 4.500 4.500"/>'
};
export const icon = name => raw(`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`);

// ---- dialogs and messages
/** action: { label, run } adds a button. */
export function toast(text, kind = '', action) {
  if ([...document.querySelectorAll('.toast')].some(t => t.said === text)) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.textContent = el.said = text;
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = action.run; el.append(b); }
  el.onclick = () => el.remove();
  el.shown = Date.now();
  // Swipe it left, right or up to put it away.
  let from = null;
  el.onpointerdown = e => { if (e.target.closest('button')) return; from = [e.clientX, e.clientY]; el.setPointerCapture?.(e.pointerId); };
  el.onpointermove = e => {
    if (!from) return;
    const x = e.clientX - from[0], y = Math.min(0, e.clientY - from[1]), side = Math.abs(x) > -y;
    el.style.transform = side ? `translateX(${x}px)` : `translateY(${y}px)`;
    el.style.opacity = Math.max(.2, 1 - (side ? Math.abs(x) / 250 : -y / 100));
  };
  el.onpointerup = e => { if (from && (Math.abs(e.clientX - from[0]) > 50 || e.clientY - from[1] < -25)) el.remove(); from = null; el.style.transform = el.style.opacity = ''; };
  el.onpointercancel = () => { from = null; el.style.transform = el.style.opacity = ''; };
  $('#alerts').append(el);
  setTimeout(() => el.remove(), 7000);
  return el;
}
// A tap anywhere else also puts banners away. An alarm stays at least 2 seconds, so that a tap that was already on its way does not hide it.
document.addEventListener('pointerdown', e => {
  if (e.target.closest?.('.toast, #pocket')) return; // a pocket brushing against the screen must not hide an alarm
  document.querySelectorAll('.toast').forEach(t => { if (!t.classList.contains('alarm') || Date.now() - t.shown > 2000) t.remove(); });
}, true);

/** Shows a dialog. Resolves to null when cancelled, otherwise an object with the field values. */
/** "body" is extra HTML for the form. "check" runs before it closes: what it returns is added to the answers, an error is shown and keeps it open. */
export function ask({ title, text, fields = [], body, check, ok = 'OK', danger = false, cancel = 'Cancel' }) {
  const d = $('#dialog');
  d.innerHTML = html`<form method="dialog"><h2>${title}</h2>${text && html`<p>${text}</p>`}
    ${fields.map(f => html`<label>${f.label}${f.type === 'textarea' ? html`<textarea name="${f.name}" rows="3" maxlength="500"></textarea>`
      : html`<input name="${f.name}" type="${f.type ?? 'text'}" autocomplete="${f.autocomplete ?? 'off'}" ${f.required !== false ? 'required' : ''}>`}</label>`)}${body}${check && html`<p class="warn" id="dialog-error" role="alert" hidden></p>`}
    <div class="row end">${cancel && html`<button type="button" class="quiet" data-cancel>${cancel}</button>`}${ok && html`<button class="${danger ? 'danger' : 'primary'}" value="ok">${ok}</button>`}</div></form>`;
  d.returnValue = '';
  d.showModal();
  let extra = {};
  if (check) $('form', d).onclick = $('form', d).oninput = () => { $('#dialog-error', d).hidden = true; };
  if (check) $('form', d).onsubmit = e => { const p = $('#dialog-error', d); p.hidden = true; try { extra = check(); } catch (err) { e.preventDefault(); p.textContent = err.message; p.hidden = false; } };
  return new Promise(resolve => {
    const cancelButton = $('[data-cancel]', d);
    if (cancelButton) cancelButton.onclick = () => d.close('');
    d.onclose = () => resolve(d.returnValue === 'ok' ? { ...Object.fromEntries(new FormData($('form', d))), ...extra } : null);
  });
}

/** What a new password must have: the test, the words in an error, the words in the list. server/util.js has the same rules and the last word. */
const PASSWORD_RULES = [[/^.{8,}$/su, '8 characters', '8 characters or more'], [/\p{Lu}/u, '1 capital letter', 'Capital letter'], [/\p{Ll}/u, '1 small letter', 'Small letter'], [/\p{N}/u, '1 number', 'Number'], [/[^\p{L}\p{N}\s]/u, '1 special character', 'Special character, such as ! or #']];
/** The list under a new password. Each line gets a green tick as soon as what is typed has it. */
export const passwordRules = id => html`<div class="rules" ${id && html`id="${id}"`}><p>Your password needs:</p><ul>${PASSWORD_RULES.map(r => html`<li><i>${icon('check')}</i>${r[2]}<span class="sr"></span></li>`)}</ul></div>`;
document.addEventListener('input', e => {
  if (e.target.name === 'password') e.target.form?.querySelectorAll('.rules li').forEach((li, i) => { const met = PASSWORD_RULES[i][0].test(e.target.value); li.classList.toggle('met', met); $('.sr', li).textContent = met ? ', done' : ''; });
});
export function checkPassword(p) {
  const missing = PASSWORD_RULES.filter(([rule]) => !rule.test(p));
  if (missing.length) throw new Error(`Your password still needs at least ${missing.map(m => m[1]).join(', ')}.`);
}

/** Runs an action from a button: disables it while busy and shows any error. */
export async function busy(button, work) {
  if (button) button.disabled = true;
  document.querySelectorAll('.toast.bad').forEach(t => t.remove());
  try { return await work(); }
  catch (e) { toast(e.message, 'bad'); if (!(e instanceof ApiError)) console.error(e); }
  finally { if (button) button.disabled = false; }
}
