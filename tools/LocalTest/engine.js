// Stand-ins for the Cloudflare features the server uses. Runs in a browser tab.
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// ---- answers: browsers refuse to build responses with cookies or status 101
const Real = Response;
globalThis.Response = class extends Real {
  constructor(body, init = {}) {
    super(body, { status: init.status === 101 ? 200 : init.status, headers: init.headers });
    this.cookie = init.cookie ?? (init.headers instanceof Headers ? null : init.headers?.['Set-Cookie']) ?? null;
    this.webSocket = init.webSocket;
    if (init.status === 101) Object.defineProperty(this, 'status', { value: 101 });
  }
  static json(data, init = {}) { return new Response(JSON.stringify(data), { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } }); }
};
crypto.subtle.timingSafeEqual = (a, b) => { const x = new Uint8Array(a), y = new Uint8Array(b); return x.length === y.length && x.every((v, i) => v === y[i]); };

// ---- database
function exec(sql, ...values) {
  const x = new XMLHttpRequest();
  x.open('POST', '/__sql', false);
  x.send(JSON.stringify({ sql, values: values.map(v => { if (v === undefined || typeof v === 'boolean') throw new TypeError(`Cloudflare does not accept ${v} in: ${sql}`); return v instanceof ArrayBuffer ? { blob: b64(new Uint8Array(v)) } : v; }) }));
  const r = JSON.parse(x.responseText);
  if (r.error) throw new Error(r.error);
  const rows = r.rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v?.blob ? unb64(v.blob).buffer : v])));
  return { toArray: () => rows };
}

// ---- live connections
const sockets = new Map();
class Socket {
  readyState = 1; tags = []; pong = null;
  send(data) { if (this.readyState !== 1) throw new TypeError('closed'); if (this.id) bridge.send(JSON.stringify({ type: 'send', id: this.id, data })); else (this.early ??= []).push(data); }
  close() { if (this.readyState === 3) return; this.readyState = 3; if (this.id) bridge.send(JSON.stringify({ type: 'close', id: this.id })); }
  serializeAttachment(v) { this.attachment = JSON.stringify(v); }
  deserializeAttachment() { return JSON.parse(this.attachment); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = this[0].server = new Socket(); } };
globalThis.WebSocketRequestResponsePair = class { constructor(ask, reply) { Object.assign(this, { ask, reply }); } };

let alarmTimer, auto;
const accepted = new Set();
const ctx = {
  storage: {
    sql: { exec, databaseSize: 0 },
    transactionSync(work) { exec('BEGIN'); try { const r = work(); exec('COMMIT'); return r; } catch (e) { exec('ROLLBACK'); throw e; } },
    setAlarm(t) { clearTimeout(alarmTimer); ctx.alarmAt = t; alarmTimer = setTimeout(() => { ctx.alarmAt = null; watch.alarm(); }, Math.min(2 ** 31 - 1, t - Date.now())); },
    deleteAlarm() { clearTimeout(alarmTimer); ctx.alarmAt = null; }
  },
  blockConcurrencyWhile(work) { return ctx.ready = work(); }, waitUntil() {},
  setWebSocketAutoResponse(pair) { auto = pair; }, getWebSocketAutoResponseTimestamp: s => s.pong,
  acceptWebSocket(s, tags) { s.tags = tags; accepted.add(s); },
  getWebSockets: tag => [...accepted].filter(s => tag === undefined || s.tags.includes(tag))
};

