import { passwordRules, checkPassword, S, $, html, icon, api, store, toast, ask, busy, now, SLOT, EARLY, time, day, dayLong, weekday, dayNum, iso, ago, left, section, streetsOf, cityOf, streetName, plural, visiting, liveMap } from './core.js';
import { getFix, lastFix, follow, pretend } from './geo.js';
import { initMap, showArea, drawMap, drawPeople, showMe, centreOn, zoomTo, zoomLive, flyTo, refreshSize, colour } from './map.js';
import { radio, initRadio, talk, stopTalking, dial, beep, unlock } from './radio.js';
import { openReport, closeReport, onReportClose, reportStarted, sos, flush } from './report.js';
import { gate, gateBack } from './gate.js';
import { streetField, setStreets, chosenStreet } from './streets.js';
import { offerInstall, showInstall, samsung, chromeButton } from './install.js';
import { toCalendar, takeMeThere, canGo, loadWeather, weatherLine, stormLine, credit, shareIncident } from './links.js';
import { checkReminders, offerReminders, pause, turnOn, turnOff, testNote } from './reminders.js';
import { Hub } from './hub.js';
import { BADGES, badgeAt, foil, who } from './badges.js';
import { issueCard, issueOpen, openIssue, closeIssue } from './issues.js';
import { wardButton, chooseWard, moveDialog } from './wards.js';
import { openPocket, closePocket, pocketOpen } from './pocket.js';

let hub, stopFollowing, wakeLock, joined = false;
const ui = { date: null, picked: new Set(), slots: null, log: {}, filter: 'open', members: null, history: {}, leaders: null, leadersOpen: false, issues: null, issuesOpen: false, tab: 'pending', telegram: null, link: null };
const view = $('#view');

// ================================================================ start-up
async function boot() {
  try { S.config = await api('/config'); store.set('config', S.config); } catch { S.config = store.get('config'); }
  if (!S.config) { $('#gate').innerHTML = html`<div class="page"><h1>No connection</h1><p>Check your signal, then reload.</p><button class="primary big" data-act="reload">Reload</button></div>`; return; }
  try { const old = store.get('me'); S.me = await api('/me'); store.set('me', S.me); if (old?.id === S.me.id) moved(old); }
  catch (e) { S.me = e.status === 0 || e.status >= 500 ? store.get('me') : null; if (!S.me) store.set('me', null); }
  await enter();
  offerInstall();
}

/** Shows the right screen for the member's status. Called again whenever that status changes. */
export async function enter() {
  const id = S.me?.area ?? S.config.areas[0].id;
  if (S.home?.id !== id) {
    const before = S.home;
    try { S.home = await api(`/areas/${id}`); store.set('area', S.home); } catch { S.home = store.get('area'); }
    if (before) { S.bookings = []; S.duty = { ...S.duty, me: null }; } // moved: these belonged to the old ward
    openWard(S.home);
  } else if (!S.me?.coordinator) goHome();
  drawTestBar();
  const active = S.me?.status === 'active' && !S.me.mustChange;
  $('#gate').hidden = active; $('#shell').hidden = !active;
  if (!active) {
    leave(); under = [];
    if (history.state?.view) history.replaceState({ guarded }, ''); // whoever signs in next starts on the map, not on the screen used before signing out
    return gate(async me => { S.me = me; store.set('me', me); await enter(); });
  }
  $('#gate').innerHTML = '';
  if (joined) return draw();
  if (/^#(approvals|away|incident-\w+)$/.test(location.hash)) looking.set(null); else await reopenWard(); // those notifications are about their own ward
  joined = true;
  const old = history.state; // set after a reload: stay on the same screen
  if (views[old?.view] && (old.view !== 'coordinator' || S.me.coordinator)) { S.view = old.view; if (section(old.section)) { S.section = old.section; S.choosing = old.choosing; } if (section(old.shift)) ui.section = old.shift; under = old.up ?? []; }
  const { hash } = location;
  if (['#approvals', '#away'].includes(hash)) {
    if (hash === '#away') showAway(); // opened with a tap on the notification about a new member
    history.replaceState(history.state, '', '/');
    if (S.me.coordinator) { S.view = 'coordinator'; S.section = null; S.choosing = false; under = [PROFILE]; }
  }
  const alerted = /^#incident-(\w+)$/.exec(hash)?.[1];
  if (alerted) { history.replaceState(history.state, '', '/'); S.view = 'incidents'; S.section = null; S.choosing = false; under = []; }
  visited(); if (S.view !== 'map') load(S.view);
  draw();
  initMap(pickSection, locate);
  warmLocation(); setInterval(warmLocation, 60000);
  await connect();
  await refreshAll();
  ui.ready = true; if (alerted) showIncident(alerted); else checkInFirst(true); draw(); celebrate();
  checkReminders(true).then(() => { draw(); return offerReminders(draw); });
  if (!visiting()) zoomTo(S.section ?? S.duty.me?.section ?? S.bookings[0]?.section ?? S.me.sections[0]);
  flush();
  explain();
}

// ================================================================ wards: coordinators can look at and set up all of them
/** Puts a ward on the screen. What was loaded belongs to the one before. */
function openWard(area) {
  if (S.area === area) return;
  S.area = area;
  if (!joined) return;
  looking.set(visiting() ? { user: S.me.id, ward: area.id } : null);
  under = S.view === 'coordinator' ? [PROFILE] : [];
  S.section = null; S.choosing = S.live = false;
  S.incidents = []; S.stats = {}; S.walked = {}; S.duty = { ...S.duty, people: [], positions: [] };
  ui.picked.clear(); Object.assign(ui, { slots: null, section: null, log: {}, members: null, history: {}, audit: null, telegram: null, link: null, issues: null });
  view.scrollTop = 0;
  showArea(); hub?.send('View', S.area.id).catch(() => {});
  ui.fit = true; load(S.view); visited(); refreshAll();
}
/** The other ward a coordinator has on the screen. It survives a refresh, but not closing the app. */
const looking = {
  get() { try { return JSON.parse(sessionStorage.getItem('ward')); } catch { return null; } },
  set(v) { try { v ? sessionStorage.setItem('ward', JSON.stringify(v)) : sessionStorage.removeItem('ward'); } catch { /* blocked: a refresh then opens their own ward */ } }
};
async function reopenWard() {
  const was = looking.get();
  if (!was || visiting()) return;
  if (was.user !== S.me.id || !S.me.coordinator || was.ward === S.home.id || !S.config.areas.some(a => a.id === was.ward)) return looking.set(null);
  const area = await api(`/areas/${was.ward}`).catch(() => null);
  if (area) openWard(area); else toast(`No connection. You are back in ${S.home.name}.`, 'bad');
}
const goHome = () => { if (visiting()) openWard(S.home); };
async function showWard(id) {
  if (id === S.area.id) return;
  if (id !== S.home.id && S.duty.me) return toast('End your patrol before you look at another ward.', 'bad');
  openWard(id === S.home.id ? S.home : await api(`/areas/${id}`));
}
/** Tells a member that a coordinator moved them. old: how they were known on this phone. */
function moved(old) {
  const to = S.config.areas.find(a => a.id === S.me.area);
  if (old.area !== S.me.area && old.status === 'active' && to) toast(`You now belong to ${to.name}, ${cityOf(to)}. Choose a section there.`);
}
/** Once, for members who joined when coordinators only saw their own ward. */
async function explain() {
  const key = `wards ${S.me.id}`;
  if (!S.me.notice || store.get(key) || $('#dialog').open || here?.report) return;
  store.set(key, 1);
  await ask({ title: 'A change to who sees your details', text: 'Coordinators now help in every ward, not only their own. So coordinators of other wards can also see your name, address, number and patrols, and where you are while you are checked in. Other members see no more than before.', ok: 'I understand', cancel: null });
}
const mySections = () => S.me.sections.filter(id => S.area.sections.some(s => s.id === id));

function leave() {
  if (!joined) return;
  joined = false; hub?.stop(); hub = null; following(false);
  location.reload();
}

async function connect() {
  hub = new Hub();
  initRadio(hub, () => {
    document.body.classList.toggle('sound', !!(radio.call || radio.wanted || radio.speaker)); // the moving pictures rest meanwhile
    drawNav(); drawRadio();
    if ($('#radio-now')) { $('#radio-now').textContent = radioStatus(); $('#radio-now').parentNode.parentNode.className = radioClass(); drawn = ''; }
  });
  hub.on('duty', loadDuty);
  hub.on('bookings', loadBookings);
  hub.on('waiting', async (name, ward) => {
    if (S.reminders !== 'on' && ward === S.home.id) toast(`${name} is waiting for approval.`); // otherwise the notification says so. For another ward that is on the screen only the list changes.
    if (S.view === 'coordinator' && ward === S.area.id) { ui.members = await api('/coordinator/members').catch(() => ui.members); draw(); }
  });
  hub.on('me', async () => { const old = S.me; S.me = await api('/me'); moved(old); store.set('me', S.me); if (!S.me.coordinator) S.live = false; await enter(); if (joined) await loadDuty(); }); // which positions someone may see can have changed
  hub.on('position', (user, name, sectionId, position, walked) => {
    if (!S.area.sections.some(s => s.id === sectionId)) return; // from their own ward, while another one is on the screen, or the other way round
    const p = S.duty.positions.find(p => p.user === user);
    if (p) Object.assign(p, { position, walked, section: sectionId }); else S.duty.positions.push({ user, name, walked, section: sectionId, position });
    if (!liveMap()) return drawPeople();
    draw(); drawMap();
  });
  hub.on('incident', async (token, isNew, by, ward) => {
    const here = ward === S.area.id;
    if (here) await loadIncidents();
    const i = (here ? S.incidents : isNew ? await api('/incidents', undefined, { ward }) : []).find(i => i.token === token), other = !here && S.config.areas.find(a => a.id === ward); // an SOS at home is heard while another ward is on the screen
    if (isNew && i && by !== S.me.id && ward === S.home.id) { // an alert is only for people of that ward, also while a coordinator has another one on the screen
      navigator.vibrate?.([400, 150, 400]); beep([[880, .2], [0, .08], [880, .2], [0, .08], [1175, .35]]);
      toast(`${other ? `${other.name}: ` : ''}${i.typeName}${section(i.section) ? ` in ${section(i.section).name}` : ''}. Reported by ${i.by}.`, 'alarm', canGo(i) && !pocketOpen() && { label: 'Take me there', run: () => takeMeThere(i) });
    }
  });
  hub.on('issues', async (isNew, id) => {
    await loadIssues();
    const i = isNew && Array.isArray(ui.issues) && ui.issues.find(i => i.id === id);
    if (i && !i.mine && !visiting()) toast(`New known issue${i.title ? `: ${i.title}` : ''}. See Community.`);
  });
  const online = on => { S.online = on; draw(); };
  hub.onreconnecting(() => online(false));
  hub.onreconnected(() => { online(true); if (visiting()) hub.send('View', S.area.id).catch(() => {}); refreshAll(); });
  // Several failed tries may mean this phone was signed out elsewhere, for example after a password change.
  hub.onrefused = () => api('/me').catch(e => { if (e.status === 401) { store.set('me', null); location.reload(); } });
  online(await hub.start());
  if (visiting()) hub.send('View', S.area.id).catch(() => {});
}

// ================================================================ loading
const refreshAll = () => Promise.all([loadDuty(), loadBookings(), loadIncidents(), loadIssues(), weather()]).catch(() => {});
const weather = async () => { if (await loadWeather()) draw(); };
setInterval(() => { if (joined && !document.hidden) weather(); }, 15 * 60000);
async function loadStats() {
  const r = await api('/sections');
  S.stats = Object.fromEntries(r.sections.map(s => [s.id, s])); S.walked = r.walked;
  if (!visiting()) S.me.sections = r.sections.filter(s => s.mine).map(s => s.id);
}
async function loadDuty() {
  const before = S.duty.me;
  [S.duty] = await Promise.all([api('/duty'), loadStats()]);
  following(!!S.duty.me);
  if (S.duty.me) goHome(); // checked in on another phone
  if (before && !S.duty.me) {
    if (before.shiftEnds - now() < 60) S.bookings = S.bookings.filter(b => b.start + SLOT > before.shiftEnds); // the shift is over, also on a phone whose clock is a little behind
    ui.log = {}; checkInFirst(); toast('Your patrol has ended. Your location is no longer shared.');
    loadMe();
  }
  draw(); drawMap();
}
/** After a patrol: the count, and perhaps a new badge. */
async function loadMe() {
  const me = await api('/me').catch(() => null);
  if (me) { S.me = me; store.set('me', me); draw(); celebrate(); }
  if (S.view === 'community') loadLeaders();
}
const loadIssues = async () => { ui.issues = await api('/issues').catch(() => Array.isArray(ui.issues) ? ui.issues : { failed: true }); draw(); };
/** How many items this phone has not shown yet. Looking at the open list counts as seeing them. */
function newIssues() {
  if (!Array.isArray(ui.issues) || visiting()) return 0;
  const seen = store.get('issues') ?? 0, last = Math.max(0, ...ui.issues.map(i => i.created));
  if (S.view === 'community' && ui.issuesOpen && !document.hidden) { if (last > seen) store.set('issues', last); return 0; }
  return ui.issues.filter(i => i.created > seen).length;
}
const loadLeaders = async () => { ui.leaders = await api('/leaderboard').catch(() => ui.leaders?.top ? ui.leaders : { failed: true }); draw(); };
async function loadBookings() {
  [S.bookings] = await Promise.all([api('/bookings'), loadStats(), S.view === 'shifts' ? loadSlots() : null]);
  draw(); drawMap();
}
/** After a tap on the notification about an incident of their own ward. */
function showIncident(token) {
  if (S.incidents.find(i => i.token === token)?.closed) ui.filter = 'all';
  draw();
  requestAnimationFrame(() => document.getElementById(`i-${token}`)?.scrollIntoView({ block: 'start' }));
}
async function loadIncidents() { S.incidents = await api('/incidents'); draw(); drawMap(); }
async function loadSlots() {
  const id = shiftSection(), date = ui.date ??= iso(now());
  const slots = await api(`/sections/${id}/day?date=${date}`);
  if (id === shiftSection() && date === ui.date) ui.slots = slots;
}
const shiftSection = () => ui.section ??= S.section ?? mySections()[0] ?? S.area.sections[0].id;

// ================================================================ patrol: live location while on duty only
function following(on) {
  if (on && !stopFollowing) {
    stopLooking?.();
    stopFollowing = follow(sendFix, m => toast(m, 'bad'));
    keepScreenOn();
  } else if (!on && stopFollowing) {
    closePocket(); stopFollowing(); stopFollowing = null; showMe(null); wakeLock?.release().catch(() => {}); wakeLock = null;
  }
}
const keepScreenOn = () => navigator.wakeLock?.request('screen').then(l => { if (stopFollowing) wakeLock = l; else l.release(); }).catch(() => {});
let stopLooking; // set while the map shows this member's position outside a patrol
/** The location button: centres the map on this phone. The dot then keeps moving along for two minutes. Off duty nothing is sent to the server. */
const locate = button => busy(button, async () => {
  const recent = lastFix(20);
  if (recent) { showMe(recent); centreOn(recent); }
  if (stopFollowing && recent) return;
  stopLooking?.();
  await new Promise((resolve, reject) => {
    if (!navigator.geolocation && pretend.mode === 'real') return reject(new Error('This browser cannot share your location.'));
    let centred = recent?.accuracy;
    const stop = follow(f => {
      showMe(f);
      if (!centred || centred > 100 && f.accuracy <= 100) { centred = f.accuracy; centreOn(f); } // once more when a rough first position becomes precise
      resolve();
    }, message => { if (centred) return; reject(new Error(message)); stopLooking?.(); });
    const timer = setTimeout(() => stopLooking?.(), 120000);
    stopLooking = () => { stop(); clearTimeout(timer); stopLooking = null; if (!stopFollowing) showMe(null); resolve(); };
    if (recent) { showMe(recent); resolve(); }
  });
});
/** Keeps a recent position on this phone while the app is open, so SOS does not have to wait for GPS. Never asks for permission and sends nothing. */
async function warmLocation() {
  if (document.hidden || stopFollowing || pretend.mode !== 'real' || lastFix(45)) return;
  const p = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (p?.state === 'granted') getFix().catch(() => {});
}
let lastSent = 0;
async function sendFix(f) {
  showMe(f);
  if (now() - lastSent < 4 && pretend.mode !== 'walk' || hub?.state !== 'Connected') return;
  lastSent = now();
  const coverage = await hub.invoke('Move', f.lat, f.lon, f.accuracy).catch(() => null);
  if (!coverage) return;
  const changedStreets = JSON.stringify(coverage) !== JSON.stringify(S.duty.coverage);
  S.duty.coverage = coverage;
  if (changedStreets) { drawMap(); if (S.view === 'map') draw(); }
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = now(); stopLooking?.(); return stopTalking(); }
  const away = Math.floor((now() - hiddenAt) / 60);
  if (stopFollowing) {
    keepScreenOn();
    if (hiddenAt && away >= 1 && S.duty.me?.ends > now()) toast(`Your location was not shared for ${away} min, because the app was not on the screen. Use pocket mode instead of locking your phone.`);
  }
  if (joined) {
    hub?.check(); refreshAll().then(() => checkInFirst()); checkReminders().then(draw); warmLocation(); }
});

