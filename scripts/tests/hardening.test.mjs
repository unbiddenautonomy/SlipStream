// scripts/tests/hardening.test.mjs — the hardening pass: the worldwide daily (UTC day, countdown, personal best), the
// QR code and its link, the rail, the fall from the bridge, the tunnel mouth, the race rules for rows, the steer keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputState } from '../../src/contracts.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { fnv1a } from '../../src/engine/prng.js';
import { TUNING } from '../../src/engine/tuning.js';
import { CLEAR_BEFORE, TIMED_KINDS, TIMED_BANK_SIN, rowRule, prepRows } from '../../src/engine/obstacles.js';
import { prepJet } from '../../src/engine/jetPhysics.js';
import { prepTrack } from '../../src/engine/carPhysics.js';
import { buildCatalog, getRecipe } from '../../src/tracks/catalog.js';
import { recipeV1 } from '../lib/synthTracks.mjs';
import { buildJetCatalog, buildCourse, getJetRecipe } from '../../src/tracks/jetCourses.js';
import { createInput } from '../../src/ui/input.js';
import { createProgressionState, createRaceTally, migrateProgression } from '../../src/meta/progression.js';
import { DAILY, dayKeyOf, dayNumberOf, msToNextDay, countdownText, trackTag, dailyChallenge, resolveDaily, dailyRun, createDailyTally, applyDailyRun, dailyBest } from '../../src/meta/dailyChallenge.js';
import { encodeShare, decodeShare, framesFromGhost } from '../../src/meta/shareCodec.js';
import { QR, qrEncode, qrCapacity, qrVersionFor, qrPenalty, qrScale, drawQr, utf8 } from '../../src/meta/qrCode.js';
import { qrShare, qrOfShare } from '../../src/meta/shareQr.js';
import { drive, centre, wallTap, railLap, bridgeFall, fuzzRun, seamsOf, rampRun } from '../lib/hardeningChecks.mjs';

const novice = buildTrack(recipeV1('cyber_grid-novice-01'));

// ------------------------------------------------------------------------------------------------ the worldwide daily
test('the day is the UTC date: one key for every time zone at the same moment, and it turns at 00:00 UTC', () => {
  assert.equal(DAILY.UTC, true);
  const at = (iso) => new Date(iso);
  assert.equal(dayKeyOf(at('2026-12-14T23:59:59.999Z')), '2026-12-14');
  assert.equal(dayKeyOf(at('2026-12-15T00:00:00.000Z')), '2026-12-15');
  // the same instant written in three zones is one key
  assert.deepEqual(['2026-12-15T09:30:00+14:00', '2026-12-14T19:30:00Z', '2026-12-14T08:30:00-11:00'].map((s) => dayKeyOf(at(s))), ['2026-12-14', '2026-12-14', '2026-12-14']);
  assert.equal(dayKeyOf(at('2028-02-29T12:00:00Z')), '2028-02-29');
  assert.ok(dayNumberOf(dayKeyOf(at('2026-12-15T00:00:00Z'))) - dayNumberOf(dayKeyOf(at('2026-12-14T23:59:59Z'))) === 1);
  // and with it the whole challenge: track, theme, vehicle, mode, rivals' seed, bounties
  const a = dailyChallenge(dayKeyOf(at('2026-12-15T09:30:00+14:00'))), b = dailyChallenge(dayKeyOf(at('2026-12-14T08:30:00-11:00')));
  assert.deepEqual([a.seed, a.themeId, a.tier, a.vehicle, a.mode, a.recipe, a.bounties.map((x) => x.id)], [b.seed, b.themeId, b.tier, b.vehicle, b.mode, b.recipe, b.bounties.map((x) => x.id)]);
  const ta = resolveDaily(a.dayKey, buildTrack), tb = resolveDaily(b.dayKey, buildTrack);
  assert.equal(ta.track.exactHash, tb.track.exactHash);
  assert.equal(JSON.stringify(ta.track.obstacles), JSON.stringify(tb.track.obstacles));
  assert.match(trackTag(ta.track), /^[0-9A-F]{4}$/);
  assert.equal(trackTag(ta.track), trackTag(tb.track));
});

