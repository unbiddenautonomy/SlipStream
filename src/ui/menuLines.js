// src/ui/menuLines.js — what the landing menu says beside its entries, pure: the next track, the fitted car, cups held and
// today's race. main.js passes the game's state; titleScreen.js shows the answer.
//
//   menuLines({ recipe, track, settings, loadout, meta, touch, shop, best, toNextDay, quality, dailyWorld }) -> the view of createTitleScreen (titleScreen.js)
//     best: the stored best lap in seconds, or null    toNextDay: milliseconds until the daily changes
//     shop: false while the shop is shelved (progression.js, SHOP): no credits, and the daily does not say what it pays
import { DEFAULT_CAR_SPEC, DIFFICULTY_TIERS } from '../contracts.js';
import { PARTS, resolveSpec } from '../garage/carParts.js';
import { deriveStats } from '../garage/garageStats.js';
import { LIVERIES } from '../garage/loadouts.js';
import { CUPS, CUP, TROPHY_IDS, cupDone } from '../meta/cups.js';
import { officialKeys } from '../meta/officialTracks.js';
import { medalTimes } from '../meta/progression.js';
import { MEDAL_NAMES, cupName, creditsText, themeLabel } from './awardView.js';
import { formatTime } from './hud.js';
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
/** Today's race: what it still pays (without a shop: that it is there), or the days in a row. */
export const dailyLine = (d, shop = true) => (d.multiplier > 1 ? (shop ? `Pays ×${d.multiplier} today` : 'New track today') : `Done today · ${plural(d.streak, 'day')} in a row`);

/** The best trophy held, as the metal it is made of; gold is what there is to win while there is none. */
export function bestTrophy(state) {
  return TROPHY_IDS[Math.min(...CUPS.map((c) => (state.cups[c.id] ? state.cups[c.id].best : 99))) - 1] || TROPHY_IDS[0];
}

const hours = (ms) => { const m = Math.ceil(ms / 60000); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
const onOff = (on, level) => (on ? `${Math.round(100 * level)} %` : 'Off');
/** Three figures for every tile, [label, value], shown over it while it is chosen. A tile may have fewer. */
export function menuFacts({ recipe, track = null, settings, loadout, meta, best = null, toNextDay = 0, quality = 'MEDIUM', dailyWorld = '' }) {
  const state = meta.getState(), daily = meta.daily(), run = meta.cupRun(), vehicle = recipe.vehicle === 'jet' || settings.vehicle === 'jet' ? 'jet' : 'car', car = deriveStats(resolveSpec(loadout.parts, DEFAULT_CAR_SPEC));
  const race = [];
  if (track && track.recipe === recipe) {
    const times = medalTimes(track, vehicle), next = times.findIndex((t) => !(best !== null && best <= t + 1e-9));
    race.push(['Lap', `${(track.length / 1000).toFixed(1)} km`], ['Your best', best === null ? 'No lap yet' : formatTime(best)]);
    if (next >= 0) race.push([`${MEDAL_NAMES[next]} from`, formatTime(times[next])]); else race.push(['Medal', MEDAL_NAMES[times.length - 1]]);
  }
  const trophies = CUPS.filter((c) => state.cups[c.id] && state.cups[c.id].best >= 1 && state.cups[c.id].best <= TROPHY_IDS.length).length;
  return {
    race,
    tracks: [['Worlds', '4'], ['Medals won', `${Object.keys(state.medals).length} of ${officialKeys().size}`]],
    garage: [['Top speed', `${Math.round(car.topSpeed)} km/h`], ['0 to 200', `${car.sprint.toFixed(1)} s`], ['Cornering', `${car.grip.toFixed(1)} g`]],
    cups: [['Trophies', `${trophies} of ${CUPS.length}`], ...(run && !cupDone(run) ? [['Race', `${run.race + 1} of ${CUP.RACES}`]] : [['Races a cup', String(CUP.RACES)]])],
    daily: [...(dailyWorld ? [['World', themeLabel(dailyWorld)]] : []), ['Next race in', hours(toNextDay)], ...(daily.streak > 0 ? [['In a row', plural(daily.streak, 'day')]] : [])],
    settings: [['Sound', onOff(!settings.muted, settings.volume)], ['Music', onOff(settings.music && !settings.muted, settings.musicVolume)], ['Picture', quality[0] + quality.slice(1).toLowerCase()]],
  };
}

export function menuLines({ recipe, track = null, settings, loadout, meta, touch, shop = true, ...more }) {
  const chassis = PARTS[loadout.parts.chassis], paint = LIVERIES[loadout.liveryId];
  return {
    race: { name: recipe.name, detail: `${DIFFICULTY_TIERS[recipe.tier]} · ${raceLine(settings)}`, outline: track && track.recipe === recipe ? trackOutline(track) : '' },
    tracks: `${officialKeys().size} to race`,
    car: { name: chassis ? chassis.name : '', detail: paint ? paint.name : '' },
    cups: cupsLine(meta.getState(), meta.cupRun()), daily: dailyLine(meta.daily(), shop),
    credits: shop ? creditsText(meta.getState().credits) : null, touch, facts: menuFacts({ recipe, track, settings, loadout, meta, ...more }),
  };
}
