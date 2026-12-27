// Plays sound that arrives in pieces of 100 ms. Pieces never arrive evenly on a mobile network, so some sound is held back first.
// How much is learned from the connection itself: little on a steady one, more on an uneven one. Some phones also record slightly too little sound; then it is played at the speed at which it really arrives, instead of running dry again and again.
const RATE = 8000, PIECE = .1, SIZE = RATE * 4;
class Speaker extends AudioWorkletProcessor {
  constructor() { super(); this.streams = new Map(); this.hold = .45; this.gaps = 0; this.heard = 0; this.drift = new Map(); this.port.onmessage = e => this.take(e.data); }
  take({ stream, turn, n, data, end, clear }) {
    if (stream === 'check') { this.port.postMessage({ check: { gaps: this.gaps, hold: this.hold, heard: this.heard, arriving: this.arriving } }); return; }
    let s = this.streams.get(stream);
    if (clear) { this.streams.delete(stream); this.drift.delete(stream); return; }
    if (end) { if (s?.playing || s?.write > s?.read) s.end = true; else this.port.postMessage({ done: stream }); return; }
    // read and write count samples; the sound itself goes round in a ring
    if (s?.turn !== turn) this.streams.set(stream, s = { turn, ring: new Float32Array(SIZE), read: 0, write: 0, playing: false, first: 0, trips: [], low: Infinity, lows: [], since: currentTime, speed: 1, last: 0, gain: 0 });
    // How uneven the last 10 seconds were: the difference between the quickest and the slowest piece.
    this.heard++;
    s.trips.push(currentTime - n * PIECE); if (s.trips.length > 100) s.trips.shift();
    // Seconds lost per second of sound. Looks at the quickest pieces only, because a slow one says something about the network and not about the phone.
    const half = s.trips.length >> 1;
    if (half >= 15) {
      const lost = (Math.min(...s.trips.slice(half)) - Math.min(...s.trips.slice(0, half))) / (half * PIECE);
      this.drift.set(stream, Math.abs(lost) < .006 ? 0 : Math.min(.18, Math.max(-.05, lost))); // remembered for this person's next turn
    }
    const drift = this.drift.get(stream) ?? 0, even = s.trips.map((t, i) => t - drift * i * PIECE);
    this.arriving = 1 / (1 + drift);
    const want = Math.min(.9, Math.max(.3, Math.max(...even) - Math.min(...even) + .05));
    this.hold = want > this.hold ? want : this.hold + (want - this.hold) * .003;
    if (s.write - s.read < 1) s.first = currentTime;
    for (const v of data) s.ring[s.write++ % SIZE] = v;
    if (s.write - s.read > (this.hold + .8) * RATE) { s.read = s.write - (this.hold + .1) * RATE; s.lows = []; } // far behind after a long stop: catch up
    s.heard = currentTime;
  }
  process(_, [[out]]) {
    for (const [id, s] of this.streams) {
      const held = (s.write - s.read) / RATE;
      if (!s.playing && held > 0 && (held >= this.hold || currentTime - s.first >= this.hold)) { s.playing = true; s.low = Infinity; s.since = currentTime; }
      if (s.playing) {
        s.low = Math.min(s.low, held);
        if (currentTime - s.since >= 2) {
          s.lows.push(s.low); if (s.lows.length > 5) s.lows.shift();
          s.speed = s.low < .04 ? .96 : s.lows.length === 5 && Math.min(...s.lows) > .16 ? 1.05 : 1;
          if (s.speed > 1) s.lows = s.lows.map(x => x - .1);
          s.low = Infinity; s.since = currentTime;
        }
      }
      const step = RATE / sampleRate * s.speed / (1 + (this.drift.get(id) ?? 0)), fade = 1 / (.005 * sampleRate);
      for (let i = 0; i < out.length; i++) {
        if (s.playing && s.write - s.read < 2) { s.playing = false; s.read = s.write; if (!s.end) { this.gaps++; this.hold = Math.min(.9, this.hold + .1); } } // ran dry: hold back more from now on
        if (s.playing) {
          const at = Math.floor(s.read), part = s.read - at;
          s.last = s.ring[at % SIZE] * (1 - part) + s.ring[(at + 1) % SIZE] * part;
          s.read += step; s.gain = Math.min(1, s.gain + fade);
        } else s.gain = Math.max(0, s.gain - fade); // fades instead of clicking
        out[i] += s.last * s.gain;
      }
      if (!s.playing && s.end) { this.port.postMessage({ done: id }); this.streams.delete(id); }
      else if (!s.playing && currentTime - s.heard > 10) this.streams.delete(id);
    }
    return true;
  }
}
registerProcessor('speaker', Speaker);
