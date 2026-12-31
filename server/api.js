// Everything the app asks for over /api, plus the public report page under /i.
import { areas, wardsIn, findWard } from './areas.js';
import { reportPage, TYPES } from './report-page.js';
import * as telegram from './telegram.js';
import * as push from './push.js';
import { forecast } from './weather.js';
import { shiftFile } from './calendar.js';
import { history } from './history.js';
import { badge, leaderboard } from './badges.js';
import * as issues from './issues.js';
import { Fail, SLOT, EARLY, GRACE, DAY, now, slotOf, startOfDay, hhmm, notFound, short, metres, text, clip, validFix, phone, network, goodPassword, randomHex, randomWord, sameText, sign } from './util.js';

const TOKEN = /^[0-9a-f]{32}$/, SESSION = 30 * DAY, REPORT_LIFE = 30 * DAY;
const MAX_REPORTS = 40, MAX_PHOTOS = 80;      // per member per day, so one account cannot flood the watch or fill the storage
const TEMPORARY = 3 * DAY;                    // how long a password handed out by a coordinator works
const MAX_PHOTO = 1900 * 1024;                // phones shrink photos to well under this
const MAX_DATABASE = 900 * 1024 * 1024;       // the free plan stops all saving at 1 GB, so photos stop first

// ---------------------------------------------------------------- sign-in cookie
const cookie = (request, value, age) => `watch=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
async function signIn(w, request, u, body) {
  const expires = now() + SESSION;
  return Response.json(body, { headers: { 'Set-Cookie': cookie(request, `${u.id}.${expires}.${await sign(w.secret, `${u.id}.${expires}.${u.stamp}`)}`, SESSION) } });
}
const signOut = request => Response.json({}, { headers: { 'Set-Cookie': cookie(request, '', 0) } });

/** The signed-in member, loaded fresh every time, so a suspension takes effect at once. */
export async function member(w, request, { active = true, coordinator = false } = {}) {
  const [id, expires, mac] = (/(?:^|;\s*)watch=([^;]*)/.exec(request.headers.get('Cookie') ?? '')?.[1] ?? '').split('.');
  const claimed = id && mac && +expires > now() ? w.user(id) : null;
  const valid = claimed && await sameText(mac, await sign(w.secret, `${id}.${expires}.${claimed.stamp}`));
  const u = valid && !w.one('SELECT 1 FROM revoked WHERE mac=?', mac) ? w.user(id) : null; // read again: it may have changed while the signature was checked
  if (!u || u.stamp !== claimed.stamp) throw new Fail('Please sign in.', 401);
  if (active && u.temp) throw new Fail('Choose your own password first.', 403);
  if (active && u.status !== 'active') throw new Fail('Your membership is not active yet.', 403);
  if (coordinator && !u.coordinator) throw new Fail('Only coordinators can do this.', 403);
  u.expires = +expires; u.mac = mac;
  return u;
}

/** For the most damaging actions a sign-in alone is not enough, so someone holding an unlocked phone cannot do them. */
async function confirm(w, u, password, message) {
  const key = `confirm ${u.id}`;
  if (w.tries(key) >= 8) throw new Fail('Too many wrong passwords. Try again in 15 minutes.', 429);
  w.addTry(key, 900, true);
  if (!await w.checkPassword(u, password)) throw new Fail(message);
  w.all('DELETE FROM tries WHERE name=?', key);
}
const visitor = (w, request) => w.lookup(network(request.headers.get('CF-Connecting-IP')));

const setting = (w, name) => Number(w.env[name]);
/** The setup code makes the very first coordinator. After that coordinators make others, in every ward. */
const setupOpen = w => !!w.env.SETUP_CODE && !w.one('SELECT 1 FROM users WHERE coordinator=1 LIMIT 1');
const CHANGED = 1798300000; // since then coordinators work in all wards. Members from before get to see that once.
const area = u => areas.get(u.area);
const known = (u, section) => { if (!area(u).sections.has(section)) throw notFound(); return section; };
const mySections = (w, user) => w.all('SELECT section_id FROM members WHERE user_id=?', user).map(m => m.section_id);
const meDto = (w, u) => ({ id: u.id, area: u.area, first: u.first, last: u.last, name: short(u), phone: u.phone, house: u.house, street: u.street, status: u.status, pin: u.temp ? null : w.pin(u), coordinator: !!u.coordinator, mustChange: !!u.temp, sections: mySections(w, u.id), notice: u.created < CHANGED, patrols: u.walks, badge: badge(u.walks),
  telegram: u.status === 'active' && !u.temp ? telegram.group(w, u.area)?.title ?? null : null }); // where reports go
/** Deletes a member with everything that is theirs. Used by members themselves and by coordinators. */
function removeMember(w, u) {
  w.endPatrol(u.id);
  w.ctx.storage.transactionSync(() => {
    w.all('DELETE FROM outgoing WHERE token IN (SELECT token FROM incidents WHERE user_id=?)', u.id);
    for (const { id } of w.all('SELECT id FROM photos WHERE user_id=? OR token IN (SELECT token FROM incidents WHERE user_id=?)', u.id, u.id)) w.deletePhoto(id);
    for (const table of ['members', 'bookings', 'patrols', 'incidents', 'push', 'alerts']) w.all(`DELETE FROM ${table} WHERE user_id=?`, u.id);
    w.all('DELETE FROM decisions WHERE member=?', u.id);
    w.all('DELETE FROM users WHERE id=?', u.id);
  });
  w.people.delete(u.id);
  w.disconnect(u.id);
  w.sendArea(u.area, 'bookings');
}
/** To another ward, by a coordinator, who has checked the new address. Patrols, badges and reports stay; sections and coming shifts belong to the old ward and go. */
function moveMember(w, u, m, to, details, c, match) {
  const from = m.area;
  w.endPatrol(m.id);
  w.ctx.storage.transactionSync(() => {
    w.all('DELETE FROM members WHERE user_id=?', m.id);
    w.all('DELETE FROM bookings WHERE user_id=? AND start>?', m.id, now() - SLOT);
    w.all('UPDATE users SET area=?, house=?, street=?, sealed=?, street_listed=?, gps_distance=NULL, gps_accuracy=NULL, gps_at=NULL WHERE id=?', to, c.house, c.street, c.sealed, match ? 1 : 0, m.id);
    w.audit(u.id, m.id, 'move-out', from);
    w.audit(u.id, m.id, 'move-in', to);
  });
  w.people.set(m.id, details);
  w.setPlace(m.id, { area: to });
  w.sendArea(from, 'bookings');
  w.send([m.id], 'me');
  if (['pending', 'unverified'].includes(m.status)) push.askApproval(w, w.user(m.id));
  return {};
}
const dutyDto = (w, d) => ({ user: d.patrol.user_id, name: d.name, badge: w.badge(d.patrol.user_id), section: d.patrol.section_id, started: d.patrol.started, ends: d.patrol.ends, shiftEnds: d.patrol.ends - GRACE });
function goodFix(w, f) {
  if (!validFix(f)) throw new Fail('Your phone sent an invalid location. Try again.');
  if (f.accuracy > setting(w, 'MAX_GPS_ACCURACY_METRES')) throw new Fail(`Your GPS is only accurate to ${Math.round(f.accuracy)} m. Go outside, wait a few seconds and try again.`);
  return f;
}

/** When a patrol stops by itself: a while after the unbroken run of bookings in this section that includes the given slot. */
function runEnd(w, user, section, slot) {
  const starts = new Set(w.all('SELECT start FROM bookings WHERE user_id=? AND section_id=? AND start>=?', user, section, slot).map(b => b.start));
  while (starts.has(slot)) slot += SLOT;
  return slot + GRACE;
}
/** Keeps a running patrol's end time in step when the member books or cancels a following half hour. */
function updateEnd(w, user) {
  const d = w.onDuty(user);
  // The shift is the one that is busy, or the one that is about to start. After the shift nothing changes, unless the current half hour is booked as well.
  const slot = d && [slotOf(now()), slotOf(now() + EARLY)].find(s => w.one('SELECT 1 FROM bookings WHERE user_id=? AND section_id=? AND start=?', user, d.patrol.section_id, s));
  if (slot) w.setEnds(user, runEnd(w, user, d.patrol.section_id, slot));
}

function imageType(b) {
  const at = (i, ...v) => v.every((x, n) => b[i + n] === x);
  return b.length <= 12 ? null : at(0, 0xFF, 0xD8) ? 'image/jpeg' : at(0, 0x89, 0x50, 0x4E, 0x47) ? 'image/png' : at(0, 82, 73, 70, 70) && at(8, 87, 69, 66, 80) ? 'image/webp' : null;
}
/** The photo in a request, checked. */
async function sentPhoto(w, request) {
  if (!(Number(request.headers.get('Content-Length') ?? NaN) <= MAX_PHOTO)) throw new Fail('That photo is too large.', 413);
  const data = await request.arrayBuffer(), type = imageType(new Uint8Array(data));
  if (data.byteLength > MAX_PHOTO) throw new Fail('That photo is too large.', 413);
  if (!type) throw new Fail('Only photos can be attached.');
  if (w.sql.databaseSize > MAX_DATABASE) throw new Fail('Photo storage is full. Tell your coordinator.', 409);
  return { data, type };
}
const findReport = (w, token) => TOKEN.test(token) ? w.one('SELECT * FROM incidents WHERE token=? AND created>?', token, now() - REPORT_LIFE) : null;

// ================================================================ routes
// [method, path, who may use it, handler]. "auth" and "user" also limit how often it can be used per minute.
const OPEN = null, ANY = { active: false }, ACTIVE = {}, WARD = { ward: true }, COORDINATOR = { coordinator: true, ward: true };
// With "ward" the route is about one ward, and a coordinator can ask for any of them with the header X-Ward; u.area is then that ward.
// Everything else, such as bookings, check-in, SOS and reports, always belongs to the ward where someone lives.
const routes = [
  ['GET', '/api/config', OPEN, ({ w }) => ({

    encrypted: !!w.vault, pushKey: w.push?.open ?? null, testMode: w.env.TEST_MODE === 'true', maxPerSlot: setting(w, 'MAX_PER_SLOT'), bookingDaysAhead: setting(w, 'BOOKING_DAYS_AHEAD'),
    areas: [...areas.values()].map(({ file }) => ({ id: file.id, name: file.name, suburb: file.suburb, city: file.city, province: file.province, setup: setupOpen(w) }))
  })],
  ['GET', '/api/areas/:id', OPEN, ({ p }) => { if (!areas.has(p.id)) throw notFound(); const { secret, ...file } = areas.get(p.id).file; return file; }], // without the name of its Telegram key

  ['GET', '/api/streets', OPEN, ({ url }) => !url.searchParams.has('city')
    ? [...new Map([...areas.values()].flatMap(({ file: { suburb, city, province, streets } }) => streets.map(s => [`${s.name}|${city}|${province}`, { name: s.name, suburb, city, province }]))).values()]
    : [...new Set(wardsIn(url.searchParams.get('province'), url.searchParams.get('city')).flatMap(a => a.file.streets.map(s => s.name)))].sort()],

  // ---------------------------------------------------------------- accounts
  ['POST', '/api/signup', OPEN, async ({ w, b, request }) => {
    const first = text(b.first), last = text(b.last), house = text(b.house), street = text(b.street), number = phone(b.phone);
    if (!first || first.length > 60 || !last || last.length > 60) throw new Fail('Enter your name and surname.');
    if (!number) throw new Fail('Enter a valid cellphone number, for example 082 123 4567.');
    if (!house || house.length > 40 || street.length < 2 || street.length > 80) throw new Fail('Enter your house number and street.');
    goodPassword(b.password);
    if (b.consent !== true) throw new Fail('Please accept the code of conduct and privacy notice.');
    const wards = wardsIn(b.province, b.city), named = a => a.file.streets.find(s => s.name.toLowerCase() === street.toLowerCase())?.name;
    if (!wards.length) throw new Fail('Choose your province and city.');
    if (!wards.some(named) && b.unlisted !== true) throw new Fail('Choose your street from the list.'); // a misspelled street would pass the location check without being compared
    // For now the first ward that has this street. The location check settles it, because a street name can occur in more than one ward.
    const ward = wards.find(named) ?? wards[0], match = named(ward);
    // Limits joining in bulk, and trying number after number to find out who is a member.
    const from = await visitor(w, request), made = `joined ${from}`, taken = `taken ${from}`;
    if (w.tries(made) >= 30 || w.tries(taken) >= 5) throw new Fail('Too many tries from this connection. Try again in an hour.', 429);
    const id = randomHex(16), details = { first, last, phone: number, house, street: match ?? street }, c = await w.columns(id, details), pass = await w.hashPassword(b.password);
    const row = w.one(`INSERT INTO users(id,area,first,last,phone,pass,stamp,house,street,sealed,street_listed,status,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,'unverified',?)
      ON CONFLICT(phone) DO NOTHING RETURNING *`, id, ward.file.id, c.first, c.last, c.phone, pass, randomHex(12), c.house, c.street, c.sealed, match ? 1 : 0, now());
    if (!row) { w.addTry(taken, 3600); throw new Fail('There is already an account with this number. Sign in instead.', 409); }
    w.addTry(made, 3600);
    w.people.set(id, details);
    const u = w.full(row);
    push.askApproval(w, u);
    return signIn(w, request, u, meDto(w, u));
  }, 'auth'],

  ['POST', '/api/login', OPEN, async ({ w, b, request }) => {
    const number = phone(b.phone) ?? '', code = await w.lookup(number), all = `login ${code}`, key = `${all} ${await visitor(w, request)}`;
    // Slows down password guessing on one number. Counted before the slow check, so guesses cannot run side by side.
    // Mostly per connection, so a stranger typing wrong passwords does not lock the member out; the higher limit covers guesses from many connections.
    if (w.tries(key) >= 8) throw new Fail('Too many wrong passwords. Try again in 15 minutes.', 429);
    if (w.tries(all) >= 40) throw new Fail('Too many wrong passwords. Try again in an hour.', 429);
    if (number) { w.addTry(key, 900, true); w.addTry(all, 3600); }
    const u = w.full(w.one('SELECT * FROM users WHERE phone=?', code));
    if (!u) await w.hashPassword(text(b.password).slice(0, 200)); // takes as long as a wrong password, so it does not show who is a member
    if (!u || !await w.checkPassword(u, b.password)) throw new Fail('The number or password is wrong.', 401);
    w.all('DELETE FROM tries WHERE name IN (?,?)', key, all);
    if (u.temp && u.temp < now()) throw new Fail('That temporary password has expired. Ask your coordinator for a new one.', 401);
    return signIn(w, request, u, meDto(w, u));
  }, 'auth'],

  // Also ends the sign-in on the server, so a copy of the cookie is worth nothing afterwards.
  ['POST', '/api/logout', OPEN, async ({ w, request }) => {
    const u = await member(w, request, ANY).catch(() => null);
    if (u) {
      w.all('DELETE FROM revoked WHERE until<?', now());
      w.all('INSERT OR IGNORE INTO revoked(mac,until) VALUES(?,?)', u.mac, u.expires);
      w.all('DELETE FROM push WHERE user_id=? AND mac=?', u.id, u.mac);
      w.disconnect(u.id, u.mac);
    }
    return signOut(request);
  }],
  ['POST', '/api/me/signout-others', ANY, ({ w, u, request }) => {
    const changed = w.one('UPDATE users SET stamp=? WHERE id=? RETURNING *', randomHex(12), u.id);
    w.disconnect(u.id);
    return signIn(w, request, changed, {});
  }, 'user'],
  ['GET', '/api/me', ANY, ({ w, u, request }) => u.expires - now() < SESSION / 2 ? signIn(w, request, u, meDto(w, u)) : meDto(w, u)],

  // Verification: the phone must be at the home address given at sign-up.
  ['POST', '/api/me/verify', ANY, ({ w, u, b }) => {
    if (u.status !== 'unverified') return meDto(w, u);
    const f = goodFix(w, b), within = setting(w, 'HOME_MAX_DISTANCE_METRES'), ward = findWard(area(u), u.street, f.lat, f.lon, within), listed = ward.hasStreet(u.street);
    const distance = listed ? ward.distanceToStreet(u.street, f.lat, f.lon) : null;
    if (distance === null && !ward.contains(f.lat, f.lon)) throw new Fail(`You are not in a part of ${ward.file.city} that has a watch on this app. Try again when you are at home.`);
    if (distance > within) throw new Fail(`You are about ${metres(distance)} from ${u.street}. Try again when you are at home.`);
    // An address that is not on the map always needs a person to look at it.
    const status = w.env.REQUIRE_APPROVAL !== 'false' || !listed ? 'pending' : 'active';
    const changed = w.full(w.one('UPDATE users SET area=?, street_listed=?, status=?, gps_distance=?, gps_accuracy=?, gps_at=? WHERE id=? RETURNING *', ward.file.id, listed ? 1 : 0, status, distance, f.accuracy, now(), u.id));
    if (status === 'pending') push.askApproval(w, changed);
    return meDto(w, changed);
  }, 'user'],

  ['POST', '/api/me/coordinator', ANY, async ({ w, u, b }) => {
    const right = await sameText(text(b.value).toUpperCase(), text(w.env.SETUP_CODE).toUpperCase());
    if (!right || !setupOpen(w) || ['suspended', 'rejected'].includes(u.status)) throw new Fail('That setup code is not valid.');
    w.audit(u.id, u.id, 'setup', u.area);
    return meDto(w, w.full(w.one("UPDATE users SET coordinator=1, status='active', pin=NULL WHERE id=? RETURNING *", u.id)));
  }, 'auth'],

  ['POST', '/api/me/password', ANY, async ({ w, u, b, request }) => {
    goodPassword(b.password);
    if (b.password === b.current) throw new Fail('Choose a password that is different from the current one.');
    await confirm(w, u, b.current, 'Your current password is wrong.');
    const pass = await w.hashPassword(b.password);
    const changed = w.one('UPDATE users SET pass=?, stamp=?, temp=NULL WHERE id=? RETURNING *', pass, randomHex(12), u.id);
    if (!changed) throw new Fail('Please sign in.', 401);
    w.disconnect(u.id);
    return signIn(w, request, changed, meDto(w, w.full(changed)));
  }, 'auth'],

  // Reminders on this phone. The app repeats this at every start, because browsers sometimes give a phone a new address.
  // Someone who waits for approval can turn it on too, to hear what was decided.
  ['POST', '/api/me/push', ANY, async ({ w, u, b, url }) => {
    if (b.off) { w.all('DELETE FROM push WHERE user_id=? AND endpoint=?', u.id, text(b.endpoint)); return {}; }
    const { known } = await push.subscribe(w, u, b, url.origin);
    if (known && !b.test) return {};
    const { sent } = await push.notify(w, u.id, u.status !== 'active' ? { title: 'Notifications are on', body: 'This phone tells you as soon as a coordinator has approved you.', tag: 'shift' } : u.coordinator ? { title: 'Notifications are on', body: 'This phone tells you about an SOS, reports and new members in your ward, and reminds you of your shifts.', tag: 'shift' }
      : { title: 'Notifications are on', body: 'This phone tells you about an SOS in your ward, and reminds you of your shifts.', tag: 'shift' }, 300, { only: new URL(b.endpoint).href, anyone: true });
    if (!sent) throw new Fail('The reminder service did not answer. Try again in a minute.', 502);
    return {};
  }, 'user'],

  ['GET', '/api/me/history', ACTIVE, ({ w, u }) => history(w, u)],

  ['POST', '/api/me/delete', ANY, async ({ w, u, b, request }) => {
    await confirm(w, u, b.password, 'Your password is wrong.');
    removeMember(w, u);
    return signOut(request);
  }, 'auth'],

  // ---------------------------------------------------------------- sections
  ['GET', '/api/sections', WARD, ({ w, u }) => {
    const count = (query, ...values) => new Map(w.all(query, ...values).map(r => [r.id, r.n]));
    const members = count("SELECT m.section_id id, COUNT(*) n FROM members m JOIN users u ON u.id=m.user_id WHERE u.status='active' GROUP BY m.section_id");
    const booked = count('SELECT section_id id, COUNT(DISTINCT start) n FROM bookings WHERE start>=? AND start<? GROUP BY section_id', slotOf(now()), now() + DAY);
    const walked = count('SELECT street_id id, at n FROM walked'), mine = new Set(mySections(w, u.id)), duty = w.patrolling(u.area);
    return {
      sections: area(u).file.sections.map(({ id }) => ({ id, members: members.get(id) ?? 0, bookedHours: (booked.get(id) ?? 0) * SLOT / 3600, onDuty: duty.filter(d => d.patrol.section_id === id).length, mine: mine.has(id) })),
      walked: Object.fromEntries(area(u).file.streets.filter(s => walked.has(s.id)).map(s => [s.id, walked.get(s.id)]))
    };
  }],
  ['POST', '/api/sections/:id/join', ACTIVE, ({ w, u, p }) => { w.all('INSERT OR IGNORE INTO members(user_id,section_id) VALUES(?,?)', u.id, known(u, p.id)); return {}; }],
  ['POST', '/api/sections/:id/leave', ACTIVE, ({ w, u, p }) => {
    if (w.onDuty(u.id)?.patrol.section_id === p.id) throw new Fail('End your patrol before you leave this section.');
    w.all('DELETE FROM members WHERE user_id=? AND section_id=?', u.id, p.id);
    w.all('DELETE FROM bookings WHERE user_id=? AND section_id=? AND start>?', u.id, p.id, now() - SLOT);
    w.sendArea(u.area, 'bookings');
    return {};
  }],
  ['GET', '/api/sections/:id/day', WARD, ({ w, u, p, url }) => {
    const date = url.searchParams.get('date') ?? '', from = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00+02:00`) / 1000 : NaN;
    known(u, p.id);
    if (!Number.isFinite(from)) throw new Fail('Choose a day.');
    const rows = w.all(`SELECT b.id, b.start, b.user_id, u.walks, EXISTS(SELECT 1 FROM patrols p WHERE p.user_id=b.user_id AND p.section_id=b.section_id
        AND p.started<b.start+${SLOT} AND COALESCE(p.ended,p.ends)>b.start) checked_in
      FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.section_id=? AND b.start>=? AND b.start<? AND u.status='active' ORDER BY b.id`, p.id, from, from + DAY);
    return Array.from({ length: DAY / SLOT }, (_, i) => from + i * SLOT).map(start => ({
      start, people: rows.filter(r => r.start === start).map(r => ({ booking: r.id, name: w.name(r.user_id), badge: badge(r.walks), me: r.user_id === u.id, checkedIn: !!r.checked_in }))
    }));
  }],
  ['GET', '/api/sections/:id/log', WARD, ({ w, u, p }) => {
    known(u, p.id);
    if (!u.coordinator && !mySections(w, u.id).includes(p.id)) throw new Fail('Join this section to see its patrols.', 403);
    return w.all(`SELECT p.id, p.user_id, p.started, p.ended, p.note, p.streets_walked walked, p.streets_total total
      FROM patrols p JOIN users u ON u.id=p.user_id WHERE p.section_id=? AND p.ended IS NOT NULL ORDER BY p.started DESC LIMIT 15`, p.id)
      .map(({ user_id, ...r }) => ({ ...r, name: w.name(user_id), badge: w.badge(user_id) }));
  }],
  ['GET', '/api/leaderboard', ACTIVE, ({ w, u }) => leaderboard(w, u)],

  // ---------------------------------------------------------------- bookings
  ['GET', '/api/bookings', ACTIVE, ({ w, u }) => w.all('SELECT id, section_id section, start FROM bookings WHERE user_id=? AND start>? ORDER BY start', u.id, now() - SLOT)],
  ['POST', '/api/bookings', ACTIVE, ({ w, u, b }) => {
    const section = known(u, b.section), starts = Array.isArray(b.starts) ? [...new Set(b.starts)] : [];
    if (!starts.length || starts.length > DAY / SLOT) throw new Fail('Choose at least one half hour.');
    const limit = startOfDay(now()) + (setting(w, 'BOOKING_DAYS_AHEAD') + 1) * DAY;
    if (starts.some(s => !Number.isInteger(s) || s % SLOT || s + SLOT <= now() || s >= limit)) throw new Fail('One of those times can no longer be booked.');
    w.ctx.storage.transactionSync(() => { // all or none
      w.all('INSERT OR IGNORE INTO members(user_id,section_id) VALUES(?,?)', u.id, section);
      for (const start of starts) {
        if (!w.one('INSERT INTO bookings(user_id,section_id,start) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING id', u.id, section, start)) throw new Fail(`You already have a booking at ${hhmm(start)}.`, 409);
        if (w.one("SELECT COUNT(*) n FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.section_id=? AND b.start=?", section, start).n > setting(w, 'MAX_PER_SLOT')) throw new Fail(`${hhmm(start)} to ${hhmm(start + SLOT)} is full.`, 409);
      }
    });
    updateEnd(w, u.id);
    w.schedule(); // for the reminder
    w.sendArea(u.area, 'bookings');
    return {};
  }],
  ['DELETE', '/api/bookings/:id', ACTIVE, ({ w, u, p }) => {
    const booking = w.one('SELECT * FROM bookings WHERE id=? AND user_id=?', Number(p.id) || 0, u.id);
    if (!booking) throw notFound();
    if (booking.start + SLOT <= now()) throw new Fail('This shift is already over.');
    if (booking.start - EARLY <= now() && w.onDuty(u.id)?.patrol.section_id === booking.section_id) throw new Fail('You are on patrol now. End the patrol instead.');
    w.all('DELETE FROM bookings WHERE id=?', booking.id);
    updateEnd(w, u.id);
    w.sendArea(u.area, 'bookings');
    return {};
  }],

  // ---------------------------------------------------------------- duty
  ['GET', '/api/duty', WARD, ({ w, u }) => {
    const mine = w.onDuty(u.id), duty = w.patrolling(u.area), sections = new Set(mySections(w, u.id));
    return {
      me: mine && dutyDto(w, mine), coverage: mine && w.coverage(mine), people: duty.map(d => dutyDto(w, d)),
      // Live positions only for sections this member belongs to. Coordinators see the whole ward.
      positions: duty.filter(d => d.position && (u.coordinator || sections.has(d.patrol.section_id)))
        .map(d => ({ user: d.patrol.user_id, name: d.name, section: d.patrol.section_id, position: d.position, walked: w.walked(d) }))
    };
  }],
  // Check-in: needs a booking for now or for a shift that starts soon, and a GPS position inside the booked section.
  ['POST', '/api/duty/checkin', ACTIVE, ({ w, u, b }) => {
    if (w.onDuty(u.id)) throw new Fail('You are already checked in.');
    const near = w.all('SELECT * FROM bookings WHERE user_id=? AND start>? AND start<=? ORDER BY start', u.id, now() - SLOT, now() + EARLY);
    if (!near.length) throw new Fail(`You have no shift booked for now. Check-in opens ${EARLY / 60} minutes before a shift.`);
    // One shift may end while the next one starts in another section: then it is the one where the member is.
    const f = goodFix(w, b), [{ booking, distance }] = near.map(booking => ({ booking, distance: area(u).distanceToSection(booking.section_id, f.lat, f.lon) })).sort((a, b) => a.distance - b.distance);
    if (distance > setting(w, 'CHECK_IN_MAX_DISTANCE_METRES')) throw new Fail(`You are not in ${area(u).sections.get(booking.section_id).name} yet. The nearest street in your section is ${metres(distance)} away.`);
    w.startPatrol(u, booking.section_id, runEnd(w, u.id, booking.section_id, booking.start));
    w.move(u.id, f.lat, f.lon, f.accuracy);
    return {};
  }, 'user'],
  ['POST', '/api/duty/end', ACTIVE, ({ w, u, b }) => { w.endPatrol(u.id, clip(b.text, 500)); return {}; }],

  ['GET', '/api/calendar/shift.ics', OPEN, ({ url }) => shiftFile(url.searchParams, url.origin)],
  ['GET', '/api/weather', ACTIVE, async ({ w, u }) => await forecast(w, u.area) ?? { hours: null }],

  // ---------------------------------------------------------------- incidents
  ['GET', '/api/incidents', WARD, ({ w, u }) => {
    const photos = Object.groupBy(w.all('SELECT p.token, p.id FROM photos p JOIN incidents i ON i.token=p.token WHERE i.area=? ORDER BY p.created', u.area), p => p.token);
    return w.all('SELECT * FROM incidents WHERE area=? ORDER BY created DESC LIMIT 100', u.area).map(i => {
      const mine = i.user_id === u.id;
      return { token: i.token, section: i.section_id, type: i.type, typeName: TYPES[i.type], text: i.text, people: i.people, vehicle: i.vehicle, direction: i.direction, street: i.street, inProgress: !!i.in_progress, weapons: !!i.weapons,
        lat: i.lat, lon: i.lon, accuracy: i.accuracy, created: i.created, closed: i.closed, outcome: i.outcome,
        by: w.name(i.user_id), badge: w.badge(i.user_id), phone: u.coordinator ? w.people.get(i.user_id).phone : null, mine, canClose: !i.closed && (!!u.coordinator || mine), photos: (photos[i.token] ?? []).map(p => p.id) };
    });
  }],
  // The phone chooses the token, so photos can upload before the report and a resend is harmless.
  ['POST', '/api/incidents', ACTIVE, ({ w, u, b }) => {
    if (!TOKEN.test(b.token) || !Object.hasOwn(TYPES, b.type)) throw new Fail('Choose what kind of incident this is.');
    const photoOwner = w.one('SELECT user_id FROM photos WHERE token=? LIMIT 1', b.token)?.user_id;
    if (photoOwner && photoOwner !== u.id) throw notFound();
    if (w.one('SELECT COUNT(*) n FROM incidents WHERE user_id=? AND created>? AND token<>?', u.id, now() - DAY, b.token).n >= MAX_REPORTS) throw new Fail('You have sent too many reports today.', 409);
    // Photos the member took out again while the phone had no signal.
    if (Array.isArray(b.dropped) && !w.one('SELECT 1 FROM incidents WHERE token=?', b.token))
      for (const id of b.dropped.slice(0, 50)) if (TOKEN.test(id) && w.one('SELECT 1 FROM photos WHERE id=? AND token=? AND user_id=?', id, b.token, u.id)) w.deletePhoto(id);
    const at = validFix({ ...b, accuracy: b.accuracy ?? 0 }) ? b : {};
    const added = w.one(`INSERT INTO incidents(token,area,section_id,user_id,type,text,people,vehicle,direction,street,in_progress,weapons,lat,lon,accuracy,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(token) DO NOTHING RETURNING id`, b.token, u.area, at.lat === undefined ? null : area(u).nearestSection(at.lat, at.lon, 150), u.id, b.type, clip(b.text, 2000) ?? '',
      clip(b.people, 500), clip(b.vehicle, 300), clip(b.direction, 300), clip(b.street, 200), b.inProgress ? 1 : 0, b.weapons ? 1 : 0, at.lat ?? null, at.lon ?? null, at.accuracy ?? null, now());
    if (added) {
      w.sendArea(u.area, 'incident', b.token, true, u.id, u.area);
      push.alertWard(w, u, b.token, b.type);
      telegram.enqueue(w, u.area, b.token, 'report', b);
      for (const { id } of w.all('SELECT id FROM photos WHERE token=? ORDER BY created', b.token)) telegram.enqueue(w, u.area, b.token, 'photo', { ref: id });
    }
    return {};
  }, 'user'],
  // Tells the reporter whether Telegram has the report: sent, waiting, or off when it will not be sent.
  ['GET', '/api/incidents/:token/sent', ACTIVE, ({ w, u, p }) => {
    const i = w.one('SELECT sent FROM incidents WHERE token=? AND user_id=?', p.token, u.id);
    if (!i) throw notFound();
    return { state: i.sent ? 'sent' : telegram.waiting(w, p.token) ? 'waiting' : 'off', at: i.sent };
  }],
  ['POST', '/api/incidents/:token/photos', ACTIVE, async ({ w, u, p, request }) => {
    if (!TOKEN.test(p.token)) throw notFound();
    const { data, type } = await sentPhoto(w, request);
    const report = w.one('SELECT user_id FROM incidents WHERE token=?', p.token), owner = report ?? w.one('SELECT user_id FROM photos WHERE token=? LIMIT 1', p.token);
    if (owner && owner.user_id !== u.id) throw notFound();
    // The phone chooses the id, so sending a photo again after a lost answer does not add it twice.
    const id = new URL(request.url).searchParams.get('id') ?? randomHex(16), same = TOKEN.test(id) ? w.one('SELECT token, user_id FROM photos WHERE id=?', id) : {};
    if (same) { if (same.token === p.token && same.user_id === u.id) return { id }; throw notFound(); }
    if (w.one('SELECT COUNT(*) n FROM photos WHERE token=?', p.token).n >= 6) throw new Fail('You can add up to 6 photos.');
    if (w.one('SELECT COUNT(*) n FROM photos WHERE user_id=? AND created>?', u.id, now() - DAY).n >= MAX_PHOTOS) throw new Fail('You have added too many photos today.', 409);
    w.ctx.storage.transactionSync(() => {
      w.all('INSERT INTO photo_data(id,data) VALUES(?,?)', id, data);
      w.all('INSERT INTO photos(id,token,user_id,type,created) VALUES(?,?,?,?,?)', id, p.token, u.id, type, now());
    });
    if (w.one('SELECT 1 FROM incidents WHERE token=?', p.token)) { w.sendArea(u.area, 'incident', p.token, false, u.id, u.area); telegram.enqueue(w, u.area, p.token, 'photo', { ref: id }); } else w.schedule();
    return { id };
  }, 'user'],
  // Only while the report is still being written. Once it is sent, its photos stay as evidence.
  ['DELETE', '/api/incidents/:token/photos/:id', ACTIVE, ({ w, u, p }) => {
    if (w.one('SELECT 1 FROM incidents WHERE token=?', p.token) || !w.one('SELECT 1 FROM photos WHERE id=? AND token=? AND user_id=?', p.id, p.token, u.id)) throw notFound();
    w.deletePhoto(p.id); w.schedule();
    return {};
  }],
  ['POST', '/api/incidents/:token/close', WARD, ({ w, u, p, b }) => {
    if (!w.one('UPDATE incidents SET closed=?, outcome=? WHERE token=? AND area=? AND closed IS NULL AND (user_id=? OR ?) RETURNING id', now(), clip(b.outcome, 500), p.token, u.area, u.id, u.coordinator)) throw notFound();
    w.sendArea(u.area, 'incident', p.token, false, u.id, u.area);
    const i = w.one('SELECT type, sent FROM incidents WHERE token=?', p.token); // the group only hears about the end of an SOS it was told about
    push.endAlert(w, p.token, i.type, u.id);
    if (i.type === 'emergency' && (i.sent || telegram.waiting(w, p.token))) telegram.enqueue(w, u.area, p.token, 'closed', { ref: u.id });
    return {};
  }],

  // ---------------------------------------------------------------- known issues, for the member's own ward only, and for coordinators
  ['GET', '/api/issues', WARD, ({ w, u }) => issues.list(w, u)],
  ['GET', '/api/issues/photos/:photo', ACTIVE, ({ w, u, p, request }) => issues.photo(w, u, p.photo, request)],
  ['POST', '/api/issues/:id', COORDINATOR, ({ w, u, p, b }) => issues.save(w, u, p.id, b), 'user'],
  ['POST', '/api/issues/:id/remove', COORDINATOR, ({ w, u, p }) => issues.remove(w, u, p.id), 'user'],
  ['POST', '/api/issues/:id/photos/:photo', COORDINATOR, async ({ w, u, p, request }) => issues.addPhoto(w, u, p.id, p.photo, await sentPhoto(w, request)), 'user'],

  // ---------------------------------------------------------------- Telegram group. The password is asked, because this decides who sees every report.
  ['GET', '/api/coordinator/telegram', COORDINATOR, ({ w, u }) => telegram.linkState(w, u.area)],
  ['POST', '/api/coordinator/telegram/start', COORDINATOR, async ({ w, u, b }) => {
    await confirm(w, u, b.password, 'Your password is wrong.');
    if (!w.user(u.id)?.coordinator) throw notFound();
    return telegram.startLink(w, u.area);
  }, 'user'],
  ['POST', '/api/coordinator/telegram/finish', COORDINATOR, async ({ w, u, url }) => {
    await telegram.finishLink(w, u.area, url.origin);
    w.audit(u.id, u.id, 'telegram', u.area);
    w.sendArea(u.area, 'me');
    return telegram.linkState(w, u.area);
  }, 'user'],
  ['POST', '/api/coordinator/telegram/off', COORDINATOR, async ({ w, u, b }) => {
    await confirm(w, u, b.password, 'Your password is wrong.');
    if (!w.user(u.id)?.coordinator) throw notFound();
    telegram.unlink(w, u.area);
    w.audit(u.id, u.id, 'telegram-off', u.area);
    w.sendArea(u.area, 'me');
    return telegram.linkState(w, u.area);
  }, 'user'],

  // ---------------------------------------------------------------- coordinators
  ['GET', '/api/coordinator/members', COORDINATOR, ({ w, u }) => {
    const all = w.all('SELECT * FROM users WHERE area=? ORDER BY created DESC', u.area).map(m => w.full(m)), home = m => `${m.house}|${m.street}`.toUpperCase(), homes = Object.groupBy(all, home);
    return all.map(m => ({ id: m.id, first: m.first, last: m.last, phone: m.phone, house: m.house, street: m.street, streetListed: !!m.street_listed, status: m.status, pin: w.pin(m), coordinator: !!m.coordinator, badge: badge(m.walks),
      gpsDistance: m.gps_distance, gpsAccuracy: m.gps_accuracy, gpsAt: m.gps_at, created: m.created, sameAddress: homes[home(m)].filter(o => o.id !== m.id).map(o => `${o.first} ${o.last}`) }));
  }],
  ['GET', '/api/coordinator/members/:id/history', COORDINATOR, ({ w, u, p }) => {
    const m = w.user(p.id);
    if (!m || m.area !== u.area) throw notFound();
    return history(w, m);
  }],
  ['GET', '/api/coordinator/log', COORDINATOR, async ({ w, u }) => {
    const people = new Map(), rows = w.all('SELECT * FROM audit WHERE area=? OR area IS NULL ORDER BY id DESC LIMIT 1000', u.area);
    for (const a of rows) if (a.who) people.set(a.target, await w.keptName(a));
    const find = id => { if (!people.has(id)) { const m = w.user(id); people.set(id, m && { name: `${m.first} ${m.last}`, area: m.area }); } return people.get(id); };
    // Older rows do not say which ward they were about. Then it was the ward of the people in them.
    return rows.filter(a => a.area || [a.by, a.target].some(id => find(id)?.area === u.area)).map(a => ({ at: a.at, what: a.what, by: find(a.by)?.name ?? null, target: find(a.target)?.name ?? null })).filter(a => a.by || a.target).slice(0, 300);
  }],
  // Corrects a misspelled street or a wrong house number, or with "ward" moves someone to another ward. The street has to be in that ward, or be marked as not on the map.
  ['POST', '/api/coordinator/members/:id/address', COORDINATOR, async ({ w, u, p, b }) => {
    const house = text(b.house), typed = text(b.street), m = w.user(p.id), to = b.ward === undefined ? area(u) : areas.get(b.ward);
    if (!m || m.area !== u.area || !to) throw notFound();
    const moves = to !== area(u);
    if (!house || house.length > 40 || typed.length < 2 || typed.length > 80) throw new Fail('Enter the house number and street.');
    const match = to.file.streets.find(s => s.name.toLowerCase() === typed.toLowerCase())?.name, street = match ?? typed;
    if (!match && b.unlisted !== true) throw new Fail('Choose the street from the list.');
    if (!moves && house === m.house && street === m.street) return {};
    const details = { ...w.people.get(m.id), house, street }, c = await w.columns(m.id, details);
    const still = w.user(m.id); // both may have changed while the details were being encrypted
    if (!still || still.area !== u.area || !w.user(u.id)?.coordinator) throw notFound();
    if (moves) return moveMember(w, u, still, to.file.id, details, c, match);
    // The distance was measured to the old street. The member's position is not kept, so it cannot be measured again.
    w.all('UPDATE users SET house=?, street=?, sealed=?, street_listed=?, gps_distance=CASE WHEN ? THEN gps_distance END WHERE id=?', c.house, c.street, c.sealed, match ? 1 : 0, street === m.street ? 1 : 0, m.id);
    w.people.set(m.id, details);
    w.audit(u.id, m.id, 'address', u.area);
    w.send([m.id], 'me');
    return {};
  }, 'user'],
  ['POST', '/api/coordinator/members/:id/:action', COORDINATOR, async ({ w, u, p, b }) => {
    let who;
    if (['password', 'promote', 'delete'].includes(p.action)) {
      await confirm(w, u, b.password, 'Your own password is wrong.');
      if (p.action === 'delete') who = await w.keepName(p.id);
      if (!w.user(u.id)?.coordinator) throw notFound(); // may have changed while the password was checked
    }
    const password = p.action === 'password' ? randomWord(10) : null, pass = password && await w.hashPassword(password), m = w.user(p.id);
    if (!m || m.area !== u.area) throw notFound();
    if (m.id === u.id) throw new Fail('You cannot change your own membership here.');
    const actions = {
      // Also without the GPS check, for example for someone who is on holiday. The log then says so.
      approve: [['pending', 'unverified', 'rejected'], "status='active'"],
      reject: [['pending', 'unverified'], "status='rejected'"],
      suspend: [['active'], "status='suspended', coordinator=0"],
      reinstate: [['suspended'], "status='active'"],
      promote: [['active'], 'coordinator=1'],
      demote: [['active'], 'coordinator=0'],
      password: [[m.status], ''],
      delete: [['suspended', 'rejected'], '']
    };
    const [from, change] = Object.hasOwn(actions, p.action) ? actions[p.action] : [[]];
    if (!from.includes(m.status)) throw new Fail('That is not possible for this member right now. Reload and try again.', 409);
    if (p.action === 'delete') { w.audit(u.id, m.id, 'delete', u.area, who); removeMember(w, m); return {}; }
    if (pass) {
      w.all('UPDATE users SET pass=?, stamp=?, temp=? WHERE id=?', pass, randomHex(12), now() + TEMPORARY, m.id);
      w.all('DELETE FROM tries WHERE name=? OR name GLOB ?', `login ${m.lookup}`, `login ${m.lookup} *`);
    } else w.all(`UPDATE users SET ${change}, pin=NULL WHERE id=?`, m.id);
    w.audit(u.id, m.id, p.action === 'approve' && !m.gps_at ? 'approve-away' : p.action, u.area);
    if (['suspend', 'demote'].includes(p.action)) w.setPlace(m.id, { view: null });
    if (['approve', 'reject'].includes(p.action)) push.tellDecision(w, m.id);
    if (p.action === 'suspend') {
      w.all('DELETE FROM bookings WHERE user_id=? AND start>?', m.id, now());
      w.endPatrol(m.id);
      w.sendArea(u.area, 'bookings');
    }
    w.send([m.id], 'me');
    if (pass || p.action === 'suspend') w.disconnect(m.id);
    return { password };
  }],

  // ---------------------------------------------------------------- page behind the link in a sent report (no sign-in, unguessable link, 30 days)
  ['GET', '/i/:token', OPEN, ({ w, p }) => {
    const i = findReport(w, p.token);
    return reportPage(i, i && { by: w.name(i.user_id), area: areas.get(i.area), photos: w.all('SELECT id FROM photos WHERE token=? ORDER BY created', i.token).map(x => x.id) });
  }],
  ['GET', '/i/:token/:photo', OPEN, ({ w, p }) => {
    const photo = findReport(w, p.token) && w.one('SELECT p.type, d.data FROM photos p JOIN photo_data d ON d.id=p.id WHERE p.id=? AND p.token=?', p.photo, p.token);
    if (!photo) throw notFound();
    return new Response(photo.data, { headers: { 'Content-Type': photo.type, 'Cache-Control': 'private, max-age=86400', 'X-Robots-Tag': 'noindex' } });
  }]
].map(([method, path, who, run, limit]) => ({ method, who, run, limit, path: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`) }));

const LIMITED = 'Too many tries. Wait a minute and try again.';
function limitMember(w, user) {
  const minute = Math.floor(now() / 60);
  if (w.minute !== minute) { w.minute = minute; w.recent.clear(); }
  const n = (w.recent.get(user) ?? 0) + 1;
  w.recent.set(user, n);
  if (n > 30) throw new Fail(LIMITED, 429);
}

export async function handle(w, request) {
  const url = new URL(request.url), method = request.method === 'HEAD' ? 'GET' : request.method;
  const route = routes.find(r => r.method === method && r.path.test(url.pathname));
  if (!route) throw notFound();
  if (route.limit === 'auth' && w.addTry(`auth ${await visitor(w, request)}`, 60) > 20) throw new Fail(LIMITED, 429);
  const json = method === 'POST' && (request.headers.get('Content-Type') ?? '').startsWith('application/json');
  if (json && !(Number(request.headers.get('Content-Length') ?? NaN) <= 65536)) throw new Fail('That is too much text.', 413);
  // Read the body before looking up the member, so nothing can change in between.
  const b = (json && await request.json().catch(() => null)) || {};
  const u = route.who && await member(w, request, route.who);
  const ward = request.headers.get('X-Ward');
  if (ward && route.who?.ward && u.coordinator) { if (!areas.has(ward)) throw notFound(); u.area = ward; }
  if (route.limit === 'user') limitMember(w, u.id);
  const result = await route.run({ w, u, b, url, request, p: route.path.exec(url.pathname).groups ?? {} });
  return result instanceof Response ? result : Response.json(result);
}
