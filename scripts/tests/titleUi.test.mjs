// The landing menu's rules that need no browser: the lines on its tiles, its ring of tiles, the lap's shape, the display letters, and
// the files its logo comes from.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TITLE_ITEMS, startsMenu, stepItem, titleLines } from '../../src/ui/titleScreen.js';
import { menuLines, raceLine, cupsLine, dailyLine, bestTrophy } from '../../src/ui/menuLines.js';
import { outlinePath } from '../../src/ui/trackOutline.js';
import { GLYPHS, LETTER, letterPaths } from '../../src/ui/lettering.js';
import { createMetaGame } from '../../src/meta/metaGame.js';
import { officialKey } from '../../src/meta/officialTracks.js';
import { createStorage, DEFAULT_SETTINGS } from '../../src/engine/storage.js';
import { DEFAULT_LOADOUT } from '../../src/garage/loadouts.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { CUPS } from '../../src/meta/cups.js';
import { medalTimes } from '../../src/meta/progression.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';

const recipe = getRecipe('solar_ruins-pro-02');
const newMeta = () => createMetaGame({ storage: createStorage(null), today: () => '2026-12-24', officialKey });
const view = (meta = newMeta(), more = {}) => menuLines({ recipe, settings: { ...DEFAULT_SETTINGS, ...more }, loadout: DEFAULT_LOADOUT, meta, touch: false });

test('landing menu: RACE comes first and the entries are a ring', () => {
  assert.deepEqual(TITLE_ITEMS.map((x) => x[0]), ['race', 'tracks', 'garage', 'cups', 'daily', 'settings']);
  assert.equal(stepItem(0, -1), TITLE_ITEMS.length - 1); assert.equal(stepItem(TITLE_ITEMS.length - 1, 1), 0); assert.equal(stepItem(2, 1), 3);
});

test('landing menu: any key starts it, but not the Windows key, F1 to F24 or a key held down since before', () => {
  for (const key of ['a', 'Z', '7', ' ', 'Enter', 'Escape', 'Tab', 'Shift', 'CapsLock', 'ArrowUp', 'Backspace', 'Dead', 'f', 'F']) assert.ok(startsMenu({ key }), key);
  assert.ok(startsMenu({ key: 'Control', ctrlKey: true })); assert.ok(startsMenu({ key: 'Alt', altKey: true }));
  for (const e of [{ key: 'Meta', metaKey: true }, { key: 'Meta' }, { key: 'OS' }, { key: 'r', metaKey: true }, { key: 'F1' }, { key: 'F5' }, { key: 'F11' }, { key: 'F12' }, { key: 'a', repeat: true }]) assert.ok(!startsMenu(e), JSON.stringify(e));
});

test('landing menu: every entry says something, on a new save too', () => {
  const lines = titleLines(view());
  for (const [id] of TITLE_ITEMS) assert.ok(lines[id], id);
  assert.equal(view().race.name, recipe.name);
  assert.equal(lines.race, 'Pro · 3 laps · 7 rivals');
  assert.equal(lines.garage, 'Vesper GT');
  assert.equal(lines.tracks, '150 to race');
  assert.match(titleLines({ ...view(), touch: true }).settings, /^Controls/, 'a phone has its controls there');
});

test('landing menu: every tile has its figures, the race the next medal', () => {
  const track = buildTrack(recipe), times = medalTimes(track), facts = (more) => menuLines({ recipe, track, settings: { ...DEFAULT_SETTINGS }, loadout: DEFAULT_LOADOUT, meta: newMeta(), touch: false, toNextDay: 19 * 60000 + 3600000, dailyWorld: 'solar_ruins', ...more }).facts;
  for (const [id] of TITLE_ITEMS) { const list = facts()[id]; assert.ok(list.length >= 2 && list.length <= 3, id); for (const [label, value] of list) assert.ok(label && value && !/NaN|undefined/.test(label + value), id); }
  assert.deepEqual(facts().race.map((x) => x[0]), ['Lap', 'Your best', 'Bronze from']);
  assert.equal(facts({ best: times[1] }).race[2][0], 'Gold from', 'silver is held'); assert.deepEqual(facts({ best: times[3] }).race[2], ['Medal', 'Ace']);
  assert.deepEqual(facts().daily, [['World', 'Solar Ruins'], ['Next race in', '1 h 19 min']]);
  assert.deepEqual(facts({ track: null }).race, [], 'before the track is built');
  assert.equal(facts({ settings: { ...DEFAULT_SETTINGS, muted: true } }).settings[0][1], 'Off');
});

