// src/ui/awardView.js — the award of a finished race on the results screen (Stage 5 prompt 8.3), and the small marks the
// other screens share: a medal disc with its name, a credits figure with a coin mark.
//
//   renderAward(parent, summary, { credits, animate }) -> void
//     summary = metaGame.lastSummary(): { award, daily, cup }. The award lines in order with their labels, the total and
//     the new balance (counted up over half a second unless `animate` is false), then the medal row: the four medal
//     times, this race's best lap and the medal held, with "new" on a medal just earned. Without `credits` (the shop is
//     shelved: progression.js, SHOP) only the medal row.
//   medalMark(parent, k) · creditsText(n) · AWARD_LABELS · MEDAL_NAMES · awardLabel(id)
//
// Plain DOM over the canvas, styled in ui.css. Colour is never the only signal: every disc carries its name.
import { formatTime } from './hud.js';
import { DIFFICULTY_TIERS } from '../contracts.js';
import { getCup, CUP, TROPHY_IDS } from '../meta/cups.js';

export const MEDAL_NAMES = Object.freeze(['Bronze', 'Silver', 'Gold', 'Ace']);
const MEDAL_CLASSES = ['bronze', 'silver', 'gold', 'ace'];
/** The results screen's label of each raceAward line id (prompt 8.3). */
export const AWARD_LABELS = Object.freeze({
  place: 'Finishing place',
  medal_bronze: 'First Bronze medal', medal_silver: 'First Silver medal', medal_gold: 'First Gold medal', medal_ace: 'First Ace medal',
  flow: 'Flow bonus', clean: 'Clean race', rings: 'Rings', hits: 'Weapon hits', deflects: 'Deflected shots', untouched: 'Untouched',
});
export const awardLabel = (id) => AWARD_LABELS[id] || id;
/** Lines the Daily Challenge's ×3 multiplies: the place and the bonuses, never the medals. */
const multiplied = (id) => !id.startsWith('medal_');
const COUNT_UP = 0.5;                       // s
const TROPHY_NAMES = ['Gold', 'Silver', 'Bronze'];
export const themeLabel = (id) => id.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
/** "Cyber Grid Pro Cup" */
export const cupName = (cup) => `${themeLabel(cup.themeId)} ${DIFFICULTY_TIERS[cup.tier]} Cup`;
/** A small cup shape in muted metal and the trophy's name. k: an index into TROPHY_IDS (0 gold, 1 silver, 2 bronze). */
export function trophyMark(parent, k, withName = true) {
  const w = el('span', 'trophy-mark', parent);
  el('span', `trophy-cup ${TROPHY_IDS[k]}`, w);
  if (withName) el('span', 'medal-name', w, `${TROPHY_NAMES[k]} trophy`);
  return w;
}
const NOT_OFFICIAL = 'Medals are kept on the 150 catalog tracks';

/** A whole number of credits with thin thousands separators. */
export function creditsText(n) {
  return Math.max(0, Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };

/** A small metal disc and the medal's name beside it. k: an index into MEDAL_NAMES; -1 draws "No medal". */
export function medalMark(parent, k, withName = true) {
  const w = el('span', 'medal-mark', parent);
  if (k < 0) { el('span', 'medal-disc none', w); if (withName) el('span', 'medal-name', w, 'No medal'); return w; }
  el('span', `medal-disc ${MEDAL_CLASSES[k]}`, w);
  if (withName) el('span', 'medal-name', w, MEDAL_NAMES[k]);
  return w;
}
/** A credits figure with its coin mark. Returns the number node (for a count-up). */
export function creditsMark(parent, n, cls = '') {
  const w = el('span', `credits ${cls}`, parent);
  el('span', 'coin', w);
  return el('span', 'credits-n', w, creditsText(n));
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Count nodes up from `from` to `to` over COUNT_UP seconds (or set them at once). */
function countUp(pairs, animate) {
  if (!animate || reducedMotion() || typeof requestAnimationFrame !== 'function') { for (const [node, , to] of pairs) node.textContent = creditsText(to); return; }
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / (COUNT_UP * 1000)), e = 1 - (1 - k) * (1 - k);
    for (const [node, from, to] of pairs) { if (!node.isConnected && k > 0) continue; node.textContent = creditsText(from + (to - from) * e); }
    if (k < 1) requestAnimationFrame(step);
  };
  step();
}

