// Everything before membership is active: sign in, sign up, GPS check, waiting for approval.
import { passwordRules, S, $, html, icon, api, ask, busy, store, toast, cityOf } from './core.js';
import { getFix } from './geo.js';
import { showInstall } from './install.js';
import { checkReminders, offerReminders, pause, turnOn } from './reminders.js';
import { streetField, setStreets, noStreets, chosenStreet } from './streets.js';

const root = $('#gate');
let mode = history.state?.gate ?? 'signin', leaving = false, done, poll; // a reload stays on the same page

export function gate(onChange) {
  done = onChange;
  clearInterval(poll);
  const m = S.me;
  root.innerHTML = html`<div class="page gate">${!m ? mode === 'signin' ? signIn() : signUp() : m.mustChange ? choose() : m.status === 'unverified' ? verify() : waiting()}</div>`;
  if (!m && mode === 'signup') loadStreets();
  if (m && !m.mustChange) poll = setInterval(look, 15000);
  if (m && !m.mustChange && m.status === 'pending') checkReminders(true).then(() => { note(); return offerReminders(note); });
  if (m && !m.mustChange && m.status === 'unverified') checkReminders(true).then(note);
}
/** Looks whether a coordinator has decided. */
async function look() {
  if (root.hidden || !S.me || S.me.mustChange) return;
  const before = S.me, me = await api('/me').catch(() => null);
  if (me && S.me === before && me.status !== before.status) { clearInterval(poll); done(me); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); }); // for example after a tap on the notification
/** Under "Waiting for approval": whether this phone tells them, and how to turn that on. */
function note() {
  const [text, act, label] = { on: ['This phone tells you as soon as a coordinator has approved you.'], off: ['Get a notification as soon as a coordinator has approved you.', 'notify', 'Turn on notifications'],
    install: ['An iPhone can only notify you once Watch It is on your home screen. Open it from there and sign in.', 'install', 'Show me how'],
    blocked: ['This phone blocks notifications from Watch It. Allow them in its settings to hear when you are approved.'] }[S.reminders] ?? [];
  const place = $('#gate-note');
  if (place) place.innerHTML = text ? html`<div class="remind"><p>${text}</p>${act && html`<button class="primary small" data-gate="${act}">${label}</button>`}</div>` : '';
}
/** The Back button on the sign-in screens. */
export const gateBack = m => {
  if (leaving && history.state?.gate) history.replaceState({}, ''); // the page before was the sign-up page too, for example after signing out there
  mode = leaving ? 'signin' : m ?? 'signin'; leaving = false;
  if (!S.me) redraw();
};
const redraw = () => { gate(done); scrollTo(0, 0); };
const brand = () => html`<div class="brand"><svg class="eye" viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#4b2e91"/><g class="lid"><path d="M6 24C18 9 30 9 42 24C30 39 18 39 6 24Z" fill="#d3f03a"/><g class="iris"><circle cx="24" cy="24" r="7.6" fill="#2a1659"/><circle cx="26.6" cy="21.4" r="2.3" fill="#fff"/></g></g></svg><div><b>Watch It</b><span>${!S.me ? 'Community watch' : S.me.status === 'unverified' ? cityOf(S.area) : `${S.area.name}, ${cityOf(S.area)}`}</span></div></div>`;

/** A password box with an eye that shows what was typed. */
const secret = (label, name, autocomplete, hint) => html`<label>${label}<span class="secret"><input name="${name}" type="password" aria-label="${label}" autocomplete="${autocomplete}" autocapitalize="none" autocorrect="off" spellcheck="false" ${hint && html`aria-describedby="${name}-hint"`} required><button type="button" data-gate="eye" aria-label="Show password" aria-pressed="false">${icon('eye')}</button></span></label>${hint && passwordRules(`${name}-hint`)}`;
function reveal(b, show) { b.previousElementSibling.type = show ? 'text' : 'password'; b.setAttribute('aria-pressed', show); b.innerHTML = icon(show ? 'uneye' : 'eye'); }

const signIn = () => html`${brand()}<h1>Sign in</h1><form data-form="login">
  <label>Cellphone number<input name="phone" type="tel" autocomplete="username" inputmode="tel" required></label>
  ${secret('Password', 'password', 'current-password')}
  <button class="primary big">Sign in</button></form>
  <button class="quiet big" data-gate="signup">Register</button><p class="hint">Forgot your password? Ask your coordinator to reset it.</p>`;