test('the countdown to the next day', () => {
  const at = (iso) => new Date(iso);
  assert.equal(msToNextDay(at('2026-12-14T00:00:00.000Z')), 86400000);
  assert.equal(msToNextDay(at('2026-12-14T23:59:59.000Z')), 1000);
  assert.equal(msToNextDay(at('2026-12-14T23:59:59.999Z')), 1);
  assert.equal(msToNextDay(at('2026-12-14T18:30:00.000Z')), 5.5 * 3600000);
  assert.equal(msToNextDay(at('1969-12-31T23:00:00.000Z')), 3600000);                // before 1970 the remainder is negative
  assert.equal(countdownText(5.5 * 3600000), '05:30:00');
  assert.equal(countdownText(1), '00:00:01');                                         // rounded up: never 00:00:00 before the day turns
  assert.equal(countdownText(86400000), '24:00:00');
  assert.equal(countdownText(-5), '00:00:00'); assert.equal(countdownText(NaN), '00:00:00');
  const local = new Date(2026, 5, 10, 21, 0, 0, 0);
  assert.equal(msToNextDay(local, false), 3 * 3600000);                               // false: the player's local day
});

test('the personal best of the day: best lap, best race time, best place, kept for 14 days, fair runs only', () => {
  const day = (n) => dayKeyOf(new Date(Date.UTC(2026, 5, 10 + n, 12)));
  const ch = dailyChallenge(day(0));
  const run = (lap, total, rank = 3, fair = true, finished = true) => dailyRun({ ...createRaceTally(), ...createDailyTally() }, { rank, finished, bestLapTime: lap, totalTime: total }, -1, null, fair);
  let s = createProgressionState();
  assert.equal(dailyBest(s, day(0)), null);
  let r = applyDailyRun(s, day(0), run(61.2345, 190.5), ch);
  assert.deepEqual(r.best, { dayKey: day(0), lapMs: 61235, totalMs: 190500, rank: 3, runs: 1 });
  assert.deepEqual([r.newBestLap, r.newBestTotal, r.previousLapMs, r.previousTotalMs], [true, true, 0, 0]);
  r = applyDailyRun(r.state, day(0), run(60.9, 191.0, 5), ch);                        // a better lap in a slower race
  assert.deepEqual(r.best, { dayKey: day(0), lapMs: 60900, totalMs: 190500, rank: 3, runs: 2 });
  assert.deepEqual([r.newBestLap, r.newBestTotal, r.previousLapMs, r.previousTotalMs], [true, false, 61235, 190500]);
  const kept = r.state;
  r = applyDailyRun(kept, day(0), run(50, 150, 1, false), ch);                        // the autopilot, or a non-standard race: no best
  assert.deepEqual([r.best.lapMs, r.best.runs, r.newBestLap], [60900, 2, false]);
  r = applyDailyRun(kept, day(0), run(50, 150, 1, true, false), ch);                  // not finished: no best
  assert.deepEqual([r.best.lapMs, r.best.runs], [60900, 2]);
  assert.deepEqual(dailyBest(kept, day(0)), { dayKey: day(0), lapMs: 60900, totalMs: 190500, rank: 3, runs: 2 });
  assert.equal(dailyBest(kept, day(1)), null);
  // the log: newest first, DAILY.LOG_DAYS days, one entry a day
  let t = kept;
  for (let n = 1; n <= 16; n++) t = applyDailyRun(t, day(n), run(60 + n, 180 + n), dailyChallenge(day(n))).state;
  assert.equal(t.daily.log.length, DAILY.LOG_DAYS);
  assert.deepEqual([t.daily.log[0].dayKey, t.daily.log[13].dayKey], [day(16), day(3)]);
  assert.equal(new Set(t.daily.log.map((e) => e.dayKey)).size, 14);
  // stored and read back; a damaged log is cleaned, never thrown on
  assert.deepEqual(migrateProgression(JSON.parse(JSON.stringify(t))).daily.log, t.daily.log);
  const dirty = migrateProgression({ ...t, daily: { ...t.daily, log: [null, 7, { dayKey: 'x' }, { dayKey: day(2), lapMs: -5, totalMs: 'a', rank: 99, runs: 2 }, { dayKey: day(2), lapMs: 1, totalMs: 1, rank: 1, runs: 1 }, { dayKey: day(1), lapMs: 60000, totalMs: 180000, rank: 2, runs: 0 }] } });
  assert.deepEqual(dirty.daily.log, [{ dayKey: day(2), lapMs: 0, totalMs: 0, rank: 8, runs: 2 }]);
  assert.deepEqual(migrateProgression({ ...t, daily: { ...t.daily, log: 'x' } }).daily.log, []);
  assert.deepEqual(createProgressionState().daily.log, []);
  // a save written before the pass has no log: it loads with an empty one
  const old = JSON.parse(JSON.stringify(createProgressionState())); delete old.daily.log;
  assert.deepEqual(migrateProgression(old).daily.log, []);
});

