// src/render/pipeline.js — renderer, multisampled half-float target, EffectComposer with bloom, PMREM
// (Stage 2 prompt section 6.1).
//
//   scene -> RenderPass -> UnrealBloomPass -> OutputPass (tone mapping and sRGB) -> canvas
//
// The landing menu puts one more pass between the scene and the bloom (setFilm, filmPass.js). It reads the depth, so
// the target has a depth texture while it is there; a race draws without either.
//
// The canvas is created without antialiasing: the scene is drawn into the composer's own target, which canvas
// antialiasing never reaches. The multisampled half-float target smooths edges and carries values above 1 into the
// bloom pass. The quality level (quality.js) sets the pixel ratio and the sample count.
import { WebGLRenderer, WebGLRenderTarget, HalfFloatType, SRGBColorSpace, ACESFilmicToneMapping, Vector2, PMREMGenerator, DepthTexture, UnsignedIntType } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { profileFor, resolveQuality, effectivePixelRatio, effectiveSamples } from './quality.js';

export const BLOOM = Object.freeze({ threshold: 0.85, strength: 0.4, radius: 0.3 });

/**
 * @param {{canvas?: HTMLCanvasElement, parent?: HTMLElement, quality?: string, phone?: boolean}} [opts]  With `canvas` the
 *   renderer draws into it; otherwise it makes one and appends it to `parent`. `phone`: a touch device's profiles (quality.js).
 *   setScale(k) draws at k times the level's pixel ratio (a phone's automatic resolution).
 *   setFilm(pass | null, { budget, samples }) puts a film pass in or takes it out; `budget` caps the drawn pixels while it is in,
 *   and `samples` is the least multisampling.
 */
export function createPipeline({ canvas = undefined, parent = document.body, quality = 'MEDIUM', phone = false } = {}) {
  let level = resolveQuality(quality), profile = profileFor(level, phone), scale = 1;
  let cssW = Math.max(1, window.innerWidth), cssH = Math.max(1, window.innerHeight);

  const renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  if (!canvas) parent.appendChild(renderer.domElement);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.info.autoReset = false;                     // reset once per frame in render(), so the counters hold the whole frame

  let pr = effectivePixelRatio(profile, window.devicePixelRatio || 1, cssW, cssH);
  renderer.setPixelRatio(pr); renderer.setSize(cssW, cssH, false);
  let w = Math.floor(cssW * pr), h = Math.floor(cssH * pr);
  let samples = Math.min(effectiveSamples(profile, w * h), renderer.capabilities.maxSamples);
  let film = null, filmBudget = Infinity, filmSamples = 0;
  const newTarget = () => new WebGLRenderTarget(w, h, { type: HalfFloatType, samples, depthTexture: film ? new DepthTexture(w, h, UnsignedIntType) : null });
  let target = newTarget();
  const composer = new EffectComposer(renderer, target);
  composer.setPixelRatio(pr); composer.setSize(cssW, cssH);          // before addPass: the composer then sizes each pass
  const renderPass = new RenderPass(null, null);
  const bloom = new UnrealBloomPass(new Vector2(cssW, cssH), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
  const output = new OutputPass();
  composer.addPass(renderPass); composer.addPass(bloom); composer.addPass(output);

  /** Recompute the pixel ratio and the samples; replace the target when the sample count changes, or a film pass comes or goes. */
  function apply() {
    const p = film && filmBudget < profile.pixelBudget ? { ...profile, pixelBudget: filmBudget } : profile;
    pr = effectivePixelRatio(p, window.devicePixelRatio || 1, cssW, cssH, scale);
    w = Math.floor(cssW * pr); h = Math.floor(cssH * pr);
    const want = Math.min(Math.max(effectiveSamples(profile, w * h), film ? filmSamples : 0), renderer.capabilities.maxSamples);
    if (want !== samples || !!target.depthTexture !== !!film) {      // a render target does not pick up a new sample count from setSize
      samples = want;
      target = newTarget();
      composer.reset(target);                          // disposes the two old buffers, keeps this one and clones it
    }
    renderer.setPixelRatio(pr); renderer.setSize(cssW, cssH, false);
    composer.setPixelRatio(pr); composer.setSize(cssW, cssH);
  }

  return {
    renderer,
    get quality() { return level; },
    get profile() { return profile; },
    setQuality(next) { level = resolveQuality(next); profile = profileFor(level, phone); apply(); },
    setScale(k) { if (k !== scale) { scale = k; apply(); } },
    setFilm(pass, { budget = Infinity, samples = 0 } = {}) {
      if (pass === film) return;
      if (film) composer.removePass(film);
      film = pass; filmBudget = budget; filmSamples = samples;
      apply();
      if (film) composer.insertPass(film, 1);
    },
    setSize(width, height) { cssW = Math.max(1, width); cssH = Math.max(1, height); apply(); },
    /** One frame through the composer. */
    render(scene, camera, dt) {
      renderer.info.reset();
      renderPass.scene = scene; renderPass.camera = camera;
      composer.render(dt);
    },
    /** Builds every program of the scene for the composer's target, so that no shader compiles during a race. */
    compile(scene, camera) {
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(composer.readBuffer);
      renderer.compile(scene, camera);
      renderer.setRenderTarget(prev);
    },
    /** A PMREM environment of `envScene`. The caller disposes the returned render target. */
    makeEnvironment(envScene, sigma = 0.03) {
      const g = new PMREMGenerator(renderer);
      const rt = g.fromScene(envScene, sigma, 0.1, 100);
      g.dispose();
      return rt;
    },
    setBloomStrength(v) { bloom.strength = Math.max(0, Math.min(3, +v || 0)); bloom.enabled = bloom.strength > 0; },
    getBloomStrength() { return bloom.strength; },
    /** For the debug overlay: the whole frame's draw calls and triangles (scene and passes). */
    info() {
      const r = renderer.info.render;
      return { quality: level, pixelRatio: pr, scale, samples, width: w, height: h, calls: r.calls, triangles: r.triangles };
    },
    dispose() {
      bloom.dispose(); output.dispose(); composer.dispose();
      renderer.dispose();
    },
  };
}
