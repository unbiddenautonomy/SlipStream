// src/ui/trackStudio.js — the Track Studio, the chunk-sequence editor and the curation panel (plan 04 sections 4.4 to
// 4.6). DOM over the WebGL canvas; it owns no simulation. It builds tracks (with a cache of the 8 most recent), and asks
// main.js to show them, test drive them or race them through `deps`:
//
//   createTrackStudio(root, deps) -> { open(), close(), select(recipe), isOpen(), raceShortcut(), recipe, track, dispose() }
//   deps = { settings, saveSettings(), storage, curateMode, showTrack(track), testDrive(), race(), onApproved(recipe),
//            onSound(), garage() }   (onSound: the volume sliders changed settings.volume or settings.musicVolume;
//            garage: the Garage button or KEYMAP.garage inside the panel, Stage 3; onJetOptions: a jet option changed,
//            Stage 4)
//
// Stage 4 (prompt 8.9): a Car | Jet switch (settings.vehicle) at the top; a fifth group, Jet-Extreme, with the 30 jet
// courses (listed but locked with Car selected); opening a jet course selects Jet; best laps read under
// recordKey(recipe, vehicle); the jet's fixed numbers and its four options show only with Jet selected. The chunk editor,
// Approve and the par lap stay car-only.
//
// Stage 5 (prompt 8.4), through deps.meta = { credits(), medalOf(recordKey), isUnlocked(kind, id), priceOf(kind, id),
// buy(kind, id), notices(), resetProgress() }: a credits readout; the medal held beside each track; the medal times and
// the best lap in the track panel; a locked Jet-Extreme tier shows its price and an Unlock button (its courses can be
// previewed, not raced); Reset progress with a typed confirmation. Without deps.meta none of it shows.
//
// Keys pressed inside the panel belong to it (the panel carries data-own-keys, which input.js leaves alone).
import { THEME_IDS, DIFFICULTY_TIERS, STORAGE_KEYS, KEYMAP, createVehicleSpec, createJetSpec } from '../contracts.js';
import { recipesFor, makeRandomRecipe, nextSeed, seedFromText, trackKey, recordKey, trackName, hex8, getRecipe, buildCatalog } from '../tracks/catalog.js';
import { buildCourse, buildJetCatalog } from '../tracks/jetCourses.js';
import { sequenceIssues, allowedNext, G } from '../engine/trackGrammar.js';
import { TUNING } from '../engine/tuning.js';
import { NOMINAL_LEN } from '../engine/chunkLibrary.js';
import { prepTrack } from '../engine/carPhysics.js';
import { prepAi } from '../engine/ai.js';
import { loadBest, loadCustomTracks, addCustomTrack, TOUCH_SCALES } from '../engine/storage.js';
import { checkCuratedTrack, signatureFamilies, overridesSource } from '../tracks/curation.js';
import { formatTime } from './hud.js';
import { medalTimes, jetTierOf, JET_TIER_IDS } from '../meta/progression.js';
import { medalMark, creditsMark, creditsText } from './awardView.js';

const CACHE_SIZE = 8;
const SKILLS = [['Rookie', 0.3], ['Pro', 0.6], ['Elite', 0.9]];
const PAR_PACE = 0.78;
const LEN_BANDS = [[2500, 'closes reliably'], [3500, 'usually closes'], [Infinity, 'often cannot close']];
const EDIT_NOTE = 'Editing a copy. The road is rebuilt from the chunk list and can come out with different bends and lengths.';
const NO_CLOSE_SEQ = 'This sequence could not close back to the start. Remove a chunk (shorter sequences close more often), or press Reject once for another seed.';
const NO_CLOSE = 'This seed did not close. Try Reject.';
const NO_STORAGE = 'Storage unavailable: tracks will not be saved';
const JET_GROUP = 'jet_extreme';
const JETS_ONLY = 'Jets only: switch to Jet to fly the Jet-Extreme courses.';
const PARTS_NOTE = 'Garage parts fit cars.';
const themeName = (id) => id.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const fmtPar = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

/** The par lap: Σ ds / vs[i] over the AI speed profile at pace 0.78 (04 section 4.4, "Stats strip"). */
export function parLap(track) {
  const tk = prepTrack(track), ai = prepAi(tk, PAR_PACE, createVehicleSpec());
  let t = 0; for (let i = 0; i < tk.N; i++) t += tk.ds / ai.vs[i];
  return t;
}

/** The jet's fixed numbers for the Studio's card (prompt 8.9): top speed, thrust, roll cost and corridor drain. */
export function jetCard() {
  const s = createJetSpec();
  return `Jet · ${s.topSpeed} m/s · ${s.accel} m/s² · roll ${TUNING.jet.ROLL_COST} % · corridor drain ${s.wallScrapeDrain} %/s`;
}

/** The vehicle a recipe is raced with: a jet course always takes a jet; any circuit takes the switch's vehicle. */
export const vehicleOf = (recipe, settingVehicle) => (recipe && recipe.vehicle === 'jet') || settingVehicle === 'jet' ? 'jet' : 'car';

/** Whether a recipe can be raced with the switch where it is: a jet course cannot be raced as a car. */
export const raceable = (recipe, settingVehicle) => !!recipe && (recipe.vehicle !== 'jet' || settingVehicle === 'jet');

/** The outbound chunks shown as chips: role 'outbound', skipping instance 0 (the start straight). */
export const chipChunks = (track) => track.chunks.filter((c) => c.role === 'outbound' && c.index !== 0);

/** The phone layout's tabs: id, label. */
const PHONE_TABS = [['track', 'Track'], ['setup', 'Race setup'], ['events', 'Events'], ['settings', 'Settings']];