/**
 * The award block of the results screen.
 * @param {HTMLElement} parent
 * @param {{award: object|null, daily: object|null, cup: object|null}|null} summary
 * @param {{credits?: number|null, animate?: boolean}} [opts]  credits: the balance after the race, or null: no line speaks of credits
 */
export function renderAward(parent, summary, { credits = 0, animate = true } = {}) {
  const a = summary && summary.award, paid = credits !== null;
  if (!a || !(paid || a.times)) return null;
  const box = el('div', 'award', parent);
  const daily = summary.daily, extra = daily ? daily.bountyCredits + daily.streakCredits : 0;
  const total = a.total + extra, x3 = daily && daily.multiplier > 1;
  const counts = [];
  if (paid && (a.lines.length || extra)) {
    const list = el('div', 'award-lines', box);
    for (const line of a.lines) {
      const r = el('div', 'award-line', list);
      el('span', 'award-label', r, awardLabel(line.id));
      if (x3 && multiplied(line.id)) el('span', 'award-x3', r, '×3 Daily');
      el('span', 'award-credits', r, '+' + creditsText(line.credits));
    }
    if (daily && daily.bountyCredits) { const r = el('div', 'award-line', list); el('span', 'award-label', r, 'Daily bounties'); el('span', 'award-credits', r, '+' + creditsText(daily.bountyCredits)); }
    if (daily && daily.streakCredits) { const r = el('div', 'award-line', list); el('span', 'award-label', r, `Daily streak (${daily.streak})`); el('span', 'award-credits', r, '+' + creditsText(daily.streakCredits)); }
  }
  if (paid) {
    const sum = el('div', 'award-sum', box);
    el('span', 'award-label', sum, 'Credits earned');
    const totalN = creditsMark(sum, animate ? 0 : total, 'award-total');
    const bal = el('div', 'award-line', box);
    el('span', 'award-label', bal, 'Balance');
    const balN = creditsMark(bal, animate ? credits - total : credits, 'award-balance');
    counts.push([totalN, 0, total], [balN, credits - total, credits]);
  }
  if (a.times) {
    const row = el('div', 'medal-row', box);
    a.times.forEach((t, k) => {
      const c = el('div', `medal-cell${a.medalNow >= k ? ' got' : ''}`, row);
      medalMark(c, k);
      el('span', 'medal-time', c, formatTime(t));
      if (a.official && a.medalNow >= k && a.medalBefore < k) el('span', 'medal-new', c, 'new');
    });
    const you = el('div', 'medal-you', box);
    el('span', 'award-label', you, 'Your best lap');
    el('span', 'medal-time', you, formatTime(a.lap ?? null));
    if (a.medalNow >= 0) medalMark(you, a.medalNow);
    if (a.official) {
      const held = Math.max(a.medalBefore, a.medalNow);
      el('span', 'award-label', you, 'Held');
      medalMark(you, held);
    } else el('div', 'award-note', box, NOT_OFFICIAL);
  }
  countUp(counts, animate);
  return box;
}

/**
 * The cup part of the results screen (prompt 8.3): the standings (place, racer, points, wins, this race's points),
 * "Race n of 4"; after the fourth race the trophy, the prize, the champion bonus and the difficulty it opens.
 * @param {{cupId, race, done, standings, place, trophy, prize, champion}} cup   metaGame.lastSummary().cup
 * @param {object[]} results  the race's RaceResults
 * @param {{opens?: number, shop?: boolean}} info  opens: the difficulty whose cups this result opened, or -1; shop: false, the prize is not shown
 */