/** The choices of one dropdown. With a single name that one is filled in already. */
const options = list => { const names = [...new Set(list)].sort(); return html`${names.length !== 1 && html`<option value="">Choose</option>`}${names.map(n => html`<option>${n}</option>`)}`; };
const cities = province => S.config.areas.filter(a => a.province === province).map(a => a.city);
/** Loads the streets for the list. The ward is not asked: the server finds it from the street and the location check. */
async function loadStreets() {
  setStreets(await api('/streets').catch(() => []));
}
const signUp = () => html`<div class="gatetop"><button class="iconbtn" data-gate="signin" aria-label="Back">${icon('back')}</button>${brand()}</div><h1>Register</h1><p>For people who live in the area. After this you do a quick location check at home. Not at home now? A coordinator can approve you without it.</p><form data-form="signup">
  ${streetField()}
  <div class="two place"><label>Province<select name="province" required>${options(S.config.areas.map(a => a.province))}</select></label><label>City<select name="city" required>${options(new Set(S.config.areas.map(a => a.province)).size === 1 ? S.config.areas.map(a => a.city) : [])}</select></label></div>
  <div class="two"><label>Name<input name="first" autocomplete="given-name" maxlength="60" required></label><label>Surname<input name="last" autocomplete="family-name" maxlength="60" required></label></div>
  <label>Cellphone number<input name="phone" type="tel" autocomplete="username" inputmode="tel" placeholder="082 123 4567" required></label>
  ${secret('Password', 'password', 'new-password', true)}
  <details><summary>Code of conduct and privacy</summary><ul><li>Watch and report. Never confront, chase or detain anyone, and leave action to the police and the security company.</li><li>You patrol by your own choice and at your own risk. Watch It takes no responsibility for injury, loss, damage or any other problem that comes from patrolling.</li><li>Describe what people do, not who they are. Do not use the app to target anyone for their race, nationality or appearance.</li><li>Coordinators can list known issues, such as a wanted vehicle, for each ward. Share them only with people who live in your ward, with the Share button of the app. Being listed does not mean that someone is guilty.</li>
    <li>To confirm who you are and where you live, a coordinator or admin may contact you and ask for more information or documents, before or after you are approved.</li>
    <li>Coordinators of every ward see your name, address and number, and your patrols: dates, times, streets walked, and booked times that you missed. Other members see your first name and the first letter of your surname, the badge you earned, and on the leaderboard your ward and number of patrols. Members of other wards see the leaderboard too.</li><li>Your live location is shared only while you are checked in, with members of that section and with coordinators. It is not stored.</li><li>Radio and calls are end-to-end encrypted and never recorded.</li><li>Your account details, shifts and reports are kept by our hosting company, Cloudflare, on servers outside South Africa.${S.config.encrypted ? ' Your name, number, address and password are encrypted.' : ''}</li><li>Notifications, if you turn them on, reach your phone through Google, Apple or Mozilla. They are encrypted, so those companies cannot read them.</li>
    <li>Your reports, with photos, location and your name, are shared with watch members and with the people in the Telegram group of your ward. An SOS also shows them your number. Notifications about your SOS or report show your first name, the first letter of your surname and the street. You and coordinators can also share the kind of incident, the street, the time and the location in the WhatsApp group of your ward. Telegram keeps its own copy, also if you delete your account here.</li><li>You can delete your account and data at any time under Profile. If a coordinator deletes your account, only your name stays, for a year, in the list of what coordinators did.</li></ul></details>
  <label class="check"><input type="checkbox" name="consent" required> I accept the code of conduct and how my data is used</label>
  <button class="primary big">Create account</button></form><button class="quiet big" data-gate="signin">I already have an account</button>`;

const choose = () => html`${brand()}<h1>Choose your own password</h1><p>You signed in with a temporary password that your coordinator also knows.</p><form data-form="choose">
  ${secret('Temporary password', 'current', 'current-password')}
  ${secret('New password', 'password', 'new-password', true)}
  <button class="primary big">Save password</button></form>${footer(false)}`;

