// Sends incident reports to the Telegram group of the ward, through that ward's own bot. The bot's token is a Cloudflare secret with
// province, city and ward in its name, such as TELEGRAM_TOKEN_GAUTENG_PTA_WARD42 (see "secret" in areas.js).
// Everything waits in the table "outgoing" until Telegram confirms it, so a restart or an outage loses nothing.
import { areas } from './areas.js';
import { TYPES } from './report-page.js';
import { DAY, Fail, now, hhmm, randomWord } from './util.js';

export const SCHEMA = `CREATE TABLE IF NOT EXISTS outgoing(
  id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT, delay INTEGER NOT NULL DEFAULT 0, age INTEGER NOT NULL DEFAULT 0, placed INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL, created INTEGER NOT NULL)`;
const CODE_LIFE = 900;

// ---------------------------------------------------------------- settings
const read = (w, name) => JSON.parse(w.one('SELECT value FROM settings WHERE name=?', name)?.value ?? 'null');
const write = (w, name, value) => w.all('INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, JSON.stringify(value));
const forget = (w, name) => w.all('DELETE FROM settings WHERE name=?', name);
const FIRST = 'w42'; // this ward's token was saved as TELEGRAM_TOKEN before there were more wards, and that name still works for it
const botToken = (w, area) => (w.env[areas.get(area).secret] || area === FIRST && w.env.TELEGRAM_TOKEN || '').trim();
/** The group that gets the reports of an area: { chat, title, origin, problem }, or null. */
export const group = (w, area) => botToken(w, area) ? read(w, `telegram ${area}`) : null;

// ---------------------------------------------------------------- talking to Telegram
/** Errors never contain the address, because the token is part of it. */
async function call(w, area, method, fields = {}, photo) {
  const fail = (message, more) => Object.assign(new Error(message), more);
  const bot = botToken(w, area), { secret } = areas.get(area);
  if (!/^\d+:[\w-]{30,}$/.test(bot)) throw fail(`${secret} in Cloudflare is missing or incomplete.`);
  let body, headers;
  if (photo) {
    body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    body.append('photo', new Blob([photo.data], { type: photo.type }), 'photo.jpg');
  } else { body = JSON.stringify(fields); headers = { 'Content-Type': 'application/json' }; }
  let data;
  try { data = await (await fetch(`https://api.telegram.org/bot${bot}/${method}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) })).json(); }
  catch { throw fail('Telegram could not be reached.'); }
  if (data.ok) return data.result;
  throw fail(data.error_code === 401 || data.error_code === 404 ? `Telegram does not accept the token in ${secret}.` : `Telegram answered: ${data.description}`,
    { code: data.error_code, after: data.parameters?.retry_after, moved: data.parameters?.migrate_to_chat_id });
}
const asFail = e => { throw new Fail(e.message, 409); };

// ---------------------------------------------------------------- connecting a group, by a coordinator
/** Makes a link with a one-time code. Only a chat where that code is sent can become the group. */
export async function startLink(w, area) {
  const bot = await call(w, area, 'getMe').catch(asFail), code = randomWord(24);
  write(w, `telegram-code ${area}`, { code, until: now() + CODE_LIFE });
  return { bot: bot.username, group: `https://t.me/${bot.username}?startgroup=${code}`, me: `https://t.me/${bot.username}?start=${code}`, command: `/start@${bot.username} ${code}` };
}
export async function finishLink(w, area, origin) {
  const updates = await call(w, area, 'getUpdates', { limit: 100, allowed_updates: ['message'] }).catch(asFail);
  const wanted = read(w, `telegram-code ${area}`); // read after waiting: it may have been used meanwhile
  if (!wanted || wanted.until < now()) throw new Fail('That link has expired. Start again.', 409);
  const found = updates.find(u => /^\/start(?:@\w+)?\s+(\S+)$/.exec(u.message?.text ?? '')?.[1] === wanted.code);
  if (found || updates.length === 100) await call(w, area, 'getUpdates', { offset: updates.at(-1).update_id + 1, limit: 1, allowed_updates: ['message'] }).catch(() => {}); // clears what was read
  if (!found) throw new Fail('The bot has not heard from your group yet. Finish the step in Telegram, wait a few seconds and try again.', 409);
  const chat = found.message.chat, title = chat.title ?? chat.first_name ?? 'Telegram';
  await call(w, area, 'sendMessage', { chat_id: chat.id, text: `Connected. Incident reports and SOS alerts from ${areas.get(area).file.name} community watch now arrive here.` }).catch(asFail);
  write(w, `telegram ${area}`, { chat: chat.id, title, origin });
  forget(w, `telegram-code ${area}`);
}
export function unlink(w, area) {
  forget(w, `telegram ${area}`); forget(w, `telegram-code ${area}`);
  w.all('DELETE FROM outgoing WHERE token IN (SELECT token FROM incidents WHERE area=?)', area);
}
export const linkState = (w, area) => { const g = group(w, area); return { token: !!botToken(w, area), secret: areas.get(area).secret, title: g?.title ?? null, problem: g?.problem ?? null }; };

// ---------------------------------------------------------------- the queue
const seconds = v => Number.isFinite(v) ? Math.min(Math.max(Math.round(v), 0), 30 * DAY) : 0;
/** kind is report, photo (ref: photo id) or closed (ref: member id, only for an SOS). Does nothing while no group is connected. */
export function enqueue(w, area, token, kind, { ref = null, delay, age, placed } = {}) {
  if (!group(w, area)) return;
  w.all('INSERT INTO outgoing(token,kind,ref,delay,age,placed,next,created) VALUES(?,?,?,?,?,?,?,?)', token, kind, ref, seconds(delay), seconds(age), placed === true ? 1 : 0, now(), now());
  w.schedule(); // the alarm takes over if the server stops before the message is out
  w.ctx.waitUntil(w.deliver());
}
export const waiting = (w, token) => !!w.one("SELECT 1 FROM outgoing WHERE token=? AND kind='report'", token);

/** Sends everything that is due. Reports go before photos, and a photo waits for its own report. */
export async function sendDue(w) {
  const due = () => w.one(`SELECT * FROM outgoing o WHERE next<=? AND (kind='report' OR NOT EXISTS(SELECT 1 FROM outgoing r WHERE r.token=o.token AND r.kind='report')) ORDER BY kind<>'report', id LIMIT 1`, now());
  for (let m; (m = due());) {
    const done = () => w.all('DELETE FROM outgoing WHERE id=?', m.id);
    const i = w.one('SELECT * FROM incidents WHERE token=?', m.token), name = i && `telegram ${i.area}`, g = i && group(w, i.area);
    if (!i || !g || m.kind === 'closed' && i.type !== 'emergency') { done(); continue; }
    try {
      const sent = await sendOne(w, m, i, g);
      done();
      if (m.kind === 'report') w.all('UPDATE incidents SET sent=?, sent_chat=?, sent_message=? WHERE token=?', now(), String(g.chat), sent.message_id, m.token);
      const current = read(w, name);
      if (current?.problem) { delete current.problem; write(w, name, current); }
    } catch (e) {
      const current = read(w, name);
      if (current && e.moved) { write(w, name, { ...current, chat: e.moved }); continue; } // Telegram gives a group a new number when it grows
      console.error(`Not sent to Telegram (${m.kind}, try ${m.tries + 1}). ${e.message}`);
      if (current && !e.after && m.kind === 'report') write(w, name, { ...current, problem: e.message });
      if (now() - m.created > DAY || m.kind !== 'report' && e.code === 400 && m.tries >= 2) { done(); continue; }
      w.all('UPDATE outgoing SET tries=tries+1, next=? WHERE id=?', now() + Math.min(300, 5 * 2 ** Math.min(m.tries, 6)), m.id);
      if (e.after) w.all('UPDATE outgoing SET next=MAX(next,?) WHERE token IN (SELECT token FROM incidents WHERE area=?)', now() + e.after, i.area); // too many messages at once: everything of this ward waits
    }
  }
}

const E = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
function sendOne(w, m, i, g) {
  const reply = i.sent_message && i.sent_chat === String(g.chat) ? { reply_parameters: { message_id: i.sent_message, allow_sending_without_reply: true } } : {};
  if (m.kind === 'photo') {
    const photo = w.one('SELECT p.type, d.data FROM photos p JOIN photo_data d ON d.id=p.id WHERE p.id=?', m.ref);
    return photo ? call(w, i.area, 'sendPhoto', { chat_id: g.chat, disable_notification: true, ...reply }, photo) : null;
  }
  if (m.kind === 'closed') return call(w, i.area, 'sendMessage', { chat_id: g.chat, text: closedText(w, m, i), parse_mode: 'HTML', ...reply });
  const text = reportText(w, m, i);
  const links = [i.lat != null && { text: '📍 Get directions', url: `https://www.google.com/maps/dir/?api=1&destination=${i.lat.toFixed(6)},${i.lon.toFixed(6)}` }, { text: '📄 Open report', url: `${g.origin}/i/${i.token}` }].filter(Boolean);
  return call(w, i.area, 'sendMessage', { chat_id: g.chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...reply, reply_markup: { inline_keyboard: links.map(l => [l]) } });
}
function reportText(w, m, i) {
  const u = w.people.get(i.user_id), who = `${u.first} ${u.last}`, sos = i.type === 'emergency', area = areas.get(i.area), duty = w.onDuty(i.user_id), min = s => Math.round(s / 60);
  const where = i.lat == null ? 'Location: not available' : m.placed ? 'Location: pin placed by the reporter'
    : m.age > 120 ? `Location: last known, from ${min(m.age)} min before the report` : `Location: where the reporter was, accurate to ${Math.round(i.accuracy ?? 0)} m`;
  return paragraphs([[
    sos ? `🚨 <b>SOS: ${E(who)} is in danger and needs help now</b>` : `<b>${E(TYPES[i.type])}</b>${i.in_progress ? ' - happening now' : ''}`
  ], [
    sos && `Call: ${E(u.phone)}`, // a bot hides the sender's number, and someone in danger must be reachable
  ], [
    m.delay > 120 && `<b>Late: reported ${min(m.delay)} min before this message, the phone had no signal</b>`
  ], [
    `${E(area.file.name)}, ${hhmm(i.created - m.delay)}`, i.weapons && '<b>Weapons seen</b>'
  ], [!!i.text && E(i.text)], [
    i.people && `People: ${E(i.people)}`, i.vehicle && `Vehicle: ${E(i.vehicle)}`, i.direction && `Heading: ${E(i.direction)}`
  ], [
    i.street && `Street: ${E(i.street)}`, i.section_id && `Section: ${E(area.sections.get(i.section_id)?.name)}`
  ], [where], [
    !sos && `From: ${E(who)}`, duty && `On patrol in ${E(area.sections.get(duty.patrol.section_id).name)}`
  ]]);
}
/** Tells the group that an SOS is over, so that nobody keeps coming to help. Other incidents close without a message. */
function closedText(w, m, i) {
  const u = w.people.get(i.user_id), by = w.people.get(m.ref);
  return paragraphs([[`✅ <b>SOS closed: ${E(`${u.first} ${u.last}`)}</b>`], [i.outcome && E(i.outcome)], [by && `Closed by ${E(`${by.first} ${by.last}`)}, ${hhmm(i.closed)}`]]);
}
/** A blank line between the parts, so that the message is easy to read on a phone. */
const paragraphs = parts => parts.map(lines => lines.filter(x => typeof x === 'string').join('\n')).filter(Boolean).join('\n\n');