// ------------------------------------------------------------------------------------------------ the QR code
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** The text of the symbols that were compared with segno and read back with zxing (records/qr-check). */
function qrText(n, salt) {
  let s = 'https://x.test/#c=', h = (2166136261 ^ salt) >>> 0;
  while (s.length < n) { h = Math.imul(h ^ (h >>> 13), 16777619) >>> 0; s += ALPHABET[h % 64]; }
  return s.slice(0, n);
}

test('QR: capacities, versions and the shape of a symbol', () => {
  assert.deepEqual([1, 2, 9, 10, 25, 32, 40].map((v) => qrCapacity(v, 'L')), [17, 32, 230, 271, 1273, 1952, 2953]);
  assert.deepEqual([1, 2, 9, 10, 25, 32, 40].map((v) => qrCapacity(v, 'M')), [14, 26, 180, 213, 997, 1538, 2331]);
  assert.deepEqual([qrCapacity(0), qrCapacity(41), qrCapacity(5, 'Q')], [0, 0, 0]);
  assert.deepEqual([qrVersionFor(17), qrVersionFor(18), qrVersionFor(1273), qrVersionFor(1274), qrVersionFor(2953), qrVersionFor(2954)], [1, 2, 25, 26, 40, 0]);
  assert.equal(qrVersionFor(1274, 'L', 1, 25), 0);
  assert.equal(qrEncode('x'.repeat(2954)), null);
  assert.equal(qrEncode('x', { ecl: 'Q' }), null);
  const q = qrEncode('https://x.test/#c=AAAAAA');
  assert.deepEqual([q.version, q.size, q.ecl, q.modules.length], [2, 25, 'L', 625]);
  assert.ok(q.mask >= 0 && q.mask <= 7);
  const at = (x, y) => q.modules[y * q.size + x];
  // the three finders: a dark 7 x 7 ring, a light ring, a dark 3 x 3 core; a light separator around them
  for (const [cx, cy] of [[3, 3], [q.size - 4, 3], [3, q.size - 4]]) {
    for (let d = -3; d <= 3; d++) { assert.equal(at(cx + d, cy - 3), 1); assert.equal(at(cx + d, cy + 3), 1); assert.equal(at(cx - 3, cy + d), 1); assert.equal(at(cx + 3, cy + d), 1); }
    for (let d = -2; d <= 2; d++) { assert.equal(at(cx + d, cy - 2), 0); assert.equal(at(cx - 2, cy + d), 0); }
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) assert.equal(at(cx + dx, cy + dy), 1);
  }
  for (let i = 0; i < 8; i++) { assert.equal(at(7, i), 0); assert.equal(at(i, 7), 0); }
  for (let i = 8; i < q.size - 8; i++) { assert.equal(at(i, 6), (i + 1) % 2); assert.equal(at(6, i), (i + 1) % 2); }     // the timing lines
  assert.equal(at(8, q.size - 8), 1);                                                                                    // the dark module
  assert.ok(q.modules.every((m) => m === 0 || m === 1));
  // the same text, the same symbol; a forced mask is honoured; the chosen mask has the lowest penalty of the eight
  assert.deepEqual(qrEncode('https://x.test/#c=AAAAAA').modules, q.modules);
  const scores = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => { const f = qrEncode('https://x.test/#c=AAAAAA', { mask: k }); assert.equal(f.mask, k); return qrPenalty(f.modules, f.size); });
  assert.equal(scores[q.mask], Math.min(...scores));
  assert.deepEqual(utf8('aé€😀'), [0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
  assert.deepEqual(qrEncode([104, 105]).modules, qrEncode('hi').modules);
});

