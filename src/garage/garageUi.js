// src/garage/garageUi.js — the garage overlay (Stage 3 prompt section 6.12). Plain DOM over the canvas: no framework, no canvas work,
// no three.js. It knows nothing about the 3D scene: it reports what the player points at and picks, and is told what to show.
//
//   createGarageUi({ parent, loadout, base, isUnlocked, keys, onPreview, onEquip, onMode, onAction, onOrbit, onZoom, onHold }) ->
//     { root, state, setLoadout(loadout), setTab(tab), setHover(id | null), setMode(mode), setReadout(readout), setLabels(labels),
//       freeRect(), focus(), dispose() }
//
//   onPreview(loadout | null)  the build to SHOW (the equipped one with the pointed-at item fitted), or null for the equipped build
//   onEquip(loadout)           the player fitted an item: the new equipped build (the caller stores it and calls setLoadout)
//   onMode(mode)               'off' | 'tunnel' | 'drift'
//   onAction(name, id?)        'back' | 'test' | 'reset' | 'locked' (a locked item was picked: Stage 5 answers with its price)
//   onOrbit(dx, dy)            the pointer dragged the open part of the screen by dx, dy CSS pixels
//   onZoom(factor)             wheel or pinch: > 1 moves the camera away
//   onHold(on)                 the pointer went down on, or came up from, the open part of the screen
//   shop (Stage 5, optional)   { priceOf(kind, id), credits(), sandbox(), buy(kind, id) -> { ok, reason }, setSandbox(on) }:
//                              a card the player does not own shows its price in place of the fit; a first click asks,
//                              a second click buys (and fits); without enough credits it says how many are missing. The
//                              header shows the credits and the Sandbox switch. refresh() redraws after a change.
//
// Keyboard. The root carries data-own-keys, which src/ui/input.js leaves alone: every key pressed while the focus is
// inside the garage belongs to this module, and Enter and Space keep activating its buttons. One keydown listener on
// the root handles the action keys (`keys`: back and test drive, by KeyboardEvent.code) and the arrow keys inside the
// tab row, the card list and the mode switch. The root is focusable (tabIndex -1), so a click on any free part of the
// garage keeps the focus inside it. While the focus is outside the root the caller handles the same actions through
// the input module (main.js, prompt section 6.15).
import { createVehicleSpec } from '../contracts.js';
import { PARTS, SLOTS, partsOf, resolveSpec } from './carParts.js';
import { statRanges, compareStats, traits, partEffects, PART_TEXT, SLOT_LABEL } from './garageStats.js';
import { LIVERIES, GLOWS, LIVERY_IDS, GLOW_IDS } from './loadouts.js';
import { creditsText } from '../ui/awardView.js';

export const GARAGE_UI = Object.freeze({
  previewDelay: 120,                       // ms the pointer rests on a card before the car changes (the bars change at once)
  wheelZoom: 0.0012,                       // zoom factor = exp(deltaY * wheelZoom), deltaY clamped to +-240 per event
  gap: 12, edge: 16,                       // CSS pixels kept clear between the car's rectangle and the panels, and the window's edge
  tabs: Object.freeze(['chassis', 'wheels', 'reactor', 'wing', 'livery', 'glow']),
  modes: Object.freeze([['off', 'Showroom'], ['tunnel', 'Wind tunnel'], ['drift', 'Drift test']]),
  keys: Object.freeze({ back: Object.freeze(['Escape', 'KeyB']), test: Object.freeze(['KeyT']) }),   // main.js passes KEYMAP.pause + KEYMAP.garage for back
});
const TAB_LABEL = { ...SLOT_LABEL, livery: 'Paint', glow: 'Glow' };
const KIND = { chassis: 'part', wheels: 'part', reactor: 'part', wing: 'part', livery: 'livery', glow: 'glow' };
const css = (n) => '#' + n.toString(16).padStart(6, '0');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const itemsOf = (tab) => (tab === 'livery' ? LIVERY_IDS : tab === 'glow' ? GLOW_IDS : partsOf(tab));
const current = (loadout, tab) => (tab === 'livery' ? loadout.liveryId : tab === 'glow' ? loadout.glowId : loadout.parts[tab]);
/** The loadout with one item changed. */
export const withItem = (loadout, tab, id) => (tab === 'livery' ? { ...loadout, liveryId: id } : tab === 'glow' ? { ...loadout, glowId: id } : { ...loadout, parts: { ...loadout.parts, [tab]: id } });
export const buildName = (loadout) => SLOTS.map((s) => PARTS[loadout.parts[s]].name).join(' · ');

