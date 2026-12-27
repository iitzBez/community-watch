// Turns microphone sound at any rate into pieces of 100 ms of 8 kHz mu-law (telephone quality, about 8 KB per second).
export class Frames {
  constructor(out) { this.out = out; this.frame = new Uint8Array(800); this.n = this.sum = this.count = this.phase = 0; this.x1 = this.x2 = this.y1 = this.y2 = 0; }
  /** Without this filter high tones would come back as noise at 8 kHz. */
  tune(rate) {
    this.rate = rate;
    const w = 2 * Math.PI * 3300 / rate, a = Math.sin(w) / Math.SQRT2, k = 1 + a;
    this.b = (1 - Math.cos(w)) / 2 / k; this.a1 = -2 * Math.cos(w) / k; this.a2 = (1 - a) / k;
  }
  push(samples, rate) {
    if (rate !== this.rate) this.tune(rate);
    for (const x of samples) {
      const y = this.b * (x + 2 * this.x1 + this.x2) - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
      this.sum += y; this.count++; this.phase += 8000;
      if (this.phase < rate) continue;
      this.phase -= rate;
      this.frame[this.n++] = encode(this.sum / this.count);
      this.sum = this.count = 0;
      if (this.n === 800) { this.out(this.frame.slice()); this.n = 0; }
    }
  }
}
function encode(f) {
  let s = Math.max(-32635, Math.min(32635, Math.round(f * 32767)));
  const sign = s < 0 ? 0x80 : 0;
  s = Math.abs(s) + 132;
  const exp = 31 - Math.clz32(s) - 7;
  return ~(sign | exp << 4 | s >> exp + 3 & 0x0f) & 0xff;
}
