// Counts patrols towards badges and the leaderboard. The names and colours of the badges are in public/js/badges.js.
import { areas } from './areas.js';
import { short } from './util.js';

const MILESTONES = [500, 250, 100, 50, 25, 10], TOP = 20;
/** The highest milestone reached, or 0. */
export const badge = walks => MILESTONES.find(m => walks >= m) ?? 0;
/** A patrol counts when at least half of the streets were walked, so checking in and out again earns nothing. */
export const counts = (walked, total) => total > 0 && walked * 2 >= total;

/** Kept with the member, so that nobody's patrols have to be counted again for every name on a screen. */
export function addWalks(w) {
  if (w.all('PRAGMA table_info(users)').some(c => c.name === 'walks')) return;
  w.ctx.storage.transactionSync(() => {
    w.sql.exec('ALTER TABLE users ADD COLUMN walks INTEGER NOT NULL DEFAULT 0');
    w.sql.exec('ALTER TABLE users ADD COLUMN walk_streets INTEGER NOT NULL DEFAULT 0');
    for (const p of w.all('SELECT user_id, streets_walked, streets_total FROM patrols WHERE ended IS NOT NULL')) if (counts(p.streets_walked, p.streets_total)) addWalk(w, p.user_id, p.streets_walked);
  });
}
export const addWalk = (w, user, streets) => w.all('UPDATE users SET walks=walks+1, walk_streets=walk_streets+? WHERE id=?', streets, user);

/** The most patrols in all wards. With the same number, whoever walked more streets comes first. */
export function leaderboard(w, u) {
  const all = w.all("SELECT id, area, walks FROM users WHERE status='active' AND walks>0 ORDER BY walks DESC, walk_streets DESC, created, id");
  return { top: all.slice(0, TOP).map(m => ({ name: short(w.people.get(m.id)), ward: areas.get(m.area)?.file.name ?? null, badge: badge(m.walks), patrols: m.walks, me: m.id === u.id })),
    place: all.findIndex(m => m.id === u.id) + 1, patrols: u.walks };
}
