// Badges for patrols walked. The server says which milestone someone reached (server/badges.js); this file knows the names and draws them.
import { html } from './core.js';

export const BADGES = [
  [10, 'Curtain Twitcher', 'Finally came outside to look.'],
  [25, 'Dog Diplomat', 'Every dog in the street knows you.'],
  [50, 'Professor of Potholes', 'Knows each one by name.'],
  [100, 'Load-Shedding Legend', 'Who needs street lights?'],
  [250, 'Skelm Repellent', 'Works better than an electric fence.'],
  [500, 'Sixth of the Big Five', 'Lion, leopard, rhino, elephant, buffalo, you.']
].map(([at, name, line]) => ({ at, name, line }));
export const badgeAt = at => BADGES.find(b => b.at === at);

/** The holographic number. kind: '' beside a name, 'big' or 'medium' on its own. */
export const foil = (at, kind = '') => { const b = badgeAt(at); return b && html`<i class="foil n${at} ${kind}" role="img" aria-label="${b.name}, ${at} patrols" title="${b.name}, ${at} patrols"><i>${at}</i></i>`; };
/** A member's name with their badge in front. */
export const who = p => html`${foil(p.badge)}${p.name}`;
