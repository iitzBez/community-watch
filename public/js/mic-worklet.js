// Turns microphone sound into 100 ms frames of 8 kHz mu-law (telephone quality, about 8 KB per second).
const NOTHING = new Float32Array(128);
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.frame = new Uint8Array(800); this.n = 0; this.sum = 0; this.count = 0; this.phase = 0; }
  process([input]) {
    const x = input[0] ?? NOTHING; // a microphone that skips a moment must not make the sound shorter, or the other phone runs dry
    for (const v of x) {
      this.sum += v; this.count++; this.phase += 8000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frame[this.n++] = encode(this.sum / this.count);
      this.sum = this.count = 0;
      if (this.n === 800) { this.port.postMessage(this.frame.slice()); this.n = 0; }
    }
    return true;
  }
}
function encode(f) {
  let s = Math.max(-32635, Math.min(32635, Math.round(f * 32767)));
  const sign = s < 0 ? 0x80 : 0;
  s = Math.abs(s) + 132;
  const exp = 31 - Math.clz32(s) - 7;
  return ~(sign | exp << 4 | s >> exp + 3 & 0x0f) & 0xff;
}
registerProcessor('mic', Mic);
