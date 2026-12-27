// Known issues: suspects, vehicles and other things coordinators warn their own ward about. The text is encrypted with DATA_KEY, like members' details.
import { Fail, DAY, now, short, clip, notFound } from './util.js';

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS issues(id TEXT PRIMARY KEY, area TEXT NOT NULL, user_id TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS ix_issues_area ON issues(area, created);
  CREATE TABLE IF NOT EXISTS issue_photos(id TEXT PRIMARY KEY, issue TEXT NOT NULL, area TEXT NOT NULL, user_id TEXT NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, place INTEGER, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS ix_issue_photos ON issue_photos(issue);`;
const ID = /^[0-9a-f]{32}$/, MAX_ISSUES = 100, PHOTOS = 3;
const KINDS = ['person', 'vehicle', 'other'], CHOICES = { sex: ['Man', 'Woman'], ethnicity: ['Black', 'Coloured', 'Indian or Asian', 'White', 'Other'] };
const TEXTS = { title: 80, info: 2000, make: 100, colour: 60, reg: 30, age: 60, height: 60, looks: 500, seen: 500, caseNo: 60 };

/** Only what was filled in is kept, so empty fields can never show. */
function fields(b) {
  if (!KINDS.includes(b.kind)) throw new Fail('Choose what this is about.');
  const out = { kind: b.kind };
  for (const [k, max] of Object.entries(TEXTS)) { const v = clip(b[k], max); if (v) out[k] = k === 'reg' ? v.toUpperCase() : v; }
  for (const [k, list] of Object.entries(CHOICES)) if (list.includes(b[k])) out[k] = b[k];
  if (b.armed === true) out.armed = true;
  return out;
}
const read = (w, i) => i.data[0] === '{' ? JSON.parse(i.data) : w.vault.unseal(`issue ${i.id}`, i.data);

export async function list(w, u) {
  const rows = w.all('SELECT * FROM issues WHERE area=? ORDER BY updated DESC, id', u.area);
  const photos = Object.groupBy(w.all('SELECT id, issue FROM issue_photos WHERE area=? AND place IS NOT NULL ORDER BY place', u.area), p => p.issue);
  const known = rows.map(i => { const m = w.people.get(i.user_id); return m ? short(m) : null; });
  return Promise.all(rows.map(async (i, n) => ({ ...await read(w, i), id: i.id, created: i.created, updated: i.updated, by: known[n], mine: i.user_id === u.id, photos: (photos[i.id] ?? []).map(p => p.id) })));
}

/** Adds or changes one. The phone chooses the id, so sending it again after a lost answer does not add it twice. */
export async function save(w, u, id, b) {
  if (!ID.test(id)) throw notFound();
  const f = fields(b), wanted = [...new Set(Array.isArray(b.photos) ? b.photos : [])], text = JSON.stringify(f), data = w.vault ? await w.vault.seal(`issue ${id}`, f) : text;
  if (wanted.length > PHOTOS) throw new Fail(`You can add up to ${PHOTOS} photos.`);
  if (!wanted.length && !['title', 'info', 'make', 'reg', 'looks'].some(k => f[k])) throw new Fail('Add a photo, information, clothing or marks, or the vehicle. The rest alone fits too many people.');
  if (!w.user(u.id)?.coordinator) throw notFound(); // may have changed while the text was being encrypted
  const old = w.one('SELECT area FROM issues WHERE id=?', id);
  if (old ? old.area !== u.area : b.edit) throw new Fail('This item was removed.', 404);
  if (!old && w.one('SELECT COUNT(*) n FROM issues WHERE area=?', u.area).n >= MAX_ISSUES) throw new Fail(`There are already ${MAX_ISSUES} items. Remove old ones first.`, 409);
  for (const p of wanted) if (!w.one('SELECT 1 FROM issue_photos WHERE id=? AND issue=? AND area=?', p, id, u.area)) throw new Fail('A photo is missing. Remove it and add it again.');
  w.ctx.storage.transactionSync(() => {
    w.all('INSERT INTO issues(id,area,user_id,data,created,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated=excluded.updated', id, u.area, u.id, data, now(), now());
    w.all('UPDATE issue_photos SET place=NULL WHERE issue=?', id);
    wanted.forEach((p, n) => w.all('UPDATE issue_photos SET place=? WHERE id=?', n, p));
    w.all('DELETE FROM issue_photos WHERE issue=? AND place IS NULL', id);
  });
  w.audit(u.id, u.id, old ? 'issue-edit' : 'issue', u.area);
  w.sendArea(u.area, 'issues', !old, id);
  return {};
}

export function remove(w, u, id) {
  if (!w.one('DELETE FROM issues WHERE id=? AND area=? RETURNING id', id, u.area)) throw notFound();
  w.all('DELETE FROM issue_photos WHERE issue=?', id);
  w.audit(u.id, u.id, 'issue-off', u.area);
  w.sendArea(u.area, 'issues', false, id);
  return {};
}

/** Sent just before the item itself. Until that names it, nobody sees it, and it is dropped after a day. */
export function addPhoto(w, u, issue, id, { data, type }) {
  if (!ID.test(issue) || !ID.test(id)) throw notFound();
  const owner = w.one('SELECT area FROM issues WHERE id=?', issue), same = w.one('SELECT issue, user_id FROM issue_photos WHERE id=?', id);
  if (owner && owner.area !== u.area || same && (same.issue !== issue || same.user_id !== u.id)) throw notFound();
  if (same) return {};
  if (w.one('SELECT COUNT(*) n FROM issue_photos WHERE user_id=? AND place IS NULL', u.id).n >= 30) throw new Fail('Too many photos were not saved. Try again tomorrow.', 409);
  w.all('INSERT INTO issue_photos(id,issue,area,user_id,type,data,created) VALUES(?,?,?,?,?,?,?)', id, issue, u.area, u.id, type, data, now());
  w.schedule();
  return {};
}
export const nextCleanUp = w => (w.one('SELECT MIN(created) t FROM issue_photos WHERE place IS NULL').t ?? Infinity) + DAY;
export const cleanUp = w => w.all('DELETE FROM issue_photos WHERE place IS NULL AND created<=?', now() - DAY);
/** Only for members of the ward, and coordinators. Kept briefly on the phone, so that a removed photo is soon gone there too. */
export function photo(w, u, id, request) {
  const p = w.one('SELECT type, data FROM issue_photos WHERE id=? AND (area=? OR ?) AND place IS NOT NULL', id, u.area, u.coordinator);
  if (!p) throw notFound();
  // After that the phone only asks whether the photo still exists, and does not download it again.
  const headers = { 'Content-Type': p.type, 'Cache-Control': 'private, max-age=600', ETag: `"${id}"` };
  return request.headers.get('If-None-Match')?.includes(id) ? new Response(null, { status: 304, headers }) : new Response(p.data, { headers });
}
