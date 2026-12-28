// The "Install Watch It" pop-up on phones and tablets that open the website in a browser.
// Android lets the page open the phone's own install prompt. iPhones and iPads do not, so they get the steps.
import { S, $, html, raw, store } from './core.js';

const agent = navigator.userAgent;
export const ios = /iPhone|iPad|iPod/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), android = /Android/.test(agent);
// Samsung's own browser receives notifications and says that it shows them, but on a member's phone nothing appeared. Chrome on the same phone works.
export const samsung = /SamsungBrowser/.test(agent);
const inChrome = `intent://${location.host}/#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent('https://play.google.com/store/apps/details?id=com.android.chrome')};end`;
export const chromeButton = (size = 'small') => html`<a class="button primary ${size}" href="${inChrome}">Open in Chrome</a>`;
const insideApp = /FBAN|FBAV|Instagram|; wv\)/.test(agent); // Facebook and the like show pages in their own window, which cannot install
export const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const share = raw('<svg viewBox="0 0 24 24" aria-label="Share" role="img" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M8 6.500 12 2.500l4 4M8 10H5.500v11h13V10H16"/></svg>');
const box = $('#install');
let offer;

addEventListener('beforeinstallprompt', e => { if (!android) return; e.preventDefault(); offer = e; if (box.open) draw(); });
addEventListener('appinstalled', () => { offer = null; store.set('installed', true); if (box.open) box.close(); });

const steps = () => insideApp ? html`<ol><li>Open the menu of this window.</li><li>Choose <b>Open in ${ios ? 'Safari' : 'Chrome'}</b>, or a similar name.</li><li>Install the app from there.</li></ol>`
  : ios ? html`<ol><li>Tap <b>Share</b> ${share}. If you don't see it, tap the <b>…</b> button first.</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>, then open Watch It from your home screen.</li></ol><p class="hint">You may have to sign in once more there.</p>`
  : html`<ol><li>Open the browser menu, usually <b>⋮</b>.</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li><li>Open Watch It from your home screen.</li></ol>`;

function draw() {
  if (samsung) return box.innerHTML = html`<header><img src="/icons/icon-192.png" alt="" width="56" height="56"><h2>Use Watch It in Chrome</h2></header><p>Samsung Browser may not show notifications from Watch It, so you could miss an SOS.</p>
    <ol><li>Tap <b>Open in Chrome</b> and sign in there.</li><li>Tap <b>Install</b> when Watch It asks, and turn on notifications.</li><li>Did you already have the Watch It icon? Remove the old one.</li></ol>${chromeButton('big')}<button class="quiet big" data-install="later">Not now</button>`;
  box.innerHTML = html`<header><img src="/icons/icon-192.png" alt="" width="56" height="56"><h2>Install Watch It</h2></header><p>It gets its own icon on your home screen and opens full screen, like any other app. It's free.</p>
    ${offer ? html`<button class="primary big" data-install="yes">Install</button><button class="quiet big" data-install="later">Not now</button>` : html`${steps()}<button class="primary big" data-install="later">OK</button>`}`;
}

box.addEventListener('close', () => store.set('installAsked', Date.now()));
box.addEventListener('click', async e => {
  const choice = e.target.closest('[data-install]')?.dataset.install;
  if (choice === 'yes') { const prompt = offer; offer = null; box.close(); await prompt.prompt().catch(() => {}); }
  if (choice === 'later') box.close();
});

/** The same steps, when someone asks for them. */
export function showInstall() { draw(); box.showModal(); }

/** Waits for a moment to ask something: never during a patrol, over another message or while someone is typing. */
export async function quietMoment() {
  while (document.hidden || S.duty.me || document.querySelector('dialog[open], #report:not([hidden]), #call:not([hidden])') || document.activeElement?.matches('input, textarea, select')) await new Promise(r => setTimeout(r, 2000));
}

/** Asks at most once a day, and never during a patrol, over another message or while someone is typing. */
export async function offerInstall() {
  if ((!ios && !android) || (installed() && !samsung) || Date.now() - (store.get('installAsked') ?? 0) < 864e5) return;
  if (samsung) { await quietMoment(); draw(); return box.showModal(); } // also when installed: that icon still uses Samsung Browser
  for (let i = 0; android && !offer && i < 8; i++) await new Promise(r => setTimeout(r, 500));
  if (offer) store.set('installed', null); // the browser only offers this while the app is not installed
  else if (android && (store.get('installed') || (await navigator.getInstalledRelatedApps?.().catch(() => []))?.length)) return;
  await quietMoment();
  draw(); box.showModal();
}