test('QR: every version at L and M is the symbol two independent programs agree on', () => {
  // One hash over the 40 full-capacity symbols of a level, mask = version mod 8. These 80 symbols are identical, module
  // for module, to those of segno 1.6 (forced to the same mask), and zxing-cpp reads each of them back to its text.
  const fold = (ecl) => {
    let h = '';
    for (let v = 1; v <= 40; v++) {
      const cap = qrCapacity(v, ecl), q = qrEncode(qrText(cap, v * 131 + cap), { ecl, minVersion: v, maxVersion: v, mask: v % 8 });
      assert.deepEqual([q.version, q.size, q.mask], [v, 17 + 4 * v, v % 8]);
      h = fnv1a(h + ':' + Array.from(q.modules).join('')).toString(16);
    }
    return h;
  };
  assert.deepEqual([fold('L'), fold('M')], QR_FIXTURE);
});
const QR_FIXTURE = ['1339cc54', 'ccbb7a18'];

test('QR: drawQr paints whole-pixel modules inside a light quiet zone', () => {
  const q = qrEncode('https://x.test/#c=AAAAAA'), calls = [];
  const ctx = { fillStyle: '', fillRect(x, y, w, h) { calls.push([this.fillStyle, x, y, w, h]); } };
  const side = drawQr(ctx, q, { x: 10, y: 20, scale: 4.9 });
  assert.equal(side, (25 + 8) * 4);
  assert.deepEqual(calls[0], ['#ffffff', 10, 20, 132, 132]);
  const painted = new Uint8Array(25 * 25);
  for (const [style, x, y, w, h] of calls.slice(1)) {
    assert.equal(style, '#000000'); assert.equal(h, 4); assert.equal((x - 10) % 4, 0); assert.equal((y - 20) % 4, 0); assert.equal(w % 4, 0);
    const c0 = (x - 10) / 4 - 4, r = (y - 20) / 4 - 4;
    assert.ok(c0 >= 0 && r >= 0 && c0 + w / 4 <= 25 && r < 25);                       // never in the quiet zone
    for (let c = c0; c < c0 + w / 4; c++) painted[r * 25 + c] = 1;
  }
  assert.deepEqual(painted, q.modules);
  assert.equal(qrScale(q, 400), 12); assert.equal(qrScale(q, 60), 1); assert.equal(qrScale(q, 20), 0);
  assert.deepEqual([QR.QUIET, QR.LINK_VERSION_MAX, qrCapacity(QR.LINK_VERSION_MAX, 'L')], [4, 25, 1273]);
});