// ================================================================ drawing
const currentBooking = () => S.bookings.find(b => b.start - EARLY <= now() && b.start + SLOT > now());
const length = slots => { const h = Math.floor(slots / 2), half = slots % 2; return !h ? '30 min' : half ? `${h} h 30 min` : plural(h, 'hour'); };
const until = p => now() < p.shiftEnds ? `until ${time(p.shiftEnds)}` : 'finishing now';
/** On opening the app when it is time to check in, the map shows the check-in card, not a section that was looked at earlier. */
function checkInFirst(starting) {
  if (visiting() || S.view !== 'map' || S.duty.me || !currentBooking() || !S.section || S.choosing && !starting) return;
  S.section = null; S.choosing = false; under = [];
  visited(); draw(); drawMap();
}
/** Joins back-to-back bookings into shifts. One that is over is left out, even before the list is loaded again. */
function shifts() {
  const out = [];
  for (const b of S.bookings) {
    const s = out.at(-1);
    if (s && s.section === b.section && s.end === b.start) { s.end += SLOT; s.ids.push(b.id); } else if (b.start + SLOT > now()) out.push({ section: b.section, start: b.start, end: b.start + SLOT, ids: [b.id] });
  }
  return out.filter(s => s.end > now());
}
const tag = id => html`<b class="num" style="background:${colour(id)}">${section(id).number}</b>`;
/** The streets of a section on one line, for recognising it. */
const streetNames = id => streetsOf(id).map(streetName).sort().join(', ');

function drawNav() {
  const open = S.incidents.filter(i => !i.closed).length, unseen = newIssues();
  const item = (id, label, extra) => html`<button data-go="${id}" ${(S.view === 'sections' || S.choosing ? 'shifts' : S.view) === id ? html`aria-current="page"` : ''}>${icon(id)}<span>${label}</span>${extra}</button>`;
  $('#nav').innerHTML = html`${item('map', 'Map', S.view !== 'map' && radio.speaker && html`<i class="dot live"></i>`)}${item('shifts', 'Shifts')}
    <button data-act="report" class="report">${icon('report')}<span>Report</span></button>
    ${item('community', 'Community', unseen > 0 && html`<i class="dot">${unseen}</i>`)}${item('incidents', 'Incidents', open > 0 && html`<i class="dot">${open}</i>`)}`;
}

