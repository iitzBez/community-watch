// Shift reminders on this phone, also while the app is closed. The server decides when to send them (server/push.js), sw.js shows them.
import { S, api, store, ApiError } from './core.js';
import { ios, installed } from './install.js';

const able = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!S.config?.pushKey;
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const same = (a, b) => !!a && new Uint8Array(a).join() === b.join();
const current = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;

async function register(test) {
  const key = bytes(S.config.pushKey), { pushManager } = await navigator.serviceWorker.ready;
  let sub = await pushManager.getSubscription();
  if (sub && !same(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = sub.toJSON();
  await api('/me/push', { endpoint, key: keys.p256dh, auth: keys.auth, test });
}

/** Looks up how things stand: on, off, blocked, install (an iPhone needs the app on its home screen first) or none. Keeps the server's copy up to date. */
export async function checkReminders(send = false) {
  S.reminders = !able() ? ios && !installed() ? 'install' : 'none' : Notification.permission === 'denied' ? 'blocked' : Notification.permission === 'granted' && store.get('reminders') ? 'on' : 'off';
  if (send && S.reminders === 'on') await register().catch(e => { if (e.status !== 0) { console.error(e); S.reminders = 'off'; } }); // without signal it is tried again next time
}

/** Must run straight from a tap, or the phone does not show its question. */
export async function turnOn() {
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') { await checkReminders(); throw new Error(answer === 'denied' ? 'This phone blocks notifications from Watch It. Allow them in its settings, then try again.' : 'Reminders stay off, because notifications were not allowed.'); }
  // The first time, the phone may need half a minute to reach its notification service.
  const slow = new Promise((_, no) => setTimeout(() => no(new ApiError('Your phone cannot reach its notification service right now. Check your connection and try again.', 0)), 60000));
  try { await Promise.race([register(true), slow]); } catch (e) { if (e.status === undefined) { console.error(e); throw new Error('This browser could not turn on reminders. Try again, or use Chrome or Safari.'); } throw e; }
  store.set('reminders', true);
  await checkReminders();
}
export async function turnOff() {
  store.set('reminders', null);
  if (able()) {
    const sub = await current().catch(() => null);
    if (sub) { await api('/me/push', { endpoint: sub.endpoint, off: true }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  }
  await checkReminders();
}
