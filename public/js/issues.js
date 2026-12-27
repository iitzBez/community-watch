// Known issues in the ward: the list everyone sees under Community, and the form for coordinators. Limits are in server/issues.js.
import { S, $, html, icon, api, toast, ask, busy, ago } from './core.js';
import { shareIssue } from './links.js';
import { shrink, newToken } from './report.js';

const KINDS = { person: 'Person', vehicle: 'Vehicle', other: 'Something else' };
const LABELS = { info: 'Information', reg: 'Registration', make: 'Vehicle', colour: 'Vehicle colour', sex: 'Person', age: 'Age', height: 'Height', ethnicity: 'Ethnicity', looks: 'Clothing and marks', seen: 'Last seen', caseNo: 'Police case number' };
const ETHNICITY = ['Black', 'Coloured', 'Indian or Asian', 'White', 'Other'], MAX = 3;
const src = id => `/api/issues/photos/${id}`;

/** One line with a small photo and the title, which opens into the full report. Only what was filled in is shown. */
export const issueCard = i => html`<details class="issue" id="i-${i.id}"><summary><span class="thumb">${i.photos.length ? html`<img src="${src(i.photos[0])}" alt="" loading="lazy">` : icon({ person: 'user', vehicle: 'car', other: 'report' }[i.kind])}</span><b>${i.title ?? i.make ?? KINDS[i.kind]}</b></summary>
  ${i.armed && html`<p class="armed"><b>May be armed. Keep away.</b></p>`}
  ${i.photos.length > 0 && html`<div class="photos">${i.photos.map((p, n) => html`<a href="${src(p)}" target="_blank"><img src="${src(p)}" alt="Photo ${n + 1}" loading="lazy"></a>`)}</div>`}
  <dl>${Object.entries(LABELS).filter(([k]) => i[k]).map(([k, label]) => html`<div class="${k}"><dt>${label}</dt><dd>${i[k]}</dd></div>`)}</dl>
  <p class="meta">Added${i.by && ` by ${i.by}`} ${ago(i.created)}${i.updated > i.created && `, changed ${ago(i.updated)}`}</p>
  <div class="row">${shareIssue(i)}${S.me.coordinator && html`<button class="quiet small" data-act="editissue" data-id="${i.id}">Change</button><button class="quiet small bad" data-act="dropissue" data-id="${i.id}">Remove</button>`}</div></details>`;

const el = $('#issue');
let draft = null, start = '', done;
export const issueOpen = () => !!draft;
const values = () => JSON.stringify([[...new FormData($('form', el))].filter(([, v]) => typeof v === 'string'), draft.photos.map(p => p.id)]);
function close() { draft?.photos.forEach(p => p.blob && URL.revokeObjectURL(p.url)); draft = null; el.hidden = true; el.innerHTML = ''; document.body.classList.remove('locked'); }
/** The X and the phone's Back button. Asks first when something would be lost. */
export async function closeIssue() {
  if (!draft || draft.saving) return;
  if (values() !== start && !await ask({ title: 'Discard this?', text: 'What you filled in is lost.', ok: 'Discard', cancel: 'Keep writing', danger: true })) return;
  close();
}

