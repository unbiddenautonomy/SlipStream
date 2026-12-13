// src/main.js — composition root (plan 06 section 6.1). The only module that knows every layer.
// Slice 5: a track viewer. ?track=<recipe id> | ?seed=<text>&theme=<id>&tier=<0-3> | ?verify=1; [ and ] step the catalog.
import { ACESFilmicToneMapping, Color, PerspectiveCamera, SRGBColorSpace, WebGLRenderer } from 'three';
import { DIFFICULTY_TIERS, THEME_IDS, createStageHooks, createThemeHooks } from './contracts.js';
import { buildCatalog, getRecipe, makeRandomRecipe, seedFromText } from './tracks/catalog.js';
import { buildTrack } from './engine/trackGrammar.js';
import { createDebugScene } from './render/debugScene.js';
import { createCameraRig } from './render/cameraRig.js';

const canvas = document.getElementById('view');
const ui = document.getElementById('ui');
const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const debugScene = createDebugScene();
const scene = debugScene.scene;
scene.background = new Color(0x05070d);
const camera = new PerspectiveCamera(68, 1, 0.3, 6000);
const cameraRig = createCameraRig(camera);

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const params = new URLSearchParams(window.location.search);
const infoLine = document.createElement('div');
infoLine.className = 'info-line';
ui.appendChild(infoLine);

const state = { track: null, race: null, hooks: null, recipe: null, previewTime: 0 };
if (import.meta.env.DEV) window.__slipstream = Object.assign(state, { camera, cameraRig, debugScene, renderer });

function recipeFromUrl() {
  if (params.has('seed')) {
    const theme = THEME_IDS.includes(params.get('theme')) ? params.get('theme') : 'cyber_grid';
    const tier = Math.max(0, Math.min(3, Math.floor(Number(params.get('tier') ?? 1)) || 0));
    return makeRandomRecipe(theme, tier, seedFromText(params.get('seed')));
  }
  return getRecipe(params.get('track') || 'cyber_grid-novice-01') || getRecipe('cyber_grid-novice-01');
}

function showTrack(recipe) {
  const track = buildTrack(recipe);
  if (track.error) { infoLine.textContent = `${recipe.id}: ${track.error} ${JSON.stringify(track.problems || track.reasons)}`; return; }
  if (state.hooks) debugScene.dispose();
  const hooks = createStageHooks({ theme: createThemeHooks(recipe.themeId) });
  debugScene.loadTrack(track, hooks);
  debugScene.setObstacles(track.obstacles);
  cameraRig.setMode('ORBIT');
  cameraRig.setOrbitTrack(track);
  state.track = track; state.hooks = hooks; state.recipe = recipe; state.previewTime = 0;
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  infoLine.textContent = `${recipe.name}  ·  ${DIFFICULTY_TIERS[recipe.tier]}  ·  ${track.length.toFixed(0)} m  ·  attempt ${track.attempt}  ·  geometryHash ${hex(track.geometryHash)}  ·  exactHash ${track.exactHash}  ·  ${recipe.id}`;
}

function stepCatalog(dir) {
  const cat = buildCatalog();
  const i = state.recipe ? cat.findIndex((r) => r.id === state.recipe.id) : -1;
  showTrack(cat[(i + dir + cat.length) % cat.length]);
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'BracketRight') stepCatalog(1);
  else if (e.code === 'BracketLeft') stepCatalog(-1);
});

showTrack(recipeFromUrl());

if (params.get('verify') === '1') {
  const verifyLine = document.createElement('div');
  verifyLine.className = 'info-line';
  verifyLine.style.bottom = '34px';
  verifyLine.textContent = 'verify: running…';
  ui.appendChild(verifyLine);
  import('./dev/verifyCatalog.js').then(async ({ verifyCatalog }) => {
    const r = await verifyCatalog((n, total) => { verifyLine.textContent = `verify: ${n} / ${total}…`; });
    verifyLine.textContent = `verify: ${r.matched} / ${r.total} match, ${r.fairness} fairness violations` + (r.mismatches.length ? `\n${r.mismatches.slice(0, 5).join('\n')}` : '');
    console.info(`[slipstream] verify ${r.matched}/${r.total} match`, r);
  });
}

let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  state.previewTime += dt;
  debugScene.setStudioTime(state.previewTime);
  debugScene.update(null, null, dt);
  cameraRig.update(null, dt);
  if (state.hooks) state.hooks.theme.update(dt, { time: state.previewTime, player: null });
  renderer.render(scene, camera);
});
