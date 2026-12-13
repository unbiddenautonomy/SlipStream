// scripts/validate.mjs — whole-catalog and statistical checks (Stage 1, 07 section 7.3).
//
//   node scripts/validate.mjs                    every check that exists so far, default sample
//   node scripts/validate.mjs --only=golden,laps only the named checks
//   node scripts/validate.mjs --full             races on all 120 tracks instead of every 4th
//   node scripts/validate.mjs --accept           also the 480-recipe generator acceptance run
//   node scripts/validate.mjs --verbose          per-track lines
//   node scripts/validate.mjs --only=race-fast --speedScale=1.5
//
// Each check prints `name  PASS|FAIL  summary  (seconds)` and a metric table. Exit code 1 if any hard or soft
// limit is broken. Report-only metrics never fail.

// ---------------------------------------------------------------------------------------------------------------
// Limits. Every limit lives here, so a changed limit is visible in a diff.
// class: 'hard' (invariant), 'soft' (band around measured or designed behaviour), 'report' (never fails)
// ---------------------------------------------------------------------------------------------------------------
export const LIMITS = Object.freeze({});

// ---------------------------------------------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------------------------------------------
function parseFlags(argv) {
  const flags = { only: null, full: false, accept: false, verbose: false, speedScale: null };
  for (const arg of argv) {
    const [k, v] = arg.replace(/^--/, '').split('=');
    if (k === 'only') flags.only = new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
    else if (k === 'full') flags.full = true;
    else if (k === 'accept') flags.accept = true;
    else if (k === 'verbose') flags.verbose = true;
    else if (k === 'speedScale') flags.speedScale = Number(v);
    else throw new Error(`validate: unknown flag ${arg}`);
  }
  return flags;
}

// ---------------------------------------------------------------------------------------------------------------
// Metric helpers. A check returns { summary, metrics: [ {name, value, limit, cls, ref, ok} ] }.
// ---------------------------------------------------------------------------------------------------------------
export function metric(name, value, ok, limit, cls = 'hard', ref = '') {
  return { name, value, ok: cls === 'report' ? true : !!ok, limit: limit ?? '', cls, ref };
}
const fmtVal = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toPrecision(4)) : String(v));

// ---------------------------------------------------------------------------------------------------------------
// Check registry. Order is the order of execution. `optIn` checks run only with their flag.
// ---------------------------------------------------------------------------------------------------------------
const CHECKS = [];
function register(name, run, opts = {}) { CHECKS.push({ name, run, optIn: opts.optIn || null }); }

// Shared context: the 120 catalog tracks are built once and shared by all checks.
const ctx = { flags: null, cache: new Map() };
export function shared(key, make) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, make());
  return ctx.cache.get(key);
}

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  ctx.flags = flags;
  let ran = 0, failed = 0;
  for (const c of CHECKS) {
    if (flags.only && !flags.only.has(c.name)) continue;
    if (!flags.only && c.optIn && !flags[c.optIn]) continue;
    const t0 = process.hrtime.bigint();
    let res;
    try { res = await c.run(ctx); } catch (err) {
      res = { summary: `threw: ${err && err.stack ? err.stack : err}`, metrics: [metric('no exception', 'threw', false, 'none')] };
    }
    const secs = Number(process.hrtime.bigint() - t0) / 1e9;
    const ok = res.metrics.every((m) => m.ok);
    ran++; if (!ok) failed++;
    console.log(`${c.name.padEnd(12)} ${ok ? 'PASS' : 'FAIL'}  ${res.summary}  (${secs.toFixed(1)} s)`);
    for (const m of res.metrics) {
      console.log(`    ${m.ok ? ' ' : '!'} ${m.name.padEnd(58)} ${fmtVal(m.value).padStart(12)}  limit ${String(m.limit).padEnd(16)} ${m.cls.padEnd(6)} ${m.ref ? 'ref ' + m.ref : ''}`);
    }
    if (res.lines && flags.verbose) for (const l of res.lines) console.log('      ' + l);
  }
  console.log(`validate: ${ran} checks, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main();
