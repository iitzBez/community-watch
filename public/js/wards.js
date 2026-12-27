// Choosing a ward by province and city: for coordinators who look at another ward, or move a member to one.
import { S, $, html, api, ask, cityOf } from './core.js';
import { streetField, setStreets, chosenStreet } from './streets.js';

/** Shows which ward is on the screen. A tap opens the choice. */
export const wardButton = () => html`<button class="wardbtn" data-act="ward"><span><small>${cityOf(S.area)}</small><b>${S.area.name}</b></span><em>Switch ward</em></button>`;

const byName = (a, b) => a.localeCompare(b, 'en', { numeric: true }); // Ward 9 before Ward 42
/** Three lists that depend on each other. id: the ward that is filled in. */
function lists(id) {
  const all = S.config.areas, at = all.find(a => a.id === id) ?? all[0], names = (list, now) => [...new Set(list)].sort(byName).map(n => html`<option ${n === now && 'selected'}>${n}</option>`);
  return html`<div class="two place"><label>Province<select name="inProvince">${names(all.map(a => a.province), at.province)}</select></label>
    <label>City<select name="inCity">${names(all.filter(a => a.province === at.province).map(a => a.city), at.city)}</select></label></div>
    <label>Ward<select name="ward">${all.filter(a => a.province === at.province && a.city === at.city).sort((a, b) => byName(a.name, b.name)).map(a => html`<option value="${a.id}" ${a.id === at.id && 'selected'}>${a.name}${a.suburb && `, ${a.suburb}`}</option>`)}</select></label>`;
}
let changed = null;
$('#dialog').addEventListener('change', e => {
  const box = e.target.closest('.wards'), { name, value } = e.target;
  if (!box) return;
  if (name !== 'ward') {
    const province = $('[name=inProvince]', box).value;
    box.innerHTML = lists((S.config.areas.find(a => a.province === province && (name === 'inProvince' || a.city === value)) ?? S.config.areas[0]).id);
    $(`[name=${name}]`, box).focus();
  }
  changed?.($('[name=ward]', box).value);
});
const ONLY = () => `${S.config.areas[0].name} is the only ward on Watch It so far. Once another ward is added, you can choose it here.`;

/** Resolves to the id of a ward, or null. */
export async function chooseWard() {
  changed = null;
  if (S.config.areas.length < 2) { await ask({ title: 'Switch ward', text: ONLY(), cancel: null }); return null; }
  return (await ask({ title: 'Switch ward', text: 'You see the patrols, shifts, incidents, members and settings of the ward you choose. Your own shifts and reports stay in your own ward.', body: html`<div class="wards">${lists(S.area.id)}</div>`, ok: 'Open ward' }))?.ward ?? null;
}

/** Asks for the new ward and address of a member. */
export async function moveDialog(m, name) {
  const others = S.config.areas.filter(a => a.id !== S.area.id);
  if (!others.length) { await ask({ title: `Move ${name} to another ward`, text: ONLY(), cancel: null }); return null; }
  let loaded = null;
  const load = async ward => {
    const f = $('#dialog [name=street]');
    loaded = null; setStreets([]); delete f.dataset.chosen; delete f.dataset.other;
    const area = await api(`/areas/${ward}`).catch(() => null);
    if (!area || !f.isConnected || $('#dialog [name=ward]')?.value !== ward) return;
    loaded = ward; setStreets([...new Set(area.streets.map(s => s.name))].sort().map(name => ({ name })));
  };
  changed = load;
  const near = others.find(a => a.city === S.area.city) ?? others.find(a => a.province === S.area.province) ?? others[0];
  const answer = ask({ title: `Move ${name} to another ward`, text: 'Check the new address first. Their coming shifts are cancelled and they leave their sections. They keep their patrols and badges.', ok: 'Move member',
    body: html`<div class="wards">${lists(near.id)}</div>${streetField()}`, check: () => {
      const { value } = $('#dialog [name=ward]');
      if (value === S.area.id) throw new Error(`${name} already belongs to ${S.area.name}.`);
      if (loaded !== value) { load(value); throw new Error('The streets of this ward are still loading. Try again in a moment.'); }
      return chosenStreet();
    } });
  load(near.id);
  const r = await answer;
  changed = null;
  return r && { ward: r.ward, house: r.house, street: r.street, unlisted: r.unlisted };
}