test('landing menu: the race, cups and daily lines', () => {
  assert.equal(raceLine({ mode: 'combat', laps: 1, aiCount: 0 }), 'Combat · 1 lap · no rivals');
  assert.equal(raceLine({ mode: 'speed', laps: 5, aiCount: 1 }), '5 laps · 1 rival');
  const meta = newMeta(), none = meta.getState();
  assert.equal(cupsLine(none, null), '16 cups of 4 races');
  assert.equal(cupsLine({ ...none, cups: { [CUPS[0].id]: { best: 2 }, [CUPS[1].id]: { best: 5 } } }, null), '1 of 16 trophies', 'fifth place is no trophy');
  assert.equal(bestTrophy(none), 'gold', 'what there is to win');
  assert.equal(bestTrophy({ cups: { [CUPS[0].id]: { best: 6 }, [CUPS[1].id]: { best: 3 }, [CUPS[2].id]: { best: 2 } } }), 'silver');
  assert.ok(meta.startCup(CUPS[0].id, { mode: 'speed', vehicle: 'car' }));
  assert.equal(cupsLine(meta.getState(), meta.cupRun()), 'Cyber Grid Novice Cup: race 1 of 4');
  assert.equal(dailyLine({ multiplier: 3, streak: 0 }), 'Pays ×3 today');
  assert.equal(dailyLine({ multiplier: 1, streak: 1 }), 'Done today · 1 day in a row');
  const shelved = menuLines({ recipe, settings: { ...DEFAULT_SETTINGS }, loadout: DEFAULT_LOADOUT, meta, touch: false, shop: false });      // no shop: no credits, no pay
  assert.equal(shelved.credits, null); assert.equal(shelved.daily, 'New track today'); assert.equal(typeof view().credits, 'string');
});

test('landing menu: the lap from above fits its box, the long side along it', () => {
  const nums = (d) => d.match(/[\d.]+/g).map(Number), ring = (w, h) => Array.from({ length: 24 }, (_, i) => ({ x: 500 + w * Math.cos(i * Math.PI / 12), z: -300 + h * Math.sin(i * Math.PI / 12) }));
  for (const [w, h] of [[900, 300], [300, 900], [10, 9]]) {
    const d = outlinePath(ring(w, h), 200, 120, 8), n = nums(d), xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1);
    assert.match(d, /^M[\d.]+ [\d.]+(L[\d.]+ [\d.]+)+Z$/); assert.equal(xs.length, 24);
    assert.ok(Math.min(...xs) >= 8 && Math.max(...xs) <= 192 && Math.min(...ys) >= 8 && Math.max(...ys) <= 112, `${w} x ${h}`);
    assert.ok(Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys), 'lies down');
  }
  assert.equal(outlinePath([{ x: 0, z: 0 }]), '');
});

test('display letters: every letter and digit, inside its box, and words side by side', () => {
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
    assert.ok(GLYPHS[ch], ch);
    const [w, d] = GLYPHS[ch];
    assert.match(d, /^M[\d.MLHVZ -]+$/, `${ch}: straight lines only`);
    // no point lies outside the letter's box (the stroke may be cut by it, as the feet and arms are meant to be)
    let axis = 0;
    for (const m of d.matchAll(/([MLHV])|([\d.]+)/g)) {
      if (m[1]) { axis = m[1] === 'V' ? 1 : 0; continue; }
      const v = Number(m[2]); assert.ok(v >= 0 && v <= (axis ? LETTER.height : w), `${ch}: ${v}`);
      if (/[ML]/.test(d.slice(0, m.index).match(/[MLHV](?!.*[MLHV])/)[0])) axis = 1 - axis;
    }
  }
  const two = letterPaths('Grand Prix');
  assert.equal(two.length, 2); assert.equal(two[0].letters.length, 5);
  assert.equal(two[1].width, GLYPHS.P[0] + GLYPHS.R[0] + GLYPHS.I[0] + GLYPHS.X[0] + 3 * LETTER.gap);
  assert.deepEqual(letterPaths(' ~ '), [], 'what has no letter is left out');
  // the headings and entries of the menus have every letter they need
  for (const [, label] of TITLE_ITEMS) assert.equal(letterPaths(label)[0].letters.length, label.length);
});

test('the logo: vector files that carry no picture and no script, shown before any script runs', () => {
  for (const f of ['public/logo/slipstream.svg', 'public/icon.svg']) {
    const s = fs.readFileSync(f, 'utf8');
    assert.match(s, /^<svg [^>]*viewBox=/); assert.doesNotMatch(s, /<script|<image|<foreignObject|\son\w+=|href=|<metadata/i, f);
  }
  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /<div id="boot">[\s\S]*src="\/logo\/slipstream\.svg"[\s\S]*role="progressbar"[\s\S]*<script type="module"/);
});
