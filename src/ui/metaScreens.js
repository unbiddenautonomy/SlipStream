// src/ui/metaScreens.js — the Stage 5 screens over the Studio: the cups screen (prompt 8.4), and later the daily card and
// the challenge banner. Plain DOM in the Studio's style: flat dark panels, one accent, no glow (prompt section 9).
//
//   createCupsScreen(root, deps) -> { open(), close(), isOpen(), refresh(), dispose() }
//     deps = { state() (the progression state), cupRun(), isUnlocked(kind, id), trackName(id), defaultVehicle(),
//              onStart(cupId, { mode, vehicle }), onContinue(), onAbandon(), onOpen(), onClose(),
//              shop: false while the shop is shelved (progression.js, SHOP): every cup is open, so it does not say what opens one }
//
// A 4 x 4 grid, themes across and difficulties down. A cell shows the cup's name, its four circuits, the trophy held, or
// a lock with what opens it. Starting asks for the mode and the vehicle. A cup in progress shows Continue and Abandon.
// Escape closes the screen. Keys pressed inside belong to it (data-own-keys).
import { THEME_IDS, DIFFICULTY_TIERS } from '../contracts.js';
import { CUPS, CUP, TROPHY_IDS, cupDone } from '../meta/cups.js';
import { cupName, trophyMark, medalMark } from './awardView.js';
import { formatTime } from './hud.js';
import { countdownText } from '../meta/dailyChallenge.js';
import { lettering } from './lettering.js';

const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };
const btn = (parent, text, onClick, cls = '') => { const b = el('button', `st-btn ${cls}`, parent, text); b.type = 'button'; b.addEventListener('click', onClick); return b; };
const themeLabel = (id) => id.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

export function createCupsScreen(root, deps) {
  const panel = el('div', 'meta-screen cups-screen hidden', root);
  panel.dataset.ownKeys = '1'; panel.tabIndex = -1;
  const pick = { cupId: null, mode: 'speed', vehicle: 'car' };
  let open = false;

  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); if (pick.cupId) { pick.cupId = null; render(); } else close(); } });

  function render() {
    if (!open) return;
    panel.textContent = '';
    const head = el('div', 'ms-head', panel);
    el('div', 'ms-title', head).appendChild(lettering('Grand Prix Cups'));
    btn(head, 'Close', () => close(), 'small');
    el('div', 'ms-note', panel, `Four races of ${CUP.LAPS} laps against ${CUP.RIVALS} rivals. Points ${CUP.POINTS.join(', ')}.${deps.shop === false ? '' : ' Two trophies in a difficulty open the next.'}`);
    const run = deps.cupRun();
    if (run && !cupDone(run)) {
      const cup = CUPS.find((c) => c.id === run.cupId), bar = el('div', 'ms-run', panel);
      el('span', '', bar, `${cupName(cup)} in progress · ${run.mode === 'combat' ? 'Combat' : 'Speed'} · ${run.vehicle === 'jet' ? 'Jet' : 'Car'}`);
      btn(bar, `Continue (race ${run.race + 1} of ${CUP.RACES})`, () => deps.onContinue(), 'small on');
      btn(bar, 'Abandon', () => { deps.onAbandon(); render(); }, 'small');
    }
    const grid = el('div', 'cups-grid', panel);
    el('div', 'cups-corner', grid);
    for (const t of THEME_IDS) el('div', 'cups-col', grid, themeLabel(t)).dataset.pic = t;
    const state = deps.state();
    DIFFICULTY_TIERS.forEach((tierName, tier) => {
      el('div', 'cups-row', grid, tierName);
      for (const themeId of THEME_IDS) {
        const cup = CUPS.find((c) => c.tier === tier && c.themeId === themeId);
        const unlocked = deps.isUnlocked('cup', cup.id), held = state.cups[cup.id] ? state.cups[cup.id].best : 0;
        const cell = btn(grid, '', () => { if (!unlocked) return; pick.cupId = cup.id; pick.vehicle = deps.defaultVehicle(); render(); }, 'cups-cell' + (unlocked ? '' : ' locked') + (pick.cupId === cup.id ? ' on' : ''));
        cell.disabled = !unlocked;
        el('span', 'cups-trophy', cell).dataset.pic = held >= 1 && held <= 3 ? TROPHY_IDS[held - 1] : 'locked';
        el('div', 'cups-name', cell, cupName(cup));
        const tracks = el('ol', 'cups-tracks', cell);
        for (const id of cup.trackIds) el('li', '', tracks, deps.trackName(id));
        const foot = el('div', 'cups-foot', cell);
        if (!unlocked) el('span', 'cups-lock', foot, `Locked: ${CUP.TIER_NEED} trophies in ${DIFFICULTY_TIERS[tier - 1]}`);
        else if (held >= 1 && held <= 3) trophyMark(foot, held - 1);
        else el('span', 'cups-none', foot, 'No trophy yet');
      }
    });
    if (pick.cupId) {
      const cup = CUPS.find((c) => c.id === pick.cupId), box = el('div', 'ms-start', panel);
      el('span', 'ms-start-name', box, cupName(cup));
      const choice = (label, key, values) => {
        el('span', 'st-label', box, label);
        for (const [v, text] of values) { const b = btn(box, text, () => { pick[key] = v; render(); }, 'small'); b.classList.toggle('on', pick[key] === v); }
      };
      choice('Mode', 'mode', [['speed', 'Speed'], ['combat', 'Combat']]);
      choice('Vehicle', 'vehicle', [['car', 'Car'], ['jet', 'Jet']]);
      const go = btn(box, 'Start cup', () => deps.onStart(pick.cupId, { mode: pick.mode, vehicle: pick.vehicle }), 'st-race');
      if (run && !cupDone(run)) el('span', 'ms-note', box, 'Starting replaces the cup in progress.');
      go.focus();
    }
  }
  function close() {
    if (!open) return;
    open = false; pick.cupId = null; panel.classList.add('hidden');
    if (deps.onClose) deps.onClose();
  }
  return {
    open() { if (deps.onOpen) deps.onOpen(); open = true; panel.classList.remove('hidden'); render(); panel.focus(); },
    close, isOpen: () => open,
    refresh: () => render(),
    dispose() { panel.remove(); },
  };
}

