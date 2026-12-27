// The microphone for browsers that cannot read it directly (see openMic in radio.js).
import { Frames } from './frames.js';
const NOTHING = new Float32Array(128);
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.frames = new Frames(f => this.port.postMessage(f)); }
  process([input]) { this.frames.push(input[0] ?? NOTHING, sampleRate); return true; } // a microphone that skips a moment must not make the sound shorter, or the other phone runs dry
}
registerProcessor('mic', Mic);
