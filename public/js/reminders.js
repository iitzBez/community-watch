// Shift reminders on this phone, also while the app is closed. The server decides when to send them (server/push.js), sw.js shows them.
import { S, $, api, html, store, toast, ApiError } from './core.js';
import { ios, installed, quietMoment } from './install.js';

const able = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!S.config?.pushKey;
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const same = (a, b) => !!a && new Uint8Array(a).join() === b.join();
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;

const LOST = 'Your phone cannot reach its notification service right now. Check your connection and try again.';
const within = (work, seconds, message) => { let timer; return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new ApiError(message, 0)), seconds * 1000); })]).finally(() => clearTimeout(timer)); };

/** The phone's notification service often never answers the first request, while a second one is answered in seconds. So it is asked again after a while. */
const subscribe = (pushManager, options, step) => within(new Promise((yes, no) => {
  let last = 0, done = false;
  const ask = () => {
    if (done) return;
    const turn = ++last;
    step(`Step 3 of 4: notification service${turn > 1 ? `, try ${turn}` : ''}`);
    // A late answer to an earlier request gives the phone a new address, and the one saved first stops working. So the new one is saved then.
    pushManager.subscribe(options).then(sub => { if (done) return register(true).catch(e => console.error(e)); done = true; yes(sub); }, e => { if (turn === last) { done = true; no(e); } }); // the end of an earlier request says nothing about the newest
    if (turn < 3) setTimeout(ask, turn * 9000); // not too often: every answer gives a new address
  };
  ask();
}), 40, LOST);

async function register(test, step = () => {}) {
  step('Step 2 of 4: starting');
  const key = bytes(S.config.pushKey), { pushManager } = await within(navigator.serviceWorker.ready, 15, 'Watch It is still loading on this phone. Close the app, open it again and try once more.');
  let sub = await within(pushManager.getSubscription(), 8, LOST).catch(() => null);
  if (sub && !same(sub.options.applicationServerKey, key)) { await within(sub.unsubscribe(), 8, LOST).catch(() => {}); sub = null; }
  sub ??= await subscribe(pushManager, { userVisibleOnly: true, applicationServerKey: key }, step);
  step('Step 4 of 4: sending a test');
  const { endpoint, keys } = sub.toJSON();
  await within(api('/me/push', { endpoint, key: keys.p256dh, auth: keys.auth, test }), 25, 'Watch It did not answer. Check your connection and try again.');
  const before = store.get('pushAddress');
  store.set('pushAddress', endpoint);
  if (before && before !== endpoint) await api('/me/push', { endpoint: before, off: true }).catch(() => {}); // no longer used by this phone
}

// Lists of members kept on this phone, because more than one account can be used on it. Older versions saved one member, or true.
const list = name => [store.get(name) ?? []].flat(), has = (name, id) => list(name).includes(id);
const others = (name, id) => list(name).filter(x => x !== id && x !== true);
const remember = (name, id) => store.set(name, [...others(name, id), id].slice(-20));
// Who turned reminders on here. It stays after signing out, so that they are on again when the same member signs in.
const wanted = () => has('reminders', true) || has('reminders', S.me?.id);
const passing = e => e.status === 0 || e.status === 429 || e.status >= 500; // no signal or a busy server

/** Looks up how things stand: on, off, blocked, install (an iPhone needs the app on its home screen first) or none. Keeps the server's copy up to date. */
export async function checkReminders(send = false) {
  S.reminders = !able() ? ios && !installed() ? 'install' : 'none' : Notification.permission === 'denied' ? 'blocked' : Notification.permission === 'granted' && wanted() ? 'on' : 'off';
  if (!send || S.reminders !== 'on') return;
  remember('reminders', S.me.id);
  await register().catch(async e => {
    if (passing(e)) return; // tried again next time
    await new Promise(r => setTimeout(r, 5000)); // the phone's own notification service sometimes needs a second try
    await register().catch(e => { if (!passing(e)) { console.error(e); S.reminders = 'off'; } });
  });
}