/** old: the item to change, or nothing for a new one. saved is called afterwards. */
export function openIssue(old, saved) {
  const i = old ?? {}, input = (name, label, max, hint = '', more = '') => html`<label>${label}<input name="${name}" value="${i[name] ?? ''}" maxlength="${max}" autocomplete="off" placeholder="${hint}" ${more}></label>`;
  const area = (name, label, max, hint) => html`<label>${label}<textarea name="${name}" rows="3" maxlength="${max}" placeholder="${hint}">${i[name] ?? ''}</textarea></label>`;
  const select = (name, label, list) => html`<label>${label}<select name="${name}"><option value="">Not known</option>${list.map(v => html`<option ${i[name] === v ? 'selected' : ''}>${v}</option>`)}</select></label>`;
  draft = { id: old?.id ?? newToken(), edit: !!old, photos: (old?.photos ?? []).map(id => ({ id, url: src(id) })) }; done = saved;
  el.hidden = false; document.body.classList.add('locked'); el.scrollTop = 0;
  el.innerHTML = html`<form class="page" novalidate>
    <header><button type="button" class="iconbtn" data-i="close" aria-label="Back">${icon('back')}</button><h1>${old ? 'Change known issue' : 'Add a known issue'}</h1></header>
    <p class="hint">All members of ${S.area.name} see this, and can share the text on WhatsApp, without photos or ethnicity. Write only what is known, and do not call anyone guilty. Fields you leave empty are not shown.</p>
    <fieldset class="types three"><legend>What is it about?</legend>${Object.entries(KINDS).map(([k, v]) => html`<label><input type="radio" name="kind" value="${k}" ${i.kind === k ? 'checked' : ''}><span>${v}</span></label>`)}</fieldset>
    ${input('title', 'Short title', 80, 'For example: White bakkie casing houses')}
    <div class="field"><span class="label">Photos, up to ${MAX}</span><div class="photos" id="i-photos"></div>
      <div class="pick"><label class="button quiet">${icon('camera')} Take photo<input type="file" accept="image/*" capture="environment" class="sr"></label><label class="button quiet">${icon('gallery')} Gallery<input type="file" accept="image/*" multiple class="sr"></label></div></div>
    ${area('info', 'Information', 2000, 'What happened, and what to look out for')}
    ${area('seen', 'Last seen', 500, 'Street names and dates')}
    <h2>Vehicle</h2>${input('make', 'Make and type', 100, 'For example: Toyota Hilux, double cab')}
    <div class="two">${input('colour', 'Colour', 60)}${input('reg', 'Registration', 30, 'Full or part', html`autocapitalize="characters"`)}</div>
    <h2>Person</h2><div class="two">${select('sex', 'Man or woman', ['Man', 'Woman'])}${select('ethnicity', 'Ethnicity', ETHNICITY)}${input('height', 'Estimated height', 60, 'About 1.8 m')}${input('age', 'Estimated age', 60, '25 to 30')}</div>
    ${area('looks', 'Clothing and marks', 500, 'Clothing, tattoos, scars, hair')}
    <label class="check"><input type="checkbox" name="armed" ${i.armed ? 'checked' : ''}> May be armed</label>
    <h2>Police</h2>${input('caseNo', 'Case number', 60, 'For example: CAS 123/12/2026')}
    <div class="sticky"><button class="primary big">${old ? 'Save changes' : 'Add for all members'}</button></div></form>`;
  drawPhotos(); start = values();
}
function drawPhotos() {
  $('#i-photos').innerHTML = draft.photos.map((p, n) => html`<figure>${p.url ? html`<img src="${p.url}" alt="Photo ${n + 1}">` : html`<div></div>`}<button type="button" data-i="unphoto" data-id="${p.id}" aria-label="Remove photo ${n + 1}">${icon('close')}</button></figure>`).join('');
  $('.pick', el).hidden = draft.photos.length >= MAX;
}
async function addPhotos(files) {
  const d = draft, free = MAX - d.photos.length;
  if (files.length > free) toast(`You can add up to ${MAX} photos.`, 'bad');
  for (const file of files.slice(0, free)) {
    const p = { id: newToken() }; d.photos.push(p); drawPhotos();
    p.ready = shrink(file).then(blob => { p.blob = blob; p.url = URL.createObjectURL(blob); }, () => { d.photos = d.photos.filter(x => x !== p); toast('That photo could not be read.', 'bad'); });
    await p.ready;
    if (draft !== d) return p.url && URL.revokeObjectURL(p.url);
    drawPhotos();
  }
}
el.addEventListener('change', e => { if (e.target.type === 'file') { const files = [...e.target.files]; e.target.value = ''; addPhotos(files); } });
el.addEventListener('click', e => {
  const b = e.target.closest('[data-i]');
  if (b?.dataset.i === 'close') closeIssue();
  if (b?.dataset.i === 'unphoto' && !draft.saving) { draft.photos = draft.photos.filter(p => p.id !== b.dataset.id); drawPhotos(); }
});
el.addEventListener('submit', e => {
  e.preventDefault();
  const button = $('.sticky button', el), label = button.textContent, d = draft, f = new FormData(e.target);
  if (d.saving) return;
  if (!f.get('kind')) { $('.types', el).scrollIntoView({ block: 'center' }); return toast('Choose what it is about first.', 'bad'); }
  d.saving = true;
  busy(button, async () => {
    try {
      await Promise.all(d.photos.map(p => p.ready));
      const fresh = d.photos.filter(p => p.blob && !p.sent);
      for (const [n, p] of fresh.entries()) { button.textContent = `Sending photo ${n + 1} of ${fresh.length}`; await api(`/issues/${d.id}/photos/${p.id}`, p.blob); p.sent = true; }
      button.textContent = 'Saving';
      const text = Object.fromEntries([...f].filter(([, v]) => typeof v === 'string'));
      await api(`/issues/${d.id}`, { ...text, armed: f.has('armed'), edit: d.edit, photos: d.photos.map(p => p.id) });
    } finally { d.saving = false; button.textContent = label; }
    close(); toast(d.edit ? 'Changes saved.' : 'Added. All members can see it now.'); done();
  });
});
