// Notifications on members' phones, also when the app is closed: the browsers' own Web Push, which is free.
// Each message is encrypted for one phone (RFC 8291), so Google, Apple or Mozilla pass it on without reading it.
import { Fail, SLOT, EARLY, DAY, now, hhmm, short, text } from './util.js';
import { areas } from './areas.js';
import { TYPES } from './report-page.js';

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS push(endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, stamp TEXT NOT NULL, mac TEXT NOT NULL, key TEXT NOT NULL, auth TEXT NOT NULL, origin TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS ix_push_user ON push(user_id);
  CREATE TABLE IF NOT EXISTS approvals(coordinator TEXT NOT NULL, member TEXT NOT NULL, next INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(coordinator, member));
  CREATE TABLE IF NOT EXISTS decisions(member TEXT PRIMARY KEY, next INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS alerts(token TEXT NOT NULL, user_id TEXT NOT NULL, next INTEGER, told INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(token, user_id));`;
// The server calls these addresses, so only the browsers' own push services are accepted.
const SERVICES = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/;
const BEFORE = 30 * 60, LATE = 15 * 60; // a reminder half an hour before a shift, and one at the start that is still useful this much later
const MAX_PHONES = 5, BATCH = 5, ASKED = 3, ALERTED = 30; // the free plan allows 50 outgoing requests at a time, and Telegram needs some

const utf8 = s => new TextEncoder().encode(s);
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

// ---------------------------------------------------------------- the server's own key pair, which proves to the push services that messages come from here
/** Made once and kept sealed in the database. Phones are tied to it, so it must stay the same. */
export async function openKeys(w) {
  const name = w.vault ? 'push_sealed' : 'push', saved = n => w.one('SELECT value FROM settings WHERE name=?', n)?.value, sealed = saved('push_sealed'), plain = saved('push');
  let jwk = sealed ? await w.vault.unseal('push', sealed) : plain ? JSON.parse(plain) : null;
  if (!jwk) { const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])).privateKey); jwk = { kty, crv, x, y, d }; }
  if (!saved(name)) { w.all('INSERT INTO settings(name,value) VALUES(?,?)', name, w.vault ? await w.vault.seal('push', jwk) : JSON.stringify(jwk)); if (w.vault) w.all("DELETE FROM settings WHERE name='push'"); }
  return { open: b64(join(Uint8Array.of(4), unb64(jwk.x), unb64(jwk.y))), secret: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
}
async function permit(keys, endpoint, origin) {
  const part = o => b64(utf8(JSON.stringify(o))), body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: now() + 12 * 3600, sub: origin })}`;
  return `vapid t=${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.secret, utf8(body)))}, k=${keys.open}`;
}

// ---------------------------------------------------------------- encryption for one phone (RFC 8291 and 8188)
export async function encrypt(message, phoneKey, auth, own, salt = crypto.getRandomValues(new Uint8Array(16))) {
  own ??= await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']); // a new pair for every message
  const theirs = unb64(phoneKey), mine = new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey));
  const derive = async (secret, salt, info, length) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']), length * 8));
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, own.privateKey, 256);
  const secret = await derive(shared, unb64(auth), join(utf8('WebPush: info\0'), theirs, mine), 32);
  const key = await crypto.subtle.importKey('raw', await derive(secret, salt, utf8('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: await derive(secret, salt, utf8('Content-Encoding: nonce\0'), 12) }, key, join(utf8(message), Uint8Array.of(2)));
  return join(salt, Uint8Array.of(0, 0, 16, 0, mine.length), mine, new Uint8Array(sealed)); // 4096: the record size
}

// ---------------------------------------------------------------- phones
export async function subscribe(w, u, b, origin) {
  let url; try { url = new URL(text(b.endpoint)); } catch { /* refused below */ }
  const size = v => { try { return unb64(text(v)); } catch { return []; } }, key = size(b.key), auth = size(b.auth);
  if (url?.protocol !== 'https:' || url.port || !SERVICES.test(url.hostname) || url.href.length > 1000 || key.length !== 65 || key[0] !== 4 || auth.length !== 16) throw new Fail('This browser cannot receive reminders.');
  try { await crypto.subtle.importKey('raw', key, { name: 'ECDH', namedCurve: 'P-256' }, false, []); } catch { throw new Fail('This browser cannot receive reminders.'); }
  if (w.user(u.id)?.stamp !== u.stamp) throw new Fail('Please sign in.', 401); // may have changed meanwhile
  const known = w.one('SELECT 1 FROM push WHERE endpoint=? AND user_id=?', url.href, u.id);
  w.all(`INSERT INTO push(endpoint,user_id,stamp,mac,key,auth,origin,created) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, stamp=excluded.stamp, mac=excluded.mac, key=excluded.key, auth=excluded.auth, origin=excluded.origin, created=excluded.created`, url.href, u.id, u.stamp, u.mac, b64(key), b64(auth), origin, now());
  w.all('DELETE FROM push WHERE user_id=? AND endpoint NOT IN (SELECT endpoint FROM push WHERE user_id=? ORDER BY created DESC, rowid DESC LIMIT ?)', u.id, u.id, MAX_PHONES);
  w.schedule();
  return { known: !!known };
}
/** The phones that may still get messages: of active members, or with anyone also of those who are not members yet. Signing out other devices or a new password changes the stamp, which cuts off the rest. */
const phones = (w, user, anyone) => w.all(`SELECT p.* FROM push p JOIN users u ON u.id=p.user_id AND u.stamp=p.stamp WHERE p.user_id=? ${anyone ? '' : "AND u.status='active' AND u.temp IS NULL"}`, user);

/** Sends to every phone of a member. True when at least one push service took it, or when trying again is of no use. */
export async function notify(w, user, message, seconds, { only, anyone } = {}) {
  const results = await Promise.all(phones(w, user, anyone).filter(p => !only || p.endpoint === only).map(async p => {
    try {
      const r = await fetch(p.endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), body: await encrypt(JSON.stringify(message), p.key, p.auth),
        headers: { Authorization: await permit(w.push, p.endpoint, p.origin), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(seconds), Urgency: 'high' } }); // high wakes a sleeping phone
      if (r.ok) return 'sent';
      if (r.status === 404 || r.status === 410) { w.all('DELETE FROM push WHERE endpoint=? AND created=?', p.endpoint, p.created); return 'gone'; } // removed on the phone
      console.error(`A notification was refused: ${r.status} ${new URL(p.endpoint).hostname} ${(await r.text()).slice(0, 200)}`);
      return r.status === 429 || r.status >= 500 ? 'later' : 'refused';
    } catch (e) { console.error(`A notification was not sent. ${e.message}`); return 'later'; }
  }));
  return { sent: results.includes('sent'), retry: !results.includes('sent') && results.includes('later') };
}