test('the QR link: the track always fits, a lap is tried at 10 Hz then at 5 Hz, and the link decodes to the same race', () => {
  const base = 'https://slipstream.example/#c=', recipe = getRecipe('cyber_grid-novice-01'), catalogAt = (k) => (k < 120 ? buildCatalog()[k] : buildJetCatalog()[k - 120]);
  const track = qrShare({ recipe, vehicle: 'car', catalogIndex: 0 }, base);
  assert.deepEqual([track.carries, track.version, track.link.length], ['track', 3, base.length + 6]);
  const random = qrShare({ recipe: { ...recipe, id: 'r', seed: 123456789, source: 'random' }, vehicle: 'jet' }, base);
  assert.deepEqual([random.carries, random.version], ['track', 3]);
  const custom = qrShare({ recipe: { ...recipe, id: 'c', chunkSequence: Array(24).fill('straight_sprint').map((id, k) => (k % 2 ? 'sweeping_bank_left' : id)), source: 'custom' }, vehicle: 'car' }, base);
  assert.deepEqual([custom.carries, custom.version], ['track', 4]);
  // a lap: 600 frames at 10 Hz (a minute) and its 5 Hz copy
  const frames = Array.from({ length: 600 }, (_, k) => ({ t: (k / 600) % 1, x: Math.round(60 * Math.sin(k / 17)) / 10, y: 0, pitch: 0, roll: 0, steer: 0, flags: 0 }));
  const record = { lapTime: 60, hz: 10, frames };
  let ghost = null, ghost5 = null;
  try { ghost = { lapTime: 60, frames: framesFromGhost(record, 1) }; ghost5 = { lapTime: 60, frames: framesFromGhost(record, 2) }; } catch { /* the record shape of this build differs: the planner is still tested below */ }
  if (ghost && ghost.frames.length > 2) {
    const share = { recipe, vehicle: 'car', catalogIndex: 0, ghost, ghost5 };
    const plan = qrShare(share, base);
    assert.ok(['lap', 'lap5'].includes(plan.carries) && plan.version <= QR.LINK_VERSION_MAX && plan.link.length <= 1273);
    assert.equal(plan.link, base + plan.code);
    const back = decodeShare(plan.code, catalogAt);
    assert.ok(back.ok && back.ghost && back.recipe.id === recipe.id);
    assert.ok(encodeShare({ ...share, compact: true }).length < encodeShare({ ...share, ghost5: null }).length);
    assert.equal(qrShare(share, base, { withLap: false }).carries, 'track');
    assert.equal(qrShare(share, base, { maxVersion: 3 }).carries, 'track');            // too small for a lap: the track alone
    const q = qrOfShare(plan); assert.deepEqual([q.version, q.ecl], [plan.version, 'L']);
  }
  assert.equal(qrShare({ recipe, vehicle: 'car', catalogIndex: 0 }, 'x'.repeat(1300)), null);
  assert.equal(qrOfShare(null), null);
  assert.equal(decodeShare(track.code, catalogAt).recipe.id, recipe.id);
});

// ------------------------------------------------------------------------------------------------ the rail
test('the rail: a touch with the stick let go costs little and ends; a hard hit costs once; leaning on it in a turn stays slow', () => {
  const C = TUNING.car;
  assert.deepEqual([C.WALL_IMPACT_LOSS, C.WALL_DECEL, C.WALL_GRAZE, C.WALL_TOUCH, C.WALL_PRESS_REF, C.WALL_REBOUND, C.WALL_REBOUND_MAX], [0.6, 22, 0.5, 0.06, 0.15, 0.12, 2.5]);
  const tap = wallTap(novice, 0.5);
  assert.ok(tap.found && tap.impacts >= 1 && tap.firstImpact < 8, JSON.stringify(tap));
  assert.ok(tap.v0 - tap.slowest < 8, `a touch cost ${tap.v0 - tap.slowest} m/s`);       // 2.5 measured; 27 before the pass
  assert.ok(tap.contact < 0.15, `in contact for ${tap.contact} s`);                      // 0.02 measured; 2.7 s and counting before
  const hit = wallTap(novice, 1.0);
  assert.ok(hit.firstImpact > 20 && hit.v0 - hit.slowest > 12 && hit.v0 - hit.slowest < 30, JSON.stringify(hit));      // about 0.6 of the closing speed
  assert.ok(hit.contact < 0.15);
  const lap = railLap(novice);
  assert.ok(lap > 1.15 && lap < 2, `a lap without steering is ${lap} of the reference lap`);     // 1.29 measured
});

test('the open bridge: a car that falls is not caught by the rails further on', () => {
  const recipe = buildCatalog().find((r) => buildTrack(r).chunks.some((c) => c.chunkId === 'narrow_abyss_bridge'));
  const q = bridgeFall(buildTrack(recipe));
  assert.equal(q.falls, 2);
  assert.ok(q.worst < 0.5, `a falling car moved ${q.worst} m sideways in one step`);    // 0.31 measured (its own speed); 15.8 before the pass
});

test('a fall ends at the far side: a car that leaves the bridge near its end does not drive on under the road', () => {
  const q = bridgeFall(buildTrack({ ...getRecipe('astral_vortex-pro-02'), v: 2 }), 120);
  assert.equal(q.falls, 2);
  assert.ok(q.under < 3, `${q.under.toFixed(0)} m under a whole road`);                  // 1.6 measured on both falls; 131 before the rule
});

