// Shift reminders on this phone, also while the app is closed. The server decides when to send them (server/push.js), sw.js shows them.
import { S, $, api, html, store, toast, ApiError } from './core.js';
import { ios, installed, samsung, quietMoment } from './install.js';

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
}), 60, LOST);

/** test: also send a test notification. fresh: throw away the phone's address and ask for a new one. Resolves to true when the address is new. */
async function register(test, step = () => {}, fresh = false) {
  step('Step 2 of 4: starting');
  const key = bytes(S.config.pushKey), { pushManager } = await within(navigator.serviceWorker.ready, 15, 'Watch It is still loading on this phone. Close the app, open it again and try once more.');
  let sub = await within(pushManager.getSubscription(), 8, LOST).catch(() => null);
  if (sub && (fresh || !same(sub.options.applicationServerKey, key))) { await within(sub.unsubscribe(), 8, LOST).catch(() => {}); sub = null; }
  const isNew = !sub;
  sub ??= await subscribe(pushManager, { userVisibleOnly: true, applicationServerKey: key }, step);
  step('Step 4 of 4: sending a test');
  const { endpoint, keys } = sub.toJSON();
  await within(api('/me/push', { endpoint, key: keys.p256dh, auth: keys.auth, test }), 25, 'Watch It did not answer. Check your connection and try again.');
  const before = store.get('pushAddress');
  store.set('pushAddress', endpoint);
  if (before && before !== endpoint) await api('/me/push', { endpoint: before, off: true }).catch(() => {}); // no longer used by this phone
  return isNew;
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
  let isNew; testFrom = Date.now(); problem = null;
  try { isNew = await register(true, step); } catch (e) { S.test = null; if (e.status === undefined) { console.error(e); throw new Error('This browser could not turn on reminders. Try again, or use Chrome or Safari.'); } throw e; }
  remember('reminders', S.me.id);
  if (S.test === 'waiting') testTimer = isNew ? setTimeout(lost, 45000) : setTimeout(renew, 15000); // a late new address can take half a minute
  await checkReminders();
}

/** Whether the test notification really came: S.test is waiting, renewing, arrived, hidden or lost. The profile says what to do about it. */
let testTimer, testFrom, problem;
let testTook;
const tested = result => { clearTimeout(testTimer); S.test = result; testTook = ['arrived', 'hidden'].includes(result) && Math.max(1, Math.round((Date.now() - testFrom) / 1000)); dispatchEvent(new Event('tested')); };
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
  if (!e.data?.arrived || !S.test) return;
  problem = e.data.problem;
  tested(e.data.shown ? 'arrived' : 'hidden');
});
/** The push service takes messages for an address that no longer works without saying so. So when nothing comes, the phone gets a new address and one more test. */
async function renew() {
  tested('renewing');
  for (let tries = 1; ; tries++) try { await register(true, undefined, true); break; } catch (e) { // a new address is sometimes refused at first
    console.error(e);
    if (S.test !== 'renewing') return;
    if (tries === 3) return lost();
    await new Promise(r => setTimeout(r, 4000));
  }
  if (S.test === 'renewing') testTimer = setTimeout(lost, 45000);
}
/** Nothing came. A notification made on the phone itself then shows whether the phone hides them or does not receive them. */
async function lost() {
  tested('lost');
  try { await (await navigator.serviceWorker.ready).showNotification('Direct test', { body: 'Your phone can show notifications from Watch It.', tag: 'direct', icon: '/icons/icon-192.png', vibrate: [300, 150, 300] }); } catch (e) { console.error(e); }
}
/** One line to read out or send as a screenshot when someone needs help. */
const details = () => {
  const ua = navigator.userAgent, browser = /SamsungBrowser\/\d+|Firefox\/\d+|EdgA?\/\d+|Chrome\/\d+|Version\/\d+/.exec(ua)?.[0] ?? 'unknown browser';
  let service = 'no address'; try { service = new URL(store.get('pushAddress')).hostname; } catch { /* none yet */ }
  return `${browser}, ${installed() ? 'installed' : 'in the browser'}, ${service}${testTook ? `, ${testTook} s` : ''}${problem ? `, ${problem}` : ''}`;
};
export const testNote = () => S.test && html`${NOTES[S.test]}${['arrived', 'hidden', 'lost'].includes(S.test) && html`<br>For help, send a screenshot of this: ${S.test}, ${details()}.`}`;
const NOTES = { waiting: 'The test notification is on its way.',
  arrived: 'The test notification reached this phone. Do you not see it? Swipe down from the top of the screen. If it is not there, allow notifications for Watch It and for your browser in the settings of the phone, and turn off Do not disturb.',
  hidden: 'The test notification reached this phone, but the phone did not show it. Allow notifications for Watch It and for your browser in the settings of the phone, then send a test again.',
  renewing: 'The test did not come, so this phone is getting a new address and one more test. Keep the app open for a minute.',
  lost: 'The test did not reach this phone, also not with a new address. A notification called "Direct test" was just made on the phone itself. If you see that one, your phone shows notifications but does not receive them: turn off battery saving and any VPN or ad blocker, and switch between Wi-Fi and mobile data. If you do not see it, your phone hides them: allow notifications for Watch It and for your browser in its settings, and turn off Do not disturb.' };

/** For signing out: nothing more arrives on this phone until this member signs in again. */
export async function pause() {
  const sub = able() && await current().catch(() => null);
  if (sub) await api('/me/push', { endpoint: sub.endpoint, off: true }).catch(() => {});
}

/** Asks each member once on each phone while someone waits for approval, and once more the first time they come into the app there. An iPhone can only do this once the app is installed. */
export async function offerReminders(changed) {
  const box = $('#notify'), id = S.me.id, waiting = S.me.status === 'pending', asked = waiting ? 'waitingAsked' : 'remindersAsked';
  if (samsung || S.reminders !== 'off' || has(asked, id)) return; // Samsung Browser: install.js sends them to Chrome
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