let drawn = '';
function draw() {
  if (!joined) return;
  drawNav();
  document.body.dataset.view = S.view;
  document.body.classList.toggle('duty', !!S.duty.me);
  const out = String(html`${!S.online && html`<p class="offline">No connection. Trying again. You can still send a report.</p>`}${S.view !== 'map' && backArrow()}${visiting() && S.view !== 'map' && awayNote()}${views[S.view]()}`);
  if (out === drawn) return drawRadio();
  const y = view.scrollTop, cardY = $('.card', view)?.scrollTop, title = $('.card h1', view)?.textContent, key = (d, i) => d.id || i, open = new Set([...view.querySelectorAll('details')].map((d, i) => d.open && key(d, i)));
  const typed = $('#find')?.value, typedLog = $('#findlog')?.value;
  view.innerHTML = drawn = out;
  if (!typed) ui.groups = null;
  if (typed && $('#find')) { $('#find').value = typed; findSection(typed); }
  if (typedLog && $('#findlog')) { $('#findlog').value = typedLog; findAction(typedLog); }
  view.scrollTop = y;
  view.querySelectorAll('details').forEach((d, i) => { if (open.has(key(d, i))) d.open = true; });
  if (ui.away && S.view === 'coordinator' && ui.members) { ui.away = false; const g = $('#g-unverified'); if (g) { g.open = true; g.scrollIntoView(); } }
  if (cardY && $('.card h1', view)?.textContent === title) $('.card', view).scrollTop = cardY; // the same card stays where it was scrolled to
  drawRadio();
}
let radioDrawn = '';
/** The radio opens over the map from the patrol card, so only someone on patrol gets to it. */
function drawRadio() {
  const el = $('#radio');
  if (!$('.onduty', view)) ui.radio = false;
  el.hidden = !ui.radio;
  if (!ui.radio) { stopTalking(); radioDrawn = el.innerHTML = ''; return; }
  const patch = () => { const b = $('#ptt'); b.className = pttClass(); $('span', b).textContent = pttText(); $('#radio-status').textContent = radioStatus(); };
  if (radio.wanted && $('#ptt')) return patch(); // while a finger holds the talk button it must not be replaced, or the phone loses the touch
  const mine = S.duty.me.section, others = S.duty.people.filter(p => p.user !== S.me.id).sort((a, b) => (b.section === mine) - (a.section === mine));
  const out = String(html`<header><h2>Radio</h2><button class="quiet iconbtn" data-act="closeradio" aria-label="Close the radio">${icon('close')}</button></header>
    ${channelSwitch()}
    <div class="pttwrap"><button id="ptt">${icon('mic')}<span></span></button><p id="radio-status" aria-live="polite"></p></div>
    <h3>Call someone on patrol</h3>${others.length ? html`<ul class="list">${others.map(callRow)}</ul>` : html`<p>Nobody else is on patrol right now.</p>`}`);
  if (out !== radioDrawn) { const y = el.scrollTop; el.innerHTML = radioDrawn = out; el.scrollTop = y; }
  patch();
}

/** On every screen of another ward, so that nobody mistakes it for their own. */
const awayNote = () => html`<div class="away"><p>You are looking at <b>${S.area.name}</b>, ${cityOf(S.area)}.</p><button class="quiet small" data-act="home">Back to ${S.home.name}</button></div>`;