// ---------------------------------------------------------------- new members who wait for approval
// approvals: which coordinator still has to be told about which member. A row stays until a push service took the message, or until nobody has to be told any more.
const TELL = `FROM approvals a JOIN users m ON m.id=a.member AND m.status IN ('pending','unverified') JOIN users c ON c.id=a.coordinator AND c.coordinator=1 AND c.status='active' AND c.temp IS NULL AND c.area=m.area
  WHERE EXISTS(SELECT 1 FROM push p WHERE p.user_id=c.id AND p.stamp=c.stamp)`;

const AWAY = 10 * 60; // most people do the location check right after signing up, so coordinators hear about someone without it only after this

/** Call after signing up, and when a member starts to wait for approval. Tells every coordinator who lives in the ward, and nobody elsewhere, also those who turn on notifications only later. */
export function askApproval(w, u) {
  w.all(`DELETE FROM approvals WHERE member NOT IN (SELECT id FROM users WHERE status IN ('pending','unverified')) OR coordinator NOT IN (SELECT id FROM users WHERE coordinator=1 AND status='active')`);
  const to = w.coordinators(u.area);
  for (const id of to) w.all('INSERT OR REPLACE INTO approvals(coordinator,member,next) VALUES(?,?,?)', id, u.id, now() + (u.status === 'pending' ? 0 : AWAY));
  if (u.status === 'pending') w.send([...to, ...w.viewers(u.area)], 'waiting', short(u), u.area); // for apps that are open
  w.schedule();
}
export const nextApproval = w => Math.max(w.tellAgain ?? 0, Math.min(w.one(`SELECT MIN(a.next) t ${TELL}`).t ?? Infinity, w.one('SELECT MIN(next) t FROM decisions').t ?? Infinity));

export async function tellCoordinators(w) {
  if ((w.tellAgain ?? 0) > now()) return;
  w.tellAgain = 0;
  const due = w.all(`SELECT a.*, m.status='unverified' away ${TELL} AND a.next<=? ORDER BY a.next, m.gps_at`, now());
  await Promise.all(Object.values(Object.groupBy(due, a => `${a.coordinator} ${a.away}`)).slice(0, ASKED).map(async mine => {
    const id = mine[0].coordinator, away = !!mine[0].away;
    // Without the location check only those not told about yet count, because some never finish signing up.
    const waiting = away ? mine.map(a => ({ id: a.member })).reverse() : w.all("SELECT id FROM users WHERE area=? AND status='pending' ORDER BY gps_at DESC, rowid DESC", w.user(id).area), newest = short(w.user(waiting[0].id));
    const set = (a, change, ...values) => w.all(`${change} WHERE coordinator=? AND member=? AND next=?`, ...values, id, a.member, a.next);
    const later = now() + 600;
    for (const a of mine) { set(a, 'UPDATE approvals SET next=?', later); a.next = later; } // tried again if the server stops halfway
    // One notification that always shows the latest: a newer one replaces it on the phone.
    const { retry } = await notify(w, id, away ? { title: 'Signed up without the GPS check', body: `${waiting.length === 1 ? `${newest} has` : `${newest} and ${waiting.length - 1} more have`} not done the check at home. Tap to see if you can approve them.`, tag: 'away' } : { ...waiting.length === 1 ? { title: 'New member waiting for approval', body: `${newest} wants to join the watch. Tap to check and approve.` }
      : { title: `${waiting.length} members are waiting for approval`, body: `The newest is ${newest}. Tap to check and approve.` }, tag: 'approval' }, 7 * DAY);
    for (const a of mine) if (retry) set(a, 'UPDATE approvals SET next=?, tries=tries+1', now() + Math.min(3600, 60 * 2 ** Math.min(a.tries, 6))); else set(a, 'DELETE FROM approvals');
  }));
}

