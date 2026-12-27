// What a member has done since joining: finished patrols and booked hours that were missed. For the member's own profile and for coordinators.
import { areas } from './areas.js';
import { now, slotOf, SLOT, EARLY } from './util.js';

const LISTED = 200; // the totals always cover everything
const label = s => s.part ? `${s.name} (${s.part})` : s.name;
/** Names of streets, kept with the patrol as text, so that a later change to the sections does not rewrite history. */
export const names = (area, ids) => JSON.stringify(area.file.streets.filter(s => ids.includes(s.id)).map(label).sort());

/** Patrols from before the names were kept: "walked" still knows the last time of each street. Only filled in when that explains every street the patrol counted. */
export function addStreets(w) {
  if (w.all('PRAGMA table_info(patrols)').some(c => c.name === 'streets')) return;
  w.sql.exec('ALTER TABLE patrols ADD COLUMN streets TEXT');
  const last = new Map(w.all('SELECT street_id, at FROM walked').map(r => [r.street_id, r.at]));
  for (const p of w.all('SELECT id, section_id, ended, streets_walked FROM patrols WHERE ended IS NOT NULL')) {
    const area = [...areas.values()].find(a => a.sections.has(p.section_id));
    const ids = area?.streets(p.section_id).map(s => s.id).filter(id => last.get(id) === p.ended) ?? [];
    if (area && ids.length === p.streets_walked) w.all('UPDATE patrols SET streets=? WHERE id=?', names(area, ids), p.id);
  }
}

export function history(w, u) {
  // Someone who moved keeps the patrols of the ward they lived in before. Those are named with that ward.
  const at = id => { const a = [...areas.values()].find(a => a.sections.has(id)), here = a?.file.id === u.area; return { section: here ? id : null, name: !a ? 'A former section' : a.sections.get(id).name + (here ? '' : `, ${a.file.name}`) }; };
  const patrols = w.all('SELECT * FROM patrols WHERE user_id=? AND ended IS NOT NULL ORDER BY started DESC', u.id);
  // A half hour counts as completed when the member was checked in at some time during it. The one that is busy now does not count yet.
  // Bookings from the time when they were per hour count for that whole hour.
  const booked = w.all(`SELECT b.section_id, b.start, EXISTS(SELECT 1 FROM patrols p WHERE p.user_id=b.user_id AND p.section_id=b.section_id
      AND p.started<COALESCE(b.hour+3600,b.start+${SLOT}) AND COALESCE(p.ended,p.ends)>COALESCE(b.hour,b.start)) kept FROM bookings b WHERE b.user_id=? AND b.start<=? ORDER BY b.start`, u.id, now() - SLOT);
  const starts = new Set(w.all('SELECT section_id, start FROM bookings WHERE user_id=?', u.id).map(b => `${b.section_id} ${b.start}`));
  /** The whole shift that a patrol belongs to, also when the member came late or left early. */
  const shift = p => {
    const has = t => starts.has(`${p.section_id} ${t}`), last = Math.max(p.ended - 1, p.started + EARLY);
    let from = slotOf(p.started);
    while (from <= last && !has(from)) from += SLOT;
    if (from > last) return null;
    let to = from + SLOT;
    while (has(from - SLOT)) from -= SLOT;
    while (has(to)) to += SLOT;
    return [from, to];
  };
  const list = patrols.slice(0, LISTED).map(p => {
    return { ...at(p.section_id), from: p.started, to: p.ended, booked: shift(p),
      walked: p.streets_walked, total: p.streets_total, streets: p.streets ? JSON.parse(p.streets) : null, note: p.note };
  });
  const missed = [];
  for (const b of booked) {
    if (b.kept) continue;
    const before = missed.at(-1);
    if (before?.id === b.section_id && before.to === b.start) before.to += SLOT; else missed.push({ id: b.section_id, ...at(b.section_id), from: b.start, to: b.start + SLOT, missed: true });
  }
  return { joined: u.created, patrols: patrols.length, seconds: patrols.reduce((sum, p) => sum + p.ended - p.started, 0), streets: patrols.reduce((sum, p) => sum + (p.streets_walked ?? 0), 0),
    booked: booked.length * SLOT / 3600, kept: booked.filter(b => b.kept).length * SLOT / 3600, list: [...list, ...missed.slice(-LISTED)].sort((a, b) => b.from - a.from), more: patrols.length > LISTED };
}
