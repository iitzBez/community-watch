// Small helpers shared by the server files. Times are Unix seconds; South Africa is UTC+2 all year.
export const SLOT = 1800; // bookings are per half hour
export const EARLY = 15 * 60, GRACE = 15 * 60; // check-in opens this long before a shift, and a patrol may run on this long after it. Keep in step with core.js
export const DAY = 86400, OFFSET = 7200;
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

/** What counts as one visitor. A home or phone line gets billions of IPv6 addresses, so those count by their network. */
export function network(ip) {
  if (!ip?.includes(':') || ip.includes('.')) return ip ?? '';
  const [head, tail] = ip.toLowerCase().split('::').map(p => p.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':');
}

/** What a new password must have. public/js/core.js has the same list. */
const NEEDS = [[/^.{8,}$/su, '8 characters'], [/\p{Lu}/u, '1 uppercase letter'], [/\p{Ll}/u, '1 lowercase letter'], [/\p{N}/u, '1 number'], [/[^\p{L}\p{N}\s]/u, '1 special character']];
/** Refuses passwords that miss one of these or are guessed first. Returns the password. */
const COMMON = new Set(['', 'password', 'passw', 'passwoord', 'wagwoord', 'qwerty', 'qwertyuiop', 'qwertyuiopasdfghjklzxcvbnm', 'asdfghjkl', 'zxcvbnm', 'abc', 'abcdef', 'abcdefg', 'abcdefgh', 'abcdefghij', 'welcome', 'letmein', 'iloveyou', 'admin', 'administrator', 'changeme',
  'secret', 'monumentpark', 'waterkloof', 'erasmusrand', 'pretoria', 'southafrica', 'suidafrika', 'watchit', 'communitywatch', 'neighbourhoodwatch', 'springbok', 'springboks', 'bluebulls', 'kaizerchiefs', 'orlandopirates', 'test', 'temp', 'temporary']);
export function goodPassword(p, u) {
  if (typeof p !== 'string' || p.length > 200) throw new Fail('Choose a password of at most 200 characters.');
  const missing = NEEDS.filter(([rule]) => !rule.test(p)).map(([, name]) => name);
  if (missing.length) throw new Fail(`Your password still needs at least ${missing.join(', ')}.`);
  const lower = p.toLowerCase(), letters = lower.replace(/[^\p{L}]/gu, ''), leet = lower.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/[013457@$]/g, c => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' })[c]).replace(/[^\p{L}]/gu, '');
  const own = [u.first + u.last, u.last + u.first, u.first, u.last, u.street].map(x => x.toLowerCase().replace(/[^\p{L}]/gu, ''));
  if (new Set(lower).size < 5 || [letters, leet].some(x => COMMON.has(x) || own.includes(x))) throw new Fail('That password is too easy to guess. Do not use your name, your street or a common word on its own.');
  return p;
}

// ---- secrets
export const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const unhex = s => Uint8Array.from(s.match(/../g) ?? [], x => parseInt(x, 16));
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