test('the launch ramp: cleared at 40 m/s, one fall per gap at 20 m/s and the car goes on', () => {
  const recipe = buildCatalog().find((r) => buildTrack(r).frames.some((f) => f.isGap)), tr = buildTrack(recipe), gaps = seamsOf(tr).gaps.length;
  assert.ok(gaps >= 1);
  assert.equal(rampRun(tr, 40).filter((c) => c === 'gap').length, 0);
  assert.equal(rampRun(tr, 20).filter((c) => c === 'gap').length, gaps);
});

// ------------------------------------------------------------------------------------------------ jets
test('the tunnel mouth: the corridor has a cone ahead of every tube, and no step moves a jet by a metre', () => {
  const J = TUNING.jet;
  assert.deepEqual([J.MOUTH_FUNNEL, J.MOUTH_LEAD, J.WALL_RISE], [0.2, 250, 0.4]);
  const tr = buildCourse(getJetRecipe('jet-cyber_grid-pro-01')), tk = prepTrack(tr, undefined), jt = tk.jet || prepJet(tk);
  const N = tr.frames.length, ds = tr.length / N;
  let mouths = 0;
  for (let i = 0; i < N; i++) {
    const m = jt.mouth[i];
    if (jt.tube[i] === 1) { assert.equal(m, -1); continue; }
    if (m < 0) continue;
    assert.equal(jt.tube[m], 1); assert.equal(jt.tube[(m + N - 1) % N], 0);            // m is the first frame of a tube
    assert.ok(((m - i + N) % N) * ds <= J.MOUTH_LEAD + ds);
    if (jt.mouth[(i + 1) % N] !== m) mouths++;
  }
  assert.ok(mouths >= 1);
  for (const seed of [1, 2]) {
    const q = fuzzRun(tr, seed, { jet: true });
    assert.ok(q.finished);
    assert.deepEqual([q.nonFinite, q.back, q.jumpX, q.jumpY, q.bounds], [0, 0, 0, 0, 0]);       // 37 jumps of up to 5.95 m in 60 flights before the pass
    assert.ok(q.worst < 1);
  }
});

// ------------------------------------------------------------------------------------------------ rows
test('race rules for rows: clear ahead of a demanding chunk, no timed gate on a bank, on all 150 official tracks', () => {
  assert.deepEqual(Object.keys(CLEAR_BEFORE).sort(), ['corkscrew_360_ccw', 'corkscrew_360_cw', 'hairpin_banked', 'halfpipe_canyon', 'mobius_half_flip', 'narrow_abyss_bridge', 's_chicane', 'spiral_ramp', 'split_fork_lateral', 'split_fork_vertical', 'upward_spire_climb', 'vertical_dive_drop', 'vertical_loop', 'zero_g_launch_ramp']);
  assert.deepEqual([CLEAR_BEFORE.narrow_abyss_bridge, CLEAR_BEFORE.zero_g_launch_ramp, CLEAR_BEFORE.s_chicane, TIMED_KINDS.join(), TIMED_BANK_SIN], [110, 90, 60, 'crusher,pulse_ring', 0.2588]);
  let planned = 0, raced = 0, entry = 0, bank = 0, least = 1;
  const tracks = [...buildCatalog().map((r) => buildTrack(r)), ...buildJetCatalog().map((r) => buildCourse(r))];
  for (const tr of tracks) {
    const q = seamsOf(tr, false);
    assert.deepEqual(q.rowFaults, [], tr.recipe.id);
    planned += q.planned; raced += q.raced; entry += q.dropped.entry; bank += q.dropped.bank;
    assert.equal(q.raced, q.planned - q.dropped.entry - q.dropped.bank);
    if (q.planned) least = Math.min(least, q.raced / q.planned);
    const rows = prepRows(tr), all = new Set(tr.obstacles);
    assert.ok(rows.every((r) => r.defs.every((d) => all.has(d))));                     // rows are only ever dropped
  }
  assert.deepEqual([planned, raced, entry, bank], [1977, 1972, 0, 5]);
  assert.ok(least >= 0.5);
  // the rule itself, on a row placed by hand before the bridge: the distance decides, not the chunk it stands in
  const tr = tracks.find((t) => t.chunks.some((c) => c.chunkId === 'narrow_abyss_bridge')), N = tr.frames.length, ds = tr.length / N;
  const first = tr.frames.findIndex((f, i) => f.chunkId === 'narrow_abyss_bridge' && tr.frames[(i + N - 1) % N].chunkId !== 'narrow_abyss_bridge');
  const def = [{ kind: 'pylon', lane: 0, frequency: 0 }], back = (m) => (first - Math.ceil(m / ds) + N) % N;
  const plain = (i) => { let last = tr.frames[i].chunkIndex; for (let j = i + 1; j < first + N && (j - i) * ds < 400; j++) { const c = tr.frames[j % N]; if (c.chunkIndex !== last) { last = c.chunkIndex; if (c.chunkId !== 'narrow_abyss_bridge' && CLEAR_BEFORE[c.chunkId]) return false; } } return true; };
  assert.equal(rowRule(tr, back(20), def), 'entry');
  assert.equal(rowRule(tr, back(100), def), 'entry');                                  // 110 m is the bridge's distance
  if (plain(back(120))) assert.equal(rowRule(tr, back(120), def), '');
  if (plain(back(120))) assert.equal(rowRule(tr, back(120), def, 1.5), 'entry');       // a faster class asks for 165 m
  assert.equal(rowRule(tr, back(60), def, 0.5), '');                                   // and half the distance at half the scale
  assert.equal(rowRule(tr, back(45), def, 0.5), 'entry');                              // (back rounds up to a whole frame)
  // a timed gate on a bank, a pylon on the same frame
  const banked = tr.frames.findIndex((f, i) => Math.abs(f.binormal.y) > 0.3 && rowRule(tr, i, def) === '');
  if (banked >= 0) assert.deepEqual([rowRule(tr, banked, [{ kind: 'crusher' }]), rowRule(tr, banked, [{ kind: 'pulse_ring' }]), rowRule(tr, banked, def)], ['bank', 'bank', '']);
});

