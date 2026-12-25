// src/ui/menuLines.js — what the landing menu says beside its entries, pure: the next track, the fitted car, cups held and
// today's race. main.js passes the game's state; titleScreen.js shows the answer.
//
//   menuLines({ recipe, track, settings, loadout, meta, touch }) -> the view of createTitleScreen (titleScreen.js)
import { DIFFICULTY_TIERS } from '../contracts.js';
import { PARTS } from '../garage/carParts.js';
import { LIVERIES } from '../garage/loadouts.js';
import { CUPS, CUP, TROPHY_IDS, cupDone } from '../meta/cups.js';
import { officialKeys } from '../meta/officialTracks.js';
import { cupName, creditsText } from './awardView.js';
import { trackOutline } from './trackOutline.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** '3 laps · 7 rivals', and the mode when it is not the plain race. */
export function raceLine(settings) {
  return [settings.mode === 'combat' ? 'Combat' : '', plural(settings.laps, 'lap'), settings.aiCount ? plural(settings.aiCount, 'rival') : 'no rivals'].filter(Boolean).join(' · ');
}
/** The cup in progress, else the trophies held. */
export function cupsLine(state, run) {
  if (run && !cupDone(run)) { const cup = CUPS.find((c) => c.id === run.cupId); if (cup) return `${cupName(cup)}: race ${run.race + 1} of ${CUP.RACES}`; }
  const held = CUPS.filter((c) => state.cups[c.id] && state.cups[c.id].best >= 1 && state.cups[c.id].best <= TROPHY_IDS.length).length;      // best is a place, 1 to 8
  return held ? `${held} of ${CUPS.length} trophies` : `${CUPS.length} cups of ${CUP.RACES} races`;
}
/** Today's race: what it still pays, or the days in a row. */
export const dailyLine = (d) => (d.multiplier > 1 ? `Pays ×${d.multiplier} today` : `Done today · ${plural(d.streak, 'day')} in a row`);

/** The best trophy held, as the metal it is made of; gold is what there is to win while there is none. */
export function bestTrophy(state) {
  return TROPHY_IDS[Math.min(...CUPS.map((c) => (state.cups[c.id] ? state.cups[c.id].best : 99))) - 1] || TROPHY_IDS[0];
}

export function menuLines({ recipe, track = null, settings, loadout, meta, touch }) {
  const chassis = PARTS[loadout.parts.chassis], paint = LIVERIES[loadout.liveryId];
  return {
    race: { name: recipe.name, detail: `${DIFFICULTY_TIERS[recipe.tier]} · ${raceLine(settings)}`, outline: track && track.recipe === recipe ? trackOutline(track) : '' },
    tracks: `${officialKeys().size} to race`,
    car: { name: chassis ? chassis.name : '', detail: paint ? paint.name : '' },
    cups: cupsLine(meta.getState(), meta.cupRun()), daily: dailyLine(meta.daily()),
    credits: creditsText(meta.getState().credits), touch,
  };
}