export function createGarageUi({ parent, loadout, base = createVehicleSpec(), isUnlocked = () => true, keys = GARAGE_UI.keys, onPreview = () => {}, onEquip = () => {}, onMode = () => {}, onAction = () => {}, onOrbit = () => {}, onZoom = () => {}, onHold = () => {}, shop = null }) {
  const ranges = statRanges(base);
  const state = { equipped: loadout, tab: 'chassis', hover: null, mode: 'off', timer: 0, free: null, confirm: null, note: '' };
  const root = el('div', 'garage'); root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Garage');
  root.tabIndex = -1; root.dataset.ownKeys = '1';

  // ---- top bar
  const top = el('header', 'g-top'), title = el('div', 'g-title'), build = el('p', 'g-build');
  title.append(el('h1', '', 'Garage'), build);
  const modes = el('div', 'g-seg'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', 'Lab view');
  const modeButtons = GARAGE_UI.modes.map(([id, label]) => { const b = el('button', '', label); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.mode = id; b.addEventListener('click', () => { setMode(id); onMode(id); }); modes.append(b); return b; });
  const actions = el('div', 'g-actions');
  const action = (name, label, cls = '', key = '') => { const b = el('button', 'g-btn ' + cls, label); b.type = 'button'; if (key) b.append(' ', el('kbd', '', key)); b.dataset.action = name; b.addEventListener('click', () => { more(false); onAction(name); }); actions.append(b); return b; };
  // the phone layout (mobile.css): "More" puts Reset, Test Drive and the Sandbox switch in the view switch's place
  const more = (on) => { root.classList.toggle('more', on); moreBtn.setAttribute('aria-expanded', String(on)); };
  const moreBtn = el('button', 'g-btn g-more', 'More'); moreBtn.type = 'button'; moreBtn.setAttribute('aria-expanded', 'false'); moreBtn.addEventListener('click', () => more(!root.classList.contains('more')));
  action('reset', 'Reset'); action('test', 'Test Drive', '', 'T'); action('back', 'Back to Studio', 'primary', 'Esc'); actions.append(moreBtn);
  top.append(title, modes, actions);
  // Stage 5: the credits and the Sandbox switch
  let creditsEl = null, sandboxBox = null;
  if (shop) {
    const bank = el('div', 'g-shop'), c = el('span', 'credits'); c.append(el('span', 'coin'), (creditsEl = el('span', 'credits-n', '0')));
    const sw = el('label', 'g-sandbox'); sandboxBox = el('input'); sandboxBox.type = 'checkbox';
    sandboxBox.addEventListener('change', () => { state.confirm = null; state.note = ''; shop.setSandbox(sandboxBox.checked); refresh(); });
    sw.append(sandboxBox, ' Sandbox: unlock all', el('small', '', 'Everything is lent, nothing is bought'));
    bank.append(c, sw); top.insertBefore(bank, actions);
  }

  // ---- parts panel
  const partsPanel = el('section', 'g-panel g-parts'); partsPanel.setAttribute('aria-label', 'Parts');
  const tabs = el('div', 'g-tabs'); tabs.setAttribute('role', 'tablist');
  const tabButtons = GARAGE_UI.tabs.map((id) => { const b = el('button', '', TAB_LABEL[id]); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.tab = id; b.addEventListener('click', () => setTab(id)); tabs.append(b); return b; });
  // the phone layout has no room for the performance panel beside the car: it is a seventh tab there
  const statsTab = el('button', 'g-statstab', 'Stats'); statsTab.type = 'button'; statsTab.setAttribute('role', 'tab'); statsTab.addEventListener('click', () => { root.classList.add('stats'); renderTabs(); }); tabs.append(statsTab);
  const list = el('div', 'g-list'); list.setAttribute('role', 'tabpanel');
  const shopNote = el('p', 'g-shopnote'); shopNote.setAttribute('aria-live', 'polite');
  partsPanel.append(tabs, list, shopNote);

  // ---- performance panel
  const perf = el('section', 'g-panel g-perf'); perf.setAttribute('aria-label', 'Performance');
  const perfHead = el('h2', '', 'Performance'), versus = el('p', 'g-versus'), stats = el('ul', 'g-stats'), traitHead = el('h2', '', 'Traits'), traitList = el('ul', 'g-traits');
  perf.append(perfHead, versus, stats, traitHead, traitList);
  const rows = new Map();      // stat id -> { value, delta, base, gain }

  // ---- the open part of the screen: drag turns the car, the wheel and a pinch zoom
  const stage = el('div', 'g-stage'); stage.setAttribute('aria-hidden', 'true');
  const pointers = new Map(); let pinch = 0;
  const onDown = (e) => { stage.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; if (pointers.size === 1) onHold(true); };
  const onMove = (e) => {
    const p = pointers.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; p[0] = e.clientX; p[1] = e.clientY;
    if (pointers.size === 1) onOrbit(dx, dy);
    else if (pointers.size === 2) { const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch > 0 && d > 0) onZoom(pinch / d); pinch = d; }
  };
  const onUp = (e) => { if (!pointers.delete(e.pointerId)) return; pinch = 0; if (pointers.size === 0) onHold(false); };
  const onWheel = (e) => { e.preventDefault(); onZoom(Math.exp(Math.max(-240, Math.min(240, e.deltaY)) * GARAGE_UI.wheelZoom)); };
  stage.addEventListener('pointerdown', onDown); stage.addEventListener('pointermove', onMove); stage.addEventListener('pointerup', onUp); stage.addEventListener('pointercancel', onUp);
  stage.addEventListener('wheel', onWheel, { passive: false });

  // ---- lab readout, 3D labels, hint
  const readout = el('footer', 'g-readout'); readout.setAttribute('aria-live', 'off'); readout.hidden = true;
  const kN = (n) => (n / 1000).toFixed(1) + ' kN';
  const CELLS = {
    tunnel: [['Wind', (r) => Math.round(r.speed * 3.6) + ' km/h'], ['Downforce', (r) => kN(r.front + r.rear)], ['Front share', (r) => Math.round(100 * r.front / (r.front + r.rear)) + '%'], ['Drag', (r) => kN(r.drag)], ['Downforce to drag', (r) => r.efficiency.toFixed(2)]],
    drift: [['Speed', (r) => Math.round(r.testSpeed * 3.6) + ' km/h'], ['Slip angle', (r) => Math.round(r.slip * 180 / Math.PI) + '°'], ['Rear tyres', (r) => Math.round(r.rearTemp / 5) * 5 + ' K'], ['Front tyres', (r) => Math.round(r.frontTemp / 5) * 5 + ' K']],
  };
  let cells = [];           // the cells of the shown mode: { b, get, text }
  const labels = el('div', 'g-labels'); labels.setAttribute('aria-hidden', 'true'); const labelEls = new Map();      // id -> { e, text, width, x, y }
  const hint = el('p', 'g-hint', 'Drag to turn · Scroll to zoom');
  root.append(stage, labels, top, partsPanel, perf, readout, hint);
  parent.append(root);

  const locked = (tab, id) => isUnlocked(KIND[tab], id) !== true;
  const candidate = () => (state.hover ? withItem(state.equipped, state.tab, state.hover) : state.equipped);
  const spec = (l) => resolveSpec(l.parts, base);

  function renderTop() {
    build.textContent = buildName(state.equipped);
    for (const b of modeButtons) { const on = b.dataset.mode === state.mode; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
  }
  function renderTabs() {
    const s = root.classList.contains('stats');
    for (const b of tabButtons) { const on = b.dataset.tab === state.tab && !s; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    statsTab.setAttribute('aria-selected', String(s));
  }
  function renderList() {
    renderTabs();
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;      // keep the keyboard's place across a rebuild
    list.replaceChildren(); list.className = 'g-list' + (state.tab === 'livery' || state.tab === 'glow' ? ' g-swatches' : '');
    for (const id of itemsOf(state.tab)) {
      const fitted = current(state.equipped, state.tab) === id, lock = locked(state.tab, id), card = el('button', 'g-card'); card.type = 'button'; card.dataset.id = id;
      if (fitted) card.setAttribute('aria-pressed', 'true'); if (lock && !shop) card.setAttribute('aria-disabled', 'true'); if (lock) card.dataset.locked = '1';
      if (state.tab === 'livery') {
        const l = LIVERIES[id], sw = el('span', 'g-swatch'); sw.style.background = `linear-gradient(135deg, ${css(l.primary)} 0 62%, ${css(l.secondary)} 62% 100%)`;
        card.append(sw, el('span', 'g-name', l.name));
      } else if (state.tab === 'glow') {
        const g = GLOWS[id], sw = el('span', 'g-swatch g-dot'); sw.style.background = css(g.color);
        card.append(sw, el('span', 'g-name', g.name));
      } else {
        const head = el('span', 'g-card-head'); head.append(el('span', 'g-name', PARTS[id].name));
        card.append(head, el('span', 'g-text', PART_TEXT[id]));
        const chips = el('span', 'g-chips');
        for (const e of partEffects(state.equipped.parts, id, base, ranges)) chips.append(el('span', 'g-chip ' + (e.verdict > 0 ? 'good' : e.verdict < 0 ? 'bad' : ''), e.label + (e.text ? ' ' + e.text : '')));
        if (chips.childElementCount) card.append(chips);
      }
      const price = lock && shop ? shop.priceOf(KIND[state.tab], id) : 0;
      const badge = !lock ? 'Fitted' : !shop ? 'Locked' : state.confirm === id ? `Buy for ${creditsText(price)}?` : `${creditsText(price)} credits`;
      if (fitted || lock) (card.querySelector('.g-card-head') || card).append(el('span', 'g-badge' + (lock ? ' lock' : '') + (state.confirm === id ? ' ask' : ''), badge));
      card.addEventListener('pointerenter', () => setHover(id, true)); card.addEventListener('pointerleave', () => setHover(null, true));
      card.addEventListener('focus', () => setHover(id, true)); card.addEventListener('blur', () => setHover(null, true));
      card.addEventListener('click', () => { if (lock) { if (shop) buy(id); else onAction('locked', id); return; } if (!fitted) onEquip(withItem(state.equipped, state.tab, id)); });
      list.append(card);
      if (id === focused) card.focus();
    }
  }
  /** Stage 5: the first click on a card the player does not own asks, the second buys it and fits it. */
  function buy(id) {
    const kind = KIND[state.tab];
    if (state.confirm !== id) { state.confirm = id; state.note = ''; renderList(); renderShop(); return; }
    state.confirm = null;
    const r = shop.buy(kind, id);
    if (r.ok) { state.note = 'Bought'; onEquip(withItem(state.equipped, state.tab, id)); }
    else if (r.reason === 'credits') state.note = `${creditsText(shop.priceOf(kind, id) - shop.credits())} more credits needed`;
    else state.note = '';
    renderList(); renderShop();
  }
  function renderShop() {
    if (!shop) return;
    creditsEl.textContent = creditsText(shop.credits());
    sandboxBox.checked = shop.sandbox() === true;
    shopNote.textContent = state.note;
  }
  function refresh() { renderList(); renderPerf(); renderShop(); }
  function renderPerf() {
    const eq = spec(state.equipped), cand = spec(candidate()), comparing = !!state.hover && current(state.equipped, state.tab) !== state.hover && KIND[state.tab] === 'part';
    versus.textContent = comparing ? 'With ' + PARTS[state.hover].name + ' fitted' : 'Fitted build';
    for (const r of compareStats(eq, comparing ? cand : eq, ranges)) {
      let row = rows.get(r.id);
      if (!row) {
        const li = el('li'), line = el('div', 'g-stat-line'), value = el('span', 'g-value'), delta = el('span', 'g-delta'), bar = el('div', 'g-bar'), baseFill = el('i', 'g-bar-base'), gain = el('i', 'g-bar-gain');
        line.append(el('span', 'g-label', r.label), delta, value); bar.append(baseFill, gain); li.append(line, bar); stats.append(li);
        row = { value, delta, baseFill, gain }; rows.set(r.id, row);
      }
      row.value.replaceChildren(r.text, el('small', '', ' ' + r.unit));
      row.delta.textContent = r.deltaText; row.delta.className = 'g-delta ' + (r.verdict > 0 ? 'good' : r.verdict < 0 ? 'bad' : '');
      const lo = Math.min(r.from, r.to), hi = Math.max(r.from, r.to);
      row.baseFill.style.width = (lo * 100).toFixed(1) + '%';
      row.gain.style.left = (lo * 100).toFixed(1) + '%'; row.gain.style.width = ((hi - lo) * 100).toFixed(1) + '%'; row.gain.className = 'g-bar-gain ' + (r.verdict > 0 ? 'good' : r.verdict < 0 ? 'bad' : '');
    }
    traitList.replaceChildren();
    for (const t of traits(comparing ? cand : eq, base)) { const li = el('li', t.verdict > 0 ? 'good' : t.verdict < 0 ? 'bad' : '', t.label + (t.text ? ' ' + t.text : '')); li.title = t.note; traitList.append(li); }
  }
  function setHover(id, fromPointer = false) {
    if (state.hover === id) return;
    state.hover = id; renderPerf();
    clearTimeout(state.timer);
    const send = () => onPreview(state.hover ? candidate() : null);
    if (fromPointer && id) state.timer = setTimeout(send, GARAGE_UI.previewDelay); else send();
  }
  function setTab(tab) { if (!GARAGE_UI.tabs.includes(tab)) return; root.classList.remove('stats'); state.tab = tab; state.confirm = null; state.note = ''; state.hover = null; clearTimeout(state.timer); onPreview(null); renderList(); renderPerf(); }
  function setMode(mode) {
    state.mode = mode; renderTop(); hint.hidden = mode !== 'off'; readout.hidden = mode === 'off';
    cells = (CELLS[mode] || []).map(([label, get]) => { const c = el('span', 'g-cell'), b = el('b'); c.append(el('small', '', label), b); return { c, b, get, text: '' }; });
    readout.replaceChildren(...cells.map((c) => c.c));
  }
  function setLoadout(l) { state.equipped = l; renderTop(); renderList(); renderPerf(); }
  /** readout: the aero lab's readout() (newtons, m/s, radians, kelvin) or null. Cheap to call every frame: only changed text is written. */
  function setReadout(r) {
    if (!r) return;
    for (const c of cells) { const t = c.get(r); if (t !== c.text) { c.text = t; c.b.textContent = t; } }
  }
  /**
   * The rectangle of the screen the panels leave open, { x, y, w, h } in CSS pixels of the overlay: the scene centres and fits
   * the car in it. Call it after the overlay is in the document and after every resize.
   */
  function freeRect() {
    const r = root.getBoundingClientRect(), G = GARAGE_UI; let x0 = G.edge, x1 = r.width - G.edge;
    for (const p of [partsPanel.getBoundingClientRect(), perf.getBoundingClientRect()]) { if (p.left + p.width / 2 < r.left + r.width / 2) x0 = Math.max(x0, p.right - r.left + G.gap); else x1 = Math.min(x1, p.left - r.left - G.gap); }
    const y0 = top.getBoundingClientRect().bottom - r.top + G.gap, y1 = r.height - G.edge;
    return (state.free = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) });
  }
  /** items: [{ id, text, x, y, visible }] in CSS pixels of the canvas (the aero lab's labels()). A label never leaves the open rectangle. */
  function setLabels(items) {
    const f = state.free;
    for (const i of items) {
      let l = labelEls.get(i.id); if (!l) { l = { e: el('span', 'g-label3d'), text: null, width: 0, x: NaN, y: NaN, shown: null }; labels.append(l.e); labelEls.set(i.id, l); }
      if (l.shown !== i.visible) { l.shown = i.visible; l.e.hidden = !i.visible; }
      if (!i.visible) continue;
      if (l.text !== i.text) { l.text = i.text; l.e.textContent = i.text; l.width = l.e.offsetWidth; l.x = NaN; }
      const half = l.width / 2 + 4, x = f ? Math.min(f.x + f.w - half, Math.max(f.x + half, i.x)) : i.x, y = f ? Math.max(f.y + 34, i.y) : i.y;
      if (Math.abs(x - l.x) < 0.25 && Math.abs(y - l.y) < 0.25) continue;
      l.x = x; l.y = y; l.e.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -140%)`;
    }
  }
  // keyboard: the action keys anywhere in the garage; arrows move inside the tab row, the card list and the mode switch
  function onKey(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    for (const name of ['back', 'test']) if (keys[name].includes(e.code)) { e.preventDefault(); if (!e.repeat) onAction(name); return; }
    const t = e.target, group = t.closest?.('.g-tabs, .g-list, .g-seg'); if (!group) return;
    const horizontal = !group.classList.contains('g-list');                // the tab row and the mode switch run left to right, the cards top to bottom
    const step = (e.code === 'ArrowRight' && horizontal) || e.code === 'ArrowDown' ? 1 : (e.code === 'ArrowLeft' && horizontal) || e.code === 'ArrowUp' ? -1 : 0; if (!step) return;
    const items = [...group.querySelectorAll('button')].filter((b) => b.offsetWidth > 0), i = items.indexOf(t); if (i < 0) return;
    e.preventDefault(); const next = items[(i + step + items.length) % items.length]; next.focus();
    if (group.classList.contains('g-tabs') || group.classList.contains('g-seg')) next.click();
    if (group.classList.contains('g-tabs')) tabs.querySelector('[aria-selected="true"]').focus();
  }
  root.addEventListener('keydown', onKey);
  renderTop(); renderList(); renderPerf(); renderShop();
  return {
    root, state, setLoadout, refresh, setTab, setHover: (id) => setHover(id, false), setMode, setReadout, setLabels, freeRect,
    focus() { (list.querySelector('[aria-pressed="true"]') || list.querySelector('button') || root).focus(); },
    dispose() { clearTimeout(state.timer); root.removeEventListener('keydown', onKey); stage.removeEventListener('wheel', onWheel); root.remove(); },
  };
}