/** Call when a coordinator has approved or rejected someone. A row stays until a push service took the message. */
export function tellDecision(w, id) {
  w.all('INSERT OR REPLACE INTO decisions(member,next) VALUES(?,?)', id, now());
  w.schedule();
}
export async function tellMembers(w) {
  if ((w.tellAgain ?? 0) > now()) return;
  await Promise.all(w.all('SELECT * FROM decisions WHERE next<=? ORDER BY next LIMIT ?', now(), BATCH).map(async d => {
    const u = w.user(d.member), later = now() + 600, row = (change, ...values) => w.all(`${change} WHERE member=? AND next=?`, ...values, d.member, later);
    // What counts is how things stand now, for example when a rejection was corrected right away.
    const message = u && { active: { title: 'You are approved', body: `Welcome to the watch of ${areas.get(u.area).file.name}. Tap to open Watch It and choose a section.` },
      rejected: { title: 'You were not approved', body: 'Speak to your watch coordinator if you think this is a mistake.' } }[u.status];
    if (!message) return w.all('DELETE FROM decisions WHERE member=?', d.member);
    w.all('UPDATE decisions SET next=? WHERE member=?', later, d.member); // tried again if the server stops halfway
    const { retry } = await notify(w, u.id, { ...message, tag: 'decision' }, 7 * DAY, { anyone: true });
    if (retry && d.tries < 30) row('UPDATE decisions SET next=?, tries=tries+1', now() + Math.min(3600, 60 * 2 ** Math.min(d.tries, 6))); else row('DELETE FROM decisions');
  }));
}

// ---------------------------------------------------------------- SOS and incidents
// alerts: who has to be told about which incident. next: when, or null once a push service took the message. The row then stays,
// because whoever heard about an SOS also has to hear that it is over.
const LIFE = { sos: 3600, report: 12 * 3600 }; // an alert that could not be delivered for this long is of no use any more

/** Call for every new incident. An SOS goes to all members of the ward, anything else only to its coordinators, and never to the reporter. */
export function alertWard(w, u, token, type) {
  w.all('DELETE FROM alerts WHERE token NOT IN (SELECT token FROM incidents WHERE created>?)', now() - DAY);
  w.all(`INSERT OR IGNORE INTO alerts(token,user_id,next) SELECT ?, u.id, ? FROM users u WHERE u.area=? AND u.id<>? AND u.status='active' AND u.temp IS NULL AND (u.coordinator=1 OR ?)
    AND EXISTS(SELECT 1 FROM push p WHERE p.user_id=u.id AND p.stamp=u.stamp)`, token, now(), u.area, u.id, type === 'emergency' ? 1 : 0);
  w.schedule();
}
/** Call when an incident is closed. by: who closed it, and so knows already. */
export function endAlert(w, token, type, by) {
  w.all('DELETE FROM alerts WHERE token=? AND (told=0 OR user_id=? OR ?)', token, by, type === 'emergency' ? 0 : 1);
  w.all('UPDATE alerts SET next=?, tries=0 WHERE token=?', now(), token);
  w.schedule();
}
export const nextAlert = w => w.one('SELECT MIN(next) t FROM alerts').t ?? Infinity;

