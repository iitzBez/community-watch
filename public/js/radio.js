// Push-to-talk radio and one-to-one calls. Sound goes through our server, so it works on any mobile network, but it is locked on the phone (seal.js).
import { S, $, html, icon, toast, now } from './core.js';
import { pair, promise, callKeys, newTurn, openTurn } from './seal.js';

let hub, ctx, mic, micTimer, speaker;
export const radio = { channel: 'section', talking: false, wanted: false, speaker: null, call: null };
let changed = () => {};

// ---------------------------------------------------------------- sound out
const DIRECT = 'MediaStreamTrackProcessor' in window; // Chrome and Android can hand over the microphone without the browser's sound engine
export function unlock() {
  // A reserve of 60 ms in the sound chip helps slower phones, but a microphone inside the sound engine loses sound with it.
  ctx ??= new AudioContext({ latencyHint: DIRECT ? .06 : 'balanced' });
  speaker ??= openSpeaker().catch(() => { speaker = null; });
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}
addEventListener('pointerdown', () => { if (S.duty.me || ctx) unlock(); }, true);

const table = Float32Array.from({ length: 256 }, (_, i) => {
  const u = ~i & 0xff, exp = u >> 4 & 7, v = ((u & 0x0f) << 3) + 132 << exp;
  return (u & 0x80 ? 132 - v : v - 132) / 32768;
});
const LOUDER = 2.2;
async function openSpeaker() {
  await ctx.audioWorklet.addModule('/js/speaker-worklet.js');
  const node = new AudioWorkletNode(ctx, 'speaker', { numberOfInputs: 0, outputChannelCount: [1] });
  node.port.onmessage = e => { if (e.data.check) showCheck(e.data.check); else beep([[1200, .06]]); }; // otherwise somebody's turn has been played to the end
  // Louder than it arrives, because a phone at full volume is still soft: quiet voices are lifted most, and peaks are rounded off instead of crackling.
  node.connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3600 }))
    .connect(new DynamicsCompressorNode(ctx, { threshold: -30, knee: 12, ratio: 6, attack: .004, release: .18 }))
    .connect(new GainNode(ctx, { gain: LOUDER / 4 })).connect(new WaveShaperNode(ctx, { curve: Float32Array.from({ length: 2049 }, (_, i) => Math.tanh((i / 1024 - 1) * 4)) }))
    .connect(ctx.destination);
  return node;
}
const toSpeaker = async message => (await speaker)?.port.postMessage(message);
function play(stream, { n, bytes, turn }) {
  if (ctx?.state === 'running') return toSpeaker({ stream, turn, n, data: Float32Array.from(bytes, b => table[b]) });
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
  const onFrame = frame => {
    const c = radio.call, t = turn;
    if (c?.state === 'connected') { if (c.keys) speak(async () => { const data = await c.keys.out.lock(c.muted ? SILENCE : frame); if (radio.call === c) await send('CallAudio', data); }); }
    else if (radio.talking) speak(async () => { const data = await t.locker.lock(frame); if (turn === t) await send('Audio', t.channel, data); });
  };
  if (DIRECT) return void (mic = readMic(stream, onFrame));
  try {
    if (!ctx.micReady) { await ctx.audioWorklet.addModule('/js/mic-worklet.js'); ctx.micReady = true; }
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const mute = new GainNode(ctx, { gain: 0 });
    source.connect(node).connect(mute).connect(ctx.destination);
    node.port.onmessage = e => onFrame(e.data);
    mic = { stream, stop() { source.disconnect(); node.port.onmessage = null; stream.getTracks().forEach(t => t.stop()); } };
  } catch (e) { stream.getTracks().forEach(t => t.stop()); throw e; }
}
/** Reads the microphone straight from the phone, so that nothing is lost when the sound engine is late. */
function readMic(stream, onFrame) {
  const track = stream.getAudioTracks()[0], { readable } = new MediaStreamTrackProcessor({ track, maxBufferSize: 100 }), worker = new Worker('/js/mic-reader.js', { type: 'module' });
  worker.onmessage = ({ data }) => { if (data.frame) onFrame(data.frame); else lost += data.missing; };
  worker.onerror = () => toast('The microphone could not be read. Close the app and open it again.', 'bad');
  worker.postMessage(readable, [readable]);
  return { stream, stop() { track.stop(); worker.terminate(); } };
}
let lost = 0; // seconds of sound that the microphone skipped in this call
function closeMicSoon(ms = 20000) { clearTimeout(micTimer); micTimer = setTimeout(() => { mic?.stop(); mic = null; }, ms); }
const send = (...args) => hub.send(...args).catch(() => {});