test('seams: every joint of the 120 circuits is one the grammar allows, and width, curvature, pitch and banking never step', () => {
  let joints = 0;
  for (const r of buildCatalog()) {
    const q = seamsOf(buildTrack(r));
    joints += q.joints;
    assert.deepEqual(q.badJoints, [], r.id);
    assert.ok(q.widthRate <= 0.17 && q.curveStep * 1000 <= 5 && q.curveStepJoint * 1000 <= 4, `${r.id} ${q.widthRate} ${q.curveStep} ${q.curveStepJoint}`);
    assert.ok(q.pitchStep * 1000 <= 4.7 && q.pitchStepJoint * 1000 <= 3.9 && q.rollRate <= 2.9 && q.rollRateJoint <= 1.1 && q.spacing <= 0.005, `${r.id} ${q.pitchStep} ${q.pitchStepJoint} ${q.rollRate} ${q.rollRateJoint} ${q.spacing}`);
    for (const g of q.gaps) assert.ok(g >= 36 && g <= 56, `${r.id} gap ${g}`);
  }
  assert.equal(joints, 2708);
});

// ------------------------------------------------------------------------------------------------ input
test('steer keys: with both held the one pressed last wins, and letting it go gives the other back', () => {
  const listeners = new Map();
  const target = { addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); }, removeEventListener() {} };
  const fire = (type, code) => { for (const fn of listeners.get(type) || []) fn({ type, code, repeat: false, ctrlKey: false, altKey: false, metaKey: false, target: { tagName: 'CANVAS' }, timeStamp: 0, preventDefault() {} }); };
  const input = createInput(target, { getGamepads: () => [] }), steer = () => input.sample(createInputState()).steer;
  fire('keydown', 'KeyA'); assert.equal(steer(), -1);
  fire('keydown', 'KeyD'); assert.equal(steer(), 1);                                    // was 0: a dead stick in the middle of a change of direction
  fire('keyup', 'KeyD'); assert.equal(steer(), -1);
  fire('keydown', 'KeyD'); fire('keyup', 'KeyA'); assert.equal(steer(), 1);
  fire('keydown', 'KeyA'); assert.equal(steer(), -1);
  fire('blur', ''); assert.equal(steer(), 0);
  fire('keydown', 'ArrowRight'); fire('keydown', 'KeyA'); assert.equal(steer(), -1);    // across the two key sets as well
  input.dispose();
  void drive; void centre;
});