/**
 * The Daily Challenge card (prompt 8.4).
 *   createDailyCard(root, { onStart(), onClose(), msLeft(), onNewDay(), onShare(), shop })      shop: false, the card does not say what the day pays
 *     -> { open(view), close(), isOpen(), show(view), dispose() }
 *   view = { dayKey, valid, challenge (resolveDaily's answer or null), bountyTexts: [3 strings], ticks: [3 booleans],
 *            multiplier, streak, bestStreak, themeName, vehicleName, tag, best, log }
 *   Hardening pass (prompt 4.2 a): the day is the UTC date; a line with the track tag and the time to the next track,
 *   updated once a second while the card is open (msLeft() growing means the day turned: onNewDay()); today's personal
 *   best and up to six earlier days; Share today's track.
 */
export function createDailyCard(root, deps) {
  const panel = el('div', 'meta-screen daily-card hidden', root);
  panel.dataset.ownKeys = '1'; panel.tabIndex = -1;
  let open = false, view = null;
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  function render() {
    if (!open || !view) return;
    panel.textContent = '';
    const head = el('div', 'ms-head', panel);
    const title = el('div', 'ms-title', head); title.appendChild(lettering('Daily challenge')); el('span', 'ms-note', title, `${view.dayKey} UTC`);
    btn(head, 'Close', () => close(), 'small');
    const c = view.challenge;
    if (!view.valid) { el('div', 'st-warn', panel, 'The date on this device is earlier than your last challenge.'); }
    if (!c) { el('div', 'ms-note', panel, 'There is no challenge today.'); return; }
    el('div', 'daily-banner', panel).dataset.pic = c.themeId;
    const facts = el('div', 'daily-facts', panel);
    for (const [k, v] of [['Theme', view.themeName], ['Difficulty', DIFFICULTY_TIERS[c.tier]], ['Vehicle', c.vehicle === 'jet' ? 'Jet' : 'Car'], ['Mode', c.mode === 'combat' ? 'Combat' : 'Speed'], ['Race', `${c.laps} laps · ${c.aiCount} rivals`]]) {
      const f = el('div', 'daily-fact', facts); el('span', 'st-label', f, k); el('span', '', f, v);
    }
    const tagLine = el('div', 'ms-note daily-tag', panel, '');
    el('span', '', tagLine, `Track ${view.tag || '----'} · the same for every player today · next track in `);
    clockEl = el('span', 'daily-clock', tagLine, deps.msLeft ? countdownText(deps.msLeft()) : '');
    const list = el('ul', 'daily-bounties', panel);
    view.bountyTexts.forEach((t, k) => { const li = el('li', view.ticks[k] ? 'done' : '', list); el('span', 'tick', li, view.ticks[k] ? '✓' : ''); el('span', '', li, t); if (deps.shop !== false) el('span', 'ms-note', li, '+250'); });
    if (deps.shop !== false) el('div', 'ms-note', panel, view.multiplier > 1 ? '×3 credits on your first finish today' : 'Bonus claimed');
    el('div', 'ms-note', panel, `Streak ${view.streak} · best ${view.bestStreak}`);
    el('div', 'daily-pb', panel, dailyBestText(view.best));
    const earlier = dailyLogLines(view.log, view.dayKey);
    if (earlier.length) { const ul = el('ul', 'daily-log', panel); for (const t of earlier) el('li', '', ul, t); }
    const row = el('div', 'st-row', panel);
    const go = btn(row, 'Start daily race', () => deps.onStart(), 'st-race');
    go.disabled = !view.valid;
    if (deps.onShare) btn(row, "Share today's track", () => deps.onShare());
    go.focus();
  }
  // the countdown: one text node, once a second, only while the card is open
  let clockEl = null, timer = 0, lastMs = Infinity;
  function tick() {
    if (!open || !deps.msLeft) return;
    const ms = deps.msLeft();
    if (ms > lastMs) { lastMs = ms; if (deps.onNewDay) deps.onNewDay(); return; }   // the day has turned
    lastMs = ms;
    if (clockEl) clockEl.textContent = countdownText(ms);
  }
  function startClock() { stopClock(); lastMs = deps.msLeft ? deps.msLeft() : Infinity; timer = setInterval(tick, 1000); }
  function stopClock() { if (timer) clearInterval(timer); timer = 0; }
  function close() { if (!open) return; open = false; stopClock(); panel.classList.add('hidden'); if (deps.onClose) deps.onClose(); }
  return {
    open(v) { view = v; open = true; panel.classList.remove('hidden'); render(); startClock(); panel.focus(); },
    show(v) { view = v; render(); if (open) lastMs = deps.msLeft ? deps.msLeft() : Infinity; },
    close, isOpen: () => open,
    dispose() { stopClock(); panel.remove(); },
  };
}

