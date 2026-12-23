// scripts/curate.mjs — `npm run curate [-- --write]`: the only sanctioned way to change the golden fixture
// (plan 04 section 4.6; reference run-curate.mjs).
//
// Rebuilds the catalog with CURATED_OVERRIDES of src/tracks/catalog.js, puts every replaced slot through the gates the
// generated catalog passed (checkCuratedTrack), proves that nothing else moved (untouched slots are copied, renamed only
// when the per-theme name de-duplication moved), and with --write and OK rewrites exactly those fixture entries.
//   node scripts/curate.mjs [--write] [--fixture=<path>]
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CURATED_OVERRIDES } from '../src/tracks/catalog.js';
import { curate, curateSummary } from '../src/tracks/curation.js';

export const FIXTURE = fileURLToPath(new URL('./golden/catalog.v2.json', import.meta.url));

/** Run the curate pass on a fixture file. Returns the curate result with `summary` and `wrote`. */
export function runCurate({ fixturePath = FIXTURE, overrides = CURATED_OVERRIDES, write = false, log = console.log } = {}) {
  const golden = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const res = curate(golden, overrides);
  for (const c of res.changed) { log(`${c.id}: ${c.report}`); for (const p of c.problems) log(`   FAIL ${p}`); }
  if (res.renamed.length) log(`renamed only (name de-duplication moved): ${res.renamed.join(', ')}`);
  for (const d of res.drift) log(`FAIL ${d}`);
  const summary = curateSummary(res, golden.tracks.length);
  log(summary);
  let wrote = false;
  if (write && res.ok && (res.changed.length || res.renamed.length)) {
    fs.writeFileSync(fixturePath, JSON.stringify({ grammarVersion: golden.grammarVersion, masterSeed: golden.masterSeed, tracks: res.tracks }, null, 1));
    log(`wrote ${fixturePath}`);
    wrote = true;
  }
  return { ...res, summary, wrote };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const fixture = process.argv.find((a) => a.startsWith('--fixture='));
  const res = runCurate({ write: process.argv.includes('--write'), fixturePath: fixture ? fixture.slice(10) : FIXTURE });
  process.exitCode = res.ok ? 0 : 1;
}