const verify = () => html`${brand()}<h1>Confirm where you live</h1><p>Stand at home, at <b>${S.me.house} ${S.me.street}</b>. The app checks once that your phone is there. It keeps the distance to your street, not your position.</p>
  <button class="primary big" data-gate="verify">${icon('locate')} Check my location</button><p id="gate-status" class="hint" aria-live="polite"></p>
  <h2>Not at home?</h2><p>For example on holiday. A coordinator can approve you without this check. This page then opens the app by itself.</p>${myPin()}<div id="gate-note"></div>${footer()}`;
const myPin = () => S.me.pin && html`<div class="mypin"><span>Your PIN</span><b aria-label="${[...S.me.pin].join(' ')}">${S.me.pin}</b><p>A coordinator may contact you on WhatsApp and ask for this PIN, your name and your address. Do not give the PIN to anyone else. A coordinator never asks for your password.</p></div>`;

const waiting = () => {
  const s = S.me.status;
  return html`${brand()}<h1>${s === 'pending' ? 'Waiting for approval' : s === 'rejected' ? 'Not approved' : 'Membership suspended'}</h1>
    <p>${s === 'pending' ? 'Your location check passed. A coordinator now checks your name and address. This page opens the app by itself once you are approved.'
      : 'Speak to your watch coordinator if you think this is a mistake.'}</p>${s === 'pending' && myPin()}${s === 'pending' && html`<div id="gate-note"></div>`}${footer(s === 'pending')}`;
};
const footer = (code = true) => html`<div class="stack">${code && S.config.areas.find(a => a.id === S.me.area)?.setup && html`<button class="quiet big" data-gate="code">I have a coordinator setup code</button>`}<button class="quiet big" data-gate="logout">Sign out</button></div>`;

root.addEventListener('submit', e => {
  e.preventDefault();
  root.querySelectorAll('[data-gate=eye]').forEach(b => reveal(b, false)); // so that the browser sees a password it can offer to save
  const form = e.target, f = Object.fromEntries(new FormData(form));
  busy($('button.primary', form), async () => {
    if (form.dataset.form === 'choose') return done(await api('/me/password', f));
    const me = await api(form.dataset.form === 'login' ? '/login' : '/signup', form.dataset.form === 'login' ? f : { ...f, ...chosenStreet(), consent: !!f.consent });
    mode = 'signin'; await done(me);
  });
});
root.addEventListener('focusin', e => { if (e.target.name === 'street' && noStreets()) loadStreets(); }); // there was no signal before
root.addEventListener('change', e => {
  if (e.target.name === 'province') $('[name=city]', root).innerHTML = options(cities(e.target.value));
});
root.addEventListener('mousedown', e => { if (e.target.closest('[data-gate=eye]')) e.preventDefault(); }); // keeps the keyboard open
root.addEventListener('click', e => {
  const b = e.target.closest('[data-gate]'), act = b?.dataset.gate;
  if (act === 'eye') reveal(b, b.getAttribute('aria-pressed') !== 'true');
  if (act === 'signup') { mode = act; history.pushState({ gate: act }, ''); redraw(); }
  if (act === 'signin') { gateBack(); if (history.state?.gate) { leaving = true; history.back(); } }
  if (act === 'logout') busy(b, async () => { await pause(); await api('/logout', {}); store.set('me', null); S.me = null; redraw(); });
  if (act === 'install') showInstall();
  if (act === 'notify') busy(b, async () => { try { await turnOn(text => { b.textContent = text; }); toast('Notifications are on. A test notification is on its way.'); } finally { note(); } });
  if (act === 'verify') busy(b, async () => {
    const p = $('#gate-status');
    p.textContent = 'Finding your location. This can take up to 15 seconds.';
    try {
      const f = await getFix(x => { p.textContent = `Accurate to ${x.accuracy} m so far.`; });
      await done(await api('/me/verify', { lat: f.lat, lon: f.lon, accuracy: f.accuracy }));
    } catch (err) { p.textContent = ''; throw err; }
  });
  if (act === 'code') busy(b, async () => {
    const r = await ask({ title: 'Coordinator setup code', text: 'The code saved in Cloudflare as SETUP_CODE.', ok: 'Use code', fields: [{ name: 'value', label: 'Setup code' }] });
    if (r) await done(await api('/me/coordinator', r));
  });
});