/** The card's personal-best line: 'Your best today · lap 0:58.214 · race 3:01.552 · P2 · 3 runs'. */
export function dailyBestText(best) {
  if (!best || !(best.runs > 0)) return 'No finished run today yet';
  const parts = ['Your best today'];
  if (best.lapMs > 0) parts.push(`lap ${formatTime(best.lapMs / 1000)}`);
  if (best.totalMs > 0) parts.push(`race ${formatTime(best.totalMs / 1000)}`);
  if (best.rank > 0) parts.push(`P${best.rank}`);
  parts.push(`${best.runs} ${best.runs === 1 ? 'run' : 'runs'}`);
  return parts.join(' · ');
}
/** Up to six earlier days of the log, newest first: '2026-12-13 · 0:59.871 · P3'. */
export function dailyLogLines(log, dayKey, max = 6) {
  return (Array.isArray(log) ? log : []).filter((e) => e && e.dayKey !== dayKey).slice(0, max)
    .map((e) => [e.dayKey, e.lapMs > 0 ? formatTime(e.lapMs / 1000) : '-:--.---', e.rank > 0 ? `P${e.rank}` : ''].filter(Boolean).join(' · '));
}

/**
 * The challenge banner (prompt 8.2) over the Studio preview of a received track.
 *   createChallengeBanner(root, { onRace(), onDismiss() }) -> { open(view), close(), isOpen(), dispose() }
 *   view = { trackName, vehicle, lapTime (s) or null, medal (-1..3) }
 */
export function createChallengeBanner(root, deps) {
  const panel = el('div', 'meta-screen challenge-banner hidden', root);
  panel.dataset.ownKeys = '1'; panel.tabIndex = -1;
  let open = false;
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); dismiss(); } });
  function dismiss() { if (!open) return; close(); deps.onDismiss(); }
  function close() { open = false; panel.classList.add('hidden'); }
  return {
    open(view) {
      panel.textContent = '';
      const ghost = view.lapTime !== null;
      el('div', 'ms-title', panel).appendChild(lettering(ghost ? 'Challenge' : 'New track'));
      el('div', '', panel, ghost ? "Beat your friend's ghost" : 'You received a track');
      const facts = el('div', 'daily-facts', panel);
      const fact = (k, v) => { const f = el('div', 'daily-fact', facts); el('span', 'st-label', f, k); return el('span', '', f, v); };
      fact('Track', view.trackName);
      fact('Vehicle', view.vehicle === 'jet' ? 'Jet' : 'Car');
      if (ghost) {
        fact('Their lap', view.lapTimeText);
        const m = fact('Their medal', '');
        if (view.medal >= 0) medalMark(m, view.medal); else m.textContent = 'none';
      }
      const row = el('div', 'st-row', panel);
      const go = btn(row, ghost ? 'Race the ghost' : 'Race', () => { close(); deps.onRace(); }, 'st-race');
      btn(row, 'Not now', () => dismiss());
      open = true; panel.classList.remove('hidden'); go.focus();
    },
    close, isOpen: () => open,
    dispose() { panel.remove(); },
  };
}