/** Sends the alerts that are due, those about an SOS first. What does not fit in one go follows a second later. */
export async function sendAlerts(w) {
  w.all('DELETE FROM alerts WHERE token NOT IN (SELECT token FROM incidents) OR user_id NOT IN (SELECT id FROM users)');
  const due = w.all(`SELECT a.*, i.type, i.street, i.section_id, i.area, i.user_id reporter, i.created, i.closed, i.lat, u.area home, u.coordinator, (SELECT COUNT(*) FROM push p WHERE p.user_id=u.id AND p.stamp=u.stamp) phones
    FROM alerts a JOIN incidents i ON i.token=a.token JOIN users u ON u.id=a.user_id WHERE a.next<=? ORDER BY i.type='emergency' DESC, u.coordinator DESC, a.next LIMIT ?`, now(), ALERTED);
  let phones = 0;
  await Promise.all(due.filter(a => (phones += a.phones) <= ALERTED).map(async a => {
    const sos = a.type === 'emergency', drop = () => w.all('DELETE FROM alerts WHERE token=? AND user_id=?', a.token, a.user_id), left = (a.closed ?? a.created) + (sos ? LIFE.sos : LIFE.report) - now();
    if (left <= 0 || a.home !== a.area || !sos && (!a.coordinator || a.closed)) return drop(); // too late, or no longer theirs
    const claimed = now() + 60; // tried again if the server stops halfway
    w.all('UPDATE alerts SET next=?, told=1 WHERE token=? AND user_id=?', claimed, a.token, a.user_id);
    const { file, sections } = areas.get(a.area), by = short(w.user(a.reporter)), place = [a.street, sections.get(a.section_id)?.name].filter(Boolean).join(', ') || file.name;
    const { retry } = await notify(w, a.user_id, { ...sos && a.closed ? { title: 'The SOS is over', body: `${by}, ${place}. Closed at ${hhmm(a.closed)}.` }
      : sos ? { title: 'SOS: help needed now', body: `${by}, ${place}. ${a.lat === null ? 'Tap to open Watch It.' : 'Tap to see where.'}`, urgent: true }
        : { title: TYPES[a.type], body: `${place}. Reported by ${by} at ${hhmm(a.created)}. Tap to see the report.` }, tag: `incident-${a.token}`, incident: a.token }, left);
    // Only when nothing changed meanwhile: an SOS can be closed while its alert is on the way.
    const set = (change, ...values) => w.all(`${change} WHERE token=? AND user_id=? AND next=?`, ...values, a.token, a.user_id, claimed);
    if (retry) set('UPDATE alerts SET next=?, told=?, tries=tries+1', now() + Math.min(600, 15 * 2 ** Math.min(a.tries, 6)), a.closed ? 1 : 0);
    else if (sos && !a.closed) set('UPDATE alerts SET next=NULL'); else set('DELETE FROM alerts');
  }));
}

// ---------------------------------------------------------------- shift reminders
// bookings.reminded: 1 = told beforehand, 2 = told at the start. Back-to-back bookings in one section are one shift.
const upcoming = w => w.all(`SELECT b.* FROM bookings b WHERE b.start>? AND b.start<=? AND b.reminded<2 AND EXISTS(SELECT 1 FROM push p JOIN users u ON u.id=p.user_id AND u.stamp=p.stamp WHERE p.user_id=b.user_id AND u.status='active' AND u.temp IS NULL)
  AND NOT EXISTS(SELECT 1 FROM bookings e WHERE e.user_id=b.user_id AND e.section_id=b.section_id AND e.start=b.start-${SLOT}) ORDER BY b.start, b.id`, now() - LATE, now() + 60 * 86400);
const dueAt = b => b.reminded === 0 && now() < b.start ? b.start - BEFORE : b.start;

/** When the server must wake up for the next reminder. */
export const nextReminder = w => Math.max(w.remindAgain ?? 0, Math.min(Infinity, ...upcoming(w).map(dueAt)));

export async function remind(w) {
  if ((w.remindAgain ?? 0) > now()) return;
  w.remindAgain = 0;
  await Promise.all(upcoming(w).filter(b => dueAt(b) <= now()).slice(0, BATCH).map(async b => {
    const started = now() >= b.start, section = areas.get(w.user(b.user_id).area).sections.get(b.section_id).name;
    w.all('UPDATE bookings SET reminded=? WHERE id=?', started ? 2 : 1, b.id); // before sending, so that nothing goes out twice
    if (started && w.onDuty(b.user_id)?.patrol.section_id === b.section_id) return;
    let end = b.start; while (w.one('SELECT 1 FROM bookings WHERE user_id=? AND section_id=? AND start=?', b.user_id, b.section_id, end)) end += SLOT;
    const minutes = Math.ceil((b.start - now()) / 60), hours = `${hhmm(b.start)} to ${hhmm(end)}`;
    const message = started ? { title: 'Your shift has started', body: `${section}, ${hours}. Go to your section and check in.` }
      : { title: `Your shift starts in ${minutes} min`, body: `${section}, ${hours}. ${b.start - now() > EARLY ? `You can check in from ${hhmm(b.start - EARLY)}.` : 'You can check in now.'}` };
    const { retry } = await notify(w, b.user_id, { ...message, tag: 'shift' }, started ? LATE : b.start - now());
    if (retry) { w.all('UPDATE bookings SET reminded=? WHERE id=?', b.reminded, b.id); w.remindAgain = now() + 60; }
  }));
}
