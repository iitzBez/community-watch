// Push-to-talk radio and one-to-one calls. Sound goes through our server, so it works on any mobile network.
import { S, $, html, icon, toast, now } from './core.js';

let hub, ctx, mic, micTimer;
export const radio = { channel: 'section', talking: false, wanted: false, speaker: null, call: null };
let changed = () => {};

// ---------------------------------------------------------------- sound out
export function unlock() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}
addEventListener('pointerdown', () => { if (S.duty.me || ctx) unlock(); }, true);

const table = Float32Array.from({ length: 256 }, (_, i) => {
  const u = ~i & 0xff, exp = u >> 4 & 7, v = ((u & 0x0f) << 3) + 132 << exp;
  return (u & 0x80 ? 132 - v : v - 132) / 32768;
});
const nextAt = {};
function play(stream, data) {
  if (!ctx || ctx.state !== 'running') return;
  const bytes = atob(data), buffer = ctx.createBuffer(1, bytes.length, 8000), out = buffer.getChannelData(0);
  for (let i = 0; i < bytes.length; i++) out[i] = table[bytes.charCodeAt(i)];
  let at = nextAt[stream] ?? 0;
  if (at < ctx.currentTime) at = ctx.currentTime + .18;      // start, or recover after a gap
  if (at > ctx.currentTime + 1.2) return;                     // too far behind: drop to catch up
  const src = ctx.createBufferSource();
  src.buffer = buffer; src.connect(ctx.destination); src.start(at);
  nextAt[stream] = at + buffer.duration;
}
export function beep(notes, volume = .12) {
  if (!ctx || ctx.state !== 'running') return;
  let t = ctx.currentTime;
  for (const [f, d] of notes) {
    if (f) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = f; g.gain.value = volume; o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + d); }
    t += d;
  }
}

// ---------------------------------------------------------------- microphone
async function openMic() {
  clearTimeout(micTimer);
  if (mic) return;
  unlock();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in your browser settings.' : 'No microphone was found.'); }
  try {
    if (!ctx.micReady) { await ctx.audioWorklet.addModule('/js/mic-worklet.js'); ctx.micReady = true; }
    const source = ctx.createMediaStreamSource(stream), low = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3300 });
    const node = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const mute = new GainNode(ctx, { gain: 0 });
    source.connect(low).connect(node).connect(mute).connect(ctx.destination);
    node.port.onmessage = e => {
      const data = () => btoa(String.fromCharCode(...e.data));
      if (radio.call?.state === 'connected') { if (!radio.call.muted) send('CallAudio', data()); }
      else if (radio.talking) send('Audio', radio.channel, data());
    };
    mic = { stream, stop() { source.disconnect(); node.port.onmessage = null; stream.getTracks().forEach(t => t.stop()); } };
  } catch (e) { stream.getTracks().forEach(t => t.stop()); throw e; }
}
function closeMicSoon(ms = 20000) { clearTimeout(micTimer); micTimer = setTimeout(() => { mic?.stop(); mic = null; }, ms); }
const send = (...args) => hub.send(...args).catch(() => {});

// ---------------------------------------------------------------- push to talk
export async function talk() {
  if (radio.wanted || radio.call) return;
  radio.wanted = true; radio.talking = false; changed();
  try {
    await openMic();
    if (!radio.wanted) return closeMicSoon();
    const refused = await hub.invoke('Talk', radio.channel);
    if (refused) throw new Error(refused);
    if (!radio.wanted) { send('StopTalking', radio.channel); return closeMicSoon(); }
    radio.talking = true; navigator.vibrate?.(30);
  } catch (e) { radio.wanted = false; toast(e.message, 'bad'); closeMicSoon(); }
  changed();
}
export function stopTalking() {
  if (!radio.wanted) return;
  radio.wanted = false;
  if (radio.talking) { radio.talking = false; send('StopTalking', radio.channel); }
  if (mic) closeMicSoon();
  changed();
}

// ---------------------------------------------------------------- calls
let ringer;
const ring = on => {
  clearInterval(ringer); navigator.vibrate?.(0);
  if (!on) return;
  const once = () => { beep(radio.call?.state === 'incoming' ? [[660, .25], [880, .25], [660, .25]] : [[425, .5]], .15); if (radio.call?.state === 'incoming') navigator.vibrate?.([300, 150, 300]); };
  once(); ringer = setInterval(once, 2500);
};
export async function dial(user) {
  unlock();
  try { await openMic(); const refused = await hub.invoke('Dial', user); if (refused) throw new Error(refused); }
  catch (e) { toast(e.message, 'bad'); if (mic) closeMicSoon(1000); }
}
async function answer() {
  try { await openMic(); send('Answer'); } catch (e) { toast(e.message, 'bad'); send('HangUp'); }
}
let clock;
function drawCall() {
  const el = $('#call'), c = radio.call;
  el.hidden = !c; clearInterval(clock);
  if (!c) return;
  const label = () => c.state === 'incoming' ? 'is calling you' : c.state === 'ringing' ? 'Ringing' : `${Math.floor((now() - c.since) / 60)}:${String(Math.floor(now() - c.since) % 60).padStart(2, '0')}`;
  el.innerHTML = html`<div role="dialog" aria-label="Call"><h2>${c.name}</h2><p id="call-time">${label()}</p><div class="row">
    ${c.state === 'incoming' ? html`<button data-call="hangup" class="danger">Decline</button><button data-call="answer" class="primary">${icon('phone')} Answer</button>`
      : html`${c.state === 'connected' && html`<button data-call="mute" class="quiet" aria-pressed="${String(!!c.muted)}">${c.muted ? 'Unmute' : 'Mute'}</button>`}<button data-call="hangup" class="danger">Hang up</button>`}</div></div>`;
  if (c.state === 'connected') clock = setInterval(() => { $('#call-time').textContent = label(); }, 1000);
}
$('#call').addEventListener('click', e => {
  const b = e.target.closest('[data-call]')?.dataset.call;
  if (b === 'answer') answer();
  if (b === 'hangup') send('HangUp');
  if (b === 'mute') { radio.call.muted = !radio.call.muted; drawCall(); }
});

// ---------------------------------------------------------------- messages from the server
export function initRadio(connection, onChange) {
  hub = connection; changed = onChange;
  hub.on('floor', (channel, user, name) => {
    if (user === null && radio.speaker?.channel === channel) { if (radio.speaker.user !== S.me.id) beep([[1200, .06]]); radio.speaker = null; }
    if (user === null && channel === radio.channel && radio.talking) { radio.talking = radio.wanted = false; closeMicSoon(); toast('Your turn ended after 60 seconds. Press again to go on.'); }
    if (user) radio.speaker = { channel, user, name };
    changed();
  });
  hub.on('audio', (channel, user, data) => { if (!radio.call) play(user, data); });
  hub.on('callAudio', data => play('call', data));
  hub.on('call', (state, user, name) => {
    if (state === 'ended') {
      if (radio.call && name !== 'ended') toast(`Call ended: ${name}.`);
      radio.call = null; ring(false); if (mic) closeMicSoon(1000);
    } else {
      stopTalking();
      radio.call = { state, user, name, since: now() };
      ring(state !== 'connected');
    }
    drawCall(); changed();
  });
  hub.onreconnecting(() => { radio.call = null; radio.speaker = null; radio.talking = radio.wanted = false; ring(false); drawCall(); changed(); });
}