// ---------------------------------------------------------------- encryption
const mine = pair(); // this phone's radio key, new every time the app opens
mine.catch(() => {});
const SILENCE = new Uint8Array(800).fill(255); // sent while muted, so that the other phone keeps its rhythm
let turn = null;             // my own turn to talk: { channel, locker, keyFor }
const heard = new Map();     // channel and speaker -> what opens the current turn
const inOrder = () => { let last = Promise.resolve(); return work => { last = last.then(work).catch(() => {}); }; };
const speak = inOrder(), listen = inOrder(); // locking takes a moment, and sound must stay in order
async function shareTurn(t, devices) {
  const keys = (await Promise.all(devices.map(async ([id, open]) => { try { return [id, await t.keyFor(open)]; } catch { return null; } }))).filter(Boolean);
  for (let i = 0; i < keys.length; i += 50) if (turn === t) await send('TalkKeys', t.channel, keys.slice(i, i + 50));
}

// ---------------------------------------------------------------- push to talk
export async function talk() {
  if (radio.wanted || radio.call) return;
  radio.wanted = true; radio.talking = false; changed();
  try {
    await openMic();
    const channel = radio.channel, t = { channel, ...await newTurn(await mine, channel) };
    if (!radio.wanted) return closeMicSoon();
    turn = t; // set before asking, because a new listener can be announced straight after the answer
    const listeners = await hub.invoke('Talk', channel);
    if (!Array.isArray(listeners)) throw new Error(listeners ?? 'The radio is being updated. Try again in a minute.');
    if (turn === t) await shareTurn(t, listeners);
    if (!radio.wanted || turn !== t) { send('StopTalking', channel); return closeMicSoon(); }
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
let ringer, calling = null; // calling: the key pair for the call being made or answered
const ring = on => {
  clearInterval(ringer); navigator.vibrate?.(0);
  if (!on) return;
  const once = () => { const incoming = radio.call?.state === 'incoming'; beep(incoming ? [[660, .25], [880, .25], [660, .25]] : [[425, .5]], incoming ? .7 : .25); if (radio.call?.state === 'incoming') navigator.vibrate?.([300, 150, 300]); };
  once(); ringer = setInterval(once, 2500);
};
export async function dial(user) {
  unlock();
  try { await openMic(); calling = await pair(); const refused = await hub.invoke('Dial', user, await promise(calling.open)); if (refused) throw new Error(refused); }
  catch (e) { toast(e.message, 'bad'); if (mic) closeMicSoon(1000); }
}
async function answer() {
  const c = radio.call; // the fingerprint is fixed before our own key goes out
  try { await openMic(); const k = await pair(); calling = { ...k, promise: c.promise }; send('Answer', k.open); } catch (e) { toast(e.message, 'bad'); send('HangUp'); }
}
/** Both phones have each other's key: sound can start, and both show the same code. */
async function secure(c, theirs, iAmCaller) {
  const mine = calling;
  calling = null; // one try per call: trying many keys could end in a matching code
  try {
    if (!mine || !iAmCaller && await promise(theirs) !== mine.promise) throw new Error();
    if (iAmCaller) send('CallKey', mine.open);
    const keys = await callKeys(mine, theirs, iAmCaller);
    if (radio.call === c) { c.keys = keys; drawCall(); }
  } catch { if (radio.call === c) { toast('The call could not be encrypted, so it was ended.', 'bad'); send('HangUp'); } }
}
/** Tap the time during a call to see how the sound arrives. For finding out which phone or connection is at fault. */
let started = null; // both clocks at the start of the call: the sound chip's falls behind when it does not get its sound in time
function showCheck({ gaps, hold, heard, arriving }) {
  const el = $('#call-check');
  if (el) el.textContent = `Breaks: ${gaps}. Held back: ${Math.round(hold * 1000)} ms. Arriving: ${arriving ? `${Math.round(arriving * 100)}%` : 'measuring'}. Pieces: ${heard}. Sound chip: ${ctx.sampleRate / 1000} kHz, ${Math.round((ctx.baseLatency ?? 0) * 1000)} ms, ${started ? Math.max(0, Math.round(performance.now() - started.real - (ctx.currentTime - started.chip) * 1000)) : 0} ms behind. Microphone: ${DIRECT ? `direct, ${Math.round(lost * 1000)} ms skipped` : 'sound engine'}.`;
}
let clock, checking = false;
function drawCall() {
  const el = $('#call'), c = radio.call;
  el.hidden = !c; el.className = c && c.state !== 'incoming' ? 'bar' : ''; clearInterval(clock); // a bar leaves the map in view
  if (!c) return;
  const label = () => c.state === 'incoming' ? 'is calling you' : c.state === 'ringing' ? 'Ringing' : `${Math.floor((now() - c.since) / 60)}:${String(Math.floor(now() - c.since) % 60).padStart(2, '0')}`;
  el.innerHTML = html`<div role="dialog" aria-label="Call"><h2>${c.name}</h2><p id="call-time" data-call="check">${label()}</p><p id="call-check"></p>
    ${c.state === 'connected' && html`<p id="call-code">${c.keys ? html`Encrypted. Code <b>${c.keys.code}</b> <small>Same code on both phones: nobody can listen in.</small>` : 'Securing the call'}</p>`}<div class="row">
    ${c.state === 'incoming' ? html`<button data-call="hangup" class="danger">Decline</button><button data-call="answer" class="primary">${icon('phone')} Answer</button>`
      : html`${c.state === 'connected' && html`<button data-call="mute" class="quiet" aria-pressed="${String(!!c.muted)}">${c.muted ? 'Unmute' : 'Mute'}</button>`}<button data-call="hangup" class="danger">Hang up</button>`}</div></div>`;
  if (c.state === 'connected') clock = setInterval(() => { $('#call-time').textContent = label(); if (checking) toSpeaker({ stream: 'check' }); }, 1000);
}
$('#call').addEventListener('click', e => {
  const b = e.target.closest('[data-call]')?.dataset.call;
  if (b === 'answer') answer();
  if (b === 'hangup') send('HangUp');
  if (b === 'check') { checking = !checking; if (checking) toSpeaker({ stream: 'check' }); else $('#call-check').textContent = ''; }
  if (b === 'mute') { radio.call.muted = !radio.call.muted; drawCall(); }
});

// ---------------------------------------------------------------- messages from the server
export function initRadio(connection, onChange) {
  hub = connection; changed = onChange;
  hub.onopen(() => mine.then(k => send('Key', k.open), () => {}));
  hub.on('listeners', (channel, devices) => { if (turn?.channel === channel) shareTurn(turn, devices); });
  hub.on('turnKey', (channel, user, speaker, key) => listen(async () => { heard.delete(`${channel} ${user}`); heard.set(`${channel} ${user}`, await openTurn(await mine, speaker, channel, key)); }));
  hub.on('floor', (channel, user, name) => {
    if (user === null && radio.speaker?.channel === channel) { if (radio.speaker.user !== S.me.id) { const stream = `${channel} ${radio.speaker.user}`; listen(() => toSpeaker({ stream, end: true })); } radio.speaker = null; }
    if (user === null && channel === radio.channel && radio.talking) { radio.talking = radio.wanted = false; closeMicSoon(); toast('Your turn ended after 60 seconds. Press again to go on.'); }
    if (user) radio.speaker = { channel, user, name };
    changed();
  });
  hub.on('audio', (channel, user, data) => listen(async () => { const sound = await heard.get(`${channel} ${user}`)?.open(data); if (sound && !radio.call) await play(`${channel} ${user}`, sound); }));
  hub.on('callAudio', data => { const c = radio.call; if (c) listen(async () => { const sound = await c.keys?.in.open(data); if (sound && radio.call === c) await play('call', sound); }); });
  hub.on('callKey', open => { if (radio.call?.promise) secure(radio.call, open, false); });
  hub.on('call', (state, user, name, extra) => {
    if (state === 'ended') {
      if (radio.call && name !== 'ended') toast(`Call ended: ${name}.`);
      radio.call = null; ring(false); toSpeaker({ stream: 'call', clear: true }); if (mic) closeMicSoon(1000);
    } else {
      stopTalking();
      const before = radio.call;
      radio.call = { state, user, name, since: now(), promise: state === 'incoming' ? extra : before?.promise }; // the promise only comes to the phone that is called
      if (state === 'connected') lost = 0;
      if (state === 'connected') started = { real: performance.now(), chip: ctx?.currentTime ?? 0 };
      ring(state !== 'connected');
      if (state === 'connected' && extra) secure(radio.call, extra, true);
    }
    drawCall(); changed();
  });
  hub.onreconnecting(() => { radio.call = null; radio.speaker = null; radio.talking = radio.wanted = false; turn = null; ring(false); drawCall(); changed(); });
}
