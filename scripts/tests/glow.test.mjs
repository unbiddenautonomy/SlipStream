// The glow rule (Stage 2 prompt section 6.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Color, ShaderLib, MeshStandardMaterial } from 'three';
import { THEME_IDS, THEME_PALETTES } from '../../src/contracts.js';
import { LUMA, GLOW, RENDER_ORDER, BLOOM_GUARD_CAP, GUARD_FROM, luminance, glowColor, glowGain, bloomGuard } from '../../src/render/glow.js';

test('glow: glowColor reaches the asked luminance; glowGain scales an emissive map to it', () => {
  const hexes = [0xff0000, 0x00ff00, 0x0000ff, 0xffffff];
  for (const id of THEME_IDS) hexes.push(THEME_PALETTES[id].rail, THEME_PALETTES[id].hazardGlow);
  for (const hex of hexes) {
    for (const L of [0.3, 1.6]) {
      assert.ok(Math.abs(luminance(glowColor(hex, L)) - L) < 1e-6, `glowColor ${hex.toString(16)} at ${L}`);
      assert.ok(Math.abs(glowGain(hex, L) * luminance(new Color(hex)) - L) < 1e-6, `glowGain ${hex.toString(16)} at ${L}`);
    }
  }
  const black = glowColor(0x000000, 1);
  assert.ok(Number.isFinite(black.r) && Number.isFinite(black.g) && Number.isFinite(black.b));
  const out = new Color();
  assert.equal(glowColor(0x22e0ff, 1, out), out, 'writes into out');
  assert.deepEqual([...LUMA], [0.2126729, 0.7151522, 0.0721750]);
});

test('glow: the bloom guard patches the standard shader line and throws without it', () => {
  assert.ok(BLOOM_GUARD_CAP < 0.85);
  assert.ok(ShaderLib.standard.fragmentShader.includes(GUARD_FROM), 'three still has the line the guard patches');
  const m = bloomGuard(new MeshStandardMaterial());
  const shader = { uniforms: {}, fragmentShader: ShaderLib.standard.fragmentShader };
  m.onBeforeCompile(shader);
  assert.ok(shader.fragmentShader.includes('uBloomGuard'));
  assert.ok(!shader.fragmentShader.includes(GUARD_FROM));
  assert.equal(shader.uniforms.uBloomGuard.value, BLOOM_GUARD_CAP);
  assert.equal(m.customProgramCacheKey(), 'bloomGuard');
  assert.throws(() => m.onBeforeCompile({ uniforms: {}, fragmentShader: 'void main() {}' }), /shader line not found/);
});

test('glow: every GLOW and RENDER_ORDER value is a finite number', () => {
  for (const [k, v] of Object.entries(GLOW)) assert.ok(typeof v === 'number' && Number.isFinite(v), `GLOW.${k}`);
  for (const [k, v] of Object.entries(RENDER_ORDER)) assert.ok(typeof v === 'number' && Number.isFinite(v), `RENDER_ORDER.${k}`);
  assert.ok(Object.isFrozen(GLOW) && Object.isFrozen(RENDER_ORDER));
});
