// src/ui/trackStudio.js — the Track Studio, the chunk-sequence editor and the curation panel (plan 04 sections 4.4 to
// 4.6). DOM over the WebGL canvas; it owns no simulation. It builds tracks (with a cache of the 8 most recent), and asks
// main.js to show them, test drive them or race them through `deps`:
//
//   createTrackStudio(root, deps) -> { open(), close(), select(recipe), isOpen(), raceShortcut(), recipe, track, dispose() }
//   deps = { settings, saveSettings(), storage, curateMode, showTrack(track), testDrive(), race(), onApproved(recipe),
//            onSound(), garage() }   (onSound: the volume sliders changed settings.volume or settings.musicVolume;
//            garage: the Garage button or KEYMAP.garage inside the panel, Stage 3)
//
// Keys pressed inside the panel belong to it (the panel carries data-own-keys, which input.js leaves alone).
import { THEME_IDS, DIFFICULTY_TIERS, STORAGE_KEYS, KEYMAP, createVehicleSpec } from '../contracts.js';
import { recipesFor, makeRandomRecipe, nextSeed, seedFromText, trackKey, trackName, hex8, getRecipe, buildCatalog } from '../tracks/catalog.js';
import { buildTrack, sequenceIssues, allowedNext, G } from '../engine/trackGrammar.js';
import { NOMINAL_LEN } from '../engine/chunkLibrary.js';
import { prepTrack } from '../engine/carPhysics.js';
import { prepAi } from '../engine/ai.js';
import { loadBest, loadCustomTracks, addCustomTrack } from '../engine/storage.js';
import { checkCuratedTrack, signatureFamilies, overridesSource } from '../tracks/curation.js';
import { formatTime } from './hud.js';

const CACHE_SIZE = 8;
const SKILLS = [['Rookie', 0.3], ['Pro', 0.6], ['Elite', 0.9]];
const PAR_PACE = 0.78;
const LEN_BANDS = [[2500, 'closes reliably'], [3500, 'usually closes'], [Infinity, 'often cannot close']];
const EDIT_NOTE = 'Editing a copy. The road is rebuilt from the chunk list and can come out with different bends and lengths.';
const NO_CLOSE_SEQ = 'This sequence could not close back to the start. Remove a chunk (shorter sequences close more often), or press Reject once for another seed.';
const NO_CLOSE = 'This seed did not close. Try Reject.';
const NO_STORAGE = 'Storage unavailable: tracks will not be saved';
const themeName = (id) => id.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const fmtPar = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

/** The par lap: Σ ds / vs[i] over the AI speed profile at pace 0.78 (04 section 4.4, "Stats strip"). */
export function parLap(track) {
  const tk = prepTrack(track), ai = prepAi(tk, PAR_PACE, createVehicleSpec());
  let t = 0; for (let i = 0; i < tk.N; i++) t += tk.ds / ai.vs[i];
  return t;
}

/** The outbound chunks shown as chips: role 'outbound', skipping instance 0 (the start straight). */
export const chipChunks = (track) => track.chunks.filter((c) => c.role === 'outbound' && c.index !== 0);

