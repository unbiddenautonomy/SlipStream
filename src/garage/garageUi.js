// src/garage/garageUi.js — the garage overlay (Stage 3 prompt section 6.12). Plain DOM over the canvas: no framework, no canvas work,
// no three.js. It knows nothing about the 3D scene: it reports what the player points at and picks, and is told what to show.
//
//   createGarageUi({ parent, loadout, jetLoadout, vehicle, base, isUnlocked, keys, onPreview, onEquip, onVehicle, onMode, onAction, onOrbit, onZoom, onHold }) ->
//     { root, state, setLoadout(loadout), setVehicle(vehicle), setTab(tab), setHover(slot, id | null), setMode(mode), setReadout(readout), setLabels(labels),
//       freeRect(), focus(), dispose() }
//
//   jetLoadout (optional)      the fitted jet build (contract set 11). With it the top bar has a Car | Jet switch, and the
//                              tabs, the cards and the build that onPreview and onEquip carry are those of the vehicle
//                              that is shown: a car's PartLoadout or a JetLoadout (jetLoadouts.isJetLoadout tells them apart).
//                              `vehicle`: the one shown first ('car' by default).
//   onVehicle(vehicle)         the player switched to 'car' or 'jet': the caller shows that vehicle's fitted build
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
import { createVehicleSpec, CAR_KIT_SLOTS } from '../contracts.js';
import { PARTS, SLOTS, partsFor, fitParts, resolveSpec, kitOptions, sanitizeKit, KIT_LABEL, KIT_PIECES } from './carParts.js';
import { statRanges, compareStats, traits, partEffects, PART_TEXT, SLOT_LABEL } from './garageStats.js';
import { LIVERIES, GLOWS, LIVERY_IDS, GLOW_IDS, LOOKS, LOOK_SLOTS, LOOK_LABEL, looksOf, sanitizeLook } from './loadouts.js';
import { creditsText } from '../ui/awardView.js';
import { lettering } from '../ui/lettering.js';
import { JET_CATALOG } from './jetCatalog.js';
import { isJetLoadout } from './jetLoadouts.js';

export const GARAGE_UI = Object.freeze({
  previewDelay: 120,                       // ms the pointer rests on a card before the car changes (the bars change at once)
  wheelZoom: 0.0012,                       // zoom factor = exp(deltaY * wheelZoom), deltaY clamped to +-240 per event
  gap: 12, edge: 16,                       // CSS pixels kept clear between the car's rectangle and the panels, and the window's edge
  tabs: Object.freeze(['chassis', 'wheels', 'reactor', 'wing', 'body', 'livery', 'glow']),
  modes: Object.freeze([['off', 'Showroom'], ['tunnel', 'Wind tunnel'], ['drift', 'Drift test']]),
  keys: Object.freeze({ back: Object.freeze(['Escape', 'KeyB']), test: Object.freeze(['KeyT']) }),   // main.js passes KEYMAP.pause + KEYMAP.garage for back
});
const TAB_LABEL = { ...SLOT_LABEL, body: 'Body', livery: 'Paint', glow: 'Glow' };
/** The slots each tab lists, one titled section each. A tab that is not here lists the slot of its own name. */
const SECTIONS = Object.freeze({ wheels: ['wheels', 'rims'], body: CAR_KIT_SLOTS, livery: ['livery', 'finish', 'accent', 'decal', 'tint'], glow: ['glow', 'trail'] });
const SECTION_LABEL = { wheels: 'Wheel set', livery: 'Colours', glow: 'Glow colour', ...LOOK_LABEL, ...KIT_LABEL };
const OWN_NOUN = { wheels: 'wheels', reactor: 'reactor', wing: 'wing' };
const isLook = (slot) => LOOK_SLOTS.includes(slot), isKit = (slot) => CAR_KIT_SLOTS.includes(slot);
const KIND = { chassis: 'part', wheels: 'part', reactor: 'part', wing: 'part', livery: 'livery', glow: 'glow' };      // looks and body kit pieces are free
const css = (n) => '#' + n.toString(16).padStart(6, '0');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const itemsOf = (loadout, slot) => (slot === 'livery' ? LIVERY_IDS : slot === 'glow' ? GLOW_IDS : isLook(slot) ? looksOf(slot) : isKit(slot) ? kitOptions(loadout.parts.chassis, slot) : partsFor(loadout.parts.chassis, slot));      // only what fits the fitted chassis
const current = (loadout, slot) => (slot === 'livery' ? loadout.liveryId : slot === 'glow' ? loadout.glowId : isLook(slot) ? sanitizeLook(loadout.look)[slot]
  : isKit(slot) ? sanitizeKit(loadout.kit, loadout.parts.chassis)[slot] : loadout.parts[slot]);
