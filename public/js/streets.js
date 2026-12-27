// The street field at sign-up and where coordinators correct an address: a list to choose from while typing, that also finds misspelled names. The chosen street fills in the city and province.
import { $, html } from './core.js';

const TYPES = { street: 'street', str: 'street', st: 'street', straat: 'street', avenue: 'avenue', ave: 'avenue', av: 'avenue', laan: 'avenue', road: 'road', rd: 'road', weg: 'road', crescent: 'crescent', cres: 'crescent', cr: 'crescent', singel: 'crescent',
  drive: 'drive', dr: 'drive', rylaan: 'drive', lane: 'lane', ln: 'lane', place: 'place', pl: 'place', close: 'close' };
/** A name without capitals, accents and spaces: whole, and without "Street", "Ave", "weg" and so on at the end. */
export function fold(name) {
  const words = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').replace(/([a-z]{3})(straat|rylaan|laan|weg|singel)\b/g, '$1 $2').split(/[^a-z0-9]+/).filter(Boolean)
    .map((w, i) => i && Object.hasOwn(TYPES, w) ? TYPES[w] : w);
  return { words, whole: words.join(''), core: (words.length > 1 && Object.hasOwn(TYPES, words.at(-1)) ? words.slice(0, -1) : words).join('') };
}
/** Typing mistakes between what was typed and a name: [against the start of the name, against all of it]. */
function mistakes(typed, name) {
  let row = Array.from({ length: name.length + 1 }, (_, i) => i), before;
  for (let i = 1; i <= typed.length; i++) {
    const next = [i];
    for (let j = 1; j <= name.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (typed[i - 1] !== name[j - 1]));
      if (i > 1 && j > 1 && typed[i - 1] === name[j - 2] && typed[i - 2] === name[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1); // two letters swapped
    }
    before = row; row = next;
  }
  return [Math.min(...row), row.at(-1)];
}
/** The streets that fit what was typed, best first. The chosen city goes before the others. */
export function find(typed, streets, city) {
  const q = fold(typed), allowed = q.core.length < 4 ? 0 : q.core.length < 6 ? 1 : q.core.length < 9 ? 2 : 3;
  if (!q.whole) return [];
  return streets.map(street => {
    const { name } = street, n = fold(name), fits = s => n.whole.startsWith(s) ? 0 : n.words.some((w, i) => i && n.words.slice(i).join('').startsWith(s)) ? 1 : s.length > 2 && n.whole.includes(s) ? 2 : 9;
    let rank = fits(q.whole), all = 0;
    if (rank === 9 && q.core !== q.whole) rank = fits(q.core) + .5; // the right name with another ending, such as Road for Street
    if (rank > 9 || rank === 9) { const [start, total] = [mistakes(q.core, n.core), mistakes(q.core, n.whole)].sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]; rank = start <= allowed && n.core[0] && n.core.length > 2 ? 3 + start : 99; all = total; }
    return { street, rank, all, there: street.city === city ? 0 : 1 };
  }).filter(x => x.rank < 9).sort((a, b) => a.rank - b.rank || a.all - b.all || a.there - b.there || a.street.name.localeCompare(b.street.name)).map(x => x.street);
}

let streets = [], shown = [], at = -1;
const field = () => $('#dialog[open] [name=street]') ?? $('#gate [name=street]'), list = () => $('#streets', field().form), note = () => $('#street-note', field().form), dialog = () => !!field().closest('dialog');
export const streetField = (house = '', street = '') => html`<div class="two narrow streetbox"><label>House no.<input name="house" value="${house}" autocomplete="off" maxlength="40" required></label>
  <label>Street<input name="street" value="${street}" autocomplete="off" autocorrect="off" spellcheck="false" maxlength="80" placeholder="Type, then choose" role="combobox" aria-expanded="false" aria-controls="streets" aria-autocomplete="list" required></label>
  <ul id="streets" role="listbox" aria-label="Streets" hidden></ul></div><p id="street-note" class="hint" aria-live="polite" hidden></p>`;

