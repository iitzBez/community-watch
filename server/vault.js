// Protects members' personal details and passwords with DATA_KEY, a secret kept in Cloudflare's settings and never in the database.
// Without DATA_KEY everything still works, unprotected. Once it has been used, the server refuses to run without the same key.
import { hex, unhex, sign, sameText } from './util.js';

const DETAILS = ['first', 'last', 'phone', 'house', 'street'];
const pick = u => Object.fromEntries(DETAILS.map(k => [k, u[k]]));
const utf8 = s => new TextEncoder().encode(s);

export class Vault {
  /** Null when no key is set. One purpose per key, all made from DATA_KEY. */
  static async open(secret) {
    secret = (secret ?? '').trim();
    if (!secret) return null;
    if (secret.length < 32) throw new Error('DATA_KEY is too short: it needs at least 32 random characters.');
    const v = new Vault(), key = purpose => sign(secret, `watch ${purpose} v1`);
    [v.check, v.phones, v.passwords] = await Promise.all(['check', 'phones', 'passwords'].map(key));
    v.aes = await crypto.subtle.importKey('raw', unhex(await key('details')), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return v;
  }
  /** AES-256-GCM. The owner is bound in, so a sealed value copied to another row does not open. */
  async seal(owner, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return `${hex(iv)}.${hex(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(owner) }, this.aes, utf8(JSON.stringify(value))))}`;
  }
  async unseal(owner, sealed) {
    const [iv, data] = sealed.split('.').map(unhex);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(owner) }, this.aes, data)));
  }
}

// ---------------------------------------------------------------- phone numbers: a keyed code that finds an account but does not reveal the number
export const lookup = (vault, phone) => vault ? sign(vault.phones, phone) : phone;

/** The columns to store for a member: sealed details with blanks in their place, or plain ones when there is no key. */
export async function columns(vault, id, u) {
  const d = pick(u);
  return vault ? { first: '', last: '', house: '', street: '', phone: await lookup(vault, d.phone), sealed: await vault.seal(`user ${id}`, d) } : { ...d, sealed: null };
}

// ---------------------------------------------------------------- passwords
// Without a key: "rounds$salt$hash". With one: "k$salt$code", where the hash is stretched twice more and then mixed with the key.
// An old hash can be turned into the new form without knowing the password.
const ROUNDS = 100000; // the most Cloudflare allows in one call
async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: unhex(salt), iterations: ROUNDS }, key, 256));
}
async function strengthen(vault, salt, hash) {
  for (let i = 0; i < 2; i++) hash = await derive(hash, salt);
  return `k$${salt}$${await sign(vault.passwords, hash)}`;
}
export async function hashPassword(vault, password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16))), hash = await derive(password, salt);
  return vault ? strengthen(vault, salt, hash) : `${ROUNDS}$${salt}$${hash}`;
}
export async function checkPassword(vault, stored, password) {
  if (typeof password !== 'string' || password.length > 200) return false;
  const [kind, salt] = stored.split('$'), hash = await derive(password, salt);
  return sameText(stored, kind === 'k' ? await strengthen(vault, salt, hash) : `${kind}$${salt}$${hash}`);
}

// ---------------------------------------------------------------- start-up
/** Opens the database with the key, protecting anything that is not protected yet. Returns the vault, the sign-in secret and everyone's details. */
export async function unlock(db, dataKey, newSecret) {
  const saved = name => db.one('SELECT value FROM settings WHERE name=?', name)?.value;
  const save = (name, value) => db.all('INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, value);
  const vault = await Vault.open(dataKey), check = saved('key_check'), people = new Map();
  if (check && !vault) throw new Error('DATA_KEY is missing. Put the same key back in the Cloudflare settings.');
  if (check && !await sameText(check, vault.check)) throw new Error('DATA_KEY is not the key this database was protected with. Put the original key back.');
  if (vault && !check) save('key_check', vault.check);

  // The secret that signs the sign-in cookies.
  const sealed = saved('secret_sealed');
  let secret = sealed ? await vault.unseal('secret', sealed) : saved('secret');
  if (!secret) { secret = newSecret; if (!vault) save('secret', secret); }
  if (vault && !sealed) { save('secret_sealed', await vault.seal('secret', secret)); db.all("DELETE FROM settings WHERE name='secret'"); }

  if (vault) db.all("DELETE FROM tries WHERE name LIKE 'login +%'"); // these held phone numbers
  for (const u of db.all('SELECT * FROM users')) {
    if (u.sealed) { people.set(u.id, await vault.unseal(`user ${u.id}`, u.sealed)); continue; }
    people.set(u.id, pick(u));
    if (!vault) continue;
    const c = await columns(vault, u.id, u), [kind, salt, hash] = u.pass.split('$'), pass = kind === 'k' ? u.pass : await strengthen(vault, salt, hash);
    // One update per member, so stopping halfway leaves everyone either fully converted or untouched.
    db.all('UPDATE users SET first=?, last=?, house=?, street=?, phone=?, sealed=?, pass=? WHERE id=?', c.first, c.last, c.house, c.street, c.phone, c.sealed, pass, u.id);
  }
  return { vault, secret, people };
}
