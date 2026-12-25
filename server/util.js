// Small helpers shared by the server files. Times are Unix seconds; South Africa is UTC+2 all year.
export const SLOT = 3600, DAY = 86400, OFFSET = 7200;
export const now = () => Math.floor(Date.now() / 1000);
export const slotOf = t => t - t % SLOT;
/** Midnight in South Africa at the start of the day that contains t. */
export const startOfDay = t => t - (t + OFFSET) % DAY;
export const hhmm = t => new Date((t + OFFSET) * 1000).toISOString().slice(11, 16);

/** Thrown by any handler to answer with an error message for the member. */
export class Fail extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export const notFound = () => new Fail('Not found.', 404);

export const short = u => `${u.first} ${[...u.last][0]}`;
export const metres = d => d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
export const text = v => typeof v === 'string' ? v.trim() : '';
export const clip = (v, max) => text(v).slice(0, max) || null;
export const validFix = f => [f?.lat, f?.lon, f?.accuracy].every(Number.isFinite) && Math.abs(f.lat) <= 90 && Math.abs(f.lon) <= 180 && f.accuracy >= 0;

export function phone(raw) {
  let p = text(raw).replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  else if (p.startsWith('0')) p = '+27' + p.slice(1);
  else if (p.startsWith('27') && p.length === 11) p = '+' + p;
  return /^\+[1-9]\d{8,14}$/.test(p) && (!p.startsWith('+27') || p.length === 12) ? p : null;
}

// ---- secrets
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g) ?? [], x => parseInt(x, 16));
export const randomHex = bytes => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export function randomWord(length, letters = 'abcdefghjkmnpqrstuvwxyz23456789') {
  let out = '';
  while (out.length < length) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 256 - 256 % letters.length && out.length < length) out += letters[b % letters.length];
  return out;
}
const bytes = s => new TextEncoder().encode(s);
export async function sameText(a, b) {
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', bytes(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}
export async function sign(secret, message) {
  const key = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, bytes(message)));
}

const ROUNDS = 100000; // the most Cloudflare allows in one call
async function derive(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: unhex(salt), iterations: rounds }, key, 256));
}
export async function hashPassword(password) { const salt = randomHex(16); return `${ROUNDS}$${salt}$${await derive(password, salt, ROUNDS)}`; }
export async function checkPassword(stored, password) {
  if (typeof password !== 'string' || password.length > 200) return false;
  const [rounds, salt, hash] = stored.split('$');
  return sameText(hash, await derive(password, salt, +rounds));
}