const picked = name => $(`[name=${name}]`, field().form)?.value;
export const noStreets = () => !streets.length;
/** "list" holds { name, city, province } for every street of every ward. */
export function setStreets(list) {
  streets = list;
  const f = field(); if (!f) return;
  if (document.activeElement === f) draw(); else if (f.value && !f.dataset.other) settle();
}
function draw() {
  const f = field(), typed = f.value.trim();
  shown = f.dataset.chosen || f.dataset.other ? [] : find(typed, streets, picked('city')).slice(0, 8); at = -1;
  const other = !f.dataset.chosen && !f.dataset.other && streets.length && typed.length > 2;
  list().innerHTML = html`${!shown.length && other && html`<li class="none" role="presentation">No street like that. Check the spelling.</li>`}${shown.map((s, i) => html`<li role="option" id="street-${i}" data-street="${i}" aria-selected="false">${s.name}${s.city && html`<small>${s.city}, ${s.province}</small>`}</li>`)}${other && html`<li role="option" id="street-other" class="other" data-other aria-selected="false">${dialog() ? 'The' : 'My'} street is not in this list</li>`}`;
  open(shown.length > 0 || !!other); list().scrollTop = 0;
}
function open(yes) { list().hidden = !yes; field().setAttribute('aria-expanded', yes); if (!yes) field().removeAttribute('aria-activedescendant'); }
function choose(s) {
  const f = field(), province = $('[name=province]', f.form); f.value = s.name; f.dataset.chosen = '1';
  if (province && province.value !== s.province) { province.value = s.province; province.dispatchEvent(new Event('change', { bubbles: true })); } // fills the list of cities
  if (province) $('[name=city]', f.form).value = s.city;
  delete f.dataset.other; note().hidden = true; open(false);
}
function other() { const f = field(); f.dataset.other = '1'; delete f.dataset.chosen; note().textContent = dialog() ? 'Check the spelling. Members keeps showing that this street is not on the map.' : 'Check the spelling of your street. A coordinator will check your address.'; note().hidden = false; open(false); }
/** Takes a name that was typed in full, also as "eland rd". */
function settle() {
  const f = field(), typed = fold(f.value).whole, all = streets.filter(s => fold(s.name).whole === typed), here = all.filter(s => s.city === picked('city')), same = here.length ? here : all;
  if (same.length === 1) choose(same[0]); else delete f.dataset.chosen;
}
/** What goes to the server. Without a choice the list opens again. */
export function chosenStreet() {
  const f = field();
  if (!f.dataset.chosen && !f.dataset.other) settle();
  if (streets.length && !f.dataset.chosen && !f.dataset.other) { f.focus(); draw(); throw new Error(`Choose ${dialog() ? 'the' : 'your'} street from the list.`); }
  return { street: f.value.trim(), unlisted: !!f.dataset.other };
}

for (const root of [$('#gate'), $('#dialog')]) {
root.addEventListener('input', e => { if (e.target.name !== 'street') return; delete e.target.dataset.chosen; delete e.target.dataset.other; note().hidden = true; draw(); });
root.addEventListener('focusin', e => { if (e.target.name === 'street') { draw(); if (!dialog() && matchMedia('(pointer: coarse)').matches) setTimeout(() => field()?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 300); } }); // room for the list above the keyboard
root.addEventListener('focusout', e => { if (e.target.name !== 'street' || e.target !== field()) return; /* not when the dialog has just closed */ if (!e.target.dataset.other && !e.target.dataset.chosen) settle(); open(false); });
root.addEventListener('mousedown', e => { if (e.target.closest('#streets')) e.preventDefault(); }); // the field keeps the keyboard, so the list stays open
root.addEventListener('click', e => { const li = e.target.closest('#streets [role=option]'); if (li) li.dataset.street ? choose(shown[li.dataset.street]) : other(); });
root.addEventListener('change', e => { // another city by hand: the street has to be chosen again, unless that city has it too
  const f = field(); if (!f?.dataset.chosen || !['city', 'province'].includes(e.target.name)) return;
  if (!streets.some(s => s.name === f.value && s[e.target.name] === e.target.value)) delete f.dataset.chosen;
});
root.addEventListener('keydown', e => {
  if (e.target.name !== 'street' || list().hidden) return;
  const items = [...list().querySelectorAll('[role=option]')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + items.length) % items.length;
    items.forEach((x, i) => x.setAttribute('aria-selected', i === at)); items[at]?.scrollIntoView({ block: 'nearest' }); e.target.setAttribute('aria-activedescendant', items[at]?.id ?? '');
  }
  if (e.key === 'Enter' && items[at]) { e.preventDefault(); items[at].click(); }
  if (e.key === 'Escape') { e.preventDefault(); open(false); }
});
}
