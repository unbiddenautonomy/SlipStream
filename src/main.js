// src/main.js — composition root (plan 06 section 6.1). The only module that knows every layer.
//
// App states: title -> race <-> paused -> results -> title. The landing menu (titleScreen.js over showRace.js) is the front
// door; it leads to a race on the last track, the Track Studio ('studio'), the garage, the cups, the daily race and the
// settings. A race and the garage return to where they were opened from (state.home: 'title' or 'studio').
//   no track or seed                                             the landing menu
//   ?track=<recipe id> | ?seed=<text>&theme=<id>&tier=<0-3>     race that track at once; Quit or results lead to the Studio
//   ?view=1 | ?verify=1                                          open the Studio on it instead (verify: the in-browser golden check)
//   ?curate=1                                                    the Studio with its curation panel (04 section 4.6)
//   race: mode=speed|combat laps=1..99 rivals=0..7 skill=0..1 raceSeed=<int> autopilot=1 cam=chase|fp
//         speedScale=0.7..1.5 roadWidth=0.8..1.2 obstacles=0..1.3 hops=0 reducedMotion=1   (mode, laps, rivals and
//         skill apply to a race from the URL; the Studio's own choices apply to its races)
//   quality=low|medium|high                                      render quality for this page (V cycles and stores it)
//   road=asphalt|neon                                            road skin for this page (the settings screen stores it)
//   touch=1 | touch=0                                            show the phone controls and layout on a computer, or never
//   debug=1                                                      Stage 1's flat debug scene, bloom off (the Stage 2 world
//                                                                scene is the default)
//   artcheck=1                                                   the in-browser art check (src/dev/artCheck.js); it stops
//                                                                the frame loop and prints artcheck: PASS or FAIL
// Keys 1 to 4 show the track in another theme's look and 0 returns to its own (world scene; not stored, music unchanged).
// Settings, best laps and ghosts live in storage.js (04 section 4.3); a URL parameter overrides a stored setting for
// this page only. Without raceSeed each race takes the next settings.raceCounter, so repeat races vary.
// Sound (audio.js, 06 sections 6.8 and 6.9) starts on the first key or pointer press; M mutes everything, N switches
// the music; the volumes are set on the settings screen. The menus play the next track's song (audio.menu) and short sounds (audio.ui).
import { Color, PerspectiveCamera, Vector3 } from 'three';
import {
  THEME_IDS, DIFFICULTY_TIERS, FIXED_DT, MAX_SUBSTEPS, createStageHooks, createThemeHooks, createRaceConfig,
  createInputState, createVehicleSpec, createJetSpec, validateVehicleSpec, deltaT, wrap01, STORAGE_KEYS, KEYMAP, createTrackFrame,
} from './contracts.js';
import { getRecipe as getCarRecipe, makeRandomRecipe, seedFromText, recordKey } from './tracks/catalog.js';
import { buildCourse, getJetRecipe } from './tracks/jetCourses.js';
import { createMetaGame } from './meta/metaGame.js';
import { medalTimes, priceOf, medalFor, SHOP } from './meta/progression.js';
import { officialKey } from './meta/officialTracks.js';
import { dayKeyOf, msToNextDay, trackTag } from './meta/dailyChallenge.js';
import { shortRoll } from './render/jetPose.js';
import { createPhotoMode } from './render/photoMode.js';
import { jetToWorld } from './engine/jetPhysics.js';
import { surfaceBasis } from './engine/trackProfile.js';
import { createRace } from './engine/race.js';
import { isStandard, optionsLine, optionValue, roadVariant, sameRoad } from './engine/roadOptions.js';
import { activeObstacles } from './engine/obstacles.js';
import { storage, loadSettings, saveSettings, loadBest, recordBest } from './engine/storage.js';
import { loadGhost, storeGhostLap, touchGhostIndex } from './engine/ghost.js';
import { createAudio } from './engine/audio.js';
import { createGarageHooks } from './garage/garageHooks.js';
import { loadCarFiles } from './garage/carFiles.js';
import { loadJetFiles } from './garage/jetFiles.js';
import { isJetLoadout } from './garage/jetLoadouts.js';
import { LIVERIES, rivalBasis } from './garage/loadouts.js';
import { twinsOf, settleGrid, paintChoices, repaint } from './garage/lookAlikes.js';
import { createAeroLabScene } from './garage/aeroLabScene.js';
import { createGarageUi } from './garage/garageUi.js';
import { createDebugScene } from './render/debugScene.js';
import { createWorldScene } from './render/worldScene.js';
import { loadModels, modelsUsedBy } from './render/modelKit.js';
import { FURNITURE_MODELS } from './render/roadFurniture.js';
import { coverModels } from './render/groundCover.js';
import { OBSTACLE_PIECES } from './render/obstacleModels.js';
import { createPipeline } from './render/pipeline.js';
import { createThemeManager, THEME_DEFS } from './themes/themeManager.js';
import { resolveQuality, nextQuality, createResolutionState, resolutionStep } from './render/quality.js';
import { resolveRoadSkin } from './render/roadSkins.js';
import { createCameraRig } from './render/cameraRig.js';
import { createGateMark } from './render/gateMark.js';
import { createInput } from './ui/input.js';
import { createDevice, startsAsTouch } from './ui/device.js';
import { viewSize, watchViewport } from './ui/viewport.js';
import { createHaptics, hapticFor, hapticForContact, HAPTIC } from './ui/haptics.js';
import { createFeel, hitFeel, felt } from './engine/hitFeel.js';
import { createTouchControls } from './ui/touchControls.js';
import { createTilt } from './ui/tilt.js';
import { createControlsCard } from './ui/controlsCard.js';
import { createPaintCard } from './ui/paintCard.js';
import { createHud, pauseItems, resultItems, formatTime } from './ui/hud.js';
import { needsHold, holdCount, holdStep } from './ui/resumeHold.js';
import { createCupsScreen, createDailyCard, createChallengeBanner } from './ui/metaScreens.js';
import { buildShareLink, buildQrPlan, codeFromInput, createSharePanel } from './ui/shareLink.js';
import { decodeShare, ghostRecordFromShare } from './meta/shareCodec.js';
import { shareCatalog } from './meta/officialTracks.js';
import { CUPS, TROPHY_IDS } from './meta/cups.js';
import { resolveDaily, dailyChallenge, dailyView, raceOffer } from './meta/dailyChallenge.js';
import { createTrackStudio, vehicleOf } from './ui/trackStudio.js';
import { createShowRace, SHOW } from './render/showRace.js';
import { createCinema } from './render/cinema.js';
import { newPose, poseOf, lerpPose } from './render/raceView.js';
import { createPostcards } from './render/postcards.js';
import { trackOutline } from './ui/trackOutline.js';
import { createTitleScreen } from './ui/titleScreen.js';
import { createWipe } from './ui/wipe.js';
import { createSettingsScreen } from './ui/settingsScreen.js';
import { createBootScreen } from './ui/bootScreen.js';
import { menuLines, bestTrophy } from './ui/menuLines.js';

watchViewport();                                               // before every other resize listener
const boot = createBootScreen();
const canvas = document.getElementById('view');
const ui = document.getElementById('ui');
const params = new URLSearchParams(window.location.search);
const settings = loadSettings();
// Stage 2 setting `quality` (default MEDIUM). storage.js is engine code and keeps only Stage 1 fields, so the stored
// value is read here (Stage 2 prompt section 5.6). `?quality=` applies to this page only and is never stored.
// A phone that has never chosen starts on LOW, which is sharp there (quality.js PHONE_LOW); a stored choice always wins.
const phone = startsAsTouch(params.get('touch'));
{ const raw = storage.get(STORAGE_KEYS.settings, null); settings.quality = raw && raw.quality ? resolveQuality(raw.quality) : phone ? 'LOW' : resolveQuality(null); settings.roadSkin = resolveRoadSkin(raw && raw.roadSkin); }
// Renderer, MSAA target, composer with bloom (render/pipeline.js).
const pipeline = createPipeline({ canvas, quality: resolveQuality(params.get('quality') ?? settings.quality), phone });
// a phone drops the picture when the game waits in the background: the race stops, and a tap loads the page again
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); pause(); device.showReload(); });
const renderer = pipeline.renderer;
const camera = new PerspectiveCamera(68, 1, 0.3, 6000);

// The scene (Stage 2 prompt 6.15 item 2): the world scene with the theme manager, or Stage 1's debug scene with the
// contract's no-op theme hooks. The debug scene's flat colours are not set by luminance, so bloom is off while it draws.
const useWorld = params.get('debug') !== '1';
// The modelled environment kit (render/modelKit.js): fetched before the first world is built, so no theme builds without
// its pieces. A file that is missing or slow only leaves its pieces out (the scenery falls back to what it has).
// The cars load beside it: the landing menu shows the player's own, so the loading screen waits for them too (carsIn below).
const cars = useWorld ? Promise.all([loadCarFiles(), loadJetFiles()]) : Promise.resolve();
if (useWorld) await Promise.race([loadModels(modelsUsedBy([...Object.values(THEME_DEFS).map((d) => d.scenery), ...Object.values(THEME_DEFS).map((d) => ({ models: coverModels(d.cover) })), { models: [...FURNITURE_MODELS, ...OBSTACLE_PIECES] }]), undefined, (done, of) => boot.progress(0.08 + 0.72 * (done / of))).catch(() => null), new Promise((done) => setTimeout(done, 8000))]);
const themes = useWorld ? createThemeManager({ pipeline }) : null;
if (themes) themes.setRoadSkin(params.get('road') ?? settings.roadSkin);
const scene = useWorld ? createWorldScene({ pipeline, themes, camera }) : createDebugScene();
if (!useWorld) { pipeline.setBloomStrength(0); scene.scene.background = new Color(0x05070d); }
const cameraRig = createCameraRig(camera);
const gateMark = createGateMark(camera);              // where the player's next gate stands on the screen
/** 6.15 item 7: in first person the world scene hides the player's car and shows the cockpit visor, whose band replaces
 *  the DOM speed, Flow, Capacitor and weapon readouts (the Studio's orbit camera never is first person). */
const FP_READOUTS = ['speed', 'flow', 'capacitor', 'weapon'];
const applyFirstPerson = () => {
  const fp = !inMenu() && state.app !== 'photo' && cameraRig.mode === 'FIRST_PERSON';   // Photo Mode draws the vehicle
  scene.setFirstPerson?.(fp);
  for (const name of FP_READOUTS) { if (fp && useWorld) hud.hide(name); else hud.show(name); }
};

// In the Studio the preview is centred in the space right of the 340 px panel and above the stats strip. On a phone the
// panel is the left half, with RACE at the top of the right one and the strip at its foot (mobile.css).
const STUDIO = { panel: 340, top: 0, strip: 76 }, STUDIO_PHONE = { panel: 0.5, top: 60, strip: 96 };
let offsetOn = null;
function previewOffset(on) {
  if (on === offsetOn) return;
  offsetOn = on;
  const { w, h } = viewSize(), phone = document.documentElement.classList.contains('compact');
  const panel = phone ? STUDIO_PHONE.panel * w : STUDIO.panel, { top, strip } = phone ? STUDIO_PHONE : STUDIO;
  if (on && (phone || w > 2 * panel) && h > (phone ? 1.4 : 2) * (top + strip)) {
    // the camera's image, at the window's aspect, scaled down to fit the free area and centred on it: what the whole
    // window showed now shows there (the window shows virtual pixels offset..offset + size)
    const k = Math.min((w - panel) / w, (h - top - strip) / h), vw = k * w, vh = k * h;
    camera.setViewOffset(vw, vh, vw / 2 - (w + panel) / 2, vh / 2 - (h + top - strip) / 2, w, h);
  } else camera.clearViewOffset();
}
function resize() {
  const { w, h } = viewSize();
  pipeline.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const on = offsetOn; offsetOn = null; if (on !== null) previewOffset(on);
}
window.addEventListener('resize', resize);
resize();

