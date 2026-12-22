// scripts/tests/shaderSafety.test.mjs — the Metal NaN rule for GLSL in source strings.
//
// On a multisampled target the pixel-centre sample of an edge pixel can read a varying slightly outside its vertex
// range, so an expression like `1.0 - vT` can go a hair negative where every vertex kept it at 0 — and GLSL pow with a
// negative base is undefined: NaN on Metal (ANGLE). One NaN pixel under AdditiveBlending poisons the half-float scene
// buffer, the bloom mip chain smears it, and the whole frame turns black (the Apple-silicon black-screen-on-throttle
// bug). The rule: a pow() base of the shape `1.0 - x` must be wrapped in max(..., 0.0) or clamp().
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'src');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('no GLSL pow() with an unguarded "1.0 - ..." base anywhere in src', () => {
  const bad = [];
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    // Math.pow is JS and checked by the runtime; this rule is for GLSL pow( in shader strings.
    // `1.0 - clamp(x, 0.0, 1.0)` cannot go negative; `1.0 - abs(dot(a, b))` can (fp drift past 1), so abs is not exempt.
    const hits = [...text.matchAll(/(?<!Math\.)pow\s*\(\s*1\.0\s*-(?!\s*clamp\s*\()/g)];
    for (const m of hits) {
      const line = text.slice(0, m.index).split('\n').length;
      bad.push(`${file.slice(SRC.length + 1)}:${line}`);
    }
  }
  assert.deepEqual(bad, [], `pow(1.0 - ...) without max(..., 0.0): ${bad.join(', ')}`);
});