export function renderCupSummary(parent, cup, results, { opens = -1, shop = true } = {}) {
  const def = getCup(cup.cupId);
  if (!def) return null;
  const box = el('div', 'cup-summary', parent);
  el('div', 'cup-head', box, `${cupName(def)} · ${cup.done ? 'Final standings' : `Race ${cup.race} of ${CUP.RACES}`}`);
  const now = new Map((results || []).map((r) => [r.racerId, r.finished && r.rank >= 1 ? CUP.POINTS[r.rank - 1] || 0 : 0]));
  const table = el('table', 'results-table cup-table', box);
  const head = el('tr', '', table);
  for (const h of ['#', '', 'PTS', 'WINS', 'THIS RACE']) el('th', '', head, h);
  for (const r of cup.standings) {
    const row = el('tr', r.racerId === 0 ? 'me' : '', table);
    el('td', '', row, String(r.place));
    el('td', '', row, r.racerId === 0 ? 'YOU' : `RIVAL ${r.racerId}`);
    el('td', '', row, String(r.points));
    el('td', '', row, String(r.wins));
    el('td', '', row, '+' + (now.get(r.racerId) || 0));
  }
  if (cup.done) {
    const res = el('div', 'cup-result', box);
    if (cup.trophy >= 0) trophyMark(res, cup.trophy); else el('span', '', res, `Place ${cup.place}: no trophy`);
    if (shop && cup.prize > 0) el('span', 'award-credits', res, `Prize +${cup.prize.toLocaleString('en-US')}`);
    if (cup.champion >= 0) el('div', 'award-note', box, `${DIFFICULTY_TIERS[cup.champion]} champion: gold in all four ${DIFFICULTY_TIERS[cup.champion]} cups${shop ? ' (bonus included in the prize)' : ''}`);
    if (opens >= 0) el('div', 'award-note', box, `${DIFFICULTY_TIERS[opens]} cups are open`);
  }
  return box;
}

/**
 * The daily part of the results screen (prompt 8.3): the three bounties, each marked earned in this run, earlier today
 * or not yet; the streak and its bonus.
 * @param {{bounties: boolean[], streak: number, streakCredits: number, firstOfDay: boolean}} daily  lastSummary().daily
 * @param {{texts: string[], held: boolean[]}} info  the bounties' lines and the day's ticks after this run
 */
export function renderDailySummary(parent, daily, { texts = [], held = [], counted = true, thisLap = null, shop = true } = {}) {
  const box = el('div', 'daily-summary', parent);
  el('div', 'cup-head', box, `Daily Challenge · ${daily.dayKey}`);
  const list = el('ul', 'daily-bounties', box);
  texts.forEach((t, k) => {
    const now = daily.bounties[k] === true, before = !now && held[k] === true;
    const li = el('li', now || before ? 'done' : '', list);
    el('span', 'tick', li, now || before ? '✓' : '');
    el('span', '', li, t);
    el('span', 'award-x3', li, now ? 'this run' : before ? 'earlier today' : '');
  });
  if (shop && daily.firstOfDay) el('div', 'award-note', box, `Streak ${daily.streak}: +${creditsText(daily.streakCredits)}`);
  else el('div', 'award-note', box, `Streak ${daily.streak}`);
  const best = dailyBestLine(daily, { counted: counted !== false, lapS: thisLap });
  if (best) el('div', 'award-note daily-best', box, best);
  return box;
}

/**
 * The results screen's line about today's personal best (hardening prompt 4.2 b), from lastSummary().daily.
 * `counted` false: the run did not count (autopilot or changed rules). `lapS`: this run's best lap in seconds, or null.
 */
export function dailyBestLine(daily, { counted = true, lapS = null } = {}) {
  if (!counted) return "This run does not count for today's best";
  if (!daily) return '';
  const best = daily.best, t = (ms) => formatTime(ms / 1000);
  if (daily.newBestLap && best && best.lapMs > 0) {
    if (daily.previousLapMs > 0) return `New best lap today ${t(best.lapMs)} (${signedSeconds((best.lapMs - daily.previousLapMs) / 1000)})`;
    return `Best lap today ${t(best.lapMs)}`;
  }
  if (best && best.lapMs > 0) return `Best lap today ${t(best.lapMs)}` + (Number.isFinite(lapS) ? ` · this run ${formatTime(lapS)}` : '');
  return '';
}
/** A difference in seconds with a true minus sign and three decimals: −0.412, +0.394. */
export const signedSeconds = (d) => `${d < 0 ? '\u2212' : '+'}${Math.abs(d).toFixed(3)}`;