const infoLine = document.createElement('div');
infoLine.className = 'info-line';
ui.appendChild(infoLine);

const state = { track: null, race: null, hooks: null, recipe: null, picked: null, previewTime: 0, app: 'studio', home: 'studio', show: null, trackKey: '', standard: false, raceKind: 'studio', look: null, garageView: null, raceMeta: null, raceSpec: null, resultsData: null };
/** The landing menu or the Studio: no race is there to leave. */
const inMenu = () => state.app === 'studio' || state.app === 'title';
const input = createInput(window, navigator);
// The phone (mobile plan): device.js decides which layout shows, touchControls.js feeds the same input as the keys. Made
// before the HUD, so the menus lie on top of the controls.
const device = createDevice({ root: ui, force: params.get('touch'), onFinger: () => input.useDevice('touch'), onPortrait: () => pause() });
if (device.isTouchDevice) input.useDevice('touch');
// Tilt mode: the phone steers. Without a sensor, or when the player says no to it, the stick comes back.
let controlNote = '';
const tilt = createTilt({ onFail: (why) => {
  controlNote = why === 'refused' ? 'Tilt needs access to motion. To be asked again, close the browser, open the game and choose Tilt.' : 'Tilt needs a motion sensor and an HTTPS address.';
  hud.toast(why === 'refused' ? 'NO MOTION ACCESS: TOUCH' : 'NO MOTION SENSOR: TOUCH');
  setControls({ controlMode: 'touch' }); settingsScreen.refresh();
  if (state.app === 'paused') hud.show('pause', { index: loop.menuIndex, jet: isJetRace(), settings });
} });
const haptics = createHaptics(settings);
const touchControls = createTouchControls(ui, { input, tilt, settings, onPress: () => haptics.pulse(HAPTIC.tap) });
const autoRes = { state: createResolutionState(), fps: 60 };   // a phone's automatic resolution, per race
/** A change of the phone's controls, from the settings or the pause menu (inside the tap, where iOS may ask). */
function setControls(change) {
  Object.assign(settings, change); saveSettings(settings);
  if (settings.controlMode === 'tilt') { controlNote = ''; tilt.start(); } else tilt.stop();
}
const controlsCard = createControlsCard(ui), paintCard = createPaintCard(ui);
const hud = createHud(ui, { onMenu: (menu, item) => menuPick(menu, item), isTouch: () => input.lastDevice === 'touch' });
const audio = createAudio();
// Stage 5 (prompt 7.2): Photo Mode, a freeze-frame of the race with a camera of its own. The simulation is not stepped
// while it is open, the scene and the theme run at dt 0 and the race camera is left where it was.
const photo = createPhotoMode({
  pipeline, canvas: renderer.domElement, parent: ui, input,
  onLeave: () => leavePhoto(),
  onHud: (hidden) => hud.setConcealed(hidden),
});
photo.setRenderer(() => pipeline.render(scene.scene, photo.camera, 0));
let photoFrom = 'paused';
// Stage 5 (prompt 8.1): the progression. Medals are stored and paid only on the 150 official pairs: the catalog circuits
// as a car and the Jet-Extreme courses as a jet. The clock is read here, never under src/meta/.
const meta = createMetaGame({ storage, today: () => dayKeyOf(new Date()), officialKey, shop: SHOP.open, onChange: () => refreshMetaUi() });
const isUnlocked = (kind, id) => meta.hooks.isUnlocked(kind, id);
const garage = createGarageHooks({ storage, isUnlocked });
// Chassis saved as model files. Where one is missing or late its generated stand-in is shown; the menu and an open garage
// swap to it at once, a race that is running keeps the car it has.
let carsIn = !useWorld;
cars.then(() => { if (state.garageView) state.garageView.scene.refresh(); }).finally(() => { carsIn = true; });
setTimeout(() => { carsIn = true; }, 8000);
/** Redraw what shows the progression (credits, medals, prices). Filled in by the screens as they are created. */
const metaViews = new Set();
function refreshMetaUi() { for (const f of metaViews) f(); }
// two tabs, one save (critique item 11): another tab wrote the progression, read it again (nothing is written)
window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEYS.progression) meta.reload(); });
/** Hand the stored sound settings to the synthesizer. */
function applySound() {
  audio.setMuted(settings.muted); audio.setVolume(settings.volume);
  audio.setMusic(settings.music); audio.setMusicVolume(settings.musicVolume);
}
applySound();
// Stage 4: ?vehicle=car|jet sets the Studio's Car | Jet switch for this page (stored with the next settings change)
if (['car', 'jet'].includes(params.get('vehicle'))) settings.vehicle = params.get('vehicle');
input.setDoubleTap(settings.doubleTapRoll !== false);            // Stage 4: a double tap of a steer key rolls a jet
/** A jet setting changed (the Studio's jet options or the pause menu): apply what applies at once. Flight assist waits
 *  for the next race (the race's config holds it); invert pitch is read every step. */
function applyJetOption(key) {
  if (key === 'doubleTapRoll') input.setDoubleTap(settings.doubleTapRoll !== false);
  if (key === 'levelCamera') cameraRig.setLevelCamera(settings.levelCamera !== false);
  if (key === 'rollCamera' && !params.has('rollCamera')) cameraRig.setRollCamera(settings.rollCamera);
}
// browsers allow audio only after a user gesture, and a gamepad button is not one (01 item F6)
const unlockAudio = () => audio.unlock();
window.addEventListener('keydown', unlockAudio, true);
window.addEventListener('pointerdown', unlockAudio, true);
// a finger is a user gesture for the browser only when it lifts, not when it lands
for (const type of ['pointerup', 'touchend', 'click']) window.addEventListener(type, unlockAudio, true);
// so is motion access on iOS: with Tilt chosen on an earlier visit, the first tap asks for it
const startTilt = () => { if (settings.controlMode === 'tilt' && device.isTouchDevice) tilt.start(); };
for (const type of ['touchend', 'click']) window.addEventListener(type, startTilt, true);
if (import.meta.env.DEV) window.__slipstream = Object.assign(state, { camera, cameraRig, scene, themes, renderer, pipeline, input, hud, audio, garage, meta, photo, timeScale: 1 });

/** A recipe by id: the 120 circuits, then the 30 Jet-Extreme courses (Stage 4). */
const getRecipe = (id) => getCarRecipe(id) || getJetRecipe(id);
/** The vehicle of the next race (Stage 4): a jet course takes a jet; any circuit takes the Studio's Car | Jet switch. */
const vehicleFor = (recipe) => vehicleOf(recipe, settings.vehicle);

function recipeFromUrl() {
  if (params.has('seed')) {
    const theme = THEME_IDS.includes(params.get('theme')) ? params.get('theme') : 'cyber_grid';
    const tier = Math.max(0, Math.min(3, Math.floor(Number(params.get('tier') ?? 1)) || 0));
    return makeRandomRecipe(theme, tier, seedFromText(params.get('seed')));
  }
  return getRecipe(params.get('track') || settings.lastRecipeId) || getRecipe('cyber_grid-novice-01');
}

/**
 * Show a built track in the preview (the Studio's showTrack): the scene, all its obstacles, the orbit camera.
 * `patch` (the art check's override test only) rewrites the theme hooks before the scene sees them.
 */
function showBuiltTrack(track, patch) {
  if (state.hooks && !useWorld) scene.dispose();       // the world scene disposes the previous track itself
  state.look = track.recipe.themeId;
  const hooks = createStageHooks({ theme: themes ? themes.hooksFor(state.look) : createThemeHooks(state.look), parts: garage.hooks, progression: meta.hooks });
  if (patch) hooks.theme = patch(hooks.theme);
  scene.loadTrack(track, hooks);
  scene.setObstacles(activeObstacles(track));         // the preview shows the rows that race (the row rules act at race time)
  scene.setFogScale?.(state.app === 'studio' ? 0.35 : 1);
  cameraRig.setMode('ORBIT');
  cameraRig.setOrbitTrack(track);
  state.track = track; state.hooks = hooks; state.recipe = track.recipe; state.previewTime = 0;
}

const studio = createTrackStudio(ui, {
  settings, storage, curateMode: params.get('curate') === '1',
  saveSettings: () => saveSettings(settings),
  showTrack: (track) => { showBuiltTrack(track); if (state.app === 'studio') state.picked = track.recipe; },
  testDrive: () => startRace('testDrive'),
  race: () => { if (sameRoad(state.track, raceOptions('studio'))) startRace('studio'); else withTrack(() => startRace('studio')); },
  back: () => backToTitle(),
  share: (recipe) => openShare(recipe, vehicleOf(recipe, settings.vehicle)),
  openCode: (text) => openCode(text),
  onApproved: (recipe) => { if (state.hooks) state.hooks.progression.onTrackApproved(recipe); },
  garage: () => openGarage(),
  onJetOptions: (key) => applyJetOption(key),
  meta: {                                             // Stage 5: credits, medals, the jet tiers
    credits: SHOP.open ? () => meta.getState().credits : null,
    medalOf: (key) => meta.medalOf(key),
    isUnlocked, priceOf,
    buy: (kind, id) => meta.buy(kind, id),
    notices: () => metaNotices(),
  },
});
metaViews.add(() => studio.refresh());

// ---------------------------------------------------------------------------------------------------------------
// The landing menu: its screen (titleScreen.js), the race behind it (showRace.js) and the settings screen over it
// ---------------------------------------------------------------------------------------------------------------
/**
 * The track RACE starts: the player's own last pick (in the Studio, or a race that was not a cup's, the daily or a
 * challenge), else the one from the visit before. A jet course that is still locked is passed over.
 */