/** The loadout with one item changed: a part, a paint, a glow, a look or a body kit piece. Another chassis takes along the parts that fit it and swaps the rest for ones that do. */
export const withItem = (loadout, slot, id) => (slot === 'livery' ? { ...loadout, liveryId: id } : slot === 'glow' ? { ...loadout, glowId: id }
  : isLook(slot) ? { ...loadout, look: { ...loadout.look, [slot]: id } } : isKit(slot) ? { ...loadout, kit: { ...loadout.kit, [slot]: id } } : { ...loadout, parts: fitParts({ ...loadout.parts, [slot]: id }) });
const nameOf = (slot, id) => (slot === 'livery' ? LIVERIES[id].name : slot === 'glow' ? GLOWS[id].name : isLook(slot) ? LOOKS[slot][id].name : isKit(slot) ? KIT_PIECES[id] || id : PARTS[id].name);
/** The background of a card's colour dot: what the look does to this build, not to a neutral car. */
function swatchOf(loadout, slot, id) {
  const l = LIVERIES[slot === 'livery' ? id : loadout.liveryId] || LIVERIES[LIVERY_IDS[0]], main = css(l.primary), second = css(l.secondary);
  if (slot === 'livery') return `linear-gradient(135deg, ${main} 0 62%, ${second} 62% 100%)`;
  if (slot === 'glow') return css(GLOWS[id].color);
  const x = LOOKS[slot][id];
  if (slot === 'trail') return css((GLOWS[x.glowId || loadout.glowId] || GLOWS.ice).color);
  if (slot === 'accent') return x.trim ? second : css(x.color);
  if (slot === 'rims') return x.body ? main : css(x.color);
  if (slot === 'tint') return `linear-gradient(135deg, #ffffff55, transparent 45%), ${css(x.color)}`;
  if (slot === 'finish') return `radial-gradient(circle at 35% 30%, rgba(255, 255, 255, ${(0.95 - x.roughness).toFixed(2)}), transparent ${Math.round(20 + 70 * x.roughness)}%), ${main}`;
  // decal: seen from above, 60 cm of the car's width across the dot; the sill band along the bottom
  const pc = (m) => (50 + m / 0.6 * 100).toFixed(0) + '%';
  return [...x.bands.map(([c, h]) => `linear-gradient(90deg, transparent ${pc(c - h)}, ${second} ${pc(c - h)} ${pc(c + h)}, transparent ${pc(c + h)})`), ...(x.sill === null ? [] : [`linear-gradient(0deg, ${second} 0 28%, transparent 28%)`]), `linear-gradient(${main}, ${main})`].join(', ');
}
export const buildName = (loadout) => SLOTS.map((s) => PARTS[loadout.parts[s]].name).join(' · ');
/**
 * What the screen lists for a vehicle: its tabs, the cards of each tab and what picking one does to the build. The
 * car's is made of this module's own tables; the jet's is jetCatalog.JET_CATALOG. The looks are drawn alike for both.
 */
const CAR_CATALOG = Object.freeze({
  vehicle: 'car', label: 'Car', tabs: GARAGE_UI.tabs, tabLabel: TAB_LABEL, sections: SECTIONS, sectionLabel: SECTION_LABEL, kind: KIND, modes: GARAGE_UI.modes, stats: true, test: true,
  isPart: (slot) => SLOTS.includes(slot), isKit, itemsOf, current, withItem, nameOf, swatchOf, buildName,
  partText: (id) => PART_TEXT[id],
  partChips: (loadout, id, base, ranges) => partEffects(loadout.parts, id, base, ranges),
  // a car that takes only its own part in a slot (carParts.fits) says so, or a list of one card looks like a fault
  note: (loadout, slot, ids) => (OWN_NOUN[slot] && ids.length === 1 ? `The ${PARTS[loadout.parts.chassis].name} takes only its own ${OWN_NOUN[slot]}.` : ''),
  empty: () => 'This chassis has no separate body pieces.',
});
export const CATALOGS = Object.freeze({ car: CAR_CATALOG, jet: Object.freeze({ ...JET_CATALOG, swatchOf }) });