export function createTrackStudio(root, deps) {
  const { settings, storage } = deps;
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
  el('div', 'st-title', panel, 'SLIPSTREAM · TRACK STUDIO');
  const themeRow = el('div', 'st-row st-tabs', panel);
  const themeBtns = THEME_IDS.map((id) => btn(themeRow, themeName(id), () => { S.themeId = id; leaveEdit(); renderList(true); }));
  const tierRow = el('div', 'st-row', panel);
  el('span', 'st-label', tierRow, 'Tier');
  const tierBtns = [null, 0, 1, 2, 3].map((t) => btn(tierRow, t === null ? 'All' : DIFFICULTY_TIERS[t], () => { S.tierFilter = t; renderList(false); }, 'small'));
  const sourceRow = el('div', 'st-row', panel);
  el('span', 'st-label', sourceRow, 'Source');
  const sourceBtns = [['catalog', 'Catalog'], ['mine', 'My Tracks']].map(([v, label]) => btn(sourceRow, label, () => { S.source = v; leaveEdit(); renderList(true); }, 'small'));
  const list = el('div', 'st-list', panel);
  const seedRow = el('div', 'st-row', panel);
  el('span', 'st-label', seedRow, 'Seed');
  const seedInput = el('input', 'st-seed', seedRow);
  seedInput.type = 'text'; seedInput.placeholder = 'number or text, Enter';
  seedInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && seedInput.value.trim()) { e.preventDefault(); fromSeed(seedFromText(seedInput.value)); } });
  btn(seedRow, 'Random', () => { const a = new Uint32Array(1); crypto.getRandomValues(a); seedInput.value = String(a[0]); fromSeed(a[0]); });
  const actRow = el('div', 'st-row', panel);
  const testBtn = btn(actRow, 'Test Drive', () => { if (canAct()) deps.testDrive(); });
  btn(actRow, 'Garage', () => { if (deps.garage) deps.garage(); });     // needs no built track
  const approveBtn = btn(actRow, 'Approve', approve);
  const rejectBtn = btn(actRow, 'Reject', reject);
  const optRow = el('div', 'st-row st-opts', panel);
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
  const soundRow = el('div', 'st-row st-opts', panel);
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
  const msgEl = el('div', 'st-msg', panel);
  const storageEl = el('div', 'st-warn hidden', panel, NO_STORAGE);
  const curEl = el('div', 'st-curate hidden', panel);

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
  function rows() {
    if (S.source === 'catalog') return recipesFor(S.themeId, S.tierFilter);
    return loadCustomTracks(storage).filter((r) => r.themeId === S.themeId && (S.tierFilter === null || r.tier === S.tierFilter));
  }
  const sameRecipe = (a, b) => !!a && !!b && trackKey(a) === trackKey(b) && a.id === b.id;
  function renderList(selectFirst) {
    themeBtns.forEach((b, k) => b.classList.toggle('on', THEME_IDS[k] === S.themeId));
    tierBtns.forEach((b, k) => b.classList.toggle('on', [null, 0, 1, 2, 3][k] === S.tierFilter));
    sourceBtns.forEach((b, k) => b.classList.toggle('on', ['catalog', 'mine'][k] === S.source));
    const rs = rows(), picks = S.curate ? curationPicks() : null;
    list.textContent = '';
    if (!rs.length) el('div', 'st-empty', list, S.source === 'mine' ? 'No approved tracks for this theme yet.' : 'No tracks.');
    rs.forEach((r) => {
      const b = btn(list, '', () => { leaveEdit(); select(r); }, 'st-item');
      b.classList.toggle('on', sameRecipe(r, S.recipe));
      const best = loadBest(trackKey(r), storage);
      el('span', 'st-name', b, (picks && picks[r.id] ? '★ ' : '') + r.name);
      el('span', 'st-tier', b, DIFFICULTY_TIERS[r.tier]);
      el('span', 'st-best', b, best && best.lapTime !== null ? formatTime(best.lapTime) : '—');
    });
    if (selectFirst && rs.length) select(rs[0]);
  }
  list.addEventListener('keydown', (e) => {              // arrows move through the list
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...list.querySelectorAll('.st-item')], k = items.indexOf(document.activeElement);
    if (k < 0) return;
    e.preventDefault();
    const n = items[Math.max(0, Math.min(items.length - 1, k + (e.key === 'ArrowDown' ? 1 : -1)))];
    n.focus(); n.click();
  });

  // ---------------------------------------------------------------------------------------------- building
  /** Show a recipe: build it after one animation frame so the "Generating…" label paints (04 section 4.4). */
  function select(recipe) {
    S.recipe = recipe; S.status = 'building'; S.message = 'Generating…';
    const token = ++buildToken;
    render();
    requestAnimationFrame(() => {
      if (token !== buildToken) return;                  // another row was chosen meanwhile
      const key = trackKey(recipe);
      let track = cache.get(key);
      if (!track) track = buildTrack(recipe);
      if (token !== buildToken) return;
      if (track.error === 'invalid_sequence') { S.status = 'error'; S.message = track.problems.join('; '); }
      else if (track.error) { S.status = 'error'; S.message = recipe.chunkSequence ? NO_CLOSE_SEQ : NO_CLOSE; }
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
    return { themeId: S.themeId, tier: S.tierFilter === null ? 1 : S.tierFilter };
  }
  function fromSeed(seed) {
    leaveEdit();
    const { themeId, tier } = candidateSlot();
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
    if (S.edit) { const q = sequenceIssues(S.edit.seq); if (q.errors.length || q.pending.length) return false; }
    return trackKey(S.track.recipe) === trackKey(S.recipe);
  }
  function approve() {
    if (!canAct() || isSaved()) return;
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
    if (S.status !== 'ready' || !S.track) return;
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
    const setBtn = btn(head, 'Set target', () => { if (S.recipe && S.recipe.source === 'catalog') { C.targetId = S.recipe.id; C.check = null; render(); } }, 'small');
    setBtn.disabled = !(S.recipe && S.recipe.source === 'catalog');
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
    modeBtns.forEach((b, k) => b.classList.toggle('on', ['speed', 'combat'][k] === settings.mode));
    lapsSel.sync(); rivalsSel.sync(); skillSel.sync(); volumeRange.sync(); musicRange.sync();
  }
  function renderStrip() {
    const t = S.status === 'ready' || (S.edit && S.track) ? S.track : null, r = t ? t.recipe : S.recipe;
    statsEl.textContent = ''; chipsEl.textContent = ''; hashesEl.textContent = '';
    if (!r) return;
    const head = el('div', 'st-head', statsEl);
    el('span', 'st-big', head, r.name);
    el('span', '', head, ` · ${DIFFICULTY_TIERS[r.tier]} · ${themeName(r.themeId)}`);
    if (!t) return;
    const rowsN = new Set(t.obstacles.map((o) => o.t)).size, pads = {};
    for (const p of t.pads) pads[p.type] = (pads[p.type] || 0) + 1;
    el('span', '', head, ` · ${(t.length / 1000).toFixed(2)} km · par ${fmtPar(parLap(t))}`);
    if (!S.edit) {
      const tail = t.recipe.chunkSequence ? t.recipe.chunkSequence.length : Infinity;
      chipChunks(t).forEach((c, k) => el('span', `st-chip${k >= tail ? ' dim' : ''}`, chipsEl, c.chunkId));
      const eb = btn(chipsEl, 'Edit chunks', openEdit, 'small');
      eb.disabled = S.status !== 'ready';
    }
    el('span', '', hashesEl, `rows ${rowsN} · pads ${Object.entries(pads).map(([k, v]) => `${k} ${v}`).join(', ')} · jumps ${t.gaps.length} · attempt ${t.attempt + 1}`
      + ` · geometryHash ${hex8(t.geometryHash)} · exactHash ${hex8(t.exactHash)}`);
  }
  function render() {
    if (!open) return;
    const ok = canAct();
    testBtn.disabled = !ok; raceBtn.disabled = !ok; approveBtn.disabled = !ok || isSaved();
    approveBtn.title = isSaved() ? 'Already in My Tracks' : '';
    rejectBtn.disabled = !S.recipe;
    msgEl.className = `st-msg${S.status === 'error' ? ' st-error' : ''}`;
    msgEl.textContent = S.status === 'building' ? 'Generating…' : S.status === 'error' ? S.message : flash;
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
        S.themeId = recipe.themeId;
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
      S.recipe = track.recipe; S.track = track; S.status = 'ready'; S.themeId = track.recipe.themeId;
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
    dispose() { panel.remove(); strip.remove(); },
  };
}
