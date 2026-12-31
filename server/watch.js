// The watch itself: database, who is on duty right now, live positions, radio and calls.
import { DurableObject } from 'cloudflare:workers';
import { areas } from './areas.js';
import { handle, member } from './api.js';
import { Fail, DAY, GRACE, now, randomHex, randomWord, short, validFix } from './util.js';
import { unlock, lookup, columns, hashPassword, checkPassword } from './vault.js';
import * as telegram from './telegram.js';
import * as push from './push.js';
import * as issues from './issues.js';
import { addStreets, names } from './history.js';
import { addWalk, addWalks, badge, counts } from './badges.js';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY, area TEXT NOT NULL, first TEXT NOT NULL, last TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, stamp TEXT NOT NULL,
    house TEXT NOT NULL, street TEXT NOT NULL, street_listed INTEGER NOT NULL, status TEXT NOT NULL, coordinator INTEGER NOT NULL DEFAULT 0,
    gps_distance REAL, gps_accuracy REAL, gps_at INTEGER, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS members(user_id TEXT NOT NULL, section_id TEXT NOT NULL, PRIMARY KEY(user_id, section_id));
  CREATE INDEX IF NOT EXISTS ix_members_section ON members(section_id);
  CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, section_id TEXT NOT NULL, start INTEGER NOT NULL, UNIQUE(user_id, start));
  CREATE INDEX IF NOT EXISTS ix_bookings_section ON bookings(section_id, start);
  CREATE INDEX IF NOT EXISTS ix_bookings_start ON bookings(start);
  CREATE TABLE IF NOT EXISTS patrols(
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, section_id TEXT NOT NULL,
    started INTEGER NOT NULL, ends INTEGER NOT NULL, ended INTEGER, note TEXT, streets_walked INTEGER, streets_total INTEGER, visited TEXT NOT NULL DEFAULT '[]');
  CREATE INDEX IF NOT EXISTS ix_patrols_section ON patrols(section_id, started);
  CREATE INDEX IF NOT EXISTS ix_patrols_user ON patrols(user_id, started);
  CREATE TABLE IF NOT EXISTS walked(street_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS incidents(
    id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, area TEXT NOT NULL, section_id TEXT, user_id TEXT NOT NULL,
    type TEXT NOT NULL, text TEXT NOT NULL, people TEXT, vehicle TEXT, direction TEXT, in_progress INTEGER NOT NULL, weapons INTEGER NOT NULL,
    lat REAL, lon REAL, accuracy REAL, created INTEGER NOT NULL, closed INTEGER, outcome TEXT);
  CREATE INDEX IF NOT EXISTS ix_incidents_area ON incidents(area, created);
  CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, token TEXT NOT NULL, user_id TEXT NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS ix_photos_token ON photos(token);
  CREATE TABLE IF NOT EXISTS photo_data(id TEXT PRIMARY KEY, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS tries(name TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS revoked(mac TEXT PRIMARY KEY, until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, by TEXT NOT NULL, target TEXT NOT NULL, what TEXT NOT NULL);`;
const MAX_SOCKETS = 5, MAX_MESSAGES = 40; // connections per member, and live messages per connection per second (radio needs about 12)
const OPEN_KEY = /^[A-Za-z0-9+/]{87}=$/, PROMISE = /^[A-Za-z0-9+/]{43}=$/, OLD_APP = 'This is an old version of the app. Close it and open it again.';

export class Watch extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
    this.sql.exec(telegram.SCHEMA);
    this.sql.exec(push.SCHEMA);
    this.sql.exec(issues.SCHEMA);
    // Added after the first release, so databases that already exist need it too.
    const had = this.all('PRAGMA table_info(incidents)').map(c => c.name);
    for (const [name, type] of [['street', 'TEXT'], ['sent', 'INTEGER'], ['sent_chat', 'TEXT'], ['sent_message', 'INTEGER']]) if (!had.includes(name)) this.sql.exec(`ALTER TABLE incidents ADD COLUMN ${name} ${type}`);
    const columns = this.all('PRAGMA table_info(users)').map(c => c.name);
    if (!columns.includes('sealed')) this.sql.exec('ALTER TABLE users ADD COLUMN sealed TEXT');
    if (!columns.includes('temp')) this.sql.exec('ALTER TABLE users ADD COLUMN temp INTEGER'); // when a coordinator's temporary password runs out
    if (!columns.includes('pin')) this.sql.exec('ALTER TABLE users ADD COLUMN pin TEXT'); // only while someone waits for approval
    if (!this.all('PRAGMA table_info(bookings)').some(c => c.name === 'reminded')) this.sql.exec('ALTER TABLE bookings ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0'); // see push.js
    // Bookings used to be per hour. Each becomes two half hours; "hour" remembers that, so that the history of the past does not change.
    if (!this.all('PRAGMA table_info(bookings)').some(c => c.name === 'hour')) {
      this.sql.exec('ALTER TABLE bookings ADD COLUMN hour INTEGER');
      this.sql.exec('UPDATE bookings SET hour=start');
      this.sql.exec('INSERT INTO bookings(user_id,section_id,start,reminded,hour) SELECT user_id,section_id,start+1800,reminded,start FROM bookings');
      this.all('UPDATE patrols SET ends=ends+? WHERE ended IS NULL AND ends>?', GRACE, now());
    }
    if (!this.all('PRAGMA table_info(audit)').some(c => c.name === 'who')) this.sql.exec('ALTER TABLE audit ADD COLUMN who TEXT'); // the name of a member that a coordinator deleted
    if (!this.all('PRAGMA table_info(audit)').some(c => c.name === 'area')) this.sql.exec('ALTER TABLE audit ADD COLUMN area TEXT'); // the ward it was about; empty in older rows
    addStreets(this);
    addWalks(this);

    /** user id -> { patrol, area, name, position, visited }. Positions live here only: never stored, gone when the patrol ends. */
    this.duty = new Map();
    this.floor = new Map(); // radio channel -> { user, since, last }
    this.calls = new Map(); // user id -> call; both parties point at the same one
    this.recent = new Map(); // per-member request counts for this minute
    this.flow = new WeakMap(); // connection -> { second, count }
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(() => this.open()); // nothing else runs until the database is unlocked
  }

  async open() {
    try {
      /** people: user id -> name, phone and address, readable in memory only. */
      Object.assign(this, await unlock(this, this.env.DATA_KEY, randomHex(32)));
    } catch (e) {
      this.locked = true; // refuse everything rather than show or save wrong data
      console.error(`The database could not be opened. ${e.message}`);
      return;
    }
    this.push = await push.openKeys(this).catch(e => { console.error(`No notifications. ${e.stack ?? e}`); return null; }); // the rest works without them
    for (const p of this.all('SELECT * FROM patrols WHERE ended IS NULL')) {
      const u = this.user(p.user_id);
      if (u) this.duty.set(u.id, { patrol: p, area: u.area, name: short(u), position: null, visited: new Set(JSON.parse(p.visited)) });
    }
    this.schedule();
  }

  // ---------------------------------------------------------------- database
  all(query, ...values) { return this.sql.exec(query, ...values).toArray(); }
  one(query, ...values) { return this.all(query, ...values)[0] ?? null; }
  user(id) { return this.full(this.one('SELECT * FROM users WHERE id=?', id)); }
  /** A row from users with the personal details filled in. "lookup" is what the phone column holds. */
  full(row) { return row && { ...row, lookup: row.phone, ...this.people.get(row.id) }; }
  name(id) { return short(this.people.get(id)); }
  /** The PIN that someone who is not approved yet sees, and the coordinators too. Made when first needed, different for everyone who waits. */
  pin(u) {
    if (!['pending', 'unverified'].includes(u.status)) return null;
    if (u.pin) return u.pin;
    let pin, tries = 0;
    do pin = randomWord(4, '0123456789'); while (this.one('SELECT 1 FROM users WHERE pin=?', pin) && ++tries < 200);
    this.all('UPDATE users SET pin=? WHERE id=?', pin, u.id);
    return pin;
  }
  badge(id) { return badge(this.one('SELECT walks FROM users WHERE id=?', id)?.walks ?? 0); }
  lookup(phone) { return lookup(this.vault, phone); }
  columns(id, details) { return columns(this.vault, id, details); }
  hashPassword(password) { return hashPassword(this.vault, password); }
  checkPassword(u, password) { return checkPassword(this.vault, u.pass, password); }

  /** Counts tries in a time window. These survive restarts, so waiting for the server to sleep does not reset them. */
  tries(name) { const t = this.one('SELECT * FROM tries WHERE name=?', name); return t && t.until > now() ? t.count : 0; }
  addTry(name, seconds, extend = false) {
    const count = this.tries(name) + 1, until = now() + seconds;
    if (count === 1) this.all('DELETE FROM tries WHERE until<?', now());
    this.all(`INSERT INTO tries(name,count,until) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET count=excluded.count${count === 1 || extend ? ', until=excluded.until' : ''}`, name, count, until);
    return count;
  }

  /** Remembers who did what to whom, by id only, for a year. When a coordinator deletes a member, "who" keeps the name, because the id no longer leads to one. */
  audit(by, target, what, area, who = null) {
    this.all('DELETE FROM audit WHERE at<?', now() - 365 * DAY);
    this.all('INSERT INTO audit(at,by,target,what,area,who) VALUES(?,?,?,?,?,?)', now(), by, target, what, area, who);
  }
  /** The name and ward of a member who is about to be deleted, for the list of coordinator actions. Encrypted when there is a key. */
  async keepName(id) {
    const { first, last, area } = this.user(id) ?? {}, kept = { name: `${first} ${last}`, area };
    return this.vault ? this.vault.seal(`audit ${id}`, kept) : JSON.stringify(kept);
  }
  async keptName(a) {
    try { return a.who[0] === '{' ? JSON.parse(a.who) : await this.vault.unseal(`audit ${a.target}`, a.who); }
    catch (e) { console.error(`A name in the coordinator actions could not be read. ${e.message}`); return null; }
  }

  // ---------------------------------------------------------------- requests and connections
  async fetch(request) {
    if (this.locked) return Response.json({ error: 'The watch server is locked. Tell your coordinator that DATA_KEY must be checked in Cloudflare.' }, { status: 503 });
    try {
      if (new URL(request.url).pathname === '/hub') return await this.connect(request);
      return await handle(this, request);
    } catch (e) {
      if (e instanceof Fail) return Response.json({ error: e.message }, { status: e.status });
      console.error(e.stack ?? e);
      return Response.json({ error: 'Something went wrong on the server. Please try again.' }, { status: 500 });
    }
  }

  async connect(request) {
    if (request.headers.get('Upgrade') !== 'websocket') throw new Fail('Expected a live connection.', 426);
    const u = await member(this, request), [client, server] = Object.values(new WebSocketPair());
    const open = this.sockets(u.id).sort((a, b) => a.deserializeAttachment().at - b.deserializeAttachment().at);
    for (const s of open.slice(0, Math.max(0, open.length - MAX_SOCKETS + 1))) s.close(4002, 'too many connections');
    this.ctx.acceptWebSocket(server, [u.id]);
    server.serializeAttachment({ user: u.id, area: u.area, at: Date.now(), expires: u.expires, mac: u.mac, id: randomHex(8) });
    return new Response(null, { status: 101, webSocket: client, headers: { 'Strict-Transport-Security': 'max-age=31536000' } });
  }

  /** Open connections of one member, or of everyone. A connection does not outlive the sign-in it was made with. */
  sockets(user) { return this.ctx.getWebSockets(user).filter(s => s.readyState === WebSocket.OPEN && !(s.deserializeAttachment().expires <= now())); }
  /** A phone that lost signal does not say goodbye, so also check that it answered recently. */
  connected(user) { return this.sockets(user).some(s => Date.now() - Math.max(s.deserializeAttachment().at, this.ctx.getWebSocketAutoResponseTimestamp(s)?.getTime() ?? 0) < 75000); }
  /** Ends every live connection of a member, for example after a password change, or only those of one sign-in. */
  disconnect(user, mac) { for (const s of this.sockets(user)) if (!mac || s.deserializeAttachment().mac === mac) s.close(4001, 'signed out'); }

  send(users, ...message) {
    const data = JSON.stringify(message);
    for (const user of new Set(users)) for (const s of this.sockets(user)) try { s.send(data); } catch { /* closing */ }
  }
  /** To everyone in a ward, and to coordinators of other wards who are looking at it. */
  sendArea(area, ...message) {
    const data = JSON.stringify(message);
    for (const s of this.sockets()) { const at = s.deserializeAttachment(); if (at.area === area || at.view === area) try { s.send(data); } catch { /* closing */ } }
  }
  /** Coordinators who have this ward on the screen although they live in another one. */
  viewers(area) { return this.sockets().map(s => s.deserializeAttachment()).filter(d => d.view === area).map(d => d.user); }
  /** Keeps the open connections of a member right after a change of ward or role: { area } or { view }. */
  setPlace(user, change) { for (const s of this.sockets(user)) s.serializeAttachment({ ...s.deserializeAttachment(), ...change }); }
  sectionMembers(section) { return this.all("SELECT u.id FROM members m JOIN users u ON u.id=m.user_id WHERE m.section_id=? AND u.status='active'", section).map(u => u.id); }

  webSocketMessage(socket, data) {
    if (this.locked || typeof data !== 'string' || data.length > 9000) return;
    const { user, expires } = socket.deserializeAttachment(), second = now(), flow = this.flow.get(socket);
    if (expires <= second) return socket.close(4001, 'signed out');
    if (flow?.second !== second) this.flow.set(socket, { second, count: 1 }); else if (++flow.count > MAX_MESSAGES) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    if (!Array.isArray(m)) return;
    const [id, method, a, b, c] = m, device = socket.deserializeAttachment(), channel = a === 'all' ? 'all' : 'section';
    let result = null;
    switch (method) {
      case 'Move': result = validFix({ lat: a, lon: b, accuracy: c }) ? this.move(user, a, b, c) : null; break;
      case 'Key': if (OPEN_KEY.test(a)) this.addKey(socket, device, a); break;
      case 'View': socket.serializeAttachment({ ...device, view: areas.has(a) && this.user(user)?.coordinator ? a : null }); break;
      case 'Talk': result = this.talk(user, channel, device); break;
      case 'TalkKeys': if (Array.isArray(b)) this.talkKeys(user, channel, device, b); break;
      case 'Audio': if (typeof b === 'string') this.audio(user, channel, device, b); break;
      case 'StopTalking': this.stopTalking(user, channel); break;
      case 'Dial': result = this.dial(user, String(a), device, b); break;
      case 'Answer': if (OPEN_KEY.test(a)) this.answer(user, device, a); break;
      case 'CallKey': if (OPEN_KEY.test(a)) this.callKey(user, device, a); break;
      case 'HangUp': if (this.inCall(user, device)) this.hangUp(user, 'ended'); break;
      case 'CallAudio': if (typeof a === 'string') this.callAudio(user, device, a); break;
    }
    if (id) socket.send(JSON.stringify(['reply', id, result]));
  }
  webSocketClose(socket) { this.gone(socket); }
  webSocketError(socket) { this.gone(socket); }
  gone(socket) {
    const { user, id } = socket.deserializeAttachment(), call = this.calls.get(user);
    try { socket.close(1000); } catch { /* already closed */ }
    // A call belongs to one phone at each end. While it rings, any phone of the person called may still answer.
    if (call && (call.devices.includes(id) || !call.answered && call.to === user && !this.sockets(user).some(s => s.deserializeAttachment().id !== id))) this.hangUp(user, 'connection lost');
  }

  // ---------------------------------------------------------------- patrols
  onDuty(user) { const d = this.duty.get(user); return d && d.patrol.ends > now() ? d : null; }
  patrolling(area) { return [...this.duty.values()].filter(d => d.area === area && d.patrol.ends > now()); }
  coverage(d) { return areas.get(d.area).coverage(d.patrol.section_id, d.visited); }
  walked(d) { return Object.values(this.coverage(d)).filter(percent => percent >= 60).length; }

  startPatrol(u, section, ends) {
    this.endPatrol(u.id); // one that ran out a moment ago and has not been tidied up yet
    const patrol = this.one('INSERT INTO patrols(user_id,section_id,started,ends) VALUES(?,?,?,?) RETURNING *', u.id, section, now(), ends);
    this.duty.set(u.id, { patrol, area: u.area, name: short(u), position: null, visited: new Set() });
    this.schedule();
    this.sendArea(u.area, 'duty');
    this.tellSpeakers(u.id, this.devices([u.id]));
  }
  setEnds(user, ends) {
    const { patrol } = this.duty.get(user);
    patrol.ends = ends;
    this.all('UPDATE patrols SET ends=? WHERE id=?', ends, patrol.id);
    this.schedule();
  }
  endPatrol(user, note = null) {
    const d = this.duty.get(user);
    if (!d) return;
    this.duty.delete(user);
    const p = d.patrol, ended = Math.min(now(), p.ends), streets = Object.entries(this.coverage(d)), walked = streets.filter(([, percent]) => percent >= 60);
    this.all("UPDATE patrols SET ended=?, note=?, streets_walked=?, streets_total=?, streets=?, visited='[]' WHERE id=?", ended, note, walked.length, streets.length, names(areas.get(d.area), walked.map(([id]) => id)), p.id);
    for (const [street] of walked) this.all('INSERT INTO walked(street_id,at) VALUES(?,?) ON CONFLICT(street_id) DO UPDATE SET at=excluded.at', street, ended);
    if (counts(walked.length, streets.length)) addWalk(this, user, walked.length);
    this.hangUp(user, 'ended');
    for (const [key, f] of [...this.floor]) if (f.user === user) this.release(user, key);
    this.schedule();
    this.sendArea(d.area, 'duty');
  }

  coordinators(area) { return this.all("SELECT id FROM users WHERE area=? AND coordinator=1 AND status='active'", area).map(u => u.id); }

  /** Shows a patroller's position to members of the same section and to the ward's coordinators and others who are looking at it, and notes the streets passed. Ignored when off duty. */
  move(user, lat, lon, accuracy) {
    const d = this.onDuty(user);
    if (!d) return null;
    const area = areas.get(d.area), section = d.patrol.section_id;
    d.position = { lat, lon, accuracy, at: now() };
    if (accuracy <= 60) {
      const [x, y] = area.xy(lat, lon), before = d.visited.size;
      area.samples(section).forEach((s, i) => { if ((s.x - x) ** 2 + (s.y - y) ** 2 < 35 * 35) d.visited.add(i); });
      if (d.visited.size !== before) this.all('UPDATE patrols SET visited=? WHERE id=?', JSON.stringify([...d.visited]), d.patrol.id);
    }
    this.send([...this.sectionMembers(section), ...this.coordinators(d.area), ...this.viewers(d.area)], 'position', user, d.name, section, d.position, this.walked(d));
    this.keepAwake();
    return this.coverage(d);
  }

  // ---------------------------------------------------------------- end-to-end encryption
  // Phones lock the sound themselves (public/js/seal.js). The server hands round their open keys and passes on what it cannot open. It never sees a secret key.
  /** The connections of these members that can take part: [connection id, open key]. */
  devices(users) { return [...new Set(users)].flatMap(u => this.sockets(u)).map(s => s.deserializeAttachment()).filter(d => d.key).map(d => [d.id, d.key]); }
  sendTo(user, id, ...message) { for (const s of this.sockets(user)) if (s.deserializeAttachment().id === id) try { s.send(JSON.stringify(message)); } catch { /* closing */ } }
  addKey(socket, device, key) {
    // The same phone after losing signal: its old connection may not have been noticed as lost yet.
    for (const s of this.sockets(device.user)) { const old = s.deserializeAttachment(); if (old.key === key && old.id !== device.id) { this.gone(s); } }
    socket.serializeAttachment({ ...device, key });
    this.tellSpeakers(device.user, [[device.id, key]]);
  }
  /** Someone who starts listening in the middle of a turn needs its key as well. */
  tellSpeakers(user, devices) {
    if (!devices.length || !this.onDuty(user)) return;
    for (const [key, f] of this.floor) if (f.user !== user && this.listeners(key).includes(user)) this.sendTo(f.user, f.device, 'listeners', key.endsWith(':all') ? 'all' : 'section', devices);
  }

  // ---------------------------------------------------------------- radio: one person talks at a time
  channelKey(d, channel) { return channel === 'all' ? `${d.area}:all` : d.patrol.section_id; }
  listeners(key) { return [...this.duty.values()].filter(d => d.patrol.ends > now() && (key === `${d.area}:all` || key === d.patrol.section_id)).map(d => d.patrol.user_id); }

  /** Answers with the phones that listen, or with the reason why not. */
  talk(user, channel, device) {
    const d = this.onDuty(user);
    if (!d) return 'Check in for your shift to use the radio.';
    if (!device.key) return OLD_APP;
    const key = this.channelKey(d, channel), f = this.floor.get(key), t = now();
    if (f && f.user !== user && t - f.last <= 3 && t - f.since < 60) return 'Someone else is talking.';
    this.floor.set(key, { user, device: device.id, since: t, last: t });
    const listeners = this.listeners(key);
    this.send(listeners, 'floor', channel, user, d.name);
    this.keepAwake();
    return this.devices(listeners.filter(u => u !== user));
  }
  /** Passes on the key of this turn, locked separately for each phone. */
  talkKeys(user, channel, device, keys) {
    const d = this.onDuty(user), key = d && this.channelKey(d, channel);
    if (!d || this.floor.get(key)?.device !== device.id) return;
    const locked = new Map(keys.slice(0, 80).filter(k => Array.isArray(k) && typeof k[1] === 'string' && k[1].length <= 100));
    for (const u of this.listeners(key)) if (u !== user) for (const s of this.sockets(u)) { const k = locked.get(s.deserializeAttachment().id); if (k) try { s.send(JSON.stringify(['turnKey', channel, user, device.key, k])); } catch { /* closing */ } }
  }
  audio(user, channel, device, data) {
    const d = this.onDuty(user), key = d && this.channelKey(d, channel), f = d && this.floor.get(key);
    if (f?.device !== device.id || now() - f.since >= 60) return;
    f.last = now();
    this.send(this.listeners(key).filter(u => u !== user), 'audio', channel, user, data);
  }
  stopTalking(user, channel) { const d = this.onDuty(user); if (d) this.release(user, this.channelKey(d, channel)); }
  release(user, key) {
    if (this.floor.get(key)?.user !== user) return;
    this.floor.delete(key);
    this.send([...this.listeners(key), user], 'floor', key.endsWith(':all') ? 'all' : 'section', null, null);
  }

  // ---------------------------------------------------------------- one-to-one calls between people on duty
  /** promise: a fingerprint of the key the caller's phone will send once the call is answered. */
  dial(user, to, device, promise) {
    const me = this.onDuty(user), other = this.onDuty(to);
    if (!me) return 'Check in for your shift to make calls.';
    if (!device.key || !PROMISE.test(promise)) return OLD_APP;
    if (user === to || other?.area !== me.area) return 'That person is no longer on duty.';
    if (!this.connected(to)) return `${other.name} is not connected right now.`;
    if (!this.devices([to]).length) return `${other.name} has an old version of the app open. It must be closed and opened again.`;
    if (this.calls.has(user)) return 'You are already in a call.';
    if (this.calls.has(to)) return `${other.name} is on another call.`;
    const call = { from: user, to, devices: [device.id], answered: false, started: now() }; // devices: the caller's connection, then the one that answered
    this.calls.set(user, call).set(to, call);
    this.send([to], 'call', 'incoming', user, me.name, promise);
    this.sendTo(user, device.id, 'call', 'ringing', to, other.name);
    this.keepAwake();
    return null;
  }
  answer(user, device, key) {
    const call = this.calls.get(user);
    if (!call || call.to !== user || call.answered) return;
    call.answered = true; call.devices.push(device.id);
    this.sendTo(user, device.id, 'call', 'connected', call.from, this.duty.get(call.from)?.name);
    for (const s of this.sockets(user)) { const { id } = s.deserializeAttachment(); if (id !== device.id) this.sendTo(user, id, 'call', 'ended', null, 'answered on another phone'); }
    this.sendTo(call.from, call.devices[0], 'call', 'connected', call.to, this.duty.get(call.to)?.name, key);
  }
  /** Ringing calls belong to every phone of the person called, answered ones to the two phones in use. */
  inCall(user, device) { const call = this.calls.get(user); return !!call && (call.devices.includes(device.id) || !call.answered && call.to === user); }
  callKey(user, device, key) {
    const call = this.calls.get(user);
    if (call?.answered && call.devices[0] === device.id) this.sendTo(call.to, call.devices[1], 'callKey', key);
  }
  hangUp(user, reason) {
    const call = this.calls.get(user);
    if (!call) return;
    this.calls.delete(call.from); this.calls.delete(call.to);
    if (call.answered) { this.sendTo(call.from, call.devices[0], 'call', 'ended', null, reason); this.sendTo(call.to, call.devices[1], 'call', 'ended', null, reason); }
    else { this.sendTo(call.from, call.devices[0], 'call', 'ended', null, reason); this.send([call.to], 'call', 'ended', null, reason); }
  }
  callAudio(user, device, data) {
    const call = this.calls.get(user), side = call?.answered ? call.devices.indexOf(device.id) : -1;
    if (side >= 0) this.sendTo(side ? call.from : call.to, call.devices[1 - side], 'callAudio', data);
  }

  /** Sends what is waiting for Telegram. One run at a time, so nothing goes out twice. */
  deliver() { return this.delivering ??= telegram.sendDue(this).catch(e => console.error(e.stack ?? e)).finally(() => { this.delivering = null; this.schedule(); }); }

  /** Sends the shift reminders that are due, one run at a time. */
  remind() { return this.reminding ??= push.remind(this).catch(e => { console.error(e.stack ?? e); this.remindAgain = now() + 60; }).finally(() => { this.reminding = null; this.schedule(); }); }

  /** Tells coordinators about members who wait for approval, and those members what was decided, one run at a time. */
  tell() { return this.telling ??= Promise.all([push.tellMembers(this), push.tellCoordinators(this)]).catch(e => { console.error(e.stack ?? e); this.tellAgain = now() + 60; }).finally(() => { this.telling = null; this.schedule(); }); }

  /** Tells members about an SOS and coordinators about other incidents, one run at a time. */
  alert() { return this.alerting ??= push.sendAlerts(this).catch(e => console.error(e.stack ?? e)).finally(() => { this.alerting = null; this.schedule(); }); }

  // ---------------------------------------------------------------- clean-up
  /** A running timer stops Cloudflare from putting the server to sleep, which would drop positions, calls and radio turns. */
  keepAwake() { this.timer ??= setInterval(() => this.tick(), 3000); }
  tick() {
    const t = now();
    for (const [user, d] of [...this.duty]) if (d.patrol.ends <= t) this.endPatrol(user);
    for (const c of new Set(this.calls.values())) if (!c.answered && t - c.started > 40) this.hangUp(c.from, 'no answer');
    for (const [key, f] of [...this.floor]) if (t - f.last > 3 || t - f.since >= 60) this.release(f.user, key);
    if (!this.calls.size && !this.floor.size && ![...this.duty.values()].some(d => d.position)) { clearInterval(this.timer); this.timer = undefined; }
  }

  /** Wakes the server when the next patrol runs out, a message or notification must go out or a photo without a report is a day old, even if nobody is connected. */
  schedule() {
    const orphan = this.one('SELECT MIN(created) t FROM photos WHERE token NOT IN (SELECT token FROM incidents)').t;
    const next = Math.min(...[...this.duty.values()].map(d => d.patrol.ends), orphan ? orphan + DAY : Infinity, issues.nextCleanUp(this), this.one('SELECT MIN(next) t FROM outgoing').t ?? Infinity, push.nextReminder(this), push.nextApproval(this), push.nextAlert(this));
    if (next < Infinity) this.ctx.storage.setAlarm(Math.max(next, now()) * 1000 + 1000); else this.ctx.storage.deleteAlarm();
  }
  async alarm() {
    const t = now();
    if (this.locked) return this.ctx.storage.setAlarm((t + 3600) * 1000);
    for (const [user, d] of [...this.duty]) if (d.patrol.ends <= t) this.endPatrol(user);
    for (const { id } of this.all('SELECT id FROM photos WHERE created<=? AND token NOT IN (SELECT token FROM incidents)', t - DAY)) this.deletePhoto(id);
    issues.cleanUp(this);
    // These also set the next alarm. Reminders wait a moment while there are alerts, because the free plan limits how much goes out at a time.
    await Promise.all(push.nextAlert(this) <= now() ? [this.alert(), this.deliver()] : [this.remind(), this.tell(), this.deliver()]);
  }
  deletePhoto(id) { this.all('DELETE FROM photo_data WHERE id=?', id); this.all('DELETE FROM photos WHERE id=?', id); }
}
