// Reads the microphone in a worker of its own, so that neither the map nor the sound engine can make it lose sound.
import { Frames } from './frames.js';
onmessage = async ({ data: readable }) => {
  const frames = new Frames(f => postMessage({ frame: f })), reader = readable.getReader();
  let next = null;
  while (true) {
    const { value: d, done } = await reader.read();
    if (done) return;
    const x = new Float32Array(d.numberOfFrames), rate = d.sampleRate, missing = next === null ? 0 : (d.timestamp - next) / 1e6;
    d.copyTo(x, { planeIndex: 0, format: 'f32-planar' });
    next = d.timestamp + d.duration;
    d.close();
    if (missing > .03) { postMessage({ missing }); frames.push(new Float32Array(Math.round(Math.min(1, missing) * rate)), rate); } // skipped by the phone: silence keeps the rhythm, or the other phone runs dry
    frames.push(x, rate);
  }
};