export function createGarageUi({ parent, loadout, jetLoadout = null, vehicle = 'car', base = createVehicleSpec(), isUnlocked = () => true, keys = GARAGE_UI.keys, onPreview = () => {}, onEquip = () => {}, onVehicle = () => {}, onMode = () => {}, onAction = () => {}, onOrbit = () => {}, onZoom = () => {}, onHold = () => {}, shop = null }) {
  const ranges = statRanges(base), builds = { car: loadout, jet: jetLoadout };
  let cat = CATALOGS[jetLoadout && vehicle === 'jet' ? 'jet' : 'car'];
  const state = { vehicle: cat.vehicle, equipped: builds[cat.vehicle], tab: cat.tabs[0], hover: null /* { slot, id } */, mode: 'off', timer: 0, free: null, confirm: null, note: '' };
  const root = el('div', 'garage'); root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Garage');
  root.tabIndex = -1; root.dataset.ownKeys = '1';

  // ---- top bar
  const top = el('header', 'g-top'), title = el('div', 'g-title'), build = el('p', 'g-build');
  const heading = el('h1', ''); heading.append(lettering('Garage')); title.append(heading, build);
  // the Car | Jet switch: only where the caller keeps a jet build
  const vehicles = el('div', 'g-seg g-vehicle'); vehicles.setAttribute('role', 'radiogroup'); vehicles.setAttribute('aria-label', 'Vehicle');
  const vehicleButtons = Object.values(CATALOGS).map((c) => { const b = el('button', '', c.label); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.vehicle = c.vehicle; b.addEventListener('click', () => { if (c.vehicle !== state.vehicle) { more(false); setVehicle(c.vehicle); onVehicle(c.vehicle); } }); vehicles.append(b); return b; });
  const modes = el('div', 'g-seg g-modes'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', 'Lab view');
  const modeButtons = GARAGE_UI.modes.map(([id, label]) => { const b = el('button', '', label); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.mode = id; b.addEventListener('click', () => { setMode(id); onMode(id); }); modes.append(b); return b; });
  const actions = el('div', 'g-actions');
  const action = (name, label, cls = '', key = '') => { const b = el('button', 'g-btn ' + cls, label); b.type = 'button'; if (key) b.append(' ', el('kbd', '', key)); b.dataset.action = name; b.addEventListener('click', () => { more(false); onAction(name); }); actions.append(b); return b; };
  // the phone layout (mobile.css): "More" puts Reset, Test Drive and the Sandbox switch in the view switch's place
  const more = (on) => { root.classList.toggle('more', on); moreBtn.setAttribute('aria-expanded', String(on)); };
  const moreBtn = el('button', 'g-btn g-more', 'More'); moreBtn.type = 'button'; moreBtn.setAttribute('aria-expanded', 'false'); moreBtn.addEventListener('click', () => more(!root.classList.contains('more')));
  action('reset', 'Reset'); action('test', 'Test Drive', '', 'T'); action('back', 'Back', 'primary', 'Esc'); actions.append(moreBtn);
  if (jetLoadout) top.append(title, vehicles, modes, actions); else top.append(title, modes, actions);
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
  // the phone layout has no room for the performance panel beside the car: it is a seventh tab there
  const statsTab = el('button', 'g-statstab', 'Stats'); statsTab.type = 'button'; statsTab.setAttribute('role', 'tab'); statsTab.addEventListener('click', () => { root.classList.add('stats'); renderTabs(); });
  let tabButtons = [];
  /** The tab row of the shown vehicle. */
  const buildTabs = () => { tabButtons = cat.tabs.map((id) => { const b = el('button', '', cat.tabLabel[id]); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.tab = id; b.addEventListener('click', () => setTab(id)); return b; }); tabs.replaceChildren(...tabButtons, statsTab); };
  buildTabs();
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

  const locked = (slot, id) => !!cat.kind[slot] && isUnlocked(cat.kind[slot], id) !== true;
  const candidate = () => (state.hover ? cat.withItem(state.equipped, state.hover.slot, state.hover.id) : state.equipped);
  const spec = (l) => resolveSpec(l.parts, base);

  function renderTop() {
    build.textContent = cat.buildName(state.equipped);
    for (const b of vehicleButtons) { const on = b.dataset.vehicle === state.vehicle; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    for (const b of modeButtons) { const on = b.dataset.mode === state.mode; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
  }
  function renderTabs() {
    const s = root.classList.contains('stats');
    for (const b of tabButtons) { const on = b.dataset.tab === state.tab && !s; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    statsTab.setAttribute('aria-selected', String(s));
  }
  function renderList() {
    renderTabs();
    const at = list.contains(document.activeElement) ? document.activeElement.dataset : null, focused = at && { slot: at.slot, id: at.id };      // keep the keyboard's place across a rebuild
    const top = list.scrollTop, slots = (cat.sections[state.tab] || [state.tab]).filter((slot) => cat.itemsOf(state.equipped, slot).length);
    list.replaceChildren(); list.className = 'g-list' + (state.tab === 'livery' || state.tab === 'glow' ? ' g-swatches' : '');
    if (!slots.length) list.append(el('p', 'g-text', cat.empty(state.equipped, state.tab)));
    for (const slot of slots) {
      if (slots.length > 1 || cat.isKit(slot)) list.append(el('h2', 'g-section', cat.sectionLabel[slot]));
      const ids = cat.itemsOf(state.equipped, slot), note = cat.note(state.equipped, slot, ids);
      for (const id of ids) list.append(card(slot, id));
      if (note) list.append(el('p', 'g-text', note));
    }
    list.scrollTop = top;
    if (focused) [...list.querySelectorAll('.g-card')].find((c) => c.dataset.slot === focused.slot && c.dataset.id === focused.id)?.focus({ preventScroll: true });
  }
  function card(slot, id) {
    const fitted = cat.current(state.equipped, slot) === id, lock = locked(slot, id), c = el('button', 'g-card'); c.type = 'button'; c.dataset.slot = slot; c.dataset.id = id;
    if (fitted) c.setAttribute('aria-pressed', 'true'); if (lock && !shop) c.setAttribute('aria-disabled', 'true'); if (lock) c.dataset.locked = '1';
    c.setAttribute('aria-label', `${cat.sectionLabel[slot] || cat.tabLabel[slot]}: ${cat.nameOf(slot, id)}`);
    if (cat.isPart(slot)) {
      const head = el('span', 'g-card-head'); head.append(el('span', 'g-name', cat.nameOf(slot, id)));
      c.append(head, el('span', 'g-text', cat.partText(id)));
      const chips = el('span', 'g-chips');
      for (const e of cat.partChips(state.equipped, id, base, ranges)) chips.append(el('span', 'g-chip ' + (e.verdict > 0 ? 'good' : e.verdict < 0 ? 'bad' : ''), e.label + (e.text ? ' ' + e.text : '')));
      if (chips.childElementCount) c.append(chips);
    } else {
      c.classList.add('g-pick');
      if (!cat.isKit(slot)) { const sw = el('span', 'g-swatch' + (slot === 'glow' || slot === 'trail' ? ' g-dot' : '')); sw.style.background = cat.swatchOf(state.equipped, slot, id); c.append(sw); }
      c.append(el('span', 'g-name', cat.nameOf(slot, id)));
    }
    const price = lock && shop ? shop.priceOf(cat.kind[slot], id) : 0;
    const badge = !lock ? 'Fitted' : !shop ? 'Locked' : state.confirm === id ? `Buy for ${creditsText(price)}?` : `${creditsText(price)} credits`;
    if (fitted || lock) (c.querySelector('.g-card-head') || c).append(el('span', 'g-badge' + (lock ? ' lock' : '') + (state.confirm === id ? ' ask' : ''), badge));
    const point = { slot, id };
    c.addEventListener('pointerenter', () => setHover(point, true)); c.addEventListener('pointerleave', () => setHover(null, true));
    c.addEventListener('focus', () => setHover(point, true)); c.addEventListener('blur', () => setHover(null, true));
    c.addEventListener('click', () => { if (lock) { if (shop) buy(slot, id); else onAction('locked', id); return; } if (!fitted) onEquip(cat.withItem(state.equipped, slot, id)); });
    return c;
  }
  /** Stage 5: the first click on a card the player does not own asks, the second buys it and fits it. */
  function buy(slot, id) {
    const kind = cat.kind[slot];
    if (state.confirm !== id) { state.confirm = id; state.note = ''; renderList(); renderShop(); return; }
    state.confirm = null;
    const r = shop.buy(kind, id);
    if (r.ok) { state.note = 'Bought'; onEquip(cat.withItem(state.equipped, slot, id)); }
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
    if (!cat.stats) return;                                    // a jet's parts change no number: its panel is not shown
    const eq = spec(state.equipped), cand = spec(candidate()), comparing = !!state.hover && KIND[state.hover.slot] === 'part' && current(state.equipped, state.hover.slot) !== state.hover.id;
    versus.textContent = comparing ? 'With ' + PARTS[state.hover.id].name + ' fitted' : 'Fitted build';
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
  /** point: { slot, id } or null. */
  function setHover(point, fromPointer = false) {
    if (state.hover === point || (state.hover && point && state.hover.slot === point.slot && state.hover.id === point.id)) return;
    state.hover = point; renderPerf();
    clearTimeout(state.timer);
    const send = () => onPreview(state.hover ? candidate() : null);
    if (fromPointer && point) state.timer = setTimeout(send, GARAGE_UI.previewDelay); else send();
  }
  function setTab(tab) { if (!cat.tabs.includes(tab)) return; root.classList.remove('stats'); state.tab = tab; state.confirm = null; state.note = ''; state.hover = null; clearTimeout(state.timer); onPreview(null); list.scrollTop = 0; renderList(); renderPerf(); }
  function setMode(mode) {
    state.mode = mode; renderTop(); hint.hidden = mode !== 'off'; readout.hidden = mode === 'off';
    cells = (CELLS[mode] || []).map(([label, get]) => { const c = el('span', 'g-cell'), b = el('b'); c.append(el('small', '', label), b); return { c, b, get, text: '' }; });
    readout.replaceChildren(...cells.map((c) => c.c));
  }
  /** The fitted build of its vehicle: a car's PartLoadout or a JetLoadout. The screen changes only if that vehicle is shown. */
  function setLoadout(l) { const v = isJetLoadout(l) ? 'jet' : 'car'; builds[v] = l; if (v !== state.vehicle) return; state.equipped = l; renderTop(); renderList(); renderPerf(); }
  /** Show the other vehicle's tabs and fitted build. A jet has no lab view: the screen goes back to the showroom. */
  function setVehicle(v) {
    if (!CATALOGS[v] || !builds[v] || v === state.vehicle) return;
    cat = CATALOGS[v]; state.vehicle = v; state.equipped = builds[v]; state.tab = cat.tabs[0]; state.hover = null; state.confirm = null; state.note = ''; clearTimeout(state.timer);
    root.classList.toggle('jet', v === 'jet'); root.classList.remove('stats');
    if (state.mode !== 'off' && !cat.modes.length) { setMode('off'); onMode('off'); }
    buildTabs(); list.scrollTop = 0; renderTop(); renderList(); renderPerf(); renderShop();
  }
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
    for (const p of [partsPanel.getBoundingClientRect(), perf.getBoundingClientRect()]) { if (!p.width) continue; if (p.left + p.width / 2 < r.left + r.width / 2) x0 = Math.max(x0, p.right - r.left + G.gap); else x1 = Math.min(x1, p.left - r.left - G.gap); }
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
    for (const name of ['back', 'test']) if (keys[name].includes(e.code) && (name !== 'test' || cat.test)) { e.preventDefault(); if (!e.repeat) onAction(name); return; }
    const t = e.target, group = t.closest?.('.g-tabs, .g-list, .g-seg'); if (!group) return;
    const horizontal = !group.classList.contains('g-list');                // the tab row and the mode switch run left to right, the cards top to bottom
    const step = (e.code === 'ArrowRight' && horizontal) || e.code === 'ArrowDown' ? 1 : (e.code === 'ArrowLeft' && horizontal) || e.code === 'ArrowUp' ? -1 : 0; if (!step) return;
    const items = [...group.querySelectorAll('button')].filter((b) => b.offsetWidth > 0), i = items.indexOf(t); if (i < 0) return;
    e.preventDefault(); const next = items[(i + step + items.length) % items.length]; next.focus();
    if (group.classList.contains('g-tabs') || group.classList.contains('g-seg')) next.click();
    if (group.classList.contains('g-tabs')) tabs.querySelector('[aria-selected="true"]').focus();
  }
  root.addEventListener('keydown', onKey);
  root.classList.toggle('jet', state.vehicle === 'jet');
  renderTop(); renderList(); renderPerf(); renderShop();
  return {
    root, state, setLoadout, setVehicle, refresh, setTab, setHover: (slot, id) => setHover(id ? { slot, id } : null, false), setMode, setReadout, setLabels, freeRect,
    focus() { (list.querySelector('[aria-pressed="true"]') || list.querySelector('button') || root).focus(); },
    dispose() { clearTimeout(state.timer); root.removeEventListener('keydown', onKey); stage.removeEventListener('wheel', onWheel); root.remove(); },
  };
}
