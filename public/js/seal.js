// End-to-end encryption for the radio and calls. Keys are made on the phone and kept in memory only; the server passes on locked sound it cannot open.
// ECDH P-256 agrees on keys, HKDF-SHA-256 splits them, AES-256-GCM locks every 100 ms of sound.
const C = crypto.subtle, CURVE = { name: 'ECDH', namedCurve: 'P-256' }, utf8 = s => new TextEncoder().encode(s);
export const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

/** A new key pair: { secret, open }. The secret half cannot be read out, not even by this app. */
export async function pair() {
  const k = await C.generateKey(CURVE, false, ['deriveBits']);
  return { secret: k.privateKey, open: b64(await C.exportKey('raw', k.publicKey)) };
}
/** What two phones share. Both sides get the same answer from their own secret and the other's open key. */
async function shared(mine, theirs, salt) {
  const bits = await C.deriveBits({ name: 'ECDH', public: await C.importKey('raw', unb64(theirs), CURVE, false, []) }, mine.secret, 256);
  const base = await C.importKey('raw', bits, 'HKDF', false, ['deriveBits', 'deriveKey']), how = info => ({ name: 'HKDF', hash: 'SHA-256', salt: utf8(salt), info: utf8(info) });
  return { key: info => C.deriveKey(how(info), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']), bits: (info, n) => C.deriveBits(how(info), base, n) };
}

// ---------------------------------------------------------------- sound
// Each piece is: number (4 bytes), then the locked sound. A key is used by one sender only, so a number never repeats under the same key.
const iv = n => { const v = new Uint8Array(12); new DataView(v.buffer).setUint32(8, n); return v; };
/** Locks pieces of sound in order. */
export class Locker {
  constructor(key) { this.key = key; this.n = 0; }
  async lock(bytes) {
    const n = this.n++, sealed = new Uint8Array(await C.encrypt({ name: 'AES-GCM', iv: iv(n) }, this.key, bytes)), out = new Uint8Array(4 + sealed.length);
    new DataView(out.buffer).setUint32(0, n); out.set(sealed, 4);
    return b64(out);
  }
}
let openers = 0;
/** Opens them, and tells their number. Anything changed, repeated, out of order or locked with another key is refused. */
export class Opener {
  constructor(key) { this.key = key; this.last = -1; this.id = ++openers; }
  async open(text) {
    const data = unb64(text), n = new DataView(data.buffer).getUint32(0);
    if (n <= this.last) throw new Error('Repeated sound.');
    const bytes = new Uint8Array(await C.decrypt({ name: 'AES-GCM', iv: iv(n) }, this.key, data.subarray(4)));
    this.last = n;
    return { n, bytes, turn: this.id };
  }
}

// ---------------------------------------------------------------- calls
/** Sent before the key itself, so that nobody in between can go looking for a key that gives the same code. */
export const promise = async open => b64(await C.digest('SHA-256', unb64(open)));
/** The two sound keys of a call, and the code that both people see. */
export async function callKeys(mine, theirs, iAmCaller) {
  const [a, b] = iAmCaller ? [mine.open, theirs] : [theirs, mine.open], s = await shared(mine, theirs, `watch call v1 ${a} ${b}`);
  const caller = await s.key('caller speaks'), other = await s.key('other speaks'), n = new DataView(await s.bits('code', 64)).getBigUint64(0) % 1000000n;
  return { out: new Locker(iAmCaller ? caller : other), in: new Opener(iAmCaller ? other : caller), code: String(n).padStart(6, '0').replace(/^.../, '$& ') };
}

// ---------------------------------------------------------------- radio
// Every turn to talk has a new key. The speaker's phone locks it separately for each phone that listens.
const known = new Map();
function between(mine, theirs) {
  if (!known.has(theirs)) { if (known.size > 500) known.clear(); known.set(theirs, shared(mine, theirs, 'watch radio v1').then(s => s.key('turn key'))); }
  return known.get(theirs);
}
const bound = (speaker, listener, channel) => utf8(`${speaker} ${listener} ${channel}`);
export async function newTurn(mine, channel) {
  const raw = crypto.getRandomValues(new Uint8Array(32)), locker = new Locker(await C.importKey('raw', raw, 'AES-GCM', false, ['encrypt']));
  return { locker, async keyFor(theirs) {
    const v = crypto.getRandomValues(new Uint8Array(12)), sealed = await C.encrypt({ name: 'AES-GCM', iv: v, additionalData: bound(mine.open, theirs, channel) }, await between(mine, theirs), raw);
    return b64(v) + b64(sealed);
  } };
}
export async function openTurn(mine, speaker, channel, text) {
  const raw = await C.decrypt({ name: 'AES-GCM', iv: unb64(text.slice(0, 16)), additionalData: bound(speaker, mine.open, channel) }, await between(mine, speaker), unb64(text.slice(16)));
  return new Opener(await C.importKey('raw', raw, 'AES-GCM', false, ['decrypt']));
}
