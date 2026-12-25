// GPS: one good fix for verification and check-in, and continuous updates during a patrol.
import { S, streetsOf, now } from './core.js';

export const pretend = { mode: 'real' }; // only used when the server runs in test mode
let last = null; // latest known position, kept for quick incident reports

const errors = {
  1: 'Location is blocked. Allow location for this site in your browser settings, then try again.',
  2: 'Your phone cannot find its location. Go outside and try again.',
  3: 'Finding your location took too long. Go outside and try again.'
};
const toFix = p => ({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), at: now() });

function pretendFix() {
  const mid = lines => { const l = lines.reduce((a, b) => b.length > a.length ? b : a); return l[Math.floor(l.length / 2)]; };
  if (pretend.mode === 'far') return { lat: -25.7479, lon: 28.1879, accuracy: 10, at: now() };
  if (pretend.mode === 'home') {
    const s = S.area.streets.find(s => s.name === S.me?.street) ?? S.area.streets[0];
    const [lat, lon] = mid(s.lines);
    return { lat, lon, accuracy: 12, at: now() };
  }
  // walk: follow every street in the section, about 40 m per update
  const id = S.duty.me?.section ?? S.bookings.find(b => b.start <= now())?.section ?? S.bookings[0]?.section ?? S.section ?? S.area.sections[0].id;
  if (pretend.section !== id) {
    pretend.section = id; pretend.step = 0; pretend.path = [];
    for (const s of streetsOf(id)) for (const l of s.lines) for (let i = 1; i < l.length; i++) {
      const [a, b] = [l[i - 1], l[i]], n = Math.max(1, Math.round(Math.hypot((a[0] - b[0]) * 110574, (a[1] - b[1]) * 100200) / 40));
      for (let j = 0; j < n; j++) pretend.path.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
    }
  }
  const [lat, lon] = pretend.path[pretend.step++ % pretend.path.length];
  return { lat, lon, accuracy: 8, at: now() };
}

/** Waits up to 15 s for a precise position and returns the best one found. */
export function getFix(onProgress) {
  if (pretend.mode !== 'real') return Promise.resolve(last = pretendFix());
  if (!navigator.geolocation) return Promise.reject(new Error('This browser cannot share your location.'));
  return new Promise((resolve, reject) => {
    let best = null;
    const finish = err => { navigator.geolocation.clearWatch(id); clearTimeout(timer); best ? resolve(last = best) : reject(new Error(errors[err?.code] ?? errors[3])); };
    const id = navigator.geolocation.watchPosition(p => {
      const f = toFix(p);
      if (!best || f.accuracy < best.accuracy) best = f;
      onProgress?.(best);
      if (best.accuracy <= 25) finish();
    }, e => { if (e.code === 1 || !best) finish(e); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    const timer = setTimeout(finish, 15000);
  });
}

/** Sends positions to the callback until the returned function is called. */
export function follow(onFix, onError) {
  if (pretend.mode !== 'real') {
    const t = setInterval(() => onFix(last = pretendFix()), 2000);
    return () => clearInterval(t);
  }
  const id = navigator.geolocation.watchPosition(p => onFix(last = toFix(p)), e => onError(errors[e.code]), { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  return () => navigator.geolocation.clearWatch(id);
}

export const lastFix = (maxAge = 120) => last && now() - last.at < maxAge ? last : null;
