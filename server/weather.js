// The weather for each ward, from Open-Meteo: free for apps without income or adverts, no account. It only learns where the ward is.
// Kept in memory, so all members together cause at most two requests an hour per ward.
import { areas } from './areas.js';
import { now } from './util.js';

const FRESH = 30 * 60, AGAIN = 5 * 60, STALE = 6 * 3600, DAYS = 16; // DAYS covers BOOKING_DAYS_AHEAD
const FIELDS = ['temperature_2m', 'precipitation_probability', 'weather_code', 'wind_gusts_10m'];

async function load(id) {
  const points = areas.get(id).file.boundary.flat(), middle = k => { const v = points.map(p => p[k]); return ((Math.min(...v) + Math.max(...v)) / 2).toFixed(2); };
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${middle(0)}&longitude=${middle(1)}&hourly=${FIELDS}&timeformat=unixtime&forecast_days=${DAYS}`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  const { hourly: h } = await r.json(), number = v => Number.isFinite(v) ? Math.round(v) : null;
  if (!h?.time?.length || h.time[1] - h.time[0] !== 3600) throw new Error('unexpected answer');
  return { from: h.time[0], hours: h.time.map((_, i) => FIELDS.map(f => number(h[f]?.[i]))) };
}

/** { from, hours: [[degrees, chance of rain in %, weather code, gusts in km/h], …] }, or null when there is no recent forecast. Never fails. */
export async function forecast(w, id) {
  const all = w.weather ??= new Map(), c = all.get(id) ?? all.set(id, { data: null, at: 0, tried: 0, busy: null }).get(id);
  if (now() - c.at >= FRESH && (c.busy || now() - c.tried >= AGAIN)) {
    c.busy ??= (c.tried = now(), load(id)).then(data => { c.data = data; c.at = now(); }).catch(e => console.error(`No weather. ${e.message}`)).finally(() => { c.busy = null; });
    await c.busy;
  }
  return now() - c.at < STALE ? c.data : null;
}