/** Must run straight from a tap, or the phone does not show its question. step: shows how far it is, so that a member can tell where it got stuck. */
export async function turnOn(step) {
  step('Step 1 of 4: asking your phone');
  const answer = await within(Notification.requestPermission(), 60, 'Your phone is still waiting for an answer. Tap Allow, or allow notifications for Watch It in the settings of your phone, then try again.');
  if (answer !== 'granted') { await checkReminders(); throw new Error(answer === 'denied' ? 'This phone blocks notifications from Watch It. Allow them in its settings, then try again.' : 'Notifications stay off, because they were not allowed.'); }
  S.test = 'waiting'; clearTimeout(testTimer); // before sending, because it can arrive before the server has answered
  try { await register(true, step); } catch (e) { S.test = null; if (e.status === undefined) { console.error(e); throw new Error('This browser could not turn on reminders. Try again, or use Chrome or Safari.'); } throw e; }
  remember('reminders', S.me.id);
  if (S.test === 'waiting') testTimer = setTimeout(() => tested('lost'), 45000); // a late new address can take half a minute
  await checkReminders();
}

/** Whether the test notification really came: S.test is waiting, arrived or lost. The profile says what to do about it. */
let testTimer;
const tested = result => { clearTimeout(testTimer); S.test = result; dispatchEvent(new Event('tested')); };
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
  if (!e.data?.arrived || !S.test) return;
  if (e.data.problem) console.error(e.data.problem);
  tested('arrived');
});
export const testNote = () => ({ waiting: 'The test notification is on its way.',
  arrived: 'The test notification reached this phone. Do you not see it? Swipe down from the top of the screen. If it is not there, allow notifications for Watch It and for your browser in the settings of the phone, and turn off Do not disturb.',
  lost: 'The test notification has not reached this phone yet. Turn off battery saving for your browser, or switch between Wi-Fi and mobile data. Then send a test again.' })[S.test];
/** For signing out: nothing more arrives on this phone until this member signs in again. */
export async function pause() {
  const sub = able() && await current().catch(() => null);
  if (sub) await api('/me/push', { endpoint: sub.endpoint, off: true }).catch(() => {});
}

/** Asks each member once on each phone while someone waits for approval, and once more the first time they come into the app there. An iPhone can only do this once the app is installed. */
export async function offerReminders(changed) {
  const box = $('#notify'), id = S.me.id, waiting = S.me.status === 'pending', asked = waiting ? 'waitingAsked' : 'remindersAsked';
  if (S.reminders !== 'off' || has(asked, id)) return;
  await quietMoment();
  if (S.reminders !== 'off' || S.me?.id !== id || (S.me.status === 'pending') !== waiting || has(asked, id)) return; // turned on, signed out or approved meanwhile
  box.innerHTML = html`<header><img src="/icons/icon-192.png" alt="" width="56" height="56"><h2>Turn on notifications</h2></header><p>${waiting ? 'Hear right away when a coordinator has approved you. Once you are a member, you also get a reminder before your shifts.' : S.me.coordinator ? 'Hear about an SOS, reports and new members in your ward, and get a reminder before your shifts.' : 'Hear when someone in your ward sends an SOS, and get a reminder before your shifts.'} It also works when the app is closed.</p>
    <p class="hint">Your phone asks for permission next. Tap <b>Allow</b>.</p><p class="warn" role="alert" hidden></p><button class="primary big">Turn on</button><button class="quiet big">Not now</button>`;
  const [yes, no] = box.querySelectorAll('button'), problem = $('.warn', box);
  no.onclick = () => box.close();
  box.onclose = () => { remember(asked, id); if (S.me?.status === 'active') remember('remindersAsked', id); }; // approved while this was open: not twice in a row
  yes.onclick = async () => {
    yes.disabled = true; problem.hidden = true;
    try { await turnOn(text => { yes.textContent = text; }); box.close(); toast('Notifications are on. A test notification is on its way.'); }
    catch (e) { problem.textContent = e.message; problem.hidden = false; yes.disabled = false; yes.textContent = 'Try again'; no.textContent = 'Close'; }
    changed();
  };
  box.showModal();
}
export async function turnOff() {
  store.set('reminders', others('reminders', S.me.id));
  if (able()) {
    const sub = await current().catch(() => null);
    if (sub) { await api('/me/push', { endpoint: sub.endpoint, off: true }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  }
  await checkReminders();
}