const views = {
  // ------------------------------------------------------------ map
  map() {
    if (S.choosing) return chooseCard(S.section);
    const top = html`<button class="iconbtn account" data-go="profile" aria-label="Your profile">${icon('user')}</button>${S.me.coordinator && !liveMap() && html`<button class="livebtn" data-act="live"><i></i>Live patrols <b>${S.duty.people.length}</b></button>`}`;
    if (liveMap()) return html`${top}${liveCard()}`;
    if (S.section && S.section !== S.duty.me?.section) return html`${top}${sectionCard(S.section)}`;
    if (S.duty.me) return html`${top}${patrolCard()}`;
    const s = shifts()[0], cur = currentBooking();
    if (cur) return html`${top}<section class="card"><h1>${cur.start > now() ? `Your shift starts at ${time(cur.start)}` : 'Your shift has started'}</h1><p>${tag(cur.section)} ${section(cur.section).name}, until ${time(s.end)}</p>
      <p>${cur.start > now() ? 'You can check in already, once you are in your section.' : 'Go to your section, then check in.'} Your phone sends its location once to prove you are there.</p>${weatherLine(cur.start, s.end, true)}
      <button class="primary big" data-act="checkin">${icon('locate')} Check in</button><button class="quiet big" data-act="pick" data-id="${cur.section}">Show my section</button></section>`;
    if (s) return html`${top}<section class="card"><h1>Next shift in ${left(s.start)}</h1><p>${tag(s.section)} ${section(s.section).name}<br>${day(s.start)}, ${time(s.start)} to ${time(s.end)}</p>${weatherLine(s.start, s.end, true)}
      <button class="primary big" data-act="pick" data-id="${s.section}">Show my section</button>${reminderNote()}</section>`;
    if (!ui.ready) return html`${top}<section class="card"><p>Loading your shifts</p></section>`;
    return html`${top}<section class="card"><h1>${S.me.sections.length ? 'No shifts booked' : 'Choose a section to walk'}</h1>
      <p>${S.me.sections.length ? 'Pick a time that suits you.' : `Tap a number on the map. ${S.area.name} has ${S.area.sections.length} sections, each about 2 km on foot.`}</p>
      ${S.me.sections.length > 0 && html`<button class="primary big" data-go="shifts">Book a shift</button>`}</section>`;
  },

  // ------------------------------------------------------------ shifts
  shifts() {
    const id = shiftSection(), list = shifts(), picked = ui.picked.size;
    const start = Date.parse(`${iso(now())}T12:00:00+02:00`) / 1000;
    const slots = (ui.slots ?? []).filter(s => s.start + SLOT > now());
    return html`<h1>Shifts</h1>
      ${list.length > 0 && !visiting() && html`<h2>Your shifts</h2><ul class="list">${list.map(s => html`<li>${tag(s.section)}<div><b>${day(s.start)}, ${time(s.start)} to ${time(s.end)}</b><br>${section(s.section).name}${weatherLine(s.start, s.end)}
        <div class="row"><button class="quiet small" data-act="calendar" data-start="${s.start}">${icon('shifts')} Add to calendar</button><button class="quiet small" data-act="cancel" data-ids="${s.ids.join()}">Cancel</button></div></div></li>`)}</ul>${reminderNote()}`}
      ${visiting() ? html`<h2>Booked in ${S.area.name}</h2><p>You can see who walks when. Shifts can only be booked in your own ward.</p>` : html`<h2>Book a shift</h2><p>Tap every half hour you want. You can check in 15 minutes early.</p>`}
      <p class="label">Section in ${S.area.name}</p><div class="choices"><button data-go="sections">${tag(id)}<span><b>${section(id).name}</b><small>${streetNames(id)}</small></span><em>Change</em></button></div>
      <div class="days" role="group" aria-label="Day">${Array.from({ length: S.config.bookingDaysAhead + 1 }, (_, i) => start + i * 86400).map(t => html`<button data-act="day" data-date="${iso(t)}" aria-pressed="${String(iso(t) === ui.date)}"><span>${weekday(t)}</span><b>${dayNum(t)}</b></button>`)}</div>
      ${ui.slots ? html`<ul class="slots">${slots.map(s => {
        const own = s.people.find(p => p.me), full = !own && s.people.length >= S.config.maxPerSlot, busyElsewhere = !visiting() && !own && S.bookings.some(b => b.start === s.start);
        return html`<li class="${s.start % 3600 ? 'right' : ''}"><button data-act="slot" data-start="${s.start}" aria-pressed="${String(ui.picked.has(s.start))}" ${own || full || busyElsewhere || visiting() ? 'disabled' : ''} class="${own ? 'own' : ''}">
          <b>${time(s.start)}</b><span>${s.people.length ? s.people.map((p, i) => html`${i > 0 && ', '}${who(p.me ? { ...p, name: 'You' } : p)}`) : 'Nobody yet'}</span>
          <em>${own ? 'Booked' : full ? 'Full' : busyElsewhere ? 'You are in another section' : s.people.length === 1 ? 'Needs a partner' : ''}</em></button></li>`;
      })}</ul>` : html`<p>Loading</p>`}
      ${picked > 0 && html`<div class="sticky"><button class="primary big" data-act="book">Book ${length(picked)}</button></div>`}`;
  },

  // ------------------------------------------------------------ choose a section to book
  sections() {
    const mine = mySections(), id = shiftSection();
    const row = s => html`<li data-find="${`${s.number} ${s.name} ${streetNames(s.id)}`.toLowerCase()}"><button data-act="choose" data-id="${s.id}" ${s.id === id ? html`aria-current="true"` : ''}>${tag(s.id)}<span><b>${s.name}</b><small>${streetNames(s.id)}</small></span></button></li>`;
    const group = (title, list) => list.length > 0 && html`<section><h3>${title}</h3><ul class="choices">${list.map(row)}</ul></section>`;
    return html`<h1>Choose a section</h1><label>Find a street or section<input id="find" type="search" autocomplete="off" enterkeyhint="search"></label>
      <section class="ward"><header><p>${S.area.province && html`${S.area.province} <i>›</i> `}${S.area.city} <i>›</i>${S.area.suburb && html` ${S.area.suburb} <i>›</i>`}</p><h2>${S.area.name}</h2><span>${plural(S.area.sections.length, 'section')}</span></header>${group('Your sections', S.area.sections.filter(s => mine.includes(s.id)))}${group(mine.length ? 'Other sections' : 'All sections', S.area.sections.filter(s => !mine.includes(s.id)))}</section>
      <p id="nofind" hidden>No street or section matches. Check the spelling, or try part of the name.</p>`;
  },

  // ------------------------------------------------------------ community
  community() {
    const l = ui.leaders, k = ui.issues;
    const row = (p, i) => html`<li class="${p.me ? 'me' : ''}"><b class="rank">${i + 1}</b><span class="slot">${foil(p.badge)}</span><div><b>${p.name}${p.me && ' (you)'}</b><small>${p.ward}</small></div><b class="count">${p.patrols}</b></li>`;
    return html`<h1>Community</h1>
      <details class="person fold" id="issues" ${ui.issuesOpen && 'open'}><summary><h2>Known issues${k?.length > 0 && ` (${k.length})`}</h2>${newIssues() > 0 && html`<b class="new">${newIssues()} new</b>`}</summary>
        ${S.me.coordinator && html`<button class="primary big" data-act="addissue">Add a known issue</button>`}
        ${!k ? html`<p>Loading</p>` : k.failed ? html`<p>The known issues could not be loaded. Check your connection and open this screen again.</p>` : k.length ? html`
          <p>Do not approach or follow anyone. Call <a href="tel:10111">10111</a>, then use Report.</p>${k.map(issueCard)}` : html`<p>There are no known issues in ${S.area.name} right now.</p>`}</details>
      <details class="person fold" id="leaders" ${ui.leadersOpen && 'open'}><summary><h2>Patrol leaderboard</h2></summary>
      ${!l ? html`<p>Loading</p>` : l.failed ? html`<p>The leaderboard could not be loaded. Check your connection and open this screen again.</p>` : html`
        <p>${l.top.length ? 'The 20 members with the most patrols, from every ward.' : 'Nobody is on the board yet. The first patrol takes first place.'}</p>
        ${l.top.length > 0 && html`<ol class="list board">${l.top.map(row)}</ol>`}
        ${l.place > l.top.length ? html`<p><b>You are in place ${l.place}</b> with ${plural(l.patrols, 'patrol')}. Place 20 has ${l.top.at(-1).patrols}.</p>` : l.place === 0 && l.top.length > 0 && html`<p>You are not on the board yet. Your next patrol can put you there.</p>`}
        <p class="meta">${COUNTS}</p>`}
      ${!S.duty.me && !visiting() && html`<button class="primary big" data-go="shifts">Book a shift</button>`}</details>`;
  },

  // ------------------------------------------------------------ incidents
  incidents() {
    const list = S.incidents.filter(i => ui.filter === 'all' || !i.closed);
    return html`<h1>Incidents</h1>
      <div class="switch" role="group" aria-label="Show">${[['open', 'Open'], ['all', 'All']].map(([k, v]) => html`<button data-act="filter" data-id="${k}" aria-pressed="${String(ui.filter === k)}">${v}</button>`)}</div>
      ${list.length ? list.map(i => html`<article class="incident ${i.closed ? 'closed' : i.type}" id="i-${i.token}"><header><h2>${i.typeName}</h2><time>${ago(i.created)}</time></header>
        <p class="meta">${[i.section && section(i.section)?.name, `${day(i.created)} ${time(i.created)}`].filter(Boolean).join(' · ')} · by ${who({ name: i.by, badge: i.badge })}</p>
        ${(i.inProgress && !i.closed || i.weapons) && html`<p><strong>${[i.inProgress && !i.closed && 'Happening now', i.weapons && 'Weapons seen'].filter(Boolean).join('. ')}</strong></p>`}
        ${i.text && html`<p class="text">${i.text}</p>`}
        ${[['Street', i.street], ['People', i.people], ['Vehicle', i.vehicle], ['Heading', i.direction], ['Outcome', i.closed && i.outcome]].filter(x => x[1]).map(([k, v]) => html`<p><b>${k}:</b> ${v}</p>`)}
        ${i.photos.length > 0 && html`<div class="photos">${i.photos.map(p => html`<a href="/i/${i.token}/${p}" target="_blank"><img src="/i/${i.token}/${p}" alt="Photo of the incident" loading="lazy"></a>`)}</div>`}
        <div class="row">${canGo(i) && html`<button class="primary small" data-act="route" data-id="${i.token}">${icon('route')} Take me there</button>`}${i.lat != null && html`<button class="quiet small" data-act="show" data-id="${i.token}">${icon('map')} Show on map</button>`}
          ${i.phone && !i.mine && html`<a class="button quiet small" href="tel:${i.phone}">${icon('phone')} ${i.by}</a>`}
          ${!i.closed && (i.mine || S.me.coordinator) && shareIncident(i)}${i.canClose && html`<button class="quiet small" data-act="close" data-id="${i.token}">Close incident</button>`}</div></article>`)
        : html`<p>${ui.filter === 'open' ? 'No open incidents.' : 'No incidents have been reported.'} Use Report if you see something.</p>`}`;
  },

  // ------------------------------------------------------------ profile
  profile() {
    const m = S.me;
    return html`<h1>${m.first} ${m.last}</h1><p>${m.house} ${m.street}<br>${m.phone}</p>
      ${m.coordinator && html`<div class="stack"><button class="primary big" data-go="coordinator">Manage members</button><button class="quiet big" data-act="live">Live patrols</button></div>`}
      <h2>Your ward</h2><div class="myward"><b>${S.home.name}</b><span>${cityOf(S.home)}</span></div><p class="hint">Moving house? ${m.coordinator ? 'Change your own ward or that of others under Manage members.' : 'Ask a coordinator to change your address and ward.'}</p>${m.coordinator && html`<button class="quiet big" data-act="ward">Look at another ward</button>`}
      <h2>Your badge</h2>${myBadge()}
      <h2>Light or dark</h2><div class="switch" role="group" aria-label="Light or dark">${[['light', 'Light'], ['dark', 'Dark'], ['phone', 'Automatic']].map(([k, v]) => html`<button data-act="look" data-id="${k}" aria-pressed="${String(window.look.value === k)}">${v}</button>`)}</div>
      <h2>Your patrols</h2>${historyOf('me')}
      <h2>Your sections in ${S.home.name}</h2>${m.sections.length ? html`<ul class="list">${m.sections.map(id => html`<li>${tag(id)}<div><b>${section(id).name}</b><br><small>${streetNames(id)}</small></div>
        <button class="quiet small" data-act="pick" data-id="${id}">Show</button><button class="quiet small" data-act="leave" data-id="${id}">Leave</button></li>`)}</ul>` : html`<p>None yet. Tap a number on the map to choose one.</p>`}
      <h2>Notifications</h2>${S.reminders === 'on' ? html`<p>On. This phone tells you about an SOS${m.coordinator && ', reports and new members'} in your ward, and reminds you 30 minutes before a shift, and when it starts, also when the app is closed.</p>${testNote() && html`<p class="hint" role="status">${testNote()}</p>`}${samsung && chromeNote()}
        <div class="row"><button class="quiet small" data-act="remind">Send a test</button><button class="quiet small" data-act="unremind">Turn off</button></div>` : reminderNote() || html`<p>This browser cannot show notifications. Use Chrome on Android, or Safari on an iPhone.</p>`}
      <h2>Emergency numbers</h2><ul class="list"><li><div>Police</div><a class="button quiet small" href="tel:10111">10111</a></li><li><div>Ambulance and fire</div><a class="button quiet small" href="tel:10177">10177</a></li>
        <li><div>Any emergency, from a cellphone</div><a class="button quiet small" href="tel:112">112</a></li></ul>
      <h2>Account</h2><p class="hint">Your live location is only shared while you are checked in, with members of that section and coordinators. It is never stored.</p>
      <div class="stack"><button class="quiet big" data-act="password">Change password</button><button class="quiet big" data-act="others">Sign out my other devices</button><button class="quiet big" data-act="logout">Sign out</button><button class="quiet big bad" data-act="delete">Delete my account</button></div>${credit()}`;
  },

  // ------------------------------------------------------------ coordinator
  coordinator() {
    if (!ui.members) return html`<h1>Members</h1>${wardButton()}<p>Loading</p>`;
    const waiting = ui.members.filter(m => m.status === 'pending'), rest = ui.members.filter(m => m.status !== 'pending').sort((a, b) => `${a.first} ${a.last}`.localeCompare(`${b.first} ${b.last}`));
    const act = (m, a, label, cls = 'quiet') => html`<button class="${cls} small" data-act="member" data-id="${m.id}" data-do="${a}">${label}</button>`;
    // Opens WhatsApp with a message ready to send. It does not say what the person should answer, so that the answer proves something.
    const contact = m => `https://wa.me/${m.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${m.first}, this is ${S.me.first} ${S.me.last}, coordinator of the ${S.area.name} community watch. You registered on Watch It, and I need to verify your details before I can approve you.\n\nPlease reply with:\n1. The 4-digit PIN on your screen in Watch It\n2. Your name and surname\n3. The address you registered with (house number and street)\n\nPlease do not send your password. Thank you!`)}`;
    const pin = m => html`<div class="verify"><span>PIN <b>${m.pin}</b></span><a class="button quiet small" href="${contact(m)}" target="_blank" rel="noopener noreferrer" aria-label="Contact ${m.first} ${m.last} on WhatsApp">${icon('phone')} Contact</a></div>`;
    const card = m => html`<article class="member"><h3>${foil(m.badge)}${m.first} ${m.last}</h3>${pin(m)}${about(m)}</article>`;
    // One line per member; tapping it opens the rest.
    const row = m => html`<details class="person" id="m-${m.id}" data-find="${`${m.first} ${m.last} ${m.house} ${m.street}${m.coordinator ? ' coordinator' : ''}`.toLowerCase()}" data-phone="${m.phone.replace(/^\+27/, '0')}">
      <summary>${foil(m.badge)}<b>${m.first} ${m.last}</b>${m.coordinator && html`<em>Coordinator</em>`}<span>${m.house} ${m.street}</span></summary>${m.status === 'unverified' && pin(m)}${about(m)}</details>`;
    const about = m => html`<p>${m.house} ${m.street}<br><b>${S.area.name}</b>, ${cityOf(S.area)}<br><a href="tel:${m.phone}">${m.phone}</a></p>
      <p class="meta">${m.gpsAt ? m.streetListed && m.gpsDistance == null ? `GPS check: inside the area, before the street was corrected` : m.streetListed ? `GPS check: ${Math.round(m.gpsDistance)} m from ${m.street}, ${day(m.gpsAt)} ${time(m.gpsAt)}` : 'GPS check: inside the area' : m.status === 'active' ? 'No GPS check at this address' : 'GPS check not done'}</p>
      ${!m.streetListed && html`<p class="warn">This street is not on the map. Check the address yourself.</p>`}${m.sameAddress.length > 0 && html`<p class="warn">Same address as ${m.sameAddress.join(', ')}.</p>`}
      <div class="row">${m.status === 'pending' ? html`${act(m, 'approve', 'Approve', 'primary')}${act(m, 'reject', 'Reject')}` : m.id === S.me.id ? html`<span class="meta">This is you</span>` : html`
        ${m.status === 'active' && html`${act(m, m.coordinator ? 'demote' : 'promote', m.coordinator ? 'Remove as coordinator' : 'Make coordinator')}${act(m, 'suspend', 'Suspend')}`}
        ${m.status === 'suspended' && html`${act(m, 'reinstate', 'Reinstate')}${act(m, 'delete', 'Delete', 'quiet bad')}`}${m.status === 'rejected' && html`${act(m, 'approve', 'Approve after all')}${act(m, 'delete', 'Delete', 'quiet bad')}`}${m.status === 'unverified' && html`${act(m, 'approve', 'Approve without GPS check', 'primary')}${act(m, 'reject', 'Reject')}`}
        ${act(m, 'password', 'Reset password')}`}${act(m, 'address', 'Correct address')}${act(m, 'move', 'Move to another ward')}</div>
      ${m.status !== 'pending' && html`<h4>Patrols since joining</h4>${historyOf(m.id)}`}`;
    const names = { active: 'Active', unverified: 'Still has to do the GPS check', suspended: 'Suspended', rejected: 'Rejected' };
    return html`<h1>Members</h1>${wardButton()}<h2>Waiting for approval</h2>${reminderNote()}${waiting.length ? html`<p class="hint">Tap Contact to ask on WhatsApp for their PIN, name and address. Approve only if everything matches what you see here. A location can be faked.</p>${waiting.map(card)}` : html`<p>Nobody is waiting.</p>`}
      ${ui.telegram && html`<h2>Reports on Telegram</h2>${telegramCard()}`}
      <label class="search">Find a member<input id="find" type="search" autocomplete="off" enterkeyhint="search" placeholder="Name, street or number"></label>
      ${Object.entries(names).map(([k, v]) => { const l = rest.filter(m => m.status === k); return l.length > 0 && html`<details class="person group" id="g-${k}"><summary><h2>${v}</h2><i>${l.length}</i></summary>${k === 'unverified' && html`<p class="hint">You can approve someone who is not at home, for example on holiday. Tap Contact first and compare their PIN, name and address.</p>`}<div class="people">${l.map(row)}</div></details>`; })}
      <p id="nofind" hidden>No member matches. Check the spelling, or try part of the name.</p>
      ${ui.audit?.length > 0 && html`<details class="person group" id="audit"><summary><h2>Coordinator actions</h2><i>${ui.audit.length}</i></summary><label class="search">Find an action<input id="findlog" type="search" autocomplete="off" enterkeyhint="search" placeholder="Name, action or date"></label><ul class="list">${ui.audit.map((a, i) => {
        const by = a.by ?? 'A former member', did = DID[a.what] ?? a.what, whom = !['setup', 'telegram', 'telegram-off', 'issue', 'issue-edit', 'issue-off'].includes(a.what) && (a.target ?? 'a former member'), when = `${day(a.at)} ${time(a.at)}`;
        return html`<li data-log="${[by, did, whom || '', when].join(' ').toLowerCase()}" ${i >= LATEST && 'hidden'}><div>${by} ${did}${whom && html` <b>${whom}</b>`}<br><small>${when}</small></div></li>`; })}</ul>
        <p id="nolog" class="hint" hidden>No action matches. Check the spelling, or try part of the name.</p>${ui.audit.length > LATEST && html`<p id="oldlog" class="hint">These are the newest ${LATEST}. Search to find older ones.</p>`}</details>`}`;
  }
};

const chromeNote = more => html`<div class="remind"><p>Samsung Browser may not show notifications from Watch It, so you could miss an SOS. Use Watch It in Chrome instead.</p>${chromeButton()}${more}</div>`;
/** Says why this phone does not tell the member about an SOS or shifts, and what to do about it. Nothing while reminders are on. */
function reminderNote() {
  if (samsung && S.reminders === 'off') return chromeNote(html`<button class="quiet small" data-act="remind">Turn on here anyway</button>`);
  const note = S.me.coordinator ? { off: ['Notifications are off on this phone. Turn them on to hear about an SOS, reports, new members and your shifts.', 'remind', 'Turn on'], install: ['An iPhone can only tell you about an SOS, reports, new members and shifts once Watch It is on your home screen.', 'install', 'Show me how'],
    blocked: ['This phone blocks notifications from Watch It, so you do not hear about an SOS, reports, new members or shifts. Allow them in the settings of your phone or browser.'] }[S.reminders]
    : { off: ['Notifications are off on this phone. Turn them on to hear about an SOS in your ward and your shifts.', 'remind', 'Turn on'], install: ['An iPhone can only tell you about an SOS and your shifts once Watch It is on your home screen.', 'install', 'Show me how'],
    blocked: ['This phone blocks notifications from Watch It, so you do not hear about an SOS or your shifts. Allow them in the settings of your phone or browser.'] }[S.reminders];
  return note && html`<div class="remind"><p>${note[0]}</p>${note[1] && html`<button class="primary small" data-act="${note[1]}">${note[2]}</button>`}</div>`;
}

/** Where the watch's bot sends reports. Everyone in that group sees them. */
function telegramCard() {
  const t = ui.telegram, l = ui.link;
  if (!t.token) return html`<article class="member"><p>Not set up yet. Make a bot for ${S.area.name} with BotFather in Telegram. Save its token in Cloudflare as a secret with this name, then reload this page:</p><p class="text"><code class="secretname">${t.secret}</code></p><p class="hint">Until then reports from ${S.area.name} are only shown in the app.</p></article>`;
  if (l) return html`<article class="member"><p>Open Telegram with one of these buttons and confirm there. Then come back here.</p>
    <div class="stack"><a class="button primary big" href="${l.group}" target="_blank" rel="noopener">Choose a group</a><a class="button quiet big" href="${l.me}" target="_blank" rel="noopener">Send reports only to me</a>
      <button class="primary big" data-act="tgfinish">I have done that</button><button class="quiet big" data-act="tgcancel">Cancel</button></div>
    <details><summary>The bot is already in the group</summary><p>Send this message in the group:</p><p class="text"><code>${l.command}</code></p></details></article>`;
  return html`<article class="member"><p>${t.title ? html`Reports and SOS alerts go to <b>${t.title}</b>.` : 'No group is connected yet, so reports are only shown in the app.'}</p>
    ${t.title && html`<p class="hint">Everyone in that chat sees the reports, photos and the reporter's name. An SOS also shows their number.</p>`}
    ${t.problem && html`<p class="warn">The last report did not arrive. ${t.problem}</p>`}
    <div class="row"><button class="${t.title ? 'quiet' : 'primary'} small" data-act="tgstart">${t.title ? 'Choose another group' : 'Connect a group'}</button>${t.title && html`<button class="quiet small" data-act="tgoff">Disconnect</button>`}</div></article>`;
}

/** Shown over the map while choosing a section to book, so members can see where they would walk. */
function chooseCard(id) {
  const s = section(id);
  return html`<section class="card"><header>${backArrow()}${tag(id)}<h1><small>${S.area.name}</small>${s.name}</h1></header>
    <p>The highlighted streets are your walk, ${(s.length / 1000).toFixed(1)} km. Tap another number to compare.</p>
    <details><summary>Street names</summary><p>${streetNames(id)}</p></details>
    <button class="primary big" data-act="confirm">Choose this section</button><button class="quiet big" data-act="another">Back to the list</button></section>`;
}

/** For coordinators: everyone who is on patrol in the ward right now. */
function liveCard() {
  const out = [...S.duty.people].sort((a, b) => section(a.section).number - section(b.section).number || a.name.localeCompare(b.name));
  const row = p => {
    const at = S.duty.positions.find(x => x.user === p.user), old = at && now() - at.position.at > 60;
    return html`<li><button data-act="follow" data-id="${p.user}">${tag(p.section)}<span><b>${who(p)}${p.user === S.me.id ? ' (you)' : ''}</b><small>${section(p.section).name}, ${until(p)}<br>${at?.walked ?? 0} of ${plural(streetsOf(p.section).length, 'street')} walked</small></span>
      <em class="${!at ? 'none' : old ? 'old' : 'live'}">${!at ? 'No location yet' : old ? ago(at.position.at) : 'Live'}</em></button></li>`;
  };
  return html`<section class="card live"><header>${S.live && backArrow()}<h1>Live patrols</h1></header>${wardButton()}
    <p>${out.length ? `${plural(out.length, 'person', 'people')} on patrol in ${plural(new Set(out.map(p => p.section)).size, 'section')}.` : 'Nobody is on patrol right now. People appear here as soon as they check in.'}</p>
    ${out.length > 0 && html`<ul class="choices">${out.map(row)}</ul><button class="quiet big" data-act="liveall">Show everyone on the map</button>`}${visiting() && html`<button class="quiet big" data-act="home">Back to ${S.home.name}</button>`}</section>`;
}

function sectionCard(id) {
  const s = section(id), st = S.stats[id] ?? {}, log = ui.log[id];
  const past = st.mine || S.me.coordinator;
  if (past && !log) loadLog(id);
  return html`<section class="card"><header>${backArrow()}${tag(id)}<h1><small>${S.area.name}</small>${s.name}</h1></header>
    <p>${plural(streetsOf(id).length, 'street')}, ${(s.length / 1000).toFixed(1)} km to walk. ${plural(st.members ?? 0, 'member')}, ${st.onDuty ? `${st.onDuty} on patrol now` : 'nobody on patrol now'}. ${st.bookedHours ?? 0} of the next 24 hours booked.</p>
    <div class="row">${!S.duty.me && currentBooking()?.section === id ? html`<button class="primary" data-act="checkin">${icon('locate')} Check in</button>` : html`<button class="primary" data-act="bookhere" data-id="${id}">${visiting() ? 'See booked shifts' : 'Book a shift'}</button>`}${!st.mine && !visiting() && html`<button class="quiet" data-act="join" data-id="${id}">Join section</button>`}</div>
    <details><summary>Streets and when they were last walked</summary><ul class="streets">${streetsOf(id).map(x => html`<li><span>${streetName(x)}</span><span>${S.walked[x.id] ? ago(S.walked[x.id]) : 'Not yet'}</span></li>`)}</ul></details>
    ${past && html`<details><summary>Recent patrols</summary>${log?.length ? html`<ul class="log">${log.map(p => html`<li><b>${who(p)}</b> ${day(p.started)}, ${time(p.started)} to ${time(p.ended)}. ${p.walked} of ${p.total} streets walked.${p.note && html`<q>${p.note}</q>`}</li>`)}</ul>` : html`<p>No patrols yet.</p>`}</details>`}</section>`;
}
async function loadLog(id) { ui.log[id] = []; ui.log[id] = await api(`/sections/${id}/log`).catch(() => []); draw(); }

const COUNTS = 'A patrol counts once it has ended and at least half of the streets in the section were walked.';
/** On the profile: the badge someone has, the way to the next one, and all of them. */
function myBadge() {
  const { patrols: n = 0, badge = 0 } = S.me, b = badgeAt(badge), next = BADGES.find(x => x.at > n);
  return html`${b ? html`<div class="mybadge">${foil(b.at, 'big')}<div><h3>${b.name}</h3><p>${b.line}</p></div></div>` : html`<p>None yet. Walk ${plural(BADGES[0].at, 'patrol')} to earn the first one.</p>`}
    ${next ? html`<p class="next"><progress max="${next.at}" value="${n}" aria-label="Patrols to the next badge"></progress><b>${n} of ${next.at}</b> patrols to ${next.name}</p>` : html`<p><b>${n} patrols.</b> There is no higher badge. You have them all.</p>`}
    <details id="badges"><summary>All badges</summary><ul class="list allbadges">${BADGES.map(x => html`<li class="${x.at > n ? 'locked' : ''}">${foil(x.at, 'medium')}<div><b>${x.name}</b><small>${x.line}</small></div><span>${x.at > n ? plural(x.at - n, 'patrol') + ' to go' : 'Earned'}</span></li>`)}</ul></details>
    <p class="meta">${COUNTS} Other members see your badge next to your name.</p>`;
}
/** Shows a badge that is new since the last time on this phone. A phone that is used for the first time only remembers it. */
function celebrate() {
  const had = store.get('badge'), at = S.me.badge ?? 0, b = badgeAt(at), d = $('#dialog');
  if (had?.user === S.me.id && at > had.at) {
    if (d.open || pocketOpen() || here?.report || issueOpen() || radio.call) return; // later, when nothing is in the way
    d.innerHTML = html`<form method="dialog" class="newbadge">${foil(at, 'big')}<h2>New badge: ${b.name}</h2><p>${b.line}</p><p>You have walked ${plural(S.me.patrols, 'patrol')}. From now on this badge is next to your name.</p><button class="primary big">Thank you</button></form>`;
    d.onclose = null; d.showModal();
  }
  store.set('badge', { user: S.me.id, at });
}

/** Totals and a list of a member's patrols. id: a member, or 'me'. */
function historyOf(id) {
  const h = ui.history[id];
  if (!h) return html`<p>Loading</p>`;
  if (h.failed) return html`<p>The patrols could not be loaded. Check your connection and open this again.</p>`;
  const year = t => iso(t).slice(0, 4), date = t => day(t) + (year(t) === year(now()) ? '' : ` ${year(t)}`), span = (a, b) => `${time(a)} to ${time(b)}`;
  const minutes = Math.round(h.seconds / 60), stat = (n, text) => html`<div><b>${n}</b><span>${text}</span></div>`;
  return html`<div class="stats">${stat(h.patrols, h.patrols === 1 ? 'patrol completed' : 'patrols completed')}${stat(minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`, 'on patrol')}${stat(h.booked ? `${h.kept} of ${h.booked}` : '0', 'booked hours completed')}${stat(h.streets, h.streets === 1 ? 'street walked' : 'streets walked')}</div>
    <p class="meta">Joined: ${date(h.joined)}</p>
    ${h.list.length > 0 && html`<details class="past" id="h-${id}"><summary>Dates, times and streets</summary><ul class="list">${h.list.map(p => html`<li>${p.section && tag(p.section)}<div><b>${date(p.from)}</b><br>${p.missed ? html`<span class="warn">Booked ${span(p.from, p.to)}, not on patrol</span><small>${p.name}</small>` : html`${span(p.from, p.to)}, ${p.name}
      <small>${p.booked ? `Booked ${span(...p.booked)}. ` : ''}${p.walked} of ${plural(p.total, 'street')} walked${p.streets?.length ? `: ${p.streets.join(', ')}` : ''}.${p.walked > 0 && !p.streets ? ' The street names were not kept yet.' : ''}</small>${p.note && html`<small class="text">Note: ${p.note}</small>`}`}</div></li>`)}</ul>${h.more && html`<p class="meta">Only the latest 200 patrols are listed. The totals cover all of them.</p>`}</details>`}`;
}

function patrolCard() {
  const d = S.duty.me, streets = streetsOf(d.section), done = streets.filter(s => (S.duty.coverage?.[s.id] ?? 0) >= 60).length;
  const partners = S.duty.people.filter(p => p.section === d.section && p.user !== S.me.id);
  return html`<section class="card onduty"><h1>${now() < d.shiftEnds ? `On patrol until ${time(d.shiftEnds)}` : `Your shift ended at ${time(d.shiftEnds)}`}</h1>${now() >= d.shiftEnds && html`<p>Still walking? Finish your round. The patrol stops by itself at ${time(d.ends)}.</p>`}<p>${section(d.section).name}. ${done} of ${streets.length} streets walked. ${partners.length ? html`With ${partners.map((p, i) => html`${i > 0 && ', '}${who(p)}`)}.` : 'You are alone in this section.'}</p>${stormLine(d.shiftEnds)}
    <button data-act="openradio" class="${radioClass()}">${icon('radio')}<div><b>Radio</b><small id="radio-now" aria-live="polite">${radioStatus()}</small></div></button>
    <div class="trio"><button class="outline" data-act="pocket">${icon('lock')}Pocket mode</button><button class="outline" data-act="end">${icon('close')}End patrol</button></div>
    <p class="small">Use pocket mode, not the lock button.</p>
    <details><summary>Streets</summary><ul class="streets">${streets.map(s => { const c = S.duty.coverage?.[s.id] ?? 0; return html`<li><span>${streetName(s)}</span><meter min="0" max="100" value="${c}" aria-label="${streetName(s)}"></meter><span>${c >= 60 ? 'Walked' : `${c}%`}</span></li>`; })}</ul></details></section>`;
}
const channelSwitch = () => html`<div class="switch" role="group" aria-label="Channel">${[['section', 'My section'], ['all', 'All patrols']].map(([k, v]) => html`<button data-act="channel" data-id="${k}" aria-pressed="${String(radio.channel === k)}">${v}</button>`)}</div>`;
const callRow = p => html`<li>${tag(p.section)}<div><b>${who(p)}</b><br>${until(p).replace(/^./, c => c.toUpperCase())}</div><button class="primary small" data-act="dial" data-id="${p.user}" aria-label="Call ${p.name}">${icon('phone')} Call</button></li>`;
const radioClass = () => `openradio ${radio.speaker && radio.speaker.user !== S.me.id ? 'heard' : ''}`;
const pttClass = () => radio.talking ? 'on' : radio.wanted ? 'wait' : radio.speaker && radio.speaker.channel === radio.channel ? 'heard' : '';
const pttText = () => radio.talking ? 'Talk now' : radio.wanted ? 'Wait' : 'Hold to talk';
const radioStatus = () => radio.talking ? 'Let go when you are done.' : radio.speaker && radio.speaker.user !== S.me.id ? `${radio.speaker.name} is talking${radio.speaker.channel === 'all' ? ' to all patrols' : ''}` : radio.wanted ? 'Opening the channel' : 'The channel is quiet.';

// ================================================================ back button
// Back goes one screen up: from a tab to the map, from a screen opened inside another one to that one. On the map it asks
// before quitting. The app keeps the screens underneath itself (`under`), so there is one step in the browser's history for
// the app, whatever is on the screen, and one spare step under it where Back arrives.
let under = [];
const PROFILE = { view: 'profile' };
let here = null, guarded = !!history.state?.guarded, quitting = null, moving = false;
const spot = () => ({ view: S.view, section: S.section ?? null, shift: ui.section, date: ui.date, choosing: !!S.choosing, live: !!S.live });
const place = () => ({ ...spot(), up: under, report: !$('#report').hidden, guarded });
const sameScreen = (a, b) => a.view === b.view && (a.view !== 'map' || a.section === b.section && a.choosing === b.choosing && a.live === b.live);
const backArrow = () => html`<button class="iconbtn back" data-act="back" aria-label="Back">${icon('back')}</button>`;
/** Call after changing screen, so that a reload stays there. */
function visited(p) {
  if (history.state?.quit && !quitting && !moving) guarded = false; // the spare step itself is on the screen, after going back while signed out
  const again = under.findIndex(u => sameScreen(u, spot()));
  if (again >= 0) under = under.slice(0, again); // opened once more from a screen above it: no going round in circles
  here = p ?? place();
  if (quitting) { stopQuitting(); forth(); }
  if (!moving) history.replaceState(here, '');
}
/** From the spare step back to the app's own step. */
function forth() { moving = true; history.forward(); }
const atHome = () => !under.length && S.view === 'map' && !S.choosing && !S.live && (!S.section || S.section === S.duty.me?.section);
function home() {
  under = [];
  S.view = 'map'; S.section = null; S.choosing = S.live = false; view.scrollTop = 0;
  load('map'); drawMap(); visited();
}
/** Call before opening a screen from inside another one: Back returns to the one that is open now. */
function step() { if (!atHome()) under = [...under, { ...spot(), scroll: view.scrollTop }]; }
function stepBack() {
  const p = under.at(-1);
  if (!p || (p.live || p.view === 'coordinator') && !S.me.coordinator) return home();
  under = under.slice(0, -1);
  S.view = p.view; S.section = p.section ?? null; S.choosing = !!p.choosing; S.live = !!p.live;
  if (p.shift) ui.section = p.shift;
  if (p.date) ui.date = p.date;
  load(S.view); drawMap();
  if (S.view === 'map') { if (S.section) zoomTo(S.section); else if (S.live) zoomLive(); }
  view.scrollTop = p.scroll ?? 0;
  visited();
}
function openOverReport(open) { if (!here.report) visited({ ...place(), report: true }); return open(); }
async function leaveReport() {
  if (reportStarted() && !await ask({ title: 'Discard this report?', text: 'What you filled in is lost.', ok: 'Discard', cancel: 'Keep writing', danger: true })) return;
  closeReport(); visited(); draw();
}
onReportClose(leaveReport);
// The spare step is added on the first touch, because browsers skip steps that a page adds by itself.
document.addEventListener('pointerup', () => {
  if (!joined || guarded) return;
  guarded = true; history.replaceState({ quit: true }, ''); history.pushState(here = { ...here, guarded }, '');
}, true);
function stopQuitting() { clearTimeout(quitting.timer); quitting.note.remove(); quitting = null; }
addEventListener('popstate', e => {
  if (!joined) { moving = false; return gateBack(e.state?.gate); }
  if (moving) { moving = false; return history.replaceState(here, ''); }
  if (quitting) { stopQuitting(); if (!e.state?.guarded) guarded = false; return; }
  if (!guarded) return stepBack();
  if (!e.state?.quit) return history.back(); // a step left by an older version
  const open = ['#dialog', '#install', '#notify'].map(x => $(x)).find(d => d.open);
  if (!pocketOpen() && !open && !issueOpen() && !ui.radio && !here.report && atHome()) {
    quitting = { note: toast(`Press back again to quit.${S.duty.me ? ' Your patrol stops sharing your location.' : ''}`), timer: setTimeout(() => { stopQuitting(); forth(); }, 2500) };
    return;
  }
  forth();
  if (pocketOpen()) return;
  if (open) return open.close('');
  if (issueOpen()) return closeIssue();
  if (here.report) return leaveReport();
  if (ui.radio) { ui.radio = false; return drawRadio(); }
  stepBack();
});

// ================================================================ actions
function load(v) {
  if (v === 'shifts') { ui.slots = null; ui.picked.clear(); loadSlots().then(draw).catch(e => toast(e.message, 'bad')); }
  if (v === 'coordinator') loadMembers();
  if (v === 'community') { loadIssues(); loadLeaders(); }
  if (v === 'profile') loadHistory('me');
  draw(); refreshSize();
  if (v === 'map' && ui.fit) { ui.fit = false; zoomLive(); } // the first look at a ward that was just opened
}
/** After a tap on the notification about someone without the GPS check: the members page opens at that group, once the list is new. */
function showAway() { ui.away = true; ui.members = null; }
function go(v) {
  if (S.choosing) { S.choosing = false; S.section = null; drawMap(); }
  S.live = false; S.view = v; view.scrollTop = 0;
  if (v === 'shifts') ui.section = S.section ?? ui.section;
  load(v); visited(); celebrate();
}
const LATEST = 40; // coordinator actions on screen before anything is searched
const DID = { approve: 'approved', 'approve-away': 'approved, without the GPS check,', reject: 'rejected', suspend: 'suspended', reinstate: 'reinstated', delete: 'deleted', promote: 'made a coordinator of', demote: 'removed as coordinator', password: 'reset the password of', 'move-out': 'moved to another ward:', 'move-in': 'moved into this ward:', address: 'corrected the address of', setup: 'became coordinator with the setup code', telegram: 'connected the reports to a Telegram chat', 'telegram-off': 'disconnected Telegram', issue: 'added a known issue', 'issue-edit': 'changed a known issue', 'issue-off': 'removed a known issue' };
const myPassword = [{ name: 'password', label: 'Your own password, to confirm', type: 'password', autocomplete: 'current-password' }];
const loadMembers = async () => { ui.telegram = await api('/coordinator/telegram').catch(() => null); ui.audit = await api('/coordinator/log').catch(() => []); ui.members = await api('/coordinator/members').catch(e => { toast(e.message, 'bad'); return ui.members ?? []; }); ui.history = {}; draw(); };
const loadHistory = async id => { const h = await api(id === 'me' ? '/me/history' : `/coordinator/members/${id}/history`).catch(() => null); ui.history[id] = h ?? { failed: true }; draw(); };
// Fetched when a member's row is opened. Drawing the page again also fires this, so what is already here is not fetched twice.
view.addEventListener('toggle', e => {
  if (e.target.id === 'leaders') ui.leadersOpen = e.target.open;
  if (e.target.id === 'issues') { ui.issuesOpen = e.target.open; if (e.target.open) e.target.querySelector('.new')?.remove(); drawNav(); }
  const id = /^m-(.+)/.exec(e.target.id)?.[1];
  if (!id) return;
  if (!e.target.open) { if (ui.history[id]?.failed) delete ui.history[id]; } else if (!ui.history[id]) loadHistory(id);
}, true);
function pickSection(id) {
  if (S.choosing && !id) return; // a tap beside the streets keeps the section being looked at
  if (!id) { if (S.section || S.live) under = []; } else if (!S.choosing && (S.view !== 'map' || S.live || !S.section)) step();
  S.live = false; S.section = id; if (id) delete ui.log[id]; S.view = 'map'; view.scrollTop = 0; draw(); drawMap(); if (id) zoomTo(id);
  visited();
}

const actions = {
  reload: () => location.reload(),
  // Reports and SOS always go to the ward where the member lives.
  report: () => { goHome(); return openOverReport(openReport); },
  sos: () => { goHome(); return openOverReport(sos); },
  home: () => goHome(),
  ward: async () => { const id = await chooseWard(); if (id) { await showWard(id); if (S.view === 'profile') go('map'); } },
  pick: b => pickSection(b.dataset.id),
  back: () => stepBack(),
  live: () => { step(); S.live = true; S.section = null; S.view = 'map'; view.scrollTop = 0; draw(); refreshSize(); drawMap(); zoomLive(); visited(); loadDuty(); },
  liveall: () => zoomLive(),
  follow: b => { const p = S.duty.positions.find(p => p.user === b.dataset.id); if (p) centreOn(p.position); else zoomTo(S.duty.people.find(p => p.user === b.dataset.id)?.section); },
  bookhere: b => { step(); S.section = b.dataset.id; go('shifts'); },
  join: async b => { await api(`/sections/${b.dataset.id}/join`, {}); await loadStats(); draw(); drawMap(); toast(`You joined ${section(b.dataset.id).name}.`); },
  leave: async b => {
    const s = section(b.dataset.id);
    if (!await ask({ title: `Leave ${s.name}?`, text: 'Your upcoming shifts in this section are cancelled.', ok: 'Leave section', danger: true })) return;
    await api(`/sections/${s.id}/leave`, {}); await loadBookings();
  },
  // From the list to the map, and from there back to Shifts with the section filled in.
  choose: b => { step(); S.choosing = true; pickSection(b.dataset.id); refreshSize(); zoomTo(S.section); },
  confirm: () => { ui.section = S.section; S.section = null; go('shifts'); },
  another: () => stepBack(),
  day: async b => { ui.date = b.dataset.date; ui.slots = null; ui.picked.clear(); visited(); draw(); await loadSlots(); draw(); },
  slot: b => { const t = +b.dataset.start; ui.picked.has(t) ? ui.picked.delete(t) : ui.picked.add(t); draw(); },
  book: async () => {
    const starts = [...ui.picked].sort(), id = shiftSection();
    try { await api('/bookings', { section: id, starts }); ui.picked.clear(); toast(`Booked ${length(starts.length)} in ${section(id).name}.`); } finally { await loadBookings(); }
  },
  cancel: async b => {
    if (!await ask({ title: 'Cancel this shift?', text: 'The time opens up for someone else.', ok: 'Cancel shift', cancel: 'Keep it', danger: true })) return;
    try { for (const id of b.dataset.ids.split(',')) await api(`/bookings/${id}`, undefined, { method: 'DELETE' }); } finally { await loadBookings(); }
  },
  checkin: async b => {
    unlock();
    b.textContent = 'Finding your location';
    try { const f = await getFix(); await api('/duty/checkin', { lat: f.lat, lon: f.lon, accuracy: f.accuracy }); }
    catch (e) { drawn = ''; draw(); throw e; }
    S.section = null; S.view = 'map'; under = []; visited(); await loadDuty(); zoomTo(S.duty.me?.section); toast('Checked in. Your section and the coordinators can now see where you are.');
  },
  pocket: () => { unlock(); if (!wakeLock || wakeLock.released) keepScreenOn(); openPocket(() => !!wakeLock && !wakeLock.released); },
  end: async () => {
    const r = await ask({ title: 'End your patrol?', text: 'Your location stops being shared straight away.', ok: 'End patrol', cancel: 'Keep going', fields: [{ name: 'note', label: 'Note for the next patrol (optional)', type: 'textarea' }] });
    if (r) { await api('/duty/end', { text: r.note }); await loadDuty(); }
  },
  channel: b => { stopTalking(); radio.channel = b.dataset.id; draw(); },
  dial: b => dial(b.dataset.id),
  openradio: () => { ui.radio = true; drawRadio(); },
  closeradio: () => { ui.radio = false; drawRadio(); },
  addissue: () => openIssue(null, loadIssues),
  editissue: b => openIssue(ui.issues.find(i => i.id === b.dataset.id), loadIssues),
  dropissue: async b => {
    if (!await ask({ title: 'Remove this item?', text: 'It is deleted for everyone, with its photos. This cannot be undone.', ok: 'Remove', danger: true })) return;
    await api(`/issues/${b.dataset.id}/remove`, {}); await loadIssues(); toast('Removed.');
  },
  filter: b => { ui.filter = b.dataset.id; draw(); },
  look: b => { window.look.set(b.dataset.id); draw(); },
  show: b => { const i = S.incidents.find(i => i.token === b.dataset.id); step(); S.section = null; go('map'); drawMap(); flyTo(i.lat, i.lon); },
  route: b => takeMeThere(S.incidents.find(i => i.token === b.dataset.id)),
  calendar: b => toCalendar(shifts().find(s => s.start === +b.dataset.start)),
  close: async b => {
    const r = await ask({ title: 'Close this incident?', ok: 'Close incident', fields: [{ name: 'outcome', label: 'What happened in the end? (optional)', type: 'textarea' }] });
    if (r) { await api(`/incidents/${b.dataset.id}/close`, { outcome: r.outcome }); await loadIncidents(); }
  },
  remind: async () => { drawn = ''; try { await turnOn(text => { const b = $('[data-act=remind]'); if (b) b.textContent = text; }); toast(`Notifications are on. A test notification is on its way.`); } finally { draw(); } },
  unremind: async () => { await turnOff(); draw(); toast('Notifications are off on this phone. You do not hear about an SOS while the app is closed.'); },
  install: () => showInstall(),
  password: async () => {
    const r = await ask({ title: 'Change password', ok: 'Change password', fields: [{ name: 'current', label: 'Current password', type: 'password', autocomplete: 'current-password' }, { name: 'password', label: 'New password', type: 'password', autocomplete: 'new-password' }], body: passwordRules(), check: () => { checkPassword($('#dialog [name=password]').value); } });
    if (r) { await api('/me/password', r); await checkReminders(true); toast('Password changed. Other devices were signed out.'); }
  },
  others: async () => {
    if (!await ask({ title: 'Sign out your other devices?', text: 'Do this if you lost a phone or signed in on one that is not yours. This phone stays signed in.', ok: 'Sign them out' })) return;
    await api('/me/signout-others', {}); await checkReminders(true); toast('Your other devices were signed out.');
  },
  logout: async () => {
    if (S.duty.me && !await ask({ title: 'Sign out during your patrol?', text: 'This ends your patrol.', ok: 'Sign out', danger: true })) return;
    if (S.duty.me) await api('/duty/end', {});
    await pause(); await api('/logout', {}); clearAndReload();
  },
  delete: async () => {
    const r = await ask({ title: 'Delete your account?', text: 'This removes your details, shifts, patrols, reports and photos. It cannot be undone.', ok: 'Delete account', danger: true, fields: [{ name: 'password', label: 'Your password', type: 'password', autocomplete: 'current-password' }] });
    if (r) { await api('/me/delete', r); await turnOff(); clearAndReload(); }
  },
  tgstart: async () => {
    const r = await ask({ title: 'Connect a Telegram group?', text: 'Everyone in that group will see all reports, with photos and names.', ok: 'Continue', fields: myPassword });
    if (r) { ui.link = await api('/coordinator/telegram/start', r); draw(); }
  },
  tgcancel: () => { ui.link = null; draw(); },
  tgfinish: async () => { ui.telegram = await api('/coordinator/telegram/finish', {}); ui.link = null; await loadMembers(); toast(`Connected. Reports now go to ${ui.telegram.title}.`); },
  tgoff: async () => {
    const r = await ask({ title: 'Disconnect Telegram?', text: 'Reports are then only shown in the app, to watch members.', ok: 'Disconnect', danger: true, fields: myPassword });
    if (r) { await api('/coordinator/telegram/off', r); await loadMembers(); }
  },
  member: async b => {
    const m = ui.members.find(m => m.id === b.dataset.id), what = b.dataset.do, name = `${m.first} ${m.last}`;
    if (what === 'address') return correctAddress(m, name);
    if (what === 'move') return moveMember(m, name);
    const sure = { approve: !m.gpsAt && [`Approve ${name} without the GPS check?`, `Nothing shows that they live at ${m.house} ${m.street}. Approve only if you have checked who they are.`], reject: [`Reject ${name}?`, 'They cannot use the app.'], suspend: [`Suspend ${name}?`, 'They lose access now and their shifts are cancelled.'], promote: [`Make ${name} a coordinator?`, 'They can approve and suspend members, see addresses and numbers, and change the settings, in every ward.'],
      delete: [`Delete ${name}?`, `This removes their details, shifts, patrols, reports and photos. It cannot be undone. Reports already sent to Telegram stay there. They can register again with the same number, but then need a coordinator to approve them. To keep someone out, leave them ${m.status}. Their name stays in Coordinator actions for a year.`],
      password: [`Reset the password of ${name}?`, 'You get a temporary password to give to them. Make sure you are really talking to this person.'] }[what];
    const fields = ['password', 'promote', 'delete'].includes(what) ? myPassword : [];
    const answer = sure && await ask({ title: sure[0], text: sure[1], ok: what === 'delete' ? 'Delete member' : 'Yes, continue', danger: !['promote', 'approve'].includes(what), fields });
    if (sure && !answer) return;
    const r = await api(`/coordinator/members/${m.id}/${what}`, answer || {});
    await loadMembers();
    if (what === 'suspend') toast(`${name} is suspended and now listed under Suspended.`);
    if (what === 'reinstate') toast(`${name} is active again.`);
    if (what === 'delete') toast(`${name} was deleted.`);
    if (r.password) await ask({ title: 'Temporary password', text: `${r.password}   Give this to ${name}. It works for 3 days, and they must choose their own when they sign in.`, ok: 'Done', cancel: null });
  }
};
async function correctAddress(m, name) {
  setStreets([...new Set(S.area.streets.map(s => s.name))].sort().map(name => ({ name })));
  const answer = ask({ title: `Correct the address of ${name}`, text: `Streets in ${S.area.name}.`, ok: 'Save', body: streetField(m.house, m.street), check: () => {
    const house = $('#dialog [name=house]').value.trim(), street = $('#dialog [name=street]').value.trim();
    return !m.streetListed && street === m.street && house !== m.house ? { street, unlisted: true } : chosenStreet(); // only the house number changes
  } });
  if (!m.streetListed) $('#dialog [name=street]').focus(); // opens the list with what comes closest
  const r = await answer;
  if (!r) return;
  await api(`/coordinator/members/${m.id}/address`, r);
  await loadMembers();
  toast(`Address saved: ${r.house.trim()} ${r.street}.`);
}
async function moveMember(m, name) {
  const r = await moveDialog(m, name);
  if (!r) return;
  await api(`/coordinator/members/${m.id}/address`, r);
  await loadMembers();
  const to = S.config.areas.find(a => a.id === r.ward);
  toast(`${name} now belongs to ${to.name}, ${cityOf(to)}.`);
}
function clearAndReload() { ['me', 'outbox'].forEach(k => store.set(k, null)); location.reload(); }

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act],[data-go]');
  if (!b || b.disabled) return;
  if (b.dataset.go) { if (b.closest('#nav')) under = []; else step(); if (b.dataset.go === 'map' && S.view === 'map') S.section = null; return go(b.dataset.go), drawMap(); }
  const run = actions[b.dataset.act];
  if (run) busy(b, () => run(b));
});
document.addEventListener('change', e => {
  if (e.target.dataset.change === 'pretend') { pretend.mode = e.target.value; if (stopFollowing) { following(false); following(true); } }
});
// Talk button: hold with a finger, mouse or the space bar.
document.addEventListener('pointerdown', e => { const b = e.target.closest('#ptt'); if (b) { e.preventDefault(); b.setPointerCapture?.(e.pointerId); talk(); } });
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, stopTalking);
document.addEventListener('contextmenu', e => { if (e.target.closest('#ptt')) e.preventDefault(); });
document.addEventListener('keydown', e => { if (e.code === 'Space' && e.target.id === 'ptt') { e.preventDefault(); if (!e.repeat) talk(); } });
document.addEventListener('keyup', e => { if (e.code === 'Space') stopTalking(); });
view.addEventListener('input', e => { if (e.target.id === 'find') findSection(e.target.value); if (e.target.id === 'findlog') findAction(e.target.value); });
/** Hides coordinator actions without the typed words. */
function findAction(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), all = [...view.querySelectorAll('[data-log]')];
  all.forEach((li, i) => { li.hidden = words.length ? !words.every(w => li.dataset.log.includes(w)) : i >= LATEST; });
  $('#nolog').hidden = all.some(li => !li.hidden);
  if ($('#oldlog')) $('#oldlog').hidden = words.length > 0;
}
/** Hides sections or members without the typed words. Done here and not in draw(), so the keyboard stays open. */
function findSection(text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const digits = text.replace(/[\s\-()]/g, '').replace(/^(\+27|0027|27(?=\d{9}$))/, '0'), number = /^\d{3,}$/.test(digits); // part of a cellphone number, however it is written
  view.querySelectorAll('[data-find]').forEach(li => { li.hidden = !(number && li.dataset.phone?.includes(digits)) && !words.every(w => /^\d+$/.test(w) ? li.dataset.find.split(' ').includes(w) : li.dataset.find.includes(w)); });
  view.querySelectorAll('.choices, .people').forEach(list => { list.parentElement.hidden = !list.querySelector('[data-find]:not([hidden])'); });
  // A category opens while something in it matches, and goes back to how it was when the search is cleared.
  const groups = [...view.querySelectorAll('.group')].filter(g => $('.people', g));
  if (words.length) { ui.groups ??= new Set(groups.filter(g => g.open).map(g => g.id)); groups.forEach(g => { g.open = !g.hidden; }); }
  else if (ui.groups) { groups.forEach(g => { g.open = ui.groups.has(g.id); }); ui.groups = null; }
  view.querySelectorAll('.ward').forEach(w => { w.hidden = !w.querySelector('[data-find]:not([hidden])'); });
  $('#nofind').hidden = !!view.querySelector('[data-find]:not([hidden])');
}
setInterval(() => { if (joined && S.view === 'map' && !document.hidden) { draw(); drawMap(); } }, 20000);

function drawTestBar() {
  const bar = $('#testbar');
  if (!S.config.testMode || bar.innerHTML) return;
  bar.hidden = false;
  bar.innerHTML = html`<label>Test mode. Pretend location <select data-change="pretend"><option value="real">Off, use real GPS</option><option value="home">At my home street</option><option value="walk">Walking my section</option><option value="far">Far away, in the city centre</option></select></label>`;
}

addEventListener('tested', () => { if (joined) { draw(); if (S.test === 'lost') toast('The test notification has not arrived yet. See Notifications in your profile.', 'bad'); } });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'shift' && joined && !here.report && !pocketOpen()) { goHome(); under = []; S.section = null; go('map'); drawMap(); } // a tap on a reminder
    if (e.data?.incident && joined && !here.report && !pocketOpen()) { goHome(); under = []; S.section = null; go('incidents'); loadIncidents().then(() => showIncident(e.data.incident), () => {}); }
    if (['approval', 'away'].includes(e.data) && joined && S.me.coordinator && !here.report && !pocketOpen()) { if (e.data === 'away') showAway(); goHome(); under = [PROFILE]; go('coordinator'); } });
}
boot();