export function createTrackStudio(root, deps) {
  const { settings, storage } = deps;
  const meta = deps.meta || null;
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };
  const btn = (parent, text, onClick, cls = '') => { const b = el('button', `st-btn ${cls}`, parent, text); b.type = 'button'; b.addEventListener('click', onClick); return b; };

  const S = {
    themeId: THEME_IDS[0], tierFilter: null, source: 'catalog',
    recipe: null, track: null, status: 'idle', message: '',
    edit: null, curate: deps.curateMode ? { targetId: null, check: null } : null,
  };
  const cache = new Map();
  let buildToken = 0, open = false, flash = '';

  // ---------------------------------------------------------------------------------------------- layout
  const panel = el('div', 'studio hidden', root);
  panel.dataset.ownKeys = '1';
  // the phone layout shows the rows of one tab at a time (mobile.css reads data-tab and data-show); a computer shows them all
  const on = (node, tabs) => { node.dataset.tab = tabs; return node; };
  const tabBar = el('div', 'st-phonetabs', panel); tabBar.setAttribute('role', 'tablist');
  const tabBtns = PHONE_TABS.map(([id, label]) => { const b = btn(tabBar, label, () => showTab(id)); b.setAttribute('role', 'tab'); return b; });
  function showTab(id) { panel.dataset.show = id; panel.scrollTop = 0; tabBtns.forEach((b, k) => b.setAttribute('aria-selected', String(PHONE_TABS[k][0] === id))); }
  const titleRow = on(el('div', 'st-row st-titlerow', panel), 'events');
  el('div', 'st-title', titleRow, 'SLIPSTREAM · TRACK STUDIO');
  const creditsN = meta ? creditsMark(titleRow, meta.credits(), 'st-credits') : null;
  const vehRow = on(el('div', 'st-row st-vehicle', panel), 'setup');
  el('span', 'st-label', vehRow, 'Vehicle');
  const vehBtns = [['car', 'Car'], ['jet', 'Jet']].map(([v, label]) => btn(vehRow, label, () => setVehicle(v), 'small'));
  // road skin (presentation only): realistic asphalt or the sci-fi neon deck, stored with the settings
  el('span', 'st-label st-label-gap', vehRow, 'Road');
  const SKINS = [['asphalt', 'Asphalt'], ['neon', 'Neon']];
  const skinBtns = SKINS.map(([v, label]) => btn(vehRow, label, () => {
    if (settings.roadSkin === v) return;
    settings.roadSkin = v; deps.saveSettings(); if (deps.onRoadSkin) deps.onRoadSkin(v); renderOptions();
  }, 'small'));
  const jetCardEl = on(el('div', 'st-jetcard hidden', panel, jetCard()), 'setup');
  // the phone's own settings (shown on a touch device only, mobile.css): what steers, and the on-screen buttons
  const phoneRow = on(el('div', 'st-row st-phone', panel), 'settings');
  el('span', 'st-label', phoneRow, 'Controls');
  const setControls = (change) => { if (deps.setControls) deps.setControls(change); renderOptions(); };
  const controlBtns = [['touch', 'Touch'], ['tilt', 'Tilt']].map(([v, label]) => btn(phoneRow, label, () => setControls({ controlMode: v }), 'small'));
  const tiltGasBtn = btn(phoneRow, '', () => setControls({ tiltGas: settings.tiltGas !== true }), 'small');
  const gasBtn = btn(phoneRow, '', () => setControls({ touchThrottle: settings.touchThrottle === 'auto' ? 'hold' : 'auto' }), 'small');
  const steerBtn = btn(phoneRow, '', () => setControls({ touchSteer: settings.touchSteer === 'arrows' ? 'stick' : 'arrows' }), 'small');
  const phoneNote = el('span', 'st-note', phoneRow, '');
  const buttonRow = on(el('div', 'st-row st-phone', panel), 'settings');
  el('span', 'st-label', buttonRow, 'Buttons');
  const sizeBtn = btn(buttonRow, '', () => setControls({ touchScale: TOUCH_SCALES[(TOUCH_SCALES.indexOf(settings.touchScale) + 1) % TOUCH_SCALES.length] }), 'small');
  const swapBtn = btn(buttonRow, '', () => setControls({ touchSwap: settings.touchSwap !== true }), 'small');
  const qualityBtn = btn(buttonRow, '', () => { if (deps.nextQuality) deps.nextQuality(); }, 'small');
  const buzzBtn = btn(buttonRow, '', () => setControls({ haptics: settings.haptics === false }), 'small');
  buzzBtn.classList.toggle('hidden', !deps.canVibrate);
  // a page on the Home Screen opens without the browser's bars; a page that already runs that way needs no hint
  if (deps.homeHint) on(el('div', 'st-note st-phone st-homehint', panel, deps.homeHint), 'settings');
  const themeRow = on(el('div', 'st-row st-tabs', panel), 'track');
  const GROUPS = [...THEME_IDS, JET_GROUP];
  const themeBtns = GROUPS.map((id) => btn(themeRow, id === JET_GROUP ? 'Jet-Extreme' : themeName(id), () => {
    S.themeId = id; leaveEdit(); renderList(id !== JET_GROUP || vehicle() === 'jet');
  }, id === JET_GROUP ? 'st-jet-tab' : ''));
  const tierRow = on(el('div', 'st-row st-tiers', panel), 'track');
  el('span', 'st-label', tierRow, 'Tier');
  const tierBtns = [null, 0, 1, 2, 3].map((t) => btn(tierRow, t === null ? 'All' : DIFFICULTY_TIERS[t], () => { S.tierFilter = t; renderList(false); }, 'small'));
  const sourceRow = on(el('div', 'st-row st-source', panel), 'track');
  el('span', 'st-label', sourceRow, 'Source');
  const sourceBtns = [['catalog', 'Catalog'], ['mine', 'My Tracks']].map(([v, label]) => btn(sourceRow, label, () => { S.source = v; leaveEdit(); renderList(true); }, 'small'));
  const lockEl = on(el('div', 'st-lock hidden', panel, JETS_ONLY), 'track');
  // Stage 5: a Jet-Extreme tier the player does not own
  const tierLockRow = on(el('div', 'st-row st-tierlock hidden', panel), 'track');
  const tierLockText = el('span', 'st-note', tierLockRow, '');
  const tierBuyBtn = btn(tierLockRow, 'Unlock', () => buyTier(), 'small');
  const list = on(el('div', 'st-list', panel), 'track');
  const seedRow = on(el('div', 'st-row st-seedrow', panel), 'track');
  el('span', 'st-label', seedRow, 'Seed');
  const seedInput = el('input', 'st-seed', seedRow);
  seedInput.type = 'text'; seedInput.placeholder = 'number or text, Enter';
  seedInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && seedInput.value.trim()) { e.preventDefault(); fromSeed(seedFromText(seedInput.value)); } });
  btn(seedRow, 'Random', () => { const a = new Uint32Array(1); crypto.getRandomValues(a); seedInput.value = String(a[0]); fromSeed(a[0]); });
  const actRow = on(el('div', 'st-row st-actrow', panel), 'track setup');
  const testBtn = on(btn(actRow, 'Test Drive', () => { if (canAct()) deps.testDrive(); }), 'setup');
  on(btn(actRow, 'Garage', () => { if (deps.garage) deps.garage(); }), 'setup');     // needs no built track
  const partsEl = on(el('span', 'st-note hidden', actRow, PARTS_NOTE), 'setup');
  const approveBtn = on(btn(actRow, 'Approve', approve), 'track');
  const rejectBtn = on(btn(actRow, 'Reject', reject), 'track');
  const optRow = on(el('div', 'st-row st-opts', panel), 'setup');
  const modeBtns = [['speed', 'Speed'], ['combat', 'Combat']].map(([v, label]) => btn(optRow, label, () => { settings.mode = v; deps.saveSettings(); renderOptions(); }, 'small'));
  const sel = (label, options, get, set) => {
    const w = el('label', 'st-sel', optRow, label + ' ');
    const s = el('select', '', w);
    for (const [text, value] of options) { const o = el('option', '', s, text); o.value = String(value); }
    s.addEventListener('change', () => { set(s.value); deps.saveSettings(); });
    return { s, sync: () => { s.value = String(get()); } };
  };
  const lapsSel = sel('Laps', [1, 2, 3, 4, 5].map((n) => [String(n), n]), () => Math.max(1, Math.min(5, settings.laps)), (v) => { settings.laps = Number(v); });
  const rivalsSel = sel('Rivals', [0, 1, 2, 3, 4, 5, 6, 7].map((n) => [String(n), n]), () => settings.aiCount, (v) => { settings.aiCount = Number(v); });
  const skillSel = sel('Skill', SKILLS, () => SKILLS.reduce((b, s) => (Math.abs(s[1] - settings.aiSkill) < Math.abs(b[1] - settings.aiSkill) ? s : b))[1], (v) => { settings.aiSkill = Number(v); });
  // the jet's four options (prompt 8.9): shown with Jet selected only
  const jetRow = on(el('div', 'st-row st-opts st-jetopts hidden', panel), 'setup');
  const toggle = (label, key, fmt) => {
    const b = btn(jetRow, '', () => { settings[key] = key === 'rollCamera' ? (settings.rollCamera === 'spin' ? 'steady' : 'spin') : !settings[key]; deps.saveSettings(); if (deps.onJetOptions) deps.onJetOptions(key); renderOptions(); }, 'small');
    return { sync: () => { b.textContent = `${label}: ${fmt(settings[key])}`; b.classList.toggle('on', key === 'rollCamera' ? settings.rollCamera === 'spin' : !!settings[key]); } };
  };
  const onOff = (v) => (v ? 'on' : 'off');
  const jetToggles = [
    toggle('Flight assist', 'flightAssist', (v) => onOff(v !== false)),
    toggle('Invert pitch', 'invertPitch', onOff),
    toggle('Double-tap roll', 'doubleTapRoll', (v) => onOff(v !== false)),
    toggle('Roll camera', 'rollCamera', (v) => (v === 'spin' ? 'spin' : 'steady')),
  ];
  const soundRow = on(el('div', 'st-row st-opts st-sound', panel), 'settings');
  const range = (label, get, set) => {
    const w = el('label', 'st-sel', soundRow, label + ' ');
    const r = el('input', 'st-range', w);
    r.type = 'range'; r.min = '0'; r.max = '100'; r.step = '5';
    r.addEventListener('input', () => { set(Number(r.value) / 100); if (deps.onSound) deps.onSound(); });
    r.addEventListener('change', () => deps.saveSettings());
    return { sync: () => { r.value = String(Math.round(get() * 100)); } };
  };
  const volumeRange = range('Volume', () => settings.volume, (v) => { settings.volume = v; });
  const musicRange = range('Music', () => settings.musicVolume, (v) => { settings.musicVolume = v; });
  const raceBtn = btn(panel, 'RACE', () => { if (canAct()) deps.race(); }, 'st-race');
  // Stage 5: the entries next to RACE (each shown when main.js passes its handler)
  const metaRow = on(el('div', 'st-row st-metarow', panel), 'events');
  if (deps.cups) btn(metaRow, 'Cups', () => deps.cups(), 'small');
  if (deps.daily) btn(metaRow, 'Daily', () => deps.daily(), 'small');
  if (deps.share) btn(metaRow, 'Share', () => { if (S.recipe) deps.share(S.recipe); }, 'small');
  if (!metaRow.childElementCount) metaRow.classList.add('hidden');
  // hardening pass: "Open a code", a pasted link or code goes through the same hash path as a link
  if (deps.openCode) {
    const codeRow = on(el('div', 'st-row st-coderow', panel), 'events');
    const codeField = el('input', 'st-seed st-code', codeRow); codeField.type = 'text'; codeField.placeholder = 'Paste a link or code';
    codeField.setAttribute('aria-label', 'Open a code');
    const go = () => { if (deps.openCode(codeField.value)) codeField.value = ''; };
    btn(codeRow, 'Open', go, 'small');
    codeField.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  }
  const msgEl = el('div', 'st-msg', panel);
  const storageEl = on(el('div', 'st-warn hidden', panel, NO_STORAGE), 'events settings');
  const noticeEl = on(el('div', 'st-warn hidden', panel, ''), 'events settings');
  // Stage 5: Reset progress, with a typed confirmation; it removes the stored progression only
  const resetRow = on(el('div', 'st-row st-reset', panel), 'settings');
  const resetBtn = meta ? btn(resetRow, 'Reset progress', () => { resetBox.classList.toggle('hidden'); resetInput.value = ''; resetInput.focus(); }, 'small') : null;
  const resetBox = el('div', 'st-row hidden', resetRow);
  el('span', 'st-note', resetBox, 'Type RESET to remove all credits, medals, unlocks, cups and streaks:');
  const resetInput = el('input', 'st-seed', resetBox); resetInput.type = 'text';
  const resetGo = btn(resetBox, 'Reset', () => {
    if (resetInput.value.trim() !== 'RESET') return;
    meta.resetProgress(); resetBox.classList.add('hidden'); flash = 'Progress reset'; renderList(false); render();
  }, 'small');
  resetInput.addEventListener('input', () => { resetGo.disabled = resetInput.value.trim() !== 'RESET'; });
  resetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); resetGo.click(); } });
  resetGo.disabled = true;
  if (!resetBtn) resetRow.classList.add('hidden');
  const curEl = on(el('div', 'st-curate hidden', panel), 'track');
  showTab('track');

  const strip = el('div', 'studio-strip hidden', root);
  strip.dataset.ownKeys = '1';
  const statsEl = el('div', 'st-stats', strip);
  const chipsEl = el('div', 'st-chips', strip);
  const editEl = el('div', 'st-edit hidden', strip);
  const hashesEl = el('div', 'st-hashes', strip);
  // The panel and the strip own their keys (input.js never sees them), so the garage key is heard here too. Typing a `b`
  // into the seed field still types.
  const garageKey = (e) => {
    if (!deps.garage || e.ctrlKey || e.altKey || e.metaKey || e.repeat || !KEYMAP.garage.includes(e.code)) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    e.preventDefault(); deps.garage();
  };
  panel.addEventListener('keydown', garageKey); strip.addEventListener('keydown', garageKey);

  // ---------------------------------------------------------------------------------------------- list
  const vehicle = () => (settings.vehicle === 'jet' ? 'jet' : 'car');
  const isJetGroup = () => S.themeId === JET_GROUP;
  function setVehicle(v) {
    if (settings.vehicle === v) return;
    settings.vehicle = v; deps.saveSettings();
    renderList(false); render();
  }
  function rows() {
    if (isJetGroup()) return buildJetCatalog().filter((r) => S.tierFilter === null || r.tier === S.tierFilter);
    if (S.source === 'catalog') return recipesFor(S.themeId, S.tierFilter);
    return loadCustomTracks(storage).filter((r) => r.themeId === S.themeId && (S.tierFilter === null || r.tier === S.tierFilter));
  }
  const sameRecipe = (a, b) => !!a && !!b && trackKey(a) === trackKey(b) && a.id === b.id;
  function renderList(selectFirst) {
    themeBtns.forEach((b, k) => b.classList.toggle('on', GROUPS[k] === S.themeId));
    const locked = isJetGroup() && vehicle() !== 'jet';
    sourceRow.classList.toggle('hidden', isJetGroup());
    lockEl.classList.toggle('hidden', !locked);
    tierBtns.forEach((b, k) => b.classList.toggle('on', [null, 0, 1, 2, 3][k] === S.tierFilter));
    sourceBtns.forEach((b, k) => b.classList.toggle('on', ['catalog', 'mine'][k] === S.source));
    const rs = rows(), picks = S.curate ? curationPicks() : null;
    list.textContent = '';
    if (!rs.length) el('div', 'st-empty', list, S.source === 'mine' ? 'No approved tracks for this theme yet.' : 'No tracks.');
    rs.forEach((r) => {
      const b = btn(list, '', () => { leaveEdit(); select(r); }, 'st-item');
      b.classList.toggle('on', sameRecipe(r, S.recipe));
      b.disabled = locked;
      const key = recordKey(r, vehicleOf(r, vehicle())), best = loadBest(key, storage);
      el('span', 'st-name', b, (picks && picks[r.id] ? '★ ' : '') + r.name);
      if (isJetGroup()) el('span', 'st-theme', b, themeName(r.themeId));
      if (meta) {
        const m = el('span', 'st-medal', b), k = meta.medalOf(key);
        if (k >= 0) medalMark(m, k);
        else if (!tierOpen(r)) el('span', 'st-price', m, `${creditsText(tierPrice(r))} cr`);
      }
      el('span', 'st-tier', b, DIFFICULTY_TIERS[r.tier]);
      el('span', 'st-best', b, best && best.lapTime !== null ? formatTime(best.lapTime) : '—');
    });
    if (selectFirst && rs.length && !locked) select(rs[0]);
  }
  list.addEventListener('keydown', (e) => {              // arrows move through the list
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...list.querySelectorAll('.st-item')], k = items.indexOf(document.activeElement);
    if (k < 0) return;
    e.preventDefault();
    const n = items[Math.max(0, Math.min(items.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)))];
    n.focus(); n.click();
  });

  // ---------------------------------------------------------------------------------------------- Stage 5: jet tiers
  /** Whether a recipe's Jet-Extreme tier is open (circuits and the Novice tier always are). */
  const tierOpen = (r) => !meta || !r || r.vehicle !== 'jet' || meta.isUnlocked('track', r.id);
  const tierPrice = (r) => (meta ? meta.priceOf('jetTier', JET_TIER_IDS[Math.max(0, jetTierOf(r.id))]) : 0);
  function buyTier() {
    const r = S.recipe;
    if (!meta || !r || tierOpen(r)) return;
    const res = meta.buy('jetTier', JET_TIER_IDS[jetTierOf(r.id)]);
    if (res.ok) flash = `${DIFFICULTY_TIERS[r.tier]} jet courses unlocked`;
    else if (res.reason === 'credits') flash = `${creditsText(tierPrice(r) - meta.credits())} more credits needed`;
    renderList(false); render();
  }

  // ---------------------------------------------------------------------------------------------- building
  /** Show a recipe: build it after one animation frame so the "Generating…" label paints (04 section 4.4). */
  function select(recipe) {
    if (recipe.vehicle === 'jet' && settings.vehicle !== 'jet') { settings.vehicle = 'jet'; deps.saveSettings(); }   // opening a jet course selects Jet
    S.recipe = recipe; S.status = 'building'; S.message = 'Generating…';
    const token = ++buildToken;
    render();
    requestAnimationFrame(() => {
      if (token !== buildToken) return;                  // another row was chosen meanwhile
      const key = trackKey(recipe);
      let track = cache.get(key);
      if (!track) track = buildCourse(recipe);
      if (token !== buildToken) return;
      if (track.error === 'invalid_sequence') { S.status = 'error'; S.message = track.problems.join('; '); }
      else if (track.error) { S.status = 'error'; S.message = recipe.vehicle === 'jet' ? NO_CLOSE : recipe.chunkSequence ? NO_CLOSE_SEQ : NO_CLOSE; }
      else {
        cache.delete(key); cache.set(key, track);
        while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
        S.track = track; S.status = 'ready'; S.message = '';
        deps.showTrack(track);
      }
      render();
    });
  }
  /** The tier and theme a new candidate takes: the curation target's, else the filter's (Pro when All). */
  function candidateSlot() {
    if (S.curate && S.curate.targetId) { const t = getRecipe(S.curate.targetId); return { themeId: t.themeId, tier: t.tier }; }
    const themeId = !isJetGroup() ? S.themeId : S.recipe ? S.recipe.themeId : THEME_IDS[0];
    return { themeId, tier: S.tierFilter === null ? 1 : S.tierFilter };
  }
  function fromSeed(seed) {
    leaveEdit();
    const { themeId, tier } = candidateSlot();
    if (isJetGroup()) { S.themeId = themeId; S.source = 'catalog'; renderList(false); }   // a seed makes a circuit
    select(makeRandomRecipe(themeId, tier, seed));
  }
  const customRecipe = (themeId, tier, seed, seq) => ({
    v: 1, id: 'custom-' + hex8(seed), name: trackName(themeId, seed, new Set()), themeId, tier, seed, chunkSequence: seq.slice(), source: 'custom',
  });

  // ---------------------------------------------------------------------------------------------- actions
  const savedKeys = () => new Set(loadCustomTracks(storage).map(trackKey));
  const isSaved = () => !!S.recipe && savedKeys().has(trackKey(S.recipe));
  function canAct() {
    if (S.status !== 'ready' || !S.track || !S.recipe) return false;
    if (!raceable(S.recipe, vehicle())) return false;          // a jet course is never raced as a car
    if (!tierOpen(S.recipe)) return false;                     // Stage 5: a locked tier can be previewed, not raced
    if (S.edit) { const q = sequenceIssues(S.edit.seq); if (q.errors.length || q.pending.length) return false; }
    return trackKey(S.track.recipe) === trackKey(S.recipe);
  }
  const isJetCourse = () => !!S.recipe && S.recipe.vehicle === 'jet';
  function approve() {
    if (!canAct() || isSaved() || isJetCourse()) return;
    addCustomTrack(S.recipe, trackKey, storage);
    deps.onApproved(S.recipe);
    flash = storage.isPersistent() ? 'Saved to My Tracks' : 'Saved to My Tracks for this session only';
    renderList(false); render();
  }
  function reject() {
    const r = S.recipe;
    if (!r) return;
    if (S.edit) { S.edit.seed = nextSeed(S.edit.seed); rebuildEdit(); return; }
    if (S.source === 'mine' && rows().some((x) => sameRecipe(x, r))) {   // My Tracks: remove it, select the next row
      const rs = rows(), k = rs.findIndex((x) => sameRecipe(x, r));
      const key = trackKey(r), kept = loadCustomTracks(storage).filter((x) => trackKey(x) !== key);
      storage.set(STORAGE_KEYS.customTracks, { v: 1, tracks: kept });
      const after = rows();
      renderList(false);
      if (after.length) select(after[Math.max(0, k) % after.length]); else { S.recipe = null; S.track = null; S.status = 'idle'; render(); }
      return;
    }
    if (r.source === 'catalog') {
      const rs = rows(), k = rs.findIndex((x) => x.id === r.id);
      select(rs[(k + 1) % rs.length]);
      renderList(false);
      return;
    }
    const seed = nextSeed(r.seed);
    select(r.chunkSequence ? customRecipe(r.themeId, r.tier, seed, r.chunkSequence) : makeRandomRecipe(r.themeId, r.tier, seed));
  }

  // ---------------------------------------------------------------------------------------------- chunk editor (04 §4.5)
  function openEdit() {
    if (S.status !== 'ready' || !S.track || isJetCourse()) return;     // the chunk editor is car-only in Stage 4
    const r = S.recipe;
    const seq = r.chunkSequence ? r.chunkSequence.slice() : chipChunks(S.track).map((c) => c.chunkId);
    S.edit = { seq, seed: r.seed, themeId: r.themeId, tier: r.tier, menu: false };
    rebuildEdit();
  }
  function leaveEdit() { if (S.edit) { S.edit = null; render(); } }
  /** After every change: build when the sequence has neither errors nor pending items, else keep the last track. */
  function rebuildEdit() {
    const e = S.edit, q = sequenceIssues(e.seq);
    if (!q.errors.length && !q.pending.length) { select(customRecipe(e.themeId, e.tier, e.seed, e.seq)); return; }
    S.status = S.track ? 'ready' : 'idle';
    render();
  }
  function renderEdit() {
    editEl.classList.toggle('hidden', !S.edit);
    if (!S.edit) return;
    const e = S.edit, q = sequenceIssues(e.seq);
    editEl.textContent = '';
    el('div', 'st-note', editEl, EDIT_NOTE);
    const chips = el('div', 'st-chips', editEl);
    e.seq.forEach((id, k) => {
      const c = el('span', 'st-chip', chips, `${k + 1}. ${id}`);
      const x = btn(c, '×', () => { e.seq.splice(k, 1); e.menu = false; rebuildEdit(); }, 'st-x');
      x.title = 'Remove';
    });
    // the closing tail of the built track: dimmed, no ×
    if (S.track && S.track.recipe.chunkSequence && S.track.recipe.chunkSequence.join(',') === e.seq.join(',')) {
      for (const c of chipChunks(S.track).slice(e.seq.length)) el('span', 'st-chip dim', chips, c.chunkId);
    }
    const next = allowedNext(e.seq);
    const plus = btn(chips, '+', () => { e.menu = !e.menu; renderEdit(); }, 'st-plus');
    plus.disabled = next.length === 0;
    plus.title = next.length ? 'Add a chunk' : 'Nothing can follow here: remove the last chunk';
    if (e.menu && next.length) {
      const m = el('div', 'st-menu', editEl);
      for (const id of next) btn(m, `${id} · ${NOMINAL_LEN[id]} m`, () => { e.seq.push(id); e.menu = false; rebuildEdit(); }, 'st-menu-item');
    }
    let est = G.START_STRAIGHT; for (const id of e.seq) est += NOMINAL_LEN[id] || 0;
    const band = LEN_BANDS.find(([lim]) => est <= lim);
    const meter = el('div', 'st-meter', editEl);
    const bar = el('div', 'st-meter-bar', meter); const fill = el('div', 'st-meter-fill', bar);
    fill.style.width = `${Math.min(100, (100 * est) / G.CUSTOM_MAX_OUT)}%`;
    fill.className = `st-meter-fill ${est <= 2500 ? 'good' : est <= 3500 ? 'fair' : 'poor'}`;
    el('span', '', meter, `${Math.round(est)} of ${G.CUSTOM_MAX_OUT} m · ${band[1]}`);
    for (const m of q.errors) el('div', 'st-error', editEl, m);
    for (const m of q.pending) el('div', 'st-hint', editEl, m);
    const row = el('div', 'st-row', editEl);
    btn(row, 'Done', () => leaveEdit());
  }

  // ---------------------------------------------------------------------------------------------- curation (04 §4.6)
  function curationPicks() {
    const c = storage.get(STORAGE_KEYS.curation, null);
    return c && c.picks && typeof c.picks === 'object' ? c.picks : {};
  }
  function savePicks(picks) { storage.set(STORAGE_KEYS.curation, { v: 1, picks }); }
  let nameInput = null, exportBox = null;
  function curCheck() {
    const t = S.curate.targetId ? getRecipe(S.curate.targetId) : null;
    if (!t || !canAct()) return null;
    S.curate.check = { key: trackKey(S.recipe), ...checkCuratedTrack(S.track, t.tier) };
    return S.curate.check;
  }
  function renderCurate() {
    curEl.classList.toggle('hidden', !S.curate);
    if (!S.curate) return;
    const keepName = nameInput ? nameInput.value : '';
    curEl.textContent = '';
    const C = S.curate, target = C.targetId ? getRecipe(C.targetId) : null;
    const head = el('div', 'st-row', curEl);
    el('span', 'st-label', head, 'CURATION');
    el('span', 'st-cur-target', head, target ? `target: ${target.id} "${target.name}"` : 'target: none');
    const curable = !!S.recipe && S.recipe.source === 'catalog' && !isJetCourse();
    const setBtn = btn(head, 'Set target', () => { if (curable) { C.targetId = S.recipe.id; C.check = null; render(); } }, 'small');
    setBtn.disabled = !curable;
    const cand = el('div', 'st-row', curEl);
    const fam = S.track ? signatureFamilies(S.track).size : 0;
    el('span', '', cand, S.track && canAct() ? `Candidate: seed ${S.recipe.seed} · ${S.track.length.toFixed(0)} m · ${fam} signature families` : 'Candidate: —');
    const checkBtn = btn(cand, 'Check', () => { curCheck(); render(); }, 'small');
    const pinBtn = btn(cand, 'Pin to slot', () => {
      const res = curCheck();
      if (res && !res.problems.length) {
        const picks = { ...curationPicks() }, pick = { seed: S.recipe.seed };
        if (S.recipe.chunkSequence) pick.chunkSequence = S.recipe.chunkSequence.slice();
        const name = nameInput.value.trim(); if (name) pick.name = name;
        picks[C.targetId] = pick;
        savePicks(picks);
        flash = `Pinned to ${C.targetId}`;
        renderList(false);
      }
      render();
    }, 'small');
    checkBtn.disabled = pinBtn.disabled = !(target && canAct());
    const nameRow = el('div', 'st-row', curEl);
    el('span', 'st-label', nameRow, 'Name (optional)');
    nameInput = el('input', 'st-seed', nameRow); nameInput.type = 'text'; nameInput.value = keepName;
    if (C.check && S.recipe && C.check.key === trackKey(S.recipe)) {
      el('div', 'st-hint', curEl, C.check.report);
      if (!C.check.problems.length) el('div', 'st-ok', curEl, 'passes every gate');
      for (const p of C.check.problems) el('div', 'st-error', curEl, p);
    }
    const picks = curationPicks(), order = buildCatalog().map((r) => r.id).filter((id) => picks[id]);
    el('div', 'st-label', curEl, `Pinned (${order.length}):`);
    for (const id of order) {
      const p = picks[id], row = el('div', 'st-row st-pin', curEl);
      el('span', '', row, `${id}  seed ${p.seed}${p.chunkSequence ? `, ${p.chunkSequence.length} chunks` : ''}${p.name ? ` "${p.name}"` : ''}`);
      btn(row, 'Show', () => {
        const t = getRecipe(id);
        leaveEdit();
        select({ v: 1, id: id + '-pick', name: p.name || trackName(t.themeId, p.seed, new Set()), themeId: t.themeId, tier: t.tier, seed: p.seed >>> 0, chunkSequence: p.chunkSequence ? p.chunkSequence.slice() : null, source: 'custom' });
      }, 'small');
      btn(row, 'Unpin', () => { const q = { ...curationPicks() }; delete q[id]; savePicks(q); renderList(false); render(); }, 'small');
    }
    btn(curEl, 'Export', () => { exportBox = overridesSource(curationPicks()); render(); }, 'small');
    if (exportBox !== null) {
      const ta = el('textarea', 'st-export', curEl); ta.readOnly = true; ta.value = exportBox;
      ta.rows = Math.min(12, exportBox.split('\n').length + 1);
    }
  }

  // ---------------------------------------------------------------------------------------------- render
  function renderOptions() {
    const tilt = settings.controlMode === 'tilt';
    controlBtns.forEach((b, i) => b.classList.toggle('on', (i === 1) === tilt));
    tiltGasBtn.textContent = `Tilt gas: ${settings.tiltGas === true ? 'on' : 'off'}`;
    tiltGasBtn.classList.toggle('on', settings.tiltGas === true); tiltGasBtn.classList.toggle('hidden', !tilt || vehicle() === 'jet');
    steerBtn.textContent = `Steer: ${settings.touchSteer === 'arrows' ? 'arrows' : 'stick'}`; steerBtn.classList.toggle('hidden', tilt || vehicle() === 'jet');     // a jet needs the stick's second axis
    gasBtn.textContent = `Gas: ${settings.touchThrottle === 'auto' ? 'by itself' : 'held'}`; gasBtn.classList.toggle('hidden', vehicle() === 'jet' || (tilt && settings.tiltGas === true));
    sizeBtn.textContent = `Size: ${Math.round(100 * settings.touchScale)} %`;
    swapBtn.textContent = `Sides: ${settings.touchSwap === true ? 'swapped' : 'normal'}`;
    buzzBtn.textContent = `Vibration: ${settings.haptics === false ? 'off' : 'on'}`;
    if (deps.quality) qualityBtn.textContent = `Quality: ${deps.quality().toLowerCase()}`;
    phoneNote.textContent = deps.controlNote ? deps.controlNote() : '';
    modeBtns.forEach((b, k) => b.classList.toggle('on', ['speed', 'combat'][k] === settings.mode));
    lapsSel.sync(); rivalsSel.sync(); skillSel.sync(); volumeRange.sync(); musicRange.sync();
    const jet = vehicle() === 'jet';
    vehBtns.forEach((b, k) => b.classList.toggle('on', ['car', 'jet'][k] === vehicle()));
    skinBtns.forEach((b, k) => b.classList.toggle('on', SKINS[k][0] === (settings.roadSkin === 'neon' ? 'neon' : 'asphalt')));
    themeBtns[GROUPS.length - 1].classList.toggle('locked', !jet);
    themeBtns[GROUPS.length - 1].title = jet ? '' : 'jets only';
    jetCardEl.classList.toggle('hidden', !jet); jetRow.classList.toggle('hidden', !jet); partsEl.classList.toggle('hidden', !jet);
    if (jet) for (const t of jetToggles) t.sync();
  }
  function renderStrip() {
    const t = S.status === 'ready' || (S.edit && S.track) ? S.track : null, r = t ? t.recipe : S.recipe;
    statsEl.textContent = ''; chipsEl.textContent = ''; hashesEl.textContent = '';
    if (!r) return;
    const head = el('div', 'st-head', statsEl);
    el('span', 'st-big', head, r.name);
    el('span', '', head, ` · ${DIFFICULTY_TIERS[r.tier]} · ${themeName(r.themeId)}${r.vehicle === 'jet' ? ' · Jet-Extreme' : ''}`);
    if (!t) return;
    const rowsN = new Set(t.obstacles.map((o) => o.t)).size, pads = {};
    for (const p of t.pads) pads[p.type] = (pads[p.type] || 0) + 1;
    // the par lap runs the car AI's speed profile: it means nothing for a jet, so it is left out for one
    el('span', '', head, ` · ${(t.length / 1000).toFixed(2)} km${vehicleOf(r, vehicle()) === 'jet' ? '' : ` · par ${fmtPar(parLap(t))}`}`);
    if (meta) {                                                 // Stage 5: the medal times for this vehicle and the best lap
      const veh = vehicleOf(r, vehicle()), times = medalTimes(t, veh), best = loadBest(recordKey(r, veh), storage);
      const row = el('div', 'st-medals', statsEl);
      times.forEach((tm, k) => { const c = el('span', 'st-medal-time', row); medalMark(c, k); el('span', '', c, formatTime(tm)); });
      const you = el('span', 'st-medal-time', row);
      el('span', 'st-label', you, 'Best'); el('span', '', you, formatTime(best && best.lapTime !== null ? best.lapTime : null));
    }
    if (!S.edit) {
      const tail = t.recipe.chunkSequence ? t.recipe.chunkSequence.length : Infinity;
      chipChunks(t).forEach((c, k) => el('span', `st-chip${k >= tail ? ' dim' : ''}`, chipsEl, c.chunkId));
      if (!isJetCourse()) {
        const eb = btn(chipsEl, 'Edit chunks', openEdit, 'small');
        eb.disabled = S.status !== 'ready';
      }
    }
    el('span', '', hashesEl, `rows ${rowsN} · pads ${Object.entries(pads).map(([k, v]) => `${k} ${v}`).join(', ')} · jumps ${t.gaps.length} · attempt ${t.attempt + 1}`
      + ` · geometryHash ${hex8(t.geometryHash)} · exactHash ${hex8(t.exactHash)}`);
  }
  function render() {
    if (!open) return;
    const ok = canAct();
    testBtn.disabled = !ok; raceBtn.disabled = !ok; approveBtn.disabled = !ok || isSaved() || isJetCourse();
    approveBtn.title = isJetCourse() ? 'Jet-Extreme courses are in the catalog already' : isSaved() ? 'Already in My Tracks' : '';
    rejectBtn.disabled = !S.recipe;
    msgEl.className = `st-msg${S.status === 'error' ? ' st-error' : ''}`;
    msgEl.textContent = S.status === 'building' ? 'Generating…' : S.status === 'error' ? S.message
      : S.recipe && !raceable(S.recipe, vehicle()) ? JETS_ONLY : flash;
    const tierLocked = !!S.recipe && raceable(S.recipe, vehicle()) && !tierOpen(S.recipe);
    tierLockRow.classList.toggle('hidden', !tierLocked);
    if (tierLocked) {
      tierLockText.textContent = `${DIFFICULTY_TIERS[S.recipe.tier]} jet courses are locked.`;
      tierBuyBtn.textContent = `Unlock for ${creditsText(tierPrice(S.recipe))} credits`;
    }
    if (creditsN) creditsN.textContent = creditsText(meta.credits());
    const notes = meta ? meta.notices() : [];
    noticeEl.textContent = notes.join(' '); noticeEl.classList.toggle('hidden', !notes.length);
    flash = S.status === 'building' ? flash : '';
    storageEl.classList.toggle('hidden', storage.isPersistent());
    for (const b of list.querySelectorAll('.st-item')) b.classList.remove('on');
    const rs = rows(), k = rs.findIndex((x) => sameRecipe(x, S.recipe));
    if (k >= 0 && list.children[k]) list.children[k].classList.add('on');
    renderOptions(); renderStrip(); renderEdit(); renderCurate();
  }

  return {
    /** Show the Studio. With a recipe (or the current one) selected; best-lap text refreshed. */
    open(recipe) {
      open = true;
      panel.classList.remove('hidden'); strip.classList.remove('hidden');
      if (recipe && !sameRecipe(recipe, S.recipe)) {
        S.themeId = recipe.vehicle === 'jet' ? JET_GROUP : recipe.themeId;
        if (recipe.source !== 'catalog' && loadCustomTracks(storage).some((x) => trackKey(x) === trackKey(recipe))) S.source = 'mine';
        else if (recipe.source === 'catalog') S.source = 'catalog';
        renderList(false);
        if (recipe === (S.track && S.track.recipe)) { S.recipe = recipe; S.status = 'ready'; render(); } else select(recipe);
      } else { renderList(!S.recipe); render(); }
    },
    /** A track already built and shown by main (a race started from the URL): adopt it. */
    adopt(track) {
      const key = trackKey(track.recipe);
      cache.set(key, track);
      S.recipe = track.recipe; S.track = track; S.status = 'ready'; S.themeId = track.recipe.vehicle === 'jet' ? JET_GROUP : track.recipe.themeId;
    },
    close() {
      open = false;
      panel.classList.add('hidden'); strip.classList.add('hidden');
      if (document.activeElement && panel.contains(document.activeElement)) document.activeElement.blur();
    },
    isOpen: () => open,
    select,
    /** Enter outside the panel: RACE when it is enabled. */
    raceShortcut() { if (open && canAct()) deps.race(); },
    get recipe() { return S.recipe; },
    get track() { return S.track; },
    get state() { return S; },
    /** Stage 5: the progression changed (credits, medals, unlocks): redraw the list and the panel. */
    refresh() { if (open) { renderList(false); render(); } },
    dispose() { panel.remove(); strip.remove(); },
  };
}