function quickRecipe() {
  const open = (r) => !!r && (r.vehicle !== 'jet' || isUnlocked('track', r.id));
  return [state.picked, getRecipe(settings.lastRecipeId)].find(open) || getRecipe('cyber_grid-novice-01');
}
const title = createTitleScreen(ui, {
  view: () => { const recipe = quickRecipe(), best = loadBest(recordKey(recipe, vehicleFor(recipe))); return menuLines({
    recipe, track: state.track, settings, loadout: garage.getLoadout(), meta, touch: input.lastDevice === 'touch',
    shop: SHOP.open, best: best ? best.lapTime : null, toNextDay: msToNextDay(new Date()), quality: pipeline.quality, dailyWorld: pictured.daily,
  }); },
  onPick: (id) => { audio.ui('pick'); pickTitle(id); },
  onChoose: (id, byHand) => { if (byHand) audio.ui('move'); if (state.show) state.show.favour(id); },
  onBegin: () => { audio.ui('start'); audio.menu(state.track); input.clearEdges(); if (state.show) state.show.favour(title.chosen); setTimeout(pictureTitle, 500); },      // the tiles first, their pictures after
  bootLogo: document.querySelector('#boot .boot-logo'), still: () => calm(),
});
// Every other button of the menus makes a small sound too; a race has its own.
ui.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b && !b.closest('.title-screen') && state.app !== 'race') audio.ui('tick'); });
const wipe = createWipe(document.body, { still: () => calm() });
// the picture behind the landing menu gives way to the mouse a little
window.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || state.app !== 'title' || !state.show || calm()) return;
  const { w, h } = viewSize(); state.show.lean(2 * e.clientX / w - 1, 2 * e.clientY / h - 1);
});
metaViews.add(() => title.refresh());
const settingsScreen = createSettingsScreen(ui, {
  settings, saveSettings: () => saveSettings(settings), shop: SHOP.open,
  onSound: () => applySound(),
  quality: () => pipeline.quality, setQuality: (level) => applyQuality(level),
  setRoadSkin: (skin) => { settings.roadSkin = skin; saveSettings(settings); setRoadSkin(skin); },
  isTouch: () => device.isTouchDevice, setControls: (change) => setControls(change), controlNote: () => controlNote,
  canVibrate: haptics.can,
  homeHint: phone && !window.matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches && !navigator.standalone ? 'For a full screen without the browser\'s bars, add this page to your Home Screen from the browser\'s menu.' : '',
  notices: () => saveNotices(), baseSpeed,
  resetProgress: () => { storage.remove(STORAGE_KEYS.progression); meta.reload(); resanitizeLoadout(); },
  onOpen: () => { cupsScreen.close(); dailyCard.close(); coverTitle(); },
  onClose: () => uncoverTitle(),
});
metaViews.add(() => settingsScreen.refresh());
startTilt();                                           // here, because without a sensor it reports to the settings screen
const coverTitle = () => title.cover(true);
/** A screen over the landing menu closed: the menu has the keys again, unless another screen took its place. */
function uncoverTitle() {
  if (state.app !== 'title' || cupsScreen.isOpen() || dailyCard.isOpen() || settingsScreen.isOpen()) return;
  title.cover(false); title.refresh(); title.focus(); pictureTitle(); input.clearEdges();
}
function closeOverlays() { cupsScreen.close(); dailyCard.close(); settingsScreen.close(); sharePanel.close(); }
function pickTitle(id) {
  if (state.app !== 'title' || boot.shown || wipe.busy) return;
  input.clearEdges();
  if (id === 'cups') cupsScreen.open();
  else if (id === 'daily') openDaily();
  else if (id === 'settings') settingsScreen.open();
  else {
    closeOverlays();
    const recipe = quickRecipe(), built = state.track && state.recipe === recipe && (id !== 'race' || sameRoad(state.track, raceOptions('studio')));      // else the loading screen covers what follows
    if (id === 'garage') wipe.run(() => openGarage());
    else if (id === 'tracks') { if (built) wipe.run(() => toStudio(recipe)); else boot.cover('Tracks', () => toStudio(recipe)); }
    else if (built) wipe.run(() => startRace('studio'));
    else withTrack(() => startRace('studio'));
  }
}
/** Run `then` with the track loaded: the Studio's from there, else quickRecipe's. Building one blocks, so the loading screen covers it. */
function withTrack(then) {
  const recipe = (state.home === 'studio' && state.recipe) || quickRecipe();
  if (state.track && state.recipe === recipe && sameRoad(state.track, raceOptions('studio'))) { then(); return; }
  boot.cover(recipe.name, () => {
    const track = buildCourse(recipe);
    if (track.error) { toStudio(recipe); return; }        // the Studio says what is wrong with it
    showBuiltTrack(roadVariant(track, raceOptions('studio'))); studio.adopt(track);
    then();
  });
}
// The picture behind the landing menu: a race on the track RACE starts (showRace.js), in the same world scene as every race.
let showCount = Math.floor(settings.raceCounter % 97);
const calm = () => params.get('reducedMotion') === '1' || settings.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function ensureShow() {
  if (state.show && !state.show.over) return state.show;
  if (!state.track) {
    const track = buildCourse(quickRecipe());
    if (track.error) { toStudio(quickRecipe()); return null; }        // the Studio says what is wrong with it
    showBuiltTrack(track); studio.adopt(track);
  }
  const n = showCount++, opts = { ...raceOptions('studio'), mode: 'speed', laps: 99, aiCount: 7, aiSkill: SHOW.skill, ghost: false, speedScale: 1 };
  state.show = createShowRace({ scene, camera, track: state.track, hooks: state.hooks, config: raceConfigFor(state.track, state.hooks, opts, n + 1), start: SHOW.starts[n % SHOW.starts.length], still: calm() });
  state.show.favour(title.chosen);
  return state.show;
}
// The menus' pictures (postcards.js), made one by one once the landing menu is up, not while it waits for a key (making one
// holds the page for a moment, and the key with it). A new car, a cup won or a new day changes them.
const postcards = useWorld ? createPostcards({ pipeline, carModel: (request) => garage.hooks.createShipModel(request) }) : null;
if (import.meta.env.DEV) state.postcards = postcards;
const pictured = { begun: false, screens: false, worlds: '', car: null, cups: '', daily: '' };
const copyOf = (c) => { if (!c) return null; const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d').drawImage(c, 0, 0); return k; };
/** A picture for a place of its own: a canvas can stand in one place only. */
const worldPicture = (id) => (postcards ? postcards.world(id).then(copyOf) : Promise.resolve(null));
const trophyPicture = (metal) => (postcards ? postcards.trophy(metal).then(copyOf) : Promise.resolve(null));
/** Every world and trophy as a CSS picture too, --pic-<id>, for the track list, the cups and the daily card (title.css). */
function pictureScreens() {
  const all = [...THEME_IDS.map((id) => [id, worldPicture(id)]), ...[...TROPHY_IDS, 'locked'].map((id) => [id, trophyPicture(id)])];
  for (const [id, made] of all) made.then((c) => c && c.toBlob((blob) => { if (blob) document.documentElement.style.setProperty(`--pic-${id}`, `url(${URL.createObjectURL(blob)})`); }));
}
function pictureTitle() {
  if (!postcards || !pictured.begun || title.starting) return;
  const car = garage.getLoadout();
  if (pictured.car !== car) { pictured.car = car; postcards.car(car).then((c) => { if (pictured.car === car) title.setPictures('garage', [c]); }); }
  const best = bestTrophy(meta.getState());
  if (pictured.cups !== best) { pictured.cups = best; trophyPicture(best).then((c) => title.setPictures('cups', [c])); }
  const { dayKey } = meta.daily(), theme = dailyCache.dayKey === dayKey && dailyCache.challenge ? dailyCache.challenge.themeId : dailyChallenge(dayKey, 0).themeId;
  if (pictured.daily !== theme) { pictured.daily = theme; worldPicture(theme).then((c) => title.setPictures('daily', [c])); }
  if (pictured.worlds !== theme) {                     // the other worlds in turn (the daily's hangs beside them), first the ones that are not behind the menu
    pictured.worlds = theme; const here = quickRecipe().themeId, list = [];
    for (const id of THEME_IDS.filter((t) => t !== theme).sort((a, b) => (a === here) - (b === here))) worldPicture(id).then((c) => { if (c && pictured.worlds === theme) { list.push(c); title.setPictures('tracks', list); } });
  }
  if (!pictured.screens) { pictured.screens = true; pictureScreens(); }
}
// The landing menu's race is drawn like a film (cinema.js): races and the Studio are not.
const cinema = useWorld ? createCinema({ pipeline, scene, phone }) : null;
if (import.meta.env.DEV) state.cinema = cinema;
/** The world scene and its camera are free again for the Studio or a race. */
function endShow() {
  if (cinema) cinema.off();
  if (!state.show) return;
  if (state.show.race.jetRace) scene.setJetRace?.(null);
  state.show = null; offsetOn = null; camera.clearViewOffset(); title.setFade(1);
}
let begun = false;                                     // the start (the logo alone, "press any key") is shown once per visit
/** To the landing menu, from anywhere. */
function toTitle() {
  if (!inMenu() && state.app !== 'garage') leaveRace();
  studio.close();
  state.app = state.home = 'title';
  applyFirstPerson();
  if (garageReturn) { garageReturn = false; openGarage(); return; }
  endShow(); autoRes.state = createResolutionState();
  title.open({ start: !begun && !calm() }); begun = true;
  if (!title.starting) audio.menu(state.track);
  pictureTitle();
  input.clearEdges();
}
/** The same, on a player's own way back: behind a wipe. */
const backToTitle = () => { audio.ui('back'); wipe.run(() => toTitle()); };
/** Back to the menu the race was started from. */
const toMenu = () => (state.home === 'title' ? toTitle() : toStudio());
const backToMenu = () => (state.home === 'title' ? backToTitle() : toStudio());

// ---------------------------------------------------------------------------------------------------------------
// Cups (Stage 5 prompt 8.1, 8.4): the cups screen over the Studio, and a cup race from meta.nextCupRace()
// ---------------------------------------------------------------------------------------------------------------
const cupsScreen = createCupsScreen(ui, {
  onOpen: () => { dailyCard.close(); settingsScreen.close(); coverTitle(); },
  state: () => meta.getState(), cupRun: () => meta.cupRun(), isUnlocked, shop: SHOP.open,
  trackName: (id) => (getRecipe(id) || { name: id }).name,
  defaultVehicle: () => (settings.vehicle === 'jet' ? 'jet' : 'car'),
  onStart: (id, opts) => { if (meta.startCup(id, opts)) runCupRace(); },
  onContinue: () => runCupRace(),
  onAbandon: () => meta.abandonCup(),
  onClose: () => uncoverTitle(),
});
metaViews.add(() => { if (cupsScreen.isOpen()) cupsScreen.refresh(); });
// ---------------------------------------------------------------------------------------------------------------
// The Daily Challenge (Stage 5 prompt 8.1, 8.4): the day's track is built once per day key; the clock is read when the
// card is drawn and when a race begins, never per frame
// ---------------------------------------------------------------------------------------------------------------
const dailyCache = { dayKey: '', challenge: null };
function todaysChallenge(dayKey) {
  if (dailyCache.dayKey !== dayKey) { dailyCache.dayKey = dayKey; dailyCache.challenge = resolveDaily(dayKey, (r) => buildCourse(r)); }
  return dailyCache.challenge;
}
function dailyCardView() {
  const d = meta.daily(), c = todaysChallenge(d.dayKey), held = dailyView(meta.getState(), d.dayKey).bounties;
  return {
    ...d, challenge: c, ticks: held,
    bountyTexts: c ? c.bounties.map((b) => b.text(raceOfferFor(c))) : [],
    themeName: c ? c.themeId.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : '',
    tag: c ? trackTag(c.track) : '',
  };
}
const raceOfferFor = (c) => raceOffer(c.track, c.laps, c.vehicle, 0);
const dailyCard = createDailyCard(ui, {
  onStart: () => startDaily(), onClose: () => uncoverTitle(), shop: SHOP.open,
  msLeft: () => msToNextDay(new Date()), onNewDay: () => redrawDaily(),
  // the daily's link opens as a challenge on that track, not as the receiver's daily (hardening prompt 5.3 e)
  onShare: () => { const c = shownDaily && shownDaily.challenge; if (c) openShare(c.track.recipe, c.vehicle, c.track); },
});
let shownDaily = null;                                // the card on screen: its day is the day its race is for
function openDaily() { cupsScreen.close(); settingsScreen.close(); coverTitle(); dailyCard.open((shownDaily = dailyCardView())); }
const redrawDaily = () => { if (dailyCard.isOpen()) dailyCard.show((shownDaily = dailyCardView())); };
metaViews.add(redrawDaily);
// a tab left open overnight shows the new day
document.addEventListener('visibilitychange', () => { if (!document.hidden) redrawDaily(); });
function startDaily() {
  const view = shownDaily, c = view && view.challenge;
  if (!c || !view.valid) { redrawDaily(); return; }
  dailyCard.close();
  if (!inMenu()) toMenu();
  showBuiltTrack(c.track); studio.adopt(c.track);
  state.raceSpec = {
    vehicle: c.vehicle, mode: c.mode, laps: c.laps, aiCount: c.aiCount, aiSkill: c.aiSkill, raceSeed: c.seed,
    speedScale: 1, crestHops: true, ghost: true, dayKey: c.dayKey, attempt: c.attempt,
  };
  startRace('daily');
}

// ---------------------------------------------------------------------------------------------------------------
// Sharing (Stage 5 prompt 8.2): the Share button builds a link (shareLink.js) and copies it; a #c= link received at
// boot or on hashchange opens the challenge banner. decodeShare and validateTrackRecipe are the only way in.
// ---------------------------------------------------------------------------------------------------------------
let shareTarget = null;
const sharePanel = createSharePanel(ui, {
  build: (includeGhost) => {
    const { recipe, vehicle } = shareTarget, stored = loadGhost(storage, recordKey(recipe, vehicle));
    const link = buildShareLink({ recipe, vehicle, ghost: includeGhost ? stored : null, base: location.origin + location.pathname });
    return { ...link, hasGhost: !!stored };
  },
  qr: (withLap) => {                                    // hardening pass: the QR code carries the track, or the track and the lap
    const { recipe, vehicle } = shareTarget, stored = withLap ? loadGhost(storage, recordKey(recipe, vehicle)) : null;
    return buildQrPlan({ recipe, vehicle, ghost: stored, base: location.origin + location.pathname, withLap });
  },
  fileTag: () => shareTarget.tag,
});
function openShare(recipe, vehicle, track = null) {
  if (!recipe) return;
  const t = track || (state.track && state.track.recipe === recipe ? state.track : null);
  shareTarget = { recipe, vehicle, tag: t ? trackTag(t) : '' };
  sharePanel.open();
}
/** "Open a code" (hardening prompt 5.3 d): the hash path does the rest, so decodeShare stays the only way in. */
function openCode(text) {
  const code = codeFromInput(text);
  if (!code) { infoLine.textContent = LINK_DAMAGED; return false; }
  if (location.hash === `#c=${code}`) readChallengeLink();      // the same code again: no hashchange
  else location.hash = `#c=${code}`;
  return true;
}

const challengeBanner = createChallengeBanner(ui, { onRace: () => { clearHash(); raceChallenge(); }, onDismiss: () => { clearHash(); state.challenge = null; } });
const clearHash = () => history.replaceState(null, '', location.pathname + location.search);
const LINK_DAMAGED = 'This challenge link is damaged or from another version';
/** Read a #c= link: the banner over the Studio preview of its track, or one line when it cannot be used. */
function readChallengeLink() {
  if (!location.hash.startsWith('#c=')) return false;
  const cat = shareCatalog(), d = decodeShare(location.hash, (i) => cat[i] || null);
  const track = d.ok ? buildCourse(d.recipe) : null;
  if (!d.ok || !track || track.error) { clearHash(); infoLine.textContent = LINK_DAMAGED; return false; }
  closeOverlays();
  toStudio(track.recipe, track);
  const lap = d.ghost ? d.ghost.lapTime : null;
  state.challenge = { recipe: d.recipe, vehicle: d.vehicle, track, ghost: d.ghost };
  challengeBanner.open({ trackName: track.recipe.name, vehicle: d.vehicle, lapTime: lap, lapTimeText: lap !== null ? formatTime(lap) : '', medal: lap !== null ? medalFor(lap, medalTimes(track, d.vehicle)) : -1 });
  return true;
}
window.addEventListener('hashchange', () => readChallengeLink());
/** A solo standard race of 3 laps on the received track, against the friend's ghost (never stored; a link unlocks nothing). */
function raceChallenge() {
  const c = state.challenge;
  if (!c) return;
  if (state.track !== c.track) { showBuiltTrack(c.track); studio.adopt(c.track); }
  state.raceSpec = {
    vehicle: c.vehicle, mode: 'speed', laps: 3, aiCount: 0, aiSkill: 0.6, raceSeed: null, speedScale: 1, crestHops: true, ghost: true,
    ghostRecord: c.ghost ? ghostRecordFromShare(c.ghost, c.track.length, c.vehicle, recordKey(c.recipe, c.vehicle)) : null,
  };
  startRace('challenge');
}

/** Load and start the next race of the cup in progress. A race left before its finish is run again with the same seeds. */
function runCupRace() {
  const r = meta.nextCupRace();
  if (!r) return;
  const recipe = getRecipe(r.trackId), track = recipe ? buildCourse(recipe) : { error: 'unknown track' };
  if (track.error) { infoLine.textContent = `${r.trackId}: ${track.error}`; return; }
  cupsScreen.close();
  if (!inMenu()) toMenu();
  showBuiltTrack(track); studio.adopt(track);
  state.raceSpec = {
    vehicle: r.vehicle, mode: r.mode, laps: r.laps, aiCount: r.aiCount, aiSkill: r.aiSkill,
    raceSeed: r.raceSeed, rivalSeed: r.rivalSeed, speedScale: 1, crestHops: true, ghost: false,
  };
  startRace('cup');
}
metaViews.add(() => { if (state.garageView) state.garageView.ui.refresh(); });
/** The lines the Studio shows about where progress is kept (critique item 12). */
function metaNotices() { return [...rulesNotice(), ...saveNotices()]; }
/** The player's own rules, as long as they are not the standard ones. */
function baseSpeed() { return (settings.vehicle === 'jet' ? createJetSpec() : createVehicleSpec()).topSpeed; }
function rulesNotice() { return isStandard(settings) ? [] : [`Your race rules: ${optionsLine(settings, baseSpeed())}. No medals or best laps with them.`]; }
function saveNotices() {
  if (meta.isNewerSave()) return ['Your progress was saved by a newer version of Slipstream: this session is not saved.'];
  if (!storage.isPersistent()) return ['Storage unavailable: progress will not be kept after this page closes.'];
  return [];
}
/** After the Sandbox goes off or progress is reset: a borrowed part, paint or glow falls back to the starter one. */
function resanitizeLoadout() {
  const fitted = garage.setLoadout(garage.getLoadout()), jet = garage.setJetLoadout(garage.getJetLoadout());
  const v = state.garageView;
  if (v) { v.ui.setLoadout(fitted); v.ui.setLoadout(jet); v.scene.show(shownBuild()); }
}

// ---------------------------------------------------------------------------------------------------------------
// The garage (Stage 3 prompt 6.15): its own scene, drawn instead of the world while state.app is 'garage'
// ---------------------------------------------------------------------------------------------------------------
let garageReturn = false, garageClock = 0;
/** The fitted build of the vehicle the garage shows: the car's, or the jet's (contract set 11). */
const shownBuild = () => (state.garageView && state.garageView.ui.state.vehicle === 'jet' ? garage.getJetLoadout() : garage.getLoadout());

function ensureGarageView() {
  if (state.garageView) return state.garageView;
  const base = createVehicleSpec();
  const lab = createAeroLabScene({ pipeline, kit: garage.kit('high'), jetKit: garage.jetKit('high'), reflect: pipeline.quality !== 'LOW', base });
  const panel = createGarageUi({
    parent: ui, loadout: garage.getLoadout(), jetLoadout: garage.getJetLoadout(), base, isUnlocked,
    keys: { back: [...KEYMAP.pause, ...KEYMAP.garage], test: ['KeyT'] },
    onPreview: (l) => lab.show(l || shownBuild()),
    onEquip: (l) => { const fitted = isJetLoadout(l) ? garage.setJetLoadout(l) : garage.setLoadout(l); panel.setLoadout(fitted); lab.show(fitted); },
    onVehicle: () => { lab.show(shownBuild()); const size = viewSize(); lab.setFrame(panel.freeRect(), size.w, size.h); },      // a jet's screen has no performance panel
    onMode: (m) => lab.setMode(m),
    onAction: (name) => {
      const jet = panel.state.vehicle === 'jet';
      if (name === 'back') leaveGarage();
      else if (name === 'test') { if (!jet) withTrack(() => { garageReturn = true; hideGarage(); startRace('testDrive'); }); }
      else if (name === 'reset') { const fitted = jet ? garage.resetJet() : garage.reset(); panel.setLoadout(fitted); lab.show(fitted); }
    },
    shop: !SHOP.open ? null : {                       // Stage 5: prices, Buy and the Sandbox switch
      priceOf, credits: () => meta.getState().credits, sandbox: () => meta.getState().sandbox,
      buy: (kind, id) => meta.buy(kind, id),
      setSandbox: (on) => { meta.setSandbox(on); if (!on) resanitizeLoadout(); },
    },
    onOrbit: (dx, dy) => lab.drag(dx, dy), onZoom: (f) => lab.zoom(f), onHold: (on) => lab.hold(on),
  });
  panel.root.classList.add('hidden');
  lab.setReducedMotion(params.get('reducedMotion') === '1' || settings.reducedMotion);
  return (state.garageView = { scene: lab, ui: panel, compiled: false });
}
function openGarage() {
  if (!inMenu()) return;
  const v = ensureGarageView();
  v.ui.setLoadout(garage.getLoadout()); v.ui.setLoadout(garage.getJetLoadout()); v.ui.setMode('off'); v.scene.setMode('off');
  v.ui.setVehicle(settings.vehicle === 'jet' ? 'jet' : 'car');      // the garage opens on the vehicle the player races
  v.scene.show(shownBuild());
  v.ui.root.classList.remove('hidden');
  studio.close(); title.close(); closeOverlays(); infoLine.classList.add('hidden');
  if (cinema) cinema.off();                            // the menu's film pass would blur the showroom: it only knows the menu's camera
  const size = viewSize();
  v.scene.setFrame(v.ui.freeRect(), size.w, size.h);     // freeRect measures the shown overlay
  if (!v.compiled) {
    // link every program of the garage before its first frame, the lab's hidden lines, arrows and heat skins included
    const hidden = [];
    // the lab builds its streamlines and tyre heat skins at the first lab mode: build them now (nothing shows at dt 0)
    v.scene.lab.setMode('tunnel'); v.scene.lab.update(0, 0, 0); v.scene.lab.setMode('off');
    v.scene.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    pipeline.compile(v.scene.scene, v.scene.camera);
    for (const o of hidden) o.visible = false;
    v.compiled = true;
  }
  v.ui.focus(); input.clearEdges();
  state.app = 'garage';
}
function hideGarage() { state.garageView.ui.root.classList.add('hidden'); }
/** Out of the garage by its button or key: behind a wipe, like the way in. */
function leaveGarage() { if (state.app === 'garage' && !wipe.busy) { audio.ui('back'); wipe.run(() => closeGarage()); } }
function closeGarage() {
  if (state.app !== 'garage') return;
  hideGarage(); input.clearEdges();
  infoLine.classList.remove('hidden');
  toMenu();
}
function disposeGarageView() {
  const v = state.garageView;
  if (v) { v.ui.dispose(); v.scene.dispose(); state.garageView = null; }
}
// after the first resize listener, which has already resized the pipeline
window.addEventListener('resize', () => {
  const v = state.garageView, { w, h } = viewSize();
  if (state.app === 'garage' && v) v.scene.setFrame(v.ui.freeRect(), w, h);
});

// ---------------------------------------------------------------------------------------------------------------
// Race setup (06 section 6.1; URL parameters of 07 slice 8; settings of 04 section 4.3)
// ---------------------------------------------------------------------------------------------------------------
/**
 * The options of a race of kind 'url' (started by ?track or ?seed), 'studio' (RACE) or 'testDrive' (a solo run of 99
 * laps with no ghost, 04 section 4.4). Mode, laps, rivals and skill come from the URL for a URL race and from the
 * Studio's settings otherwise, road width, top speed and obstacles from the settings screen; the developer parameters
 * (speedScale, roadWidth, obstacles, hops, break, autopilot, raceSeed) always apply.
 */
function raceOptions(kind) {
  // Stage 5: a cup, daily or challenge race takes its own options; of the URL's developer parameters only autopilot
  // applies (and then nothing is paid or recorded)
  if (SPEC_KINDS.includes(kind) && state.raceSpec) {
    return { ...state.raceSpec, autopilot: params.get('autopilot') === '1', flightAssist: params.get('assist') === '0' ? false : settings.flightAssist !== false };
  }
  const num = (k, def, lo, hi, int = false) => {
    if (kind !== 'url' && ['laps', 'rivals', 'skill'].includes(k)) return def;
    if (!params.has(k)) return def;
    let v = Number(params.get(k));
    if (!Number.isFinite(v)) return def;
    if (int) v = Math.round(v);
    return Math.max(lo, Math.min(hi, v));
  };
  const mode = kind === 'url' && params.has('mode') ? params.get('mode') : settings.mode;
  return {
    vehicle: vehicleFor(state.recipe),
    mode: mode === 'combat' ? 'combat' : 'speed',
    laps: kind === 'testDrive' ? 99 : num('laps', Math.max(1, Math.min(99, settings.laps)), 1, 99, true),
    aiCount: kind === 'testDrive' ? 0 : num('rivals', Math.max(0, Math.min(7, settings.aiCount)), 0, 7, true),
    aiSkill: num('skill', Math.max(0, Math.min(1, settings.aiSkill)), 0, 1),
    ghost: kind !== 'testDrive',
    raceSeed: num('raceSeed', null, 0, 0xffffffff, true),            // null: the next raceCounter
    speedScale: num('speedScale', optionValue('topSpeed', settings.topSpeed), 0.7, 1.5),
    roadWidth: num('roadWidth', settings.roadWidth, 0.8, 1.2), obstacles: num('obstacles', settings.obstacles, 0, 1.3),
    crestHops: params.get('hops') !== '0',
    autopilot: params.get('autopilot') === '1',
    flightAssist: params.get('assist') === '0' ? false : settings.flightAssist !== false,
  };
}
const SPEC_KINDS = ['cup', 'daily', 'challenge'];
const urlCam = params.get('cam') === 'fp' ? 'FIRST_PERSON' : params.get('cam') === 'chase' ? 'CHASE' : null;
let cameraMode = urlCam || (settings.cameraMode === 'FIRST_PERSON' ? 'FIRST_PERSON' : 'CHASE');
scene.setReducedMotion?.(params.get('reducedMotion') === '1' || settings.reducedMotion);
cameraRig.setReducedMotion(params.get('reducedMotion') === '1' || settings.reducedMotion);
cameraRig.setRollCamera(params.get('rollCamera') || settings.rollCamera);   // Stage 4: 'steady' (default) or 'spin'
cameraRig.setLevelCamera(settings.levelCamera !== false);
/** Geometries, textures and programs for the debug overlay (the scene's own count when it has one). */
function sceneInfo() {
  if (scene.info) return scene.info();
  const m = renderer.info.memory;
  return { geometries: m.geometries, textures: m.textures, programs: renderer.info.programs ? renderer.info.programs.length : 0 };
}
/** Flip a stored setting and save it; the toast says what happened. */
function toggleSetting(name, on, off) {
  settings[name] = !settings[name];
  saveSettings(settings);
  hud.toast(settings[name] ? on : off);
}

// render interpolation (06 section 6.1): the pose before and after the latest step
const POSE_KEYS = ['t', 'x', 'y', 'heading', 'pitch', 'roll', 'suspension'];
const PLAYER_KEYS = ['speed', 'vx', 'vy', 'yawSlip', 'boostTimer', 'steer', 'barrelTimer', 'boundary', 'spinTimer'];
const view = {
  track: null, time: 0, cameraMode: 'CHASE', hidePlayer: false, alpha: 1,
  prev: [], racers: [], contactSeen: [],                 // contactSeen: race time of each racer's last contact that was shown
  ghost: null, ghostPrev: newPose(), ghostCur: newPose(), ghostOut: newPose(), ghostWas: false, storedBestLap: null,
  player: { t: 0, x: 0, y: 0, heading: 0, pitch: 0, roll: 0, suspension: 0, speed: 0, vx: 0, yawSlip: 0, boostTimer: 0, vy: 0, steer: 0, barrelTimer: 0, boundary: 0, spinTimer: 0, jet: false },
  gate: null, corridor: null, speedScale: 1,                      // a jet race: the race's per-track data (tk.jet) for the camera
};
function capturePrev() {
  const rs = state.race.racers, g = state.race.ghost;
  for (let i = 0; i < rs.length; i++) poseOf(rs[i], view.prev[i]);
  view.ghostWas = !!(g && g.visible);
  if (view.ghostWas) poseOf(g.state, view.ghostPrev);
}
function interpolate(alpha) {
  view.alpha = alpha;
  const rs = state.race.racers;
  for (let i = 0; i < rs.length; i++) lerpPose(view.prev[i], rs[i], alpha, view.racers[i]);
  // the ghost: interpolated like a racer, shown while it plays and G has not hidden it; it snaps when it appears
  const g = state.race.ghost;
  view.ghost = null;
  if (g && g.visible && settings.ghost) {
    const c = poseOf(g.state, view.ghostCur), p = view.ghostWas ? view.ghostPrev : c, v = view.ghostOut;
    v.t = wrap01(p.t + deltaT(p.t, c.t) * alpha);
    v.x = p.x + (c.x - p.x) * alpha; v.y = p.y + (c.y - p.y) * alpha;
    v.heading = shortRoll(p.heading, c.heading, alpha); v.pitch = p.pitch + (c.pitch - p.pitch) * alpha;
    v.roll = g.state.vehicleType === 'jet' ? shortRoll(p.roll, c.roll, alpha) : 0; v.suspension = 0;   // a jet ghost replays its roll
    view.ghost = v;
  }
  const me = rs[0], vp = view.player;
  for (const k of POSE_KEYS) vp[k] = view.racers[0][k];
  for (const k of PLAYER_KEYS) vp[k] = me[k];
  vp.jet = me.vehicleType === 'jet';
  view.time = state.race.time; view.cameraMode = cameraRig.mode; view.hidePlayer = cameraRig.mode === 'FIRST_PERSON';
}

const playerInput = createInputState();
const SHOWN_AFTER = 3;                                 // pictures: the first ones hand the world to the graphics card and are slow
const loop = { acc: 0, alpha: 0, stepMs: 0, fps: 60, lastPad: null, menuIndex: 0, dtHold: 0, waited: 0, linking: 0, drawn: 0 };      // drawn: pictures of the race behind the start

// a cup passes rivalSeed, the same for its four races, so each rival keeps its car and colour through the cup (Stage 5)
const cupSeedOf = (raceOpts) => (typeof raceOpts.rivalSeed === 'number' ? raceOpts.rivalSeed : null);
/** The builds of a car race as dealt, index = racer id: the player's, then the rivals'. Look-alikes are not repainted yet. */
function gridOf(track, hooks, raceOpts, raceSeed) {
  const loadout = hooks.parts.getDefaultLoadout(), cupSeed = cupSeedOf(raceOpts);
  return [loadout, ...(raceOpts.aiCount
    ? hooks.parts.rivalLoadouts({ seed: cupSeed ?? (track.recipe ? track.recipe.seed : 0), raceSeed: cupSeed ?? raceSeed, count: raceOpts.aiCount, player: rivalBasis(loadout, !!raceOpts.dayKey) })
    : [])];
}
const nextRaceSeed = (raceOpts) => raceOpts.raceSeed ?? ((settings.raceCounter + 1) >>> 0);
/**
 * Before a race: when a rival looks like the player's car (lookAlikes.js), offer other colours. True while the card is
 * open; its answer starts the race. The colour picked becomes the fitted paint, so the next race does not ask; a colour
 * kept is remembered and not asked about again, and settleGrid repaints the rivals that look like it.
 */
function askPaint(kind, raceOpts) {
  if (raceOpts.vehicle === 'jet' || raceOpts.autopilot || !raceOpts.aiCount) return false;
  const grid = gridOf(state.track, state.hooks, raceOpts, nextRaceSeed(raceOpts)), mine = grid[0], twins = twinsOf(grid, 0);
  if (!twins.length || settings.keptPaint === mine.liveryId) return false;
  const item = (id) => ({ id, ...LIVERIES[id] });
  paintCard.open({
    rivals: twins.length, current: item(mine.liveryId), choices: paintChoices(grid, isUnlocked).map(item),
    onPick: (id) => {
      if (id) garage.setLoadout(repaint(mine, id));
      else { settings.keptPaint = mine.liveryId; saveSettings(settings); }
      startRace(kind, true);
    },
  });
  input.clearEdges();
  return true;
}

/** The RaceConfig of a race on `track`: the fitted build, the rivals' builds for this track and race seed, one design speed. */
function raceConfigFor(track, hooks, raceOpts, raceSeed) {
  if (raceOpts.vehicle === 'jet') {
    // a jet's build changes its look and nothing else (contract set 11): every racer flies the one jet spec (createRace
    // fills the rivals in), and `loadouts` only says which jet each of them shows. A daily race deals the same grid to all.
    const mine = hooks.parts.getJetLoadout ? hooks.parts.getJetLoadout() : null, cupSeed = cupSeedOf(raceOpts);
    const rivals = mine && raceOpts.aiCount && hooks.parts.rivalJetLoadouts
      ? hooks.parts.rivalJetLoadouts({ seed: cupSeed ?? (track.recipe ? track.recipe.seed : 0), raceSeed: cupSeed ?? raceSeed, count: raceOpts.aiCount, player: raceOpts.dayKey ? null : mine }) : [];
    return createRaceConfig({
      mode: raceOpts.mode, laps: raceOpts.laps, aiCount: raceOpts.aiCount, aiSkill: raceOpts.aiSkill,
      raceSeed, speedScale: raceOpts.speedScale, crestHops: raceOpts.crestHops, playerSpec: createJetSpec(),
      ghostEnabled: raceOpts.ghost, flightAssist: raceOpts.flightAssist, steerAssist: raceOpts.flightAssist, manualThrust: true,
      ...(mine ? { loadouts: [mine, ...rivals] } : {}),
    });
  }
  const base = createVehicleSpec();
  const loadouts = settleGrid(gridOf(track, hooks, raceOpts, raceSeed), cupSeedOf(raceOpts) ?? raceSeed);
  const [loadout, ...rivals] = loadouts;
  const playerSpec = hooks.parts.resolveVehicleSpec(loadout, base);
  const problems = validateVehicleSpec(playerSpec);
  if (problems.length) throw new Error(`player spec: ${problems.join('; ')}`);
  return createRaceConfig({
    mode: raceOpts.mode, laps: raceOpts.laps, aiCount: raceOpts.aiCount, aiSkill: raceOpts.aiSkill,
    raceSeed, speedScale: raceOpts.speedScale, crestHops: raceOpts.crestHops, playerSpec,
    ghostEnabled: raceOpts.ghost,
    rivalSpecs: rivals.map((l) => hooks.parts.resolveVehicleSpec(l, base)),
    loadouts,
    designTopSpeed: hooks.parts.fastestTopSpeed(base),
  });
}

function startRace(kind = state.raceKind, painted = false) {
  if (!state.track) return;
  state.raceKind = kind;
  const raceOpts = raceOptions(kind);
  if (!painted && askPaint(kind, raceOpts)) return;
  if (!sameRoad(state.track, raceOpts)) showBuiltTrack(roadVariant(state.track, raceOpts));      // the player's own width and obstacles, or the standard ones again
  const { track, hooks } = state;
  // raceCounter increments each time a race starts and is the raceSeed unless the URL names one (04 section 4.3)
  const raceSeed = nextRaceSeed(raceOpts);
  settings.raceCounter = (settings.raceCounter + 1) >>> 0;
  if (!SPEC_KINDS.includes(kind)) { state.picked = state.recipe; if (state.recipe && getRecipe(state.recipe.id)) settings.lastRecipeId = state.recipe.id; }
  saveSettings(settings);
  const config = raceConfigFor(track, hooks, raceOpts, raceSeed);
  // best laps and ghosts are kept per trackKey, and only for the standard rules (05 section 5.9, "Race end")
  state.trackKey = recordKey(state.recipe, raceOpts.vehicle);       // a jet's laps and ghosts never replace a car's
  state.standard = config.speedScale === 1 && config.crestHops && !track.options;
  // Stage 5: what kind of race this is, for the progression (ctx.meta); a test drive never pays
  state.raceMeta = meta.begin({
    kind: kind === 'testDrive' || SPEC_KINDS.includes(kind) ? kind : 'single', recipe: state.recipe, vehicle: raceOpts.vehicle,
    standard: state.standard, autopilot: raceOpts.autopilot, attempt: raceOpts.attempt | 0, dayKey: raceOpts.dayKey ?? null,
  });
  if (!state.raceMeta) { if (!inMenu()) toMenu(); openDaily(); return; }     // a daily card of another day: show today's
  const friend = kind === 'challenge' && state.raceSpec ? state.raceSpec.ghostRecord : null;   // Stage 5: the friend's ghost
  const ghost = friend || (state.standard ? loadGhost(storage, state.trackKey) : null);
  if (ghost && !friend) touchGhostIndex(storage, state.trackKey);
  const race = createRace(track, config, { playerAutopilot: raceOpts.autopilot, ghost });
  state.race = race;
  audio.startRace(track, config);
  const best = state.standard ? loadBest(state.trackKey) : null;
  view.storedBestLap = best ? best.lapTime : null;
  view.ghost = null; view.ghostWas = false;
  scene.setObstacles(race.obstacles);
  device.goFullscreen();
  autoRes.state = createResolutionState(); pipeline.setScale(1);
  scene.setJetRace?.(race.jetRace ? { elements: race.jetElements, corridor: race.tk.jet } : null);
  scene.setFogScale?.(1);
  view.track = track;
  view.corridor = race.jetRace ? race.tk : null; view.speedScale = config.speedScale;
  view.prev = race.racers.map((r) => poseOf(r, newPose()));
  view.racers = race.racers.map((r) => poseOf(r, newPose()));
  view.contactSeen = race.racers.map(() => -Infinity);
  loop.acc = 0; loop.alpha = 0;
  interpolate(0);
  cameraRig.setMode(cameraMode);
  cameraRig.snap(view);
  hud.setMedals(state.standard && kind !== 'testDrive' ? medalTimes(track, raceOpts.vehicle) : null);   // Stage 5: the medal target
  hud.hide('pause'); hud.hide('results'); hud.show('race');
  studio.close(); title.close(); closeOverlays(); endShow();
  infoLine.classList.add('hidden');
  input.clearEdges();
  state.app = 'race';
  applyFirstPerson();
  controlsCard.close();
  const seen = race.jetRace ? 'seenJetCard' : 'seenCarCard';
  if (input.lastDevice === 'touch' && !settings[seen]) {      // once per vehicle: what the on-screen controls do, before the grid moves
    state.app = 'paused'; loop.menuIndex = 0;
    controlsCard.open(!!race.jetRace, settings, () => { settings[seen] = true; saveSettings(settings); resume(); });
  }
}

/** Leave a race (or its results): nothing of it is shown, heard or stepped any more. The caller opens a menu. */
function leaveRace() {
  state.race = null;
  audio.endRace();
  hud.hide('race'); hud.hide('pause'); hud.hide('results'); controlsCard.close();
  pipeline.setScale(1);
  infoLine.classList.remove('hidden');
  scene.setJetRace?.(null);
  view.corridor = null;
  input.clearEdges();
}
/** To the Studio, with the same recipe (or another one, or a track that is built already) and refreshed best-lap text (04 section 4.4). */
function toStudio(recipe = state.recipe || quickRecipe(), track = null) {
  if (!inMenu() && state.app !== 'garage') leaveRace();
  title.close(); closeOverlays(); endShow();
  state.app = state.home = 'studio';
  if (track) { showBuiltTrack(track); studio.adopt(track); }
  else if (state.track) { scene.setObstacles(activeObstacles(state.track)); scene.setFogScale?.(0.35); cameraRig.setMode('ORBIT'); cameraRig.setOrbitTrack(state.track); }
  applyFirstPerson(); input.clearEdges();
  if (garageReturn) { garageReturn = false; openGarage(); } else studio.open(recipe);
}

function pause() {
  if (state.app === 'resuming') { hud.setHold(''); state.app = 'race'; }   // a blur, a hidden tab or the pause key in the hold
  if (state.app !== 'race') return;
  state.app = 'paused'; loop.menuIndex = 0;
  hud.show('pause', { index: 0, jet: isJetRace(), settings });
  input.clearEdges();
}
function resume() {
  if (state.app !== 'paused') return;
  hud.hide('pause'); controlsCard.close();
  input.clearEdges();
  // hardening (prompt 9.2 a): a pause taken while racing resumes through 3, 2, 1 of real time; the grid, the race's own
  // countdown and after the finish resume at once
  if (state.race && needsHold(state.race.phase)) { state.app = 'resuming'; holdT = 0; hud.setHold(String(holdCount(0))); return; }
  state.app = 'race';
}
let holdT = 0;
/** One frame of the resume hold: the count, then the race; nothing is stepped meanwhile. */
function resumeFrame(dt, pauseKey) {
  holdT += dt;
  const next = holdStep('resuming', holdT, pauseKey);
  if (next === 'resuming') { hud.setHold(String(holdCount(holdT))); return; }
  hud.setHold('');
  if (next === 'paused') { state.app = 'race'; pause(); return; }
  state.app = 'race'; loop.acc = 0;
  input.clearEdges();                                  // held keys apply from the first step
}
function showResults() {
  state.app = 'results'; loop.menuIndex = 0;
  const opensBefore = openTiers();
  state.hooks.progression.onRaceFinish(state.race.results, hookCtx());      // Stage 5: pay first, then show the award
  const opened = openTiers().findIndex((on, k) => on && !opensBefore[k]);
  const summary = meta.lastSummary(), d = summary && summary.daily;
  const counted = state.raceMeta.standard === true && state.raceMeta.autopilot !== true;     // the rule of a medal
  const myLap = (state.race.results.find((r) => r.isPlayer) || {}).bestLapTime;
  const dailyInfo = d ? { texts: dailyChallenge(d.dayKey, state.raceMeta.attempt).bounties.map((b) => b.text(d.offer)), held: dailyView(meta.getState(), d.dayKey).bounties, counted, thisLap: Number.isFinite(myLap) ? myLap : null, shop: SHOP.open }
    : state.raceKind === 'daily' ? { counted: false } : null;
  const me = state.race.results.find((r) => r.isPlayer), friendLap = state.raceKind === 'challenge' && state.raceSpec && state.raceSpec.ghostRecord ? state.raceSpec.ghostRecord.lapTime : null;
  const challengeLine = friendLap === null ? '' : !me || me.bestLapTime === null ? 'No lap to compare with the ghost'
    : me.bestLapTime < friendLap ? `You beat the ghost by ${(friendLap - me.bestLapTime).toFixed(2)} s` : `The ghost was ${(me.bestLapTime - friendLap).toFixed(2)} s faster`;
  state.resultsData = { results: state.race.results, summary, credits: SHOP.open ? meta.getState().credits : null, cupInfo: { opens: opened, shop: SHOP.open }, dailyInfo, challengeLine };
  hud.show('results', { ...state.resultsData, index: 0 });
  input.clearEdges();
}
// ---- Photo Mode (Stage 5 prompt 7.2): opens wherever a race exists (countdown, race, pause, results), never in the
// Studio or the Garage. Leaving returns to the pause menu (never straight into the race) or to the results.
const PHOTO_FROM = ['race', 'paused', 'results'];
const photoFrame = createTrackFrame(), photoTarget = new Vector3(), photoUp = new Vector3();
/** The frame Photo Mode opens on: the player as drawn, the road's up and forward there, the race camera and bloom. */
function photoFrameOf(v, cam, trackId) {
  const p = v.player, tr = v.track, fr = tr.getFrameAt(p.t, photoFrame);
  if (p.jet) { jetToWorld(tr, p.t, p.x, p.y, photoTarget, photoFrame); photoUp.copy(fr.normal); }
  else { tr.trackToWorld(p.t, p.x, p.y, photoTarget); surfaceBasis(fr, p.x, null, photoUp); }   // the road's own normal, on a wall too
  const arr = (w) => [w.x, w.y, w.z];
  return { target: arr(photoTarget), up: arr(photoUp), forward: arr(fr.tangent), position: arr(cam.position),
    fov: cam.fov, far: cam.far, bloom: pipeline.getBloomStrength(), trackId };
}
function openPhoto() {
  if (!state.race || !PHOTO_FROM.includes(state.app) || !view.track) return;
  const frame = photoFrameOf(view, camera, state.recipe ? state.recipe.id : 'track');
  photoFrom = state.app;
  hud.hide('pause'); hud.hide('results');
  state.app = 'photo'; loop.acc = 0;
  input.clearEdges();
  applyFirstPerson();                                // first person: the vehicle is drawn and the visor hidden
  photo.open(frame);
}
function leavePhoto() {
  if (state.app !== 'photo') return;
  photo.close();
  hud.setConcealed(false);
  input.clearEdges();
  if (photoFrom === 'results' && state.race.results) {
    state.app = 'results'; loop.menuIndex = 0;
    hud.show('results', { ...state.resultsData, index: 0 });
  } else {
    state.app = 'paused'; loop.menuIndex = 0;
    hud.show('pause', { index: 0, jet: isJetRace(), settings });
  }
  applyFirstPerson();
}

/** Which cup difficulties are open: a cup of the tier is unlocked (Stage 5). */
const openTiers = () => DIFFICULTY_TIERS.map((_, tier) => isUnlocked('cup', CUPS.find((c) => c.tier === tier).id));

const JET_OPTIONS = ['flightAssist', 'levelCamera', 'invertPitch', 'doubleTapRoll', 'rollCamera'];
const isJetRace = () => !!(state.race && state.race.jetRace);
function menuPick(menu, item) {
  if (menu === 'pause' && JET_OPTIONS.includes(item)) {        // Stage 4: a jet setting, changed in place
    settings[item] = item === 'rollCamera' ? (settings.rollCamera === 'spin' ? 'steady' : 'spin')
      : item === 'invertPitch' ? settings.invertPitch !== true : settings[item] === false;
    saveSettings(settings); applyJetOption(item);
    const items = pauseItems(true, settings, input.lastDevice === 'touch');
    loop.menuIndex = Math.max(0, items.findIndex((x) => x[1] === item));
    hud.show('pause', { index: loop.menuIndex, jet: true, settings });
    return;
  }
  if (menu === 'pause' && (item === 'controlMode' || item === 'tiltGas')) {        // the phone's controls, changed in place
    setControls(item === 'tiltGas' ? { tiltGas: settings.tiltGas !== true } : { controlMode: settings.controlMode === 'tilt' ? 'touch' : 'tilt' });
    hud.show('pause', { index: loop.menuIndex, jet: isJetRace(), settings });
    return;
  }
  if (menu === 'pause') {
    if (item === 'resume') resume();
    else if (item === 'restart') startRace();
    else if (item === 'quit') backToMenu();
    else if (item === 'photo') openPhoto();
  } else if (menu === 'results') {
    if (item === 'restart') startRace();
    else if (item === 'menu') backToMenu();
    else if (item === 'next') runCupRace();
    else if (item === 'cups') { toTitle(); cupsScreen.open(); }
    else if (item === 'photo') openPhoto();
    else if (item === 'share') openShare(state.recipe, state.raceMeta ? state.raceMeta.vehicle : vehicleFor(state.recipe));
  }
}

const hookCtx = () => ({
  track: state.track, race: state.race, config: state.race ? state.race.config : null,
  racers: state.race ? state.race.racers : [], time: state.race ? state.race.time : 0, meta: state.raceMeta,
});

/** Bookkeeping that belongs to no single view (06 section 6.1, "main.onEvent"): best laps, totals and the ghost. */
function onEvent(e) {
  const ctx = hookCtx(), p = state.hooks.progression, race = state.race;
  if (e.type === 'countdown_tick' && e.value === 3) p.onRaceStart(ctx);
  if (e.type === 'lap') p.onLapComplete(race.racers[e.racerId], e.value, ctx);
  if (e.racerId === 0 && state.standard && (e.type === 'lap' || e.type === 'finish')) {
    if (e.type === 'lap') {
      view.storedBestLap = recordBest(state.trackKey, { lapTime: e.value }).lapTime;
      const lap = race.ghost && race.ghost.lastLap;     // recorded by the engine on the step of this crossing
      if (lap && lap.lapTime === e.value) storeGhostLap(storage, state.trackKey, lap);
    } else recordBest(state.trackKey, { totalTime: e.value });
  }
  if ((e.type === 'respawn' || e.type === 'wreck') && view.prev[e.racerId]) poseOf(state.race.racers[e.racerId], view.prev[e.racerId]);   // no slide across the map
}
function fanOut(e) {
  hud.onEvent(e);
  state.hooks.progression.onRaceEvent(e, hookCtx());
  if (!felt(e, state.race.jetRace)) {                // a contact is shown by fanContacts, once, by its force
    if (input.lastDevice === 'touch') haptics.pulse(hapticFor(e));
    cameraRig.onEvent(e);
    audio.onEvent(e);
    scene.onEvent?.(e);
  }
  onEvent(e);
}
/** The contacts since the last frame (race.contact): the player's shake the view, sound and buzz; everyone's make sparks. */
const feel = createFeel();
const RUB_FRESH = 0.05;                              // s: two cars that touched this lately still slide along each other
function fanContacts(race) {
  for (let id = 0; id < race.contact.length; id++) {
    const c = race.contact[id];
    if (!(c.time > view.contactSeen[id])) continue;
    view.contactSeen[id] = c.time;
    hitFeel(c, id, feel);
    if (input.lastDevice === 'touch') haptics.pulse(hapticForContact(feel));
    cameraRig.onContact(feel);
    audio.onContact(feel);
    scene.onContact?.(feel);
  }
}

/**
 * The one function that changes the look (Stage 2 prompt 6.15 item 4): a ThemeId, or null for the track's own theme.
 * Not stored, and the music stays on the track's theme. Only the world scene has looks.
 */
function setLook(id) {
  if (!themes || !state.track) return;
  const next = id ?? state.track.recipe.themeId;
  if (next === state.look || !state.hooks.progression.isUnlocked('theme', next)) return;      // always unlocked today; Stage 5 answers here
  state.look = next; state.hooks.theme = themes.hooksFor(next); scene.setLook?.(state.hooks);
  hud.toast('THEME: ' + themes.get(next).label);
}

/** The road skin (Studio's Road switch, ?road=asphalt|neon for this page): every look is rebuilt in it. Not a race input. */
function setRoadSkin(skin) {
  if (!themes) return;
  themes.setRoadSkin(skin);
  if (!state.track || !state.hooks) return;
  state.hooks.theme = themes.hooksFor(state.look); scene.setLook?.(state.hooks);
}

/** Another render quality, from the V key or the settings screen; stored unless the URL names one for this page. */
function applyQuality(level) {
  pipeline.setQuality(level);
  if (themes) themes.setQuality(pipeline.profile);
  scene.setQuality?.(pipeline.profile);
  hud.toast('QUALITY: ' + level);
  if (!params.has('quality')) { settings.quality = level; saveSettings(settings); }
  settingsScreen.refresh();
  disposeGarageView();                               // built again with or without its floor's mirror
}

/** UI actions, polled once per rendered frame. Menus own their presses: no camera or ghost toggles while one is open. */
function uiActions() {
  const a = (name) => input.consumeAction(name);
  if (paintCard.isOpen()) { paintCard.menu(a); input.clearEdges(); return; }      // the colour card owns every key and button
  const inGarage = state.app === 'garage';
  if (a('debugOverlay')) {
    const on = !hud.isShown('debug');
    if (on) hud.show('debug'); else hud.hide('debug');
    scene.setDebugVisible?.(on);
  }
  // the look and quality edges are consumed in the garage too, and then do nothing there (the world is not on screen)
  for (let n = 1; n <= THEME_IDS.length; n++) if (a('theme' + n) && !inGarage) setLook(THEME_IDS[n - 1]);
  if (a('themeReset') && !inGarage) setLook(null);
  if (a('mute')) { toggleSetting('muted', 'MUTED', 'SOUND ON'); audio.setMuted(settings.muted); }
  if (a('musicToggle')) { toggleSetting('music', 'MUSIC ON', 'MUSIC OFF'); audio.setMusic(settings.music); }
  if (a('qualityCycle') && !inGarage) applyQuality(nextQuality(pipeline.quality));
  const garageKey = a('garage'), photoKey = a('photoMode');
  if (state.app === 'resuming') {                    // the resume hold: the pause key returns to the menu, the rest waits
    const back = a('pause');
    for (const n of ['camera', 'ghostToggle', 'menuUp', 'menuDown', 'menuOk', 'menuBack', 'enter', 'restart']) a(n);
    resumeFrame(loop.dtHold, back);
    return;
  }
  if (state.app === 'photo') {                       // Photo Mode owns its keys (photoMode.js); drain the race and menu actions
    for (const n of ['camera', 'ghostToggle', 'pause', 'menuUp', 'menuDown', 'menuOk', 'menuBack', 'enter', 'restart']) a(n);
    return;
  }
  if (photoKey && PHOTO_FROM.includes(state.app)) { openPhoto(); if (state.app === 'photo') return; }
  if (inGarage) {
    const back = [a('pause'), a('menuBack')].some(Boolean) || garageKey;
    for (const n of ['camera', 'ghostToggle', 'menuUp', 'menuDown', 'menuOk', 'enter', 'restart']) a(n);
    if (back) leaveGarage();
    return;
  }
  if (boot.shown || wipe.busy) { input.clearEdges(); return; }      // the loading screen or a wipe covers everything
  if (state.app === 'title' && title.starting) {     // any button of a pad; the keys and a tap reach the title itself
    if (['menuOk', 'menuBack', 'pause', 'camera', 'menuUp', 'menuDown', 'menuLeft', 'menuRight', 'enter', 'restart', 'ghostToggle'].map((n) => a(n)).some(Boolean)) title.begin();
    return;
  }
  if (state.app === 'title') {
    const left = [a('menuLeft'), a('menuUp')].some(Boolean), right = [a('menuRight'), a('menuDown')].some(Boolean), pick = [a('menuOk'), a('enter')].some(Boolean), back = [a('menuBack'), a('pause')].some(Boolean);
    for (const n of ['camera', 'ghostToggle', 'restart']) a(n);
    // a screen over the menu keeps the keyboard for itself; Escape outside it and a pad's back button close it
    if (cupsScreen.isOpen() || dailyCard.isOpen() || settingsScreen.isOpen()) { if (back) { audio.ui('back'); closeOverlays(); } return; }
    if (garageKey) { pickTitle('garage'); return; }
    if (left) title.move(-1); if (right) title.move(1);
    if (pick) title.pick();
    return;
  }
  if (state.app === 'studio') {
    a('camera'); a('ghostToggle'); a('menuUp'); a('menuDown'); a('menuOk'); a('restart');
    if (garageKey) { openGarage(); return; }
    if ([a('pause'), a('menuBack')].some(Boolean)) { backToTitle(); return; }
    if (a('enter')) studio.raceShortcut();          // Enter outside the panel: RACE
    return;
  }
  if (state.app === 'race') {
    if (state.raceKind === 'testDrive' && a('pause')) { toMenu(); return; }   // a test drive: Escape returns at once
    if (a('ghostToggle')) toggleSetting('ghost', 'GHOST ON', 'GHOST OFF');
    if (a('camera')) {
      cameraMode = cameraRig.mode === 'CHASE' ? 'FIRST_PERSON' : 'CHASE';
      settings.cameraMode = cameraMode; saveSettings(settings);
      cameraRig.setMode(cameraMode); cameraRig.snap(view);
      applyFirstPerson();
    }
    if (a('pause')) pause();
    a('menuUp'); a('menuDown'); a('menuOk'); a('menuBack'); a('enter'); a('restart');
    return;
  }
  a('camera'); a('ghostToggle');
  const items = state.app === 'paused' ? pauseItems(isJetRace(), settings, input.lastDevice === 'touch').map((x) => x[1]) : resultItems(state.resultsData && state.resultsData.summary, input.lastDevice === 'touch').map((x) => x[1]);
  const menu = state.app === 'paused' ? 'pause' : 'results';
  let moved = false;
  if (a('menuUp')) { loop.menuIndex = (loop.menuIndex + items.length - 1) % items.length; moved = true; }
  if (a('menuDown')) { loop.menuIndex = (loop.menuIndex + 1) % items.length; moved = true; }
  if (moved) audio.ui('move');
  if (moved) hud.show(menu, { ...(state.app === 'paused' ? {} : state.resultsData), index: loop.menuIndex, jet: isJetRace(), settings });
  if (state.app === 'paused') {
    if (a('pause') || a('menuBack')) { resume(); return; }
    if (a('restart')) { startRace(); return; }
    if (a('menuOk') || a('enter')) menuPick('pause', items[loop.menuIndex]);
  } else {
    a('pause');
    // R and pad button 0 restart; Enter and pad button 1 return to the menu. After a cup race the first item (Next
    // race, or Cups after the fourth) takes R's and button 0's place, and Enter's: a booked race is never run again.
    const cup = !items.includes('restart');
    if (a('restart') || a('menuOk')) { menuPick('results', items[0]); return; }
    if (a('enter')) { menuPick('results', cup ? items[0] : 'menu'); return; }
    if (a('menuBack')) backToMenu();
  }
}

function watchPad() {
  const id = input.padId;
  if (id === loop.lastPad) return;
  if (id !== null) hud.toast('GAMEPAD CONNECTED');
  else { hud.toast('GAMEPAD LOST'); pause(); }
  loop.lastPad = id;
}

document.addEventListener('visibilitychange', () => { if (document.hidden) { pause(); audio.menu(null); } else if (begun && !title.starting) audio.menu(state.track); });
window.addEventListener('blur', () => pause());

// start: a track or seed in the URL races at once (unless ?view, ?verify or ?curate asks for the Studio); without one the
// landing menu opens, or the Studio for a developer page and for a received challenge
{
  const direct = params.has('track') || params.has('seed');
  const wantStudio = ['view', 'verify', 'curate', 'artcheck'].some((k) => params.get(k) === '1');
  if (direct) {
    const recipe = recipeFromUrl(), track = buildCourse(recipe);
    if (track.error) { infoLine.textContent = `${recipe.id}: ${track.error} ${JSON.stringify(track.problems || track.reasons)}`; studio.open(); }
    else { showBuiltTrack(track); studio.adopt(track); if (wantStudio) studio.open(recipe); else startRace('url'); }
  } else if (wantStudio || !useWorld) studio.open(quickRecipe());
  else if (!readChallengeLink()) toTitle();            // Stage 5: a challenge link, read once per boot (and on hashchange)
}

if (params.get('verify') === '1') {
  const verifyLine = document.createElement('div');
  verifyLine.className = 'info-line';
  verifyLine.style.bottom = '34px'; verifyLine.style.left = '360px';
  verifyLine.textContent = 'verify: running…';
  ui.appendChild(verifyLine);
  import('./dev/verifyCatalog.js').then(async ({ verifyCatalog }) => {
    const r = await verifyCatalog((n, total) => { verifyLine.textContent = `verify: ${n} / ${total}…`; });
    verifyLine.textContent = `verify: ${r.matched} / ${r.total} match, ${r.fairness} fairness violations` + (r.mismatches.length ? `\n${r.mismatches.slice(0, 5).join('\n')}` : '');
    console.info(`[slipstream] verify ${r.matched}/${r.total} match`, r);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Frame loop (06 section 6.1): fixed steps with render interpolation; at most MAX_SUBSTEPS per frame, then the
// backlog is dropped instead of spiralling.
// ---------------------------------------------------------------------------------------------------------------
let last = performance.now();
renderer.setAnimationLoop((now) => {
  // the resume hold runs on wall-clock time, never scaled. Never negative: the first frame's time stamp can be older
  // than `last` when the page loads straight into a race, and a step backwards swings a jet's wings the wrong way.
  loop.dtHold = Math.max(0, Math.min((now - last) / 1000, 0.1));
  const dtReal = loop.dtHold * (import.meta.env.DEV ? state.timeScale : 1);
  last = now;
  if (dtReal > 0) loop.fps += (1 / Math.max(dtReal, 1e-3) - loop.fps) * 0.05;
  input.pollGamepad();
  watchPad();
  device.setActive(input.lastDevice);
  device.setAwake(state.app === 'race' || state.app === 'resuming');
  if (loop.dtHold > 0) autoRes.fps += (1 / Math.max(loop.dtHold, 1e-3) - autoRes.fps) * 0.05;      // wall clock, whatever the time scale
  if (phone && (state.app === 'race' || state.app === 'title')) pipeline.setScale(resolutionStep(autoRes.state, autoRes.fps, loop.dtHold));
  touchControls.frame({ visible: input.lastDevice === 'touch' && !!state.race && (state.app === 'race' || state.app === 'resuming'), race: state.race, dt: loop.dtHold });
  uiActions();
  if (state.app === 'title' || state.app === 'studio' || state.app === 'garage') audio.updateMenu(dtReal, state.app !== 'title' || cupsScreen.isOpen() || dailyCard.isOpen() || settingsScreen.isOpen());
  if (state.app === 'garage') {
    const v = state.garageView;
    garageClock = (garageClock + dtReal) % 3600;
    v.scene.update(dtReal, garageClock);
    v.ui.setReadout(v.scene.readout());
    v.ui.setLabels(v.scene.labels());
    pipeline.render(v.scene.scene, v.scene.camera, dtReal);
    return;
  }
  if (state.app === 'title') {
    if (!carsIn) { boot.progress(Math.min(0.96, 0.8 + 0.02 * (loop.waited += dtReal)), ''); return; }      // the player's car is still on its way
    const show = ensureShow();
    if (!show) return;
    if (boot.shown && !title.starting) { boot.done(); title.refresh(); }
    title.setDevice(input.lastDevice);
    // the driver links the world's programs beside this: until it is done the start keeps the loading screen, and a menu
    // without a start stands on the dark, and can be used
    if (!pictured.begun && (loop.linking += dtReal) < 8 && !renderer.info.programs.every((p) => p.isReady())) { boot.progress(0.97, ''); title.setFade(1); return; }
    const { w, h } = viewSize();
    show.setFrame(title.freeRect(w, h), w, h);
    show.update(dtReal);
    title.setFade(show.fade);
    if (cinema) { cinema.step(autoRes.fps, document.hidden ? 0 : loop.dtHold); cinema.frame(show, camera, dtReal); }
    pipeline.render(scene.scene, camera, dtReal);
    if (!pictured.begun) { pictured.begun = true; setTimeout(pictureTitle, 400); }        // the race first, the pictures after
    if (title.starting && ++loop.drawn > SHOWN_AFTER) { if (boot.shown) { boot.done(); title.refresh(); } title.setReady(); }
    return;
  }
  const race = state.race;
  if (state.app === 'race' && race) {
    loop.acc += dtReal;
    const maxSteps = MAX_SUBSTEPS * (import.meta.env.DEV ? Math.max(1, Math.ceil(state.timeScale)) : 1);
    let steps = 0;
    while (loop.acc >= FIXED_DT && steps < maxSteps) {
      capturePrev();
      input.sample(playerInput, race.jetRace);
      if (settings.invertPitch === true && race.jetRace) playerInput.pitch = -playerInput.pitch;
      const t0 = performance.now();
      race.step(playerInput);
      loop.stepMs += (performance.now() - t0 - loop.stepMs) * 0.02;
      loop.acc -= FIXED_DT; steps += 1;
    }
    if (steps === maxSteps) loop.acc = 0;
    loop.alpha = loop.acc / FIXED_DT;
    race.drainEvents(fanOut);
    fanContacts(race);
    if (race.results && state.app === 'race') showResults();
  }
  if (state.race && !inMenu()) {
    const still = state.app === 'photo';             // Photo Mode: a still frame at dt 0, drawn with the photo camera
    const dtScene = still || state.app === 'resuming' ? 0 : dtReal;   // the resume hold is drawn still too
    previewOffset(false);
    interpolate(loop.alpha);
    if (still) { view.hidePlayer = false; photo.update(dtReal); }
    const song = audio.song;
    hud.setDebugInfo({ fps: loop.fps, msPerStep: loop.stepMs, padId: input.padId, storage: storage.isPersistent() ? 'persistent' : 'memory only (not saved)',
      song: song ? `${song.hash} (${song.bpm} bpm, ${audio.music ? audio.music.mode : 'no sound yet'})` : null,
      render: pipeline.info(), memory: sceneInfo() });
    view.cameraRoll = cameraRig.jetRoll || 0;           // the jet camera's roll of the last frame (the pitch ladder shows the rest)
    scene.update(state.race, view, dtScene);
    if (!still) cameraRig.update(view, state.app === 'paused' || state.app === 'resuming' ? 0 : dtReal);
    view.gate = still ? null : gateMark.update(state.race, view.track);
    hud.update(state.race, view);
    const player = state.race.racers[0], laps = state.race.config.laps;
    audio.update(player, view.track, dtReal, {
      phase: state.race.phase, paused: state.app === 'paused' || state.app === 'resuming' || still,
      finalLap: laps >= 2 && player.lap >= laps && !player.finished,
      rubbing: state.race.time - state.race.rub[0].time < RUB_FRESH && state.race.rub[0].speed > 1,
      jet: !!state.race.jetRace, airBrake: state.race.racers[0].airBrakeOpen > 0.05,
    });
    if (state.hooks) state.hooks.theme.update(dtScene, { time: state.race.time, player });
    if (still) { pipeline.render(scene.scene, photo.camera, 0); return; }
  } else {
    previewOffset(true);
    state.previewTime += dtReal;
    scene.setStudioTime(state.previewTime);
    scene.update(null, null, dtReal);
    cameraRig.update(null, dtReal);
    if (state.hooks) state.hooks.theme.update(dtReal, { time: state.previewTime, player: null });
  }
  pipeline.render(scene.scene, camera, dtReal);
  if (state.track || studio.state.status === 'error') boot.done();       // the first picture is there
});

// 6.15 item 10: the in-browser art check (/?artcheck=1, world scene only). The dynamic import keeps it out of the main chunk.
if (params.has('artcheck') && useWorld) {
  const loadTrackById = (id, patch) => {
    const track = buildCourse(getRecipe(id));
    if (track.error) throw new Error(`${id}: ${track.error}`);
    showBuiltTrack(track, patch);
  };
  import('./dev/artCheck.js').then((m) => m.runArtCheck({
    pipeline, scene, camera, themes, loadTrackById, setLook, stopLoop: () => renderer.setAnimationLoop(null),
    gridRace: (raceSeed) => {                  // the loaded track's grid: built as startRace builds a race, never stepped
      const race = createRace(state.track, raceConfigFor(state.track, state.hooks,
        { ...raceOptions('studio'), mode: 'speed', aiCount: 7, ghost: false }, raceSeed));
      return { race, view: { track: state.track, racers: race.racers.map((r) => poseOf(r, newPose())), ghost: null, hidePlayer: false, alpha: 1 } };
    },
    jetGrid: (raceSeed) => {                   // Stage 4: a jet race on the loaded track (a jet course or a circuit), never stepped
      const config = raceConfigFor(state.track, state.hooks, { ...raceOptions('studio'), vehicle: 'jet', mode: 'speed', aiCount: 7, ghost: false }, raceSeed);
      const race = createRace(state.track, config);
      scene.setJetRace?.({ elements: race.jetElements, corridor: race.tk.jet });
      const racers = race.racers.map((r) => poseOf(r, newPose()));
      const me = race.racers[0], player = { ...racers[0], jet: true };
      for (const k of PLAYER_KEYS) player[k] = me[k];
      return { race, view: { track: state.track, racers, ghost: null, hidePlayer: false, alpha: 1, player, corridor: race.tk, speedScale: config.speedScale, cameraRoll: 0 } };
    },
    endJetGrid: () => scene.setJetRace?.(null),
    // Stage 5: Photo Mode on a car race of the loaded track, stepped `steps` times (the player at full throttle), then
    // drawn a few frames at 1/60 s so the trails and particles are alive when the frame freezes
    photo,
    photoRace: (raceSeed, steps) => {
      const race = createRace(state.track, raceConfigFor(state.track, state.hooks,
        { ...raceOptions('studio'), mode: 'speed', aiCount: 7, ghost: false }, raceSeed));
      const inp = createInputState(); inp.throttle = 1;
      const v = { track: state.track, racers: [], ghost: null, hidePlayer: false, alpha: 1, time: 0, cameraMode: 'CHASE', player: null };
      const pose = () => {
        v.racers = race.racers.map((r) => poseOf(r, newPose()));
        const me = race.racers[0]; v.player = { ...v.racers[0], jet: false };
        for (const k of PLAYER_KEYS) v.player[k] = me[k];
        v.time = race.time;
      };
      for (let i = 0; i < steps; i++) { race.step(inp); race.drainEvents(() => {}); if (i >= steps - 6) { pose(); scene.update(race, v, FIXED_DT); } }
      return { race, view: v };
    },
    photoFrameOf: (v, cam) => photoFrameOf(v, cam, state.recipe ? state.recipe.id : 'track'),
    themeHooks: () => state.hooks,
    garage,                                    // the object of createGarageHooks
    garageView: () => ensureGarageView(),
    dropGarageView: () => disposeGarageView(),
  }));
}
