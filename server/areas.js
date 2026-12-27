// The wards ("areas" in the code): boundary, streets and patrol sections. To add one, build its JSON file and list it at the bottom.
// Each ward has its own sections, members, coordinators, radio, reports and Telegram group.
import w42 from '../areas/w42.json';
import e94 from '../areas/e94.json';

const KY = 110574, sq = x => x * x;

class Area {
  constructor(file) {
    this.file = file;
    this.sections = new Map(file.sections.map(s => [s.id, s]));
    this.kx = 111320 * Math.cos(file.boundary[0][0][0] * Math.PI / 180);
    this.sampled = new Map();
    /** The Cloudflare secret with the token of this ward's Telegram bot. "secret" in the ward file can shorten it, for example PTA for Pretoria. */
    this.secret = `TELEGRAM_TOKEN_${file.secret ?? [file.province, file.city, file.name.replace(/\s+/g, '')].join('_').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
  }

  /** Points about 30 m apart along each street of a section, used to work out which streets a patrol has walked. */
  samples(section) {
    let out = this.sampled.get(section);
    if (out) return out;
    out = [];
    for (const s of this.streets(section)) this.pieces(s, (ax, ay, bx, by) => {
      const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 30));
      for (let j = 0; j < n; j++) out.push({ street: s.id, x: ax + (bx - ax) * (j + .5) / n, y: ay + (by - ay) * (j + .5) / n });
    });
    this.sampled.set(section, out);
    return out;
  }

  streets(section) { return this.file.streets.filter(s => s.section === section); }
  xy(lat, lon) { return [lon * this.kx, lat * KY]; }
  pieces(street, visit) {
    for (const line of street.lines)
      for (let i = 1; i < line.length; i++) visit(...this.xy(...line[i - 1]), ...this.xy(...line[i]));
  }

  distance(streets, lat, lon) {
    const [px, py] = this.xy(lat, lon);
    let min = Infinity;
    for (const s of streets) this.pieces(s, (ax, ay, bx, by) => {
      const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
      min = Math.min(min, sq(px - ax - t * dx) + sq(py - ay - t * dy));
    });
    return Math.sqrt(min);
  }
  hasStreet(name) { return this.file.streets.some(s => s.name === name); }
  distanceToStreet(name, lat, lon) { return this.distance(this.file.streets.filter(s => s.name === name), lat, lon); }
  distanceToSection(id, lat, lon) { return this.distance(this.streets(id), lat, lon); }

  nearestSection(lat, lon, within) {
    let best = null, min = within;
    for (const id of this.sections.keys()) { const d = this.distanceToSection(id, lat, lon); if (d <= min) { min = d; best = id; } }
    return best;
  }

  contains(lat, lon) {
    return this.file.boundary.some(r => {
      let inside = false;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        if (r[i][0] > lat !== r[j][0] > lat && lon < (r[j][1] - r[i][1]) * (lat - r[i][0]) / (r[j][0] - r[i][0]) + r[i][1]) inside = !inside;
      return inside;
    });
  }

  /** Percentage walked per street, from the set of sample numbers a patrol has passed. */
  coverage(section, visited) {
    const total = {}, hit = {};
    this.samples(section).forEach((s, i) => { total[s.street] = (total[s.street] ?? 0) + 1; hit[s.street] = (hit[s.street] ?? 0) + visited.has(i); });
    return Object.fromEntries(Object.keys(total).map(id => [id, Math.round(100 * hit[id] / total[id])]));
  }
}

/** All wards of one city. */
export const wardsIn = (province, city) => [...areas.values()].filter(a => a.file.province === province && a.file.city === city);
/** The ward where a street is, seen from someone standing there: the ward around them first, then their own, then a neighbour with that street close by. */
export function findWard(current, street, lat, lon, within) {
  const near = [...wardsIn(current.file.province, current.file.city)].sort((a, b) => b.contains(lat, lon) - a.contains(lat, lon) || (b === current) - (a === current));
  return near.find(a => a.hasStreet(street) && a.distanceToStreet(street, lat, lon) <= within) ?? (current.hasStreet(street) ? current : near[0]);
}

export const areas = new Map([w42, e94].map(file => [file.id, new Area(file)]));