// ---- Telegram: nothing leaves this computer. telegram.log shows what was sent; set telegram.fail to an answer to pretend an error.
const realFetch = fetch, telegram = globalThis.telegram = { log: [], updates: [], fail: null };
// Push services: push.log shows what was sent; set push.status to pretend an error, or push.real to really send.
const push = globalThis.push = { log: [], status: 201, real: false };
globalThis.weather = { real: false, fail: false, rain: 10, code: 1, gusts: 20, log: [] };
globalThis.fetch = async (url, options) => {
  if (options?.headers?.TTL && !push.real) { push.log.push({ url: String(url), headers: options.headers, body: options.body, at: Date.now() }); return new Real(null, { status: push.status }); }
  if (String(url).startsWith('https://api.open-meteo.com/') && !weather.real) {
    weather.log.push(String(url));
    if (weather.fail) throw new TypeError('offline');
    const from = Math.floor(Date.now() / 86400000) * 86400, time = Array.from({ length: 384 }, (_, i) => from + i * 3600), all = v => time.map(() => v);
    return Real.json({ hourly: { time, temperature_2m: time.map((_, i) => 18 + i % 6), precipitation_probability: all(weather.rain), weather_code: all(weather.code), wind_gusts_10m: all(weather.gusts) } });
  }
  if (!String(url).startsWith('https://api.telegram.org/')) return realFetch(url, options);
  const method = String(url).split('/').pop(), fields = options.body instanceof FormData ? Object.fromEntries(options.body) : JSON.parse(options.body);
  if (telegram.fail === 'offline') throw new TypeError('offline');
  const fail = telegram.fail && method.startsWith('send') ? telegram.fail : null;
  telegram.log.push({ bot: String(url).split('/bot')[1].split(':')[0], method, fields, failed: !!fail });
  if (fail?.once) telegram.fail = null;
  if (fail) return Real.json({ ok: false, ...fail });
  if (method === 'getUpdates' && fields.offset) telegram.updates = telegram.updates.filter(u => u.update_id >= fields.offset);
  return Real.json({ ok: true, result: { getMe: { username: 'LocalTestBot' }, getUpdates: telegram.updates }[method] ?? { message_id: telegram.log.length } });
};

const env = { ...JSON.parse(document.getElementById('settings').textContent.replace(/^\s*\/\/.*$|\s\/\/ .*$/gm, '')).vars, TEST_MODE: 'true', SETUP_CODE: 'LOCALTEST1', TELEGRAM_TOKEN: '1:only-for-tests-on-this-computer-0123456789', DATA_KEY: 'only-for-tests-on-this-computer-0123456789' };
let watch;
env.WATCH = { idFromName: n => n, get: () => ({ fetch: async r => { await ctx.ready; return watch.fetch(r); } }) };
const { default: worker, Watch } = await import('/__src/server/index.js');
/** Starts a fresh server object with the same database and connections, as Cloudflare does after sleeping. */
globalThis.restart = () => { clearInterval(watch?.timer); watch = globalThis.watch = new Watch(ctx, env); return ctx.ready; };
await restart();
Object.assign(globalThis, { ctx, env, exec, worker });

const bridge = new WebSocket(`ws://${location.host}/__bridge`);
bridge.onopen = () => { document.getElementById('state').textContent = 'Running'; };
bridge.onclose = () => { document.getElementById('state').textContent = 'Stopped. Start the program again and reload.'; };
bridge.onmessage = async e => {
  const m = JSON.parse(e.data), s = sockets.get(m.id);
  if (m.type === 'request') {
    const body = unb64(m.body), headers = new Headers(m.headers), r = await worker.fetch({ url: m.url, method: m.method, headers, json: async () => JSON.parse(new TextDecoder().decode(body)), arrayBuffer: async () => body.buffer }, env);
    if (r.status === 101) sockets.set(m.id, r.webSocket.server);
    bridge.send(JSON.stringify({ type: 'answer', id: m.id, status: r.status, headers: [...r.headers, ...(r.cookie ? [['Set-Cookie', r.cookie]] : [])], body: r.status === 101 ? '' : b64(new Uint8Array(await r.arrayBuffer())) }));
  }
  if (m.type === 'open') { s.id = m.id; s.early?.forEach(d => s.send(d)); }
  if (m.type === 'message') { if (m.data === auto.ask) { s.pong = new Date(); s.send(auto.reply); } else watch.webSocketMessage(s, m.data); }
  if (m.type === 'closed') { sockets.delete(m.id); if (s) { const open = s.readyState === 1; s.readyState = 3; if (open) watch.webSocketClose(s); accepted.delete(s); } }
};
