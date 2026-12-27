// Pocket mode: a black screen that ignores touches, so the phone can go in a pocket during a patrol.
// A website cannot follow a phone that is locked: the browser stops the GPS as soon as the screen is off. This keeps the screen on instead, almost without using light.
import { S, $, html, time, now } from './core.js';

const el = $('#pocket');
let timer, holding, screenOn = () => true;
export const pocketOpen = () => !el.hidden;

/** "on" tells whether the phone agreed to keep its screen on. */
export function openPocket(on) {
  screenOn = on;
  el.innerHTML = html`<div><p class="clock"></p><p class="state"></p><p class="warning"></p>
    <button type="button"><span>Hold to open</span></button><p>Do not press the power button. That locks the phone and stops your location.</p></div>`;
  el.hidden = false;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  draw(); timer = setInterval(draw, 1000);
}
export function closePocket() {
  if (el.hidden) return;
  clearInterval(timer); release();
  el.hidden = true; el.innerHTML = '';
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
function draw() {
  const put = (sel, text) => { const p = $(sel, el); if (p.textContent !== text) p.textContent = text; };
  put('.clock', time(now()));
  put('.state', S.online ? S.duty.me?.shiftEnds <= now() ? `Your shift has ended. Your location is shared until ${time(S.duty.me.ends)}.` : `On patrol until ${time(S.duty.me?.shiftEnds ?? now())}. Your location is shared.` : 'No connection. Trying again.');
  put('.warning', screenOn() ? '' : 'Your phone may still turn its screen off. Switch off battery saver.');
  const step = Math.floor(now() / 60) % 5 - 2; // moves a little every minute, so nothing burns into the screen
  el.firstChild.style.transform = `translate(${step * 6}px, ${step * 14}px)`;
}
// Only a finger that stays on the button opens the screen. Everything else a pocket touches is ignored.
function release() { clearTimeout(holding); $('button', el)?.classList.remove('holding'); }
el.addEventListener('pointerdown', e => {
  const b = e.target.closest('button');
  if (!b) return;
  release(); b.classList.add('holding'); holding = setTimeout(closePocket, 1200);
});
for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, release);
el.addEventListener('click', e => { if (!e.detail && e.target.closest('button')) closePocket(); }); // keyboard and screen reader
el.addEventListener('contextmenu', e => e.preventDefault());
