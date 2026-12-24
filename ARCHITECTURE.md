# ARCHITECTURE.md — Slipstream (Stage 1 lock)

Cross-thread source of truth together with `src/contracts.js`. Update this file in the same PR as any change to module boundaries, contracts or the step order. Commit doc-only updates with `[skip ci]`.

## 1. System Topology

```
            ┌──────────────────────── src/main.js (composition root, RAF loop) ────────────────────────┐
            │                                                                                           │
   src/ui/input.js ──InputState──▶ src/engine/race.js ──RaceEvent[]──▶ hud / cameraRig / audio / hooks  │
                                     │  fixed 1/120 s step                                              │
            TrackRecipe ─▶ trackGrammar.buildTrack() ─▶ TrackDef ─▶ race, ai, debugScene, cameraRig     │
                                     │                                                                  │
                         RacerState[] (read-only outside the engine) ─▶ debugScene, hud, audio, ghost   │
            └───────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Source of truth (`src/contracts.js`):** `TrackFrame`, `VehicleSpec`, `ObstacleDef`, `RacerState`, `InputState`, `TrackRecipe`, `TrackDef`, `RaceConfig`, `RaceEvent`, the enums, `KEYMAP`, `GAMEPAD_MAP`, `STORAGE_KEYS`, and the stage hooks (`ThemeHooks`, `PartLoadoutHooks`, `ProgressionHooks`). After Stage 1 merges, changes there are additive only.
- **One-way dependencies:** `contracts` ← `engine` ← `tracks` ← (`render`, `ui`) ← `main`. Engine modules never import `render/` or `ui/`. `main.js` is the only module that knows every layer.
- **One-way imports inside the engine, no cycles:** `lapSim → race → ai → combat → flowEnergy → carPhysics → { trackProfile, obstacles, tuning, prng, contracts }`; `trackGrammar → { trackLayout, turtle, chunkLibrary, spline, obstacles, dmath, prng, contracts }`; `trackLayout → { turtle, chunkLibrary, dmath, prng }`; `turtle → { dmath, prng }`; `spline → { trackProfile, dmath }`; `obstacles → { chunkLibrary, dmath, prng }`; `race → ghost` (a leaf: `loadGhost` and `storeGhostLap` take the storage object as a parameter, so `ghost` imports only `contracts`); `audio → { music, musicPattern, tuning, prng }`, `music → musicPattern → prng`; `tracks/curation → { tracks/catalog, lapSim, trackGrammar, obstacles, chunkLibrary }`. A module never imports a module to its left. Where a lower module must reach upward it is handed a function: `env.emit`, `env.grantWeapon` (set by `race.js` in Combat mode, `null` otherwise) and the `race` object itself (`combat.applyHeavyHit(race, racer, kind, attackerId)` calls `race.wreck`).
- **Engine to presentation is events and state only.** The engine pushes `RaceEvent` objects onto `race.events`. `main.js` drains them once per rendered frame and fans them out to the HUD, camera, audio and the progression hooks. Nothing in the engine calls presentation code or a hook.
- **Determinism:** fixed `1/120 s` step, `Mulberry32` seeded randomness, no `Math.random()` and no wall-clock reads inside `src/engine/` or `src/tracks/`. The same recipe and inputs always produce the same race.
- **Generation is pinned by a golden fixture and is bit-exact on every JavaScript engine.** `scripts/golden/catalog.v2.json` holds, for each of the 120 catalog tracks (and `catalog.v1.json` for the same 120 recipes as generator version 1 builds them), the name, seed, attempt count, length and five hashes: `geometryHash`, `attrHash`, `padHash`, `obstacleHash` (rounded values) and `exactHash` (every number of the frames, pads, grid and anchors, bit for bit). Three rules keep it reproducible:
  1. **Generator arithmetic.** The generator files (`engine/dmath.js`, `prng.js`, `chunkLibrary.js`, `spline.js`, `turtle.js`, `trackLayout.js`, `trackGrammar.js`, `obstacles.js`, `musicPattern.js` and `tracks/catalog.js`) use only `+ − × ÷`, `Math.sqrt` and the `Math` members every engine computes identically (`abs`, `min`, `max`, `floor`, `ceil`, `round`, `trunc`, `sign`, `imul`, `PI`). Every `sin`, `cos`, `atan2`, `exp`, `log` and root comes from `engine/dmath.js`; never `**`, `Math.pow`, `Math.hypot` or a three.js helper that uses them (`CatmullRomCurve3`, `angleTo`, quaternions). A unit test scans the sources.
  2. **Ties.** A comparison that can tie in floating point states its tolerance (`TIE_EPS` in the obstacle planner).
  3. **Frame lookups.** A lookup at an exact frame position snaps to that frame (`i = floor(wrap01(t) · N + 1e−9)`).

  The reference generator gave byte-identical output for 2,120 tracks on Node 22, 24 and 26 and in Chromium 158. Any browser can repeat the check with `?verify=1`. Run-time code (solver, rivals, cameras) uses `Math` freely: a race repeats exactly on one engine, not across engines.
- **Media:** 3D model files (`.glb`, `.gltf`, `.obj`, `.fbx`; scenery in `public/models/`, car chassis in `public/cars/`) may be committed and loaded, with any textures they embed. Standalone textures, the sky and all sound stay generated in code: no image or audio files.

## 2. Conventions (full text in the `contracts.js` header)

- SI units. Capacitor in percent points.
- World: right-handed, `+Y` up, a new track starts at the origin heading `-Z`.
- Track space `(t, x, y)`: `t` in `[0, 1)` along the loop, `x` metres to the driver's right, `y` metres above the road.
- Frame basis: `tangent` forward, `normal` road-up, `binormal = tangent × normal` pointing right.
- Positive yaw, lateral curvature, roll (bank) and steer all mean "to the right". Positive pitch is nose up.

## 3. Three-Layer World Model

Every built circuit is a `TrackDef` whose fields map one-to-one onto the layers. A layer may read the layers above it and never the ones below.

| Layer | Owner | `TrackDef` fields | Stage 2 skin |
|---|---|---|---|
| 1. Primary road | `engine/spline.js`, `engine/chunkLibrary.js`, `engine/trackGrammar.js`, `engine/trackProfile.js` | `frames`, `chunks`, `pads`, `gaps`, `grid`, `length`, `rollWinding` | `render/roadBuilder.js` |
| 2. Track obstacles | `engine/obstacles.js` | `obstacles` (`ObstacleDef[]`) | `render/obstacleSkins.js` |
| 3. Surroundings and anchors | `engine/trackGrammar.js` emits `anchors` only | `anchors` (`AnchorDef[]`) | `render/anchors.js`, `themes/*` |

- **Road frames:** closed centripetal Catmull-Rom spline, evaluated by `spline.js` itself (`curvePoint`, `curveTangent`), `N = 800` uniform arc-length frames. Parallel transport runs first, then a level-lock twist that removes transport drift, then the designed `roll(t)`. Frame `800` is frame `0`; orientation is always interpolated on vectors, never on the scalar `roll`.
- **Cross-section is engine math.** `engine/trackProfile.js` maps a lateral coordinate to a surface point for `open`, `halfpipe`, `tunnel` and `split`, blended by `TrackFrame.profileBlend`. Physics and every renderer call the same functions. The frame queries ease `profileBlend`, `splitOffset` and `splitLift` at the ends of each profile run, so the road surface is continuous along the lap. Renderers take these three values from `getFrameAt`, never from `track.frames[i]`; the car solver samples the stored values.
- **Two generator versions.** `layoutVersion(recipe)` picks one: a recipe of version 2 is a folded plan (`trackLayout.js`, see "Circuits pass"); a recipe of version 1 and every `chunkSequence` (hand-built circuits, jet courses) is the walked chain below.
- **Circuit closure (version 1):** about 65% of the lap is an outbound chain of grammar chunks; the remaining 35% is a quintic Hermite return spine with zero end curvature, laid with gentle banked chunks. Generation retries deterministically, up to 24 attempts per recipe, until the curvature, pitch, self-clearance, length and fairness gates all pass.
- **Themes never change geometry.** Per-theme generation bias is engine data keyed by `ThemeId`. `ThemeHooks` is presentation only.
- **The obstacle layout is canonical; a race activates a subset of it.** `TrackDef.obstacles` is what `obstacleHash` covers and it never changes. At race setup `race.js` computes a design speed (`speedScale ×` the highest `topSpeed` on the grid) and keeps only rows that are at least `1.35 s × designSpeed` apart (`obstacles.prepRows`, `activeObstacles`). Rows are removed, never moved. `race.obstacles` is the active list: renderers draw it during a race and draw `track.obstacles` in the Studio. At 100 m/s the two lists are equal.
- **Custom sequences and curation.** A recipe with a `chunkSequence` builds a hand-made outbound chain; `sequenceIssues` and `allowedNext` drive the Studio's chunk editor. `CURATED_OVERRIDES` in `tracks/catalog.js` replaces catalog slots after `tracks/curation.js` has checked the replacement, and `npm run curate -- --write` updates exactly those fixture entries.
- **A `TrackDef` also carries its own identity:** `recipe`, `grammarVersion`, `attempt`, `baseWidth`, build diagnostics (`stats`) and three fingerprints (`geometryHash`, `attrHash`, `exactHash`). The golden check compares them, the Studio shows them, and they are there for the Stage 5 share codec to confirm a rebuild.

## 4. Module Map

### Stage 1 — Core engine, Track Studio, dual camera, physics, combat, audio

| File | Responsibility |
|---|---|
| `src/contracts.js` | Schemas, enums, default specs, hook factories, shared pure helpers. |
| `src/main.js` | Composition root: renderer, app states (Studio, race, paused, results), RAF loop with fixed-step accumulator, wiring, event drain, every hook call site. |
| `src/engine/tuning.js` | Every gameplay constant in one frozen tree: `car`, `flow`, `energy`, `boost`, `launch`, `slip`, `bump`, `hit`, `combat`, `race`, `ai`, `camera`, `audio`, `input`. No logic. Generator and obstacle constants do not live here: they sit beside the generator (`G` in `trackGrammar.js`, `O` in `obstacles.js`, the tables in `chunkLibrary.js`) and are covered by `GRAMMAR_VERSION`. |
| `src/engine/prng.js` | `mulberry32`, `hash32`, `hashStep`, `fnv1a`, range, weighted-pick and easing helpers. |
| `src/engine/dmath.js` | Deterministic `dsin`, `dcos`, `datan`, `datan2`, `dasin`, `dacos`, `dexp`, `dlog`, `dhypot`, `droot4`, `dwrapPi`, built from exact operations only. Imports nothing. The generator's only source of these functions. |
| `src/engine/spline.js` | Control points to 800 frames (`buildFrames`): its own Catmull-Rom evaluation, arc-length resampling, transport frames, level lock, roll, curvature. `attachQueries` gives a `TrackDef` its `getFrameAt`, `worldToTrack` and `trackToWorld`. |
| `src/engine/trackProfile.js` | Cross-section mapping and surface tilt per profile type: `tilt`, `offset`, `surfaceBasis`, `inverse`. |
| `src/engine/chunkLibrary.js` | The 20 chunk definitions, sockets, adjacency matrix, tier and theme weight tables. Data only. |
| `src/engine/trackLayout.js` | Circuits of generator version 2: `planLayout` draws many folded plans and keeps the best one, `runPlan` walks it into control points, `TL` holds every constant. |
| `src/engine/turtle.js` | The walk both generators share: `newState`, `runPrimitive`, `dirOf`. |
| `src/engine/trackGrammar.js` | `buildTrack` for both versions. Version 1's outbound chain builder, return-spine solver, the gates and the retry loop, assembly into `TrackDef` (pads, gaps, grid, anchors, fingerprints, `exactHash`), the custom-sequence rules (`sequenceIssues`, `validateSequence`, `allowedNext`), `buildTrack(recipe)`. |
| `src/engine/obstacles.js` | Obstacle planner, fairness validator, time-dependent blocked intervals, hit and near-miss tests, `obstacleHash`, `padHash`, and the race-time rows: `prepRows(track, minSpacing)` and `activeObstacles` thin the canonical rows for the race's design speed, `nextRowAfter` and `rowAfter` track the next row by index. |
| `src/engine/carPhysics.js` | Car solver in `(t, x, y)`: grip model, drift, rails, jumps, crest hops, landing. No barrel rolls. Also the per-track physics data (`prepTrack`) and `giveBoost`. |
| `src/engine/flowEnergy.js` | Start launch, timed boosts, slipstream, Flow, Capacitor, Overdrive, Limp Mode, pads. `pre` computes the modifiers the solver reads; `post` applies what the step earned. |
| `src/engine/impact.js` | What a landed obstacle hit does to a car (pure, car only): how squarely and to which side (`impactGeometry`), the kept speed, the shove, the fishtail spring, the nose dive, the hop, the damage share. Constants in `TUNING.impact`. |
| `src/engine/combat.js` | Weapons, projectiles, mines, shield, Absorb, hit application (`applyHeavyHit`, also used for obstacle hits). Bolts and seekers are stopped by active obstacle rows (`projectile_block`). |
| `src/engine/race.js` | Race director: phases, grid, countdown, step order, laps, ranking, bumps, drone-tether respawn, events, the solver registry. Owns `race.aux`, the engine-private per-racer state that never leaves `src/engine/` (`RacerState` stays public and plain), and the per-race obstacle set (`race.designSpeed`, `race.obstacles`). |
| `src/engine/ai.js` | Seven rivals producing `InputState` for the same solver: a pure driving controller (`prepAi`, `aiDrive`) and a game layer around it (`create`, `drive`). Also drives the player's car on autopilot and after its finish. |
| `src/engine/lapSim.js` | `runLap`: one AI car, one timed lap, no race. Used by `validate`, by tests and by curation. |
| `src/engine/ghost.js` | Best-lap ghost: the packed 20 Hz sample format (base64 `Float32`), the recorder (a double buffer, no allocation in the step) and the interpolating player, `ghostStep(race)`, and loading, storing and indexing ghosts through a storage object handed in. |
| `src/engine/audio.js` | WebAudio synth driven by state and events: engine, whine, wind, tyres, scrape and slipstream voices, one-shots for the player's and race-wide events, the tunnel low-pass with its echo. Owns the `AudioContext` (created on the first key or pointer press) and wires the music to the race. A silent no-op without `AudioContext`. No other engine module imports it. |
| `src/engine/musicPattern.js` | `buildSong(seed, themeId)`: a seeded 8-bar song per track. Pure integers, no audio; a generator file under the arithmetic rule. |
| `src/engine/music.js` | Music voices and look-ahead scheduler (`off`, `hold`, `play`), intensity layers, final-lap tempo at the next bar line, Limp and pause muffle. Uses only the `AudioContext` that `audio.js` hands it; every node is made once and a note is parameter automation only. |
| `src/engine/storage.js` | Versioned JSON over `localStorage` with an in-memory fallback when storage is missing or blocked (`createStorage`, the `storage` singleton, `isPersistent`), settings, custom tracks (50), best laps and totals. |
| `src/tracks/catalog.js` | 120 deterministic recipes (4 themes × 30, tiers 8/8/7/7), `CURATED_OVERRIDES`, `buildCatalog(masterSeed, overrides)`, random-seed helpers. |
| `src/tracks/curation.js` | `checkCuratedTrack(track, tier)`: the gates a replaced catalog slot must pass (builds, fair, tier length, signature families, three clean AI laps). Runs in Node and in the browser. |
| `src/ui/input.js` | Keyboard and one standard-mapping gamepad, merged into `InputState`. |
| `src/ui/hud.js` | DOM HUD, countdown, minimap, results. |
| `src/ui/trackStudio.js` | Track Studio: theme, tier and seed controls, catalog and saved-track lists, stats, Test Drive, Approve (saves to `localStorage`) and Reject (rerolls the seed), the chunk-sequence editor, and the curation mode (`?curate=1`). |
| `src/ui/ui.css` | HUD and Studio styling. |
| `src/render/cameraRig.js` | `CHASE` and `FIRST_PERSON` cameras, dynamic FOV, landing thump, shake, and an internal `ORBIT` mode for the Studio preview. |
| `src/render/debugScene.js` | Flat-shaded road, rails, pads, obstacles, anchors, cars, ghost, projectiles. |
| `src/dev/verifyCatalog.js` | The golden check inside the browser (`?verify=1`), loaded only on request. |
| `scripts/validate.mjs` | Headless checks: the golden fixture, frame invariants, row thinning, an AI lap on all 120 tracks, 8-car races in both modes and at speed scale 1.25, determinism in both modes, and Stage 2's `road` check (ring table, deck conformance, in-triangle residual, watertight hull, caps, counts) and `art` check (obstacle poses against the engine's blocked intervals, obstacle paint, landmark bases and counts, board frames and counts, the scenery rank rule and clearance); `--full` races and checks the road on all 120 tracks and runs the scenery with all four kits, `--accept` adds the 480-recipe generator acceptance run. Stage 3 adds `garage` (the part table, rival grids, a lap of every build on four tracks), `cars` (all 81 builds as geometry at both detail levels, and their streamlines) and, with `--balance`, `balance` (3,240 time trials and 360 pack races of the 81 builds), and holds the four physics fingerprints. |
| `scripts/curate.mjs` | `npm run curate`: checks every slot replaced through `CURATED_OVERRIDES`; with `--write` rewrites those fixture entries. |
| `scripts/golden/catalog.v2.json` | The golden fixture of the 120 circuits. Changes only with a `GRAMMAR_VERSION` bump or through `npm run curate -- --write`. |
| `scripts/golden/catalog.v1.json` | The same 120 recipes with `v: 1`. It never changes: saved tracks and old links still build these. |
| `scripts/lib/*.mjs` | Synthetic test tracks (`synthTracks`), the headless race runner (`raceHarness`) and a recording fake `AudioContext` (`fakeAudio`) for the audio and music tests. |
| `scripts/tests/*.test.mjs` | `node --test` unit tests. |
| `.github/workflows/ci.yml` | One job (`npm ci`, `npm test`, `npm run validate`, `npm run build`) on non-draft pull requests to `main` and on pushes to `main`. Docs-only changes do not run it. |

### Fixed-step order (`race.step`, once per `1/120 s`)

0. Advance the step index and the race clock.
1. Phase: `grid`, then `countdown` (ticks at 3, 2, 1), then `racing` (GO, start launches evaluated).
2. Collect one `InputState` per racer: keyboard for the player (the AI on autopilot and after its finish), `ai.drive` for rivals.
3. On the grid nothing moves; during the countdown only the launch rev meter updates. Both skip to step 10.
4. Per racer in id order, if in play: `flowEnergy.pre` (timers, Overdrive, modifiers), then the vehicle solver for its `vehicleType`, then `flowEnergy.post` (pads, Capacitor, Flow, Limp Mode transitions); then a wreck if the solver reported a fall or the player asked for a respawn.
5. Slipstream pairs.
6. Car-to-car bumps.
7. Obstacle hit and near-miss tests against the race's active rows.
8. `combat.step` (Combat mode only): projectiles (stopped by obstacle rows), mines, shield, hits.
9. Laps, lap times, finish, respawn timers.
10. Ranking.
11. Ghost (`ghostStep`): on the step the player crosses the line, the lap just driven is handed over as `race.ghost.lastLap`; a sample is recorded on every sixth step (20 Hz) while the player is on a lap; the stored ghost is posed every step.
12. Race end check: phase `finished`, results final.

### Public APIs (Stage 1)

| Module | Entry points |
|---|---|
| `engine/trackGrammar.js` | `buildTrack(recipe) → TrackDef` (or `{ error, … }`), `sequenceIssues`, `validateSequence`, `allowedNext`, `exactHash`, `N_FRAMES`, `G` |
| `engine/race.js` | `createRace(track, config, { playerAutopilot, ghost }) → race`. `race.step(playerInput)`, `race.drainEvents(cb)`, `race.registerSolver(solver)`, `race.wreck`, `race.threatDistance(id)`; read-only fields `racers`, `phase`, `time`, `stepIndex`, `obstacles`, `designSpeed`, `projectiles`, `ghost`, `results`, `config`, `track`. `race.aux` and `race.env` are engine-private. |
| `engine/ai.js` | `prepAi(tk, pace, spec, branchPref, lineBias, speedScale)` and `aiDrive(state, aux, tk, time, cfg, out)` (the driving controller), `create(race)` and `drive(race, id, out)` (the game layer). Skill (0 to 1) sets a rival's grip (`PACE_MIN` to `PACE_MAX`), its share of the top speed (`EFFORT_MIN` to 1) and its mistakes (`TUNING.ai.MISTAKE`): obstacle rows it does not see, corners it enters too fast, open edges it drives over, twice as often with the player's car within 60 m behind it. The rubber band (`RUBBER`) works around that effort: the pack slows by up to 6 to 16 % for a player who fell behind. At skill 1 nothing is held back, so the Ace times still fit. |
| `engine/lapSim.js` | `runLap(track, { pace, drift, avoid, crestHops, speedScale })`: one AI car, one timed lap, with its statistics |
| `engine/combat.js` | `applyHeavyHit(race, racer, kind, attackerId, keep, square)` → `HEAVY` code, `createCombat`, `grant`, `fire(race, racer)`, `step`, `threatDistance`, `rowBlocker` |
| `engine/carPhysics.js` | `carSolver` (`{ type: 'car', step }`), `prepTrack`, `giveBoost`, `sample`, `frameIdx` |
| `engine/obstacles.js` | `planObstacles`, `validateFairness`, `blockedIntervals`, `prepRows`, `activeObstacles`, `nextRowAfter`, `rowAfter`, `obstacleHash`, `padHash` |
| `engine/ghost.js` | `createGhost(record)`, `ghostStep(race)`, `loadGhost(storage, key)`, `storeGhostLap(storage, key, lap)`, `touchGhostIndex`, `encodeSamples`, `decodeSamples` |
| `engine/storage.js` | `storage`, `createStorage(backend)`, `loadSettings`, `saveSettings`, `DEFAULT_SETTINGS`, `loadCustomTracks`, `addCustomTrack(recipe, keyOf)`, `loadBest`, `recordBest` |
| `engine/audio.js` | `createAudio({ AudioContext? }) → { unlock, setMuted, setVolume, setMusic, setMusicVolume, startRace(track, config), endRace, update(player, track, dt, { phase, finalLap, paused }), onEvent(e), dispose }` |
| `engine/musicPattern.js`, `engine/music.js` | `buildSong(seed, themeId)`, `songHash`; `createMusic(ctx, out, noiseBuffer)`, `musicIntensity`, `layerGain`, `midiHz`, `stepSeconds`, `MUSIC`, `MIX` |
| `tracks/catalog.js` | `buildCatalog(masterSeed, overrides)`, `getRecipe(id)`, `recipesFor(themeId, tier)`, `makeRandomRecipe`, `nextSeed`, `seedFromText`, `trackKey`, `CURATED_OVERRIDES` |
| `tracks/curation.js` | `checkCuratedTrack(track, tier)`, `curate(golden, overrides)`, `goldenEntry`, `overridesSource(picks)` |
| `ui/input.js` | `createInput(target, nav) → { sample(out), consumeAction(name), pollGamepad(), clearEdges(), dispose(), padId }` |
| `ui/hud.js` | `createHud(root, { onMenu }) → { update(race, view), onEvent(e), show, hide, toast, setDebugInfo, isShown, dispose }`, `toastFor(e)`, `formatTime` |
| `ui/trackStudio.js` | `createTrackStudio(root, deps) → { open(recipe), adopt(track), close(), select, raceShortcut, isOpen, recipe, track, dispose }` |
| `render/debugScene.js` | `createDebugScene() → { scene, loadTrack(track, hooks), setObstacles(list), update(race, view, dt), setStudioTime, setDebugVisible, dispose, disposeAll, track }` |
| `render/cameraRig.js` | `createCameraRig(camera) → { mode, setMode('CHASE' \| 'FIRST_PERSON' \| 'ORBIT'), setOrbitTrack(track), snap(view), update(view, dt), onEvent(e), setReducedMotion, reducedMotion, debug }` |

### Stage 2 — Procedural art and themes

`main.js → { pipeline, themeManager, worldScene, ui }`; `worldScene →` the kits, `glow`, `quality`; a kit `→` its pure planner, `glow`, three, contracts, the engine (read only); `themeManager →` the theme files, `skyShader`, `proceduralTextures`, `glow`, `quality`. No kit imports another kit, `worldScene` or `main.js`, and nothing under `src/engine/` or `src/tracks/` imports anything of Stage 2 (the scenery kit is the exception that proves the rule: `themeManager` builds it through `scenery.js`). The world scene is the default; `?debug=1` keeps Stage 1's debug scene with bloom off.

| File | Responsibility |
|---|---|
| `src/render/quality.js` | `QUALITY_PROFILES` (LOW, MEDIUM, HIGH: pixel-ratio cap, pixel budget, MSAA samples, scenery density, speed streaks, anisotropy, `shadowMap`: the sun's shadow map in texels, 0 / 2048 / 4096), `resolveQuality`, `nextQuality`, `effectivePixelRatio`, `effectiveSamples`. Pure. |
| `src/render/glow.js` | The glow rule: `GLOW` (every emitter's luminance), `RENDER_ORDER`, `glowColor`, `glowGain`, and `bloomGuard`, which caps a lit material's output below the bloom threshold. Pure except `bloomGuard`, which only touches a material. |
| `src/render/pipeline.js` | Renderer, half-float MSAA target, `EffectComposer` (render, `UnrealBloomPass`, output), quality, resize, `compile`, `makeEnvironment` (PMREM), bloom strength, `info()`. |
| `src/render/roadProfile.js` | The road mesh mathematics on typed arrays: the 24-slot ring swept over the 800 frames with 2 to 12 rings per interval, deck, trim, fork caps, gap caps, canopy, median, deck paint, `visualOffset`, `contactOffset`, `crownDrop`. Pure. |
| `src/render/proceduralTextures.js` | Deck and trim PBR layers on typed arrays, baked to four RGBA8 images (albedo, normal, ORM, emissive); `toTexture` and `toMaps` are the only DOM code (offscreen canvas). |
| `src/render/roadBuilder.js` | `createRoad`: deck, trim and median, gap caps, the tunnel glass, static and obstacle deck paint, restyled by `setLook`; `staticPaintItems` (pure). |
| `src/render/obstaclePose.js` | Every obstacle as at most 9 parts (`GEO`, `ROLE`, `FLAG`, `POSE`) posed from `blockedIntervals` itself, so a skin cannot disagree with a hit test; `obstaclePaint` (crusher zone, pulse-ring spans, laser line). Pure. |
| `src/render/obstacleSkins.js` | Five `InstancedMesh`es (lit box and prism bodies, glow boxes and prisms, the energy curtain) posed every frame at race time; `setObstacles(defs, skip)` shows exactly the active set. A kind whose modelled pieces are loaded is drawn by `obstacleModels.js` instead of the box bodies (`keepsPart`: the lights and curtains stay). |
| `src/render/obstacleModels.js` | The five hazards drawn with the modelled obstacle set (`obstacles2.glb`): a scanning turret on a concrete island for a pylon, striped barricades for a low barrier, truss gantries with a riding scan emitter (laser), a falling crusher housing on two rams, and a signal gantry with a chequered band (pulse ring). `obstacleModelParts` is pure and posed from obstaclePose's own parts and the engine's blocked intervals; every piece is fitted inside the old footprint, so validate's art check (and `obstacleModels.test.mjs`) finds nothing at car height outside a blocked interval. Presentation only; the Asphalt skin drops the energy curtain over a barricade. |
| `src/render/trackSigns.js` | `planSigns` (pure: turn boards on the outside of sharp runs, fork boards before splits) and the board shader with running chevrons. |
| `src/render/anchors.js` | `planLandmarks` (pure: a world-upright beacon per anchor, start gantry, jump arch, hoops through rolls and drops, bridge masts), `BEACONS`, `beaconReach`, and the landmark kit (pulsing glow that shows through fog). |
| `src/render/scenery.js` | `planScenery` (pure; six draws per grid cell, so a lower density is the full plan filtered by `rank`; a kit may set its own `cell` and `drop`; props with `place: 'ground' | 'sea'` stand on the kit's ground and are kept clear of the road as a cylinder (`propClearance`); with `groundAt` (a theme with terrain) a prop stands on the land where it is and is left out where the land under it is too uneven (`STAND`); no two props overlap, decided before the rank filter; a `far` prop is backdrop, `count` of them spread round the track `dMin` to `dMax` metres beyond its extent), the twelve `PROP_SHAPES` (real structures: one geometry group per surface, fitted to `PROP_FIT`, the kit radius less 8 mm, so the plan never moves when the art changes), `propBound`, and `createScenery` (planned once; `setDensity` only sets counts; a prop with a `base` stands on the theme's ground through a shaft unless the shaft would cross the road; icebergs float at sea level). |
| `src/render/sceneryTextures.js` | Procedural PBR maps of the scenery surfaces (facade, curtain and slit window walls, roof, concrete, stone, strata, ice, rock, steel, sand and snow for the land, and for pieces seen from a few metres sandstone and leaves), cached per style; the scenery shader lays them out in metres (`SURFACE[kind].tile`). |
| `src/render/modelKit.js` | The modelled environment kit: pieces built in Blender, shipped as meshopt-compressed `.glb` in `public/models/` (9.8 MB for 105 pieces in 60 files: landforms, ice, rocks, crystals, towers, pines, a dry-country verge set of 15 light pieces (`scrub_*`, `grass_*`, `tree_*`, `rock_*`) for scattering beside the road, the road kits and two obstacle sets). `obstacles2.glb` is the second obstacle set (27 pieces from the obstacle samples: gate post, crusher, laser turret, spinner, truss gantry and scan arch, ramps, traps, barricades); its moving and hanging parts have anchor `'part'` and `OBSTACLE_PARTS` says where each one mounts. `obstacleModels.js` draws the five hazards with them. `MODEL_INFO[id]` is static (file, node, kind, anchor, bound, size, triangles, surfaces; regenerated by `node scripts/model-info.mjs --write` and checked against the files by `models.test.mjs`), `loadModels(ids)` fetches and converts once (main.js awaits the pieces the theme kits ask for, `modelsUsedBy(kits)`: prop ids plus a kit's optional `models` list, before the first world, 8 s cap; a piece no kit names is never downloaded), `modelShape(id)` returns `{ body, accent, rim, surfaces, maps, anchor, bound }` or `null`. `rim` is the lit trim (tower edge strips, the crystal's energy ring) with hue and brightness per vertex. A piece whose surface is `baked` (asteroids, crystals) carries its own colour, normal, gloss and glow textures inside the `.glb` (`maps.baked`). Shapes are in real metres, indexed, with a baked `color` attribute (occlusion; on rock and ice the base colour too) and UVs in metres. `createScenery` uses a loaded piece for a prop of that id (material variant with `vertexColors`), skips a piece that has not loaded, and falls back to `MODEL_SURFACES` for a surface the theme kit does not define. Road pieces are read the same way and say where they sit: `road` (a 4 m edge segment along z), `deck` (hangs under the deck; `*_shaft` is 1 m tall for scaling), `roadside` (lamp post, base at the deck edge), `span` (sign gantry across the road), `surface` (obstacles, standing on the driving surface). Painted pieces (cones, barriers, stripes) carry their paint in the baked colour; containers and water barriers are white so an instance colour tints them. |
| `src/render/modelMaterials.js` | Materials of modelled pieces beyond a plain surface: `bakedMaterial(maps, spec)` (textures from the piece's own file, plus a fill light from the viewer's side and an edge light, so a back-lit rock keeps its colours; self-light is capped under the bloom threshold), `glowMaterial(level)` (additive lit trim, dimmed by fog), and two shader patches `surfaceMaterial` applies when a surface spec asks for them: `officeLights` (`windows`: which offices of which tower are on, per instance position) and `cityGlow` (`glow`: haze and street light on the walls). |
| `src/render/ground.js` | `createGround`: the ground under a theme without land of its own (`ThemeDef.ground`: night city or frozen sea; null for open space), one shader-drawn disc `drop` metres below the lowest road point, fading into the horizon haze. `groundHeight` is pure. A theme with `ThemeDef.terrain` gets `terrain.js` instead. |
| `src/render/terrain.js` | The land a road is laid on (`ThemeDef.terrain = { kind, seed, slope, floor, wall, detail, ... }`; the desert so far). `terrainOf(track, spec, verge)` is pure and cached per track, spec and verge: `heightAt(x, z)`, `roadDist(x, z)`, `tiles()`. The land is a height function: a datum that follows the road's own height, plus the theme's landscape (`LANDSCAPE[kind]`: plains, washes, canyons, mesas, buttes), then fitted to the road, the only thing it reads (`getFrameAt`; no assumption about the lap's shape). Near any stretch of road it is held under that road (0.7 m under the deck, 0.3 m under the lip on a level verge of `TERRAIN.vergeFlat`, or `vergeJet` in a jet race, then free to rise at the local cut slope); the lowest ceiling wins, so a crossing leaves the lower road in a cutting. Under a jump, under and beside an open bridge (38 m to each side of the centre line), and for 30 m of road after either, the land is a ravine deeper than `TUNING.car.FALL_DEPTH`, so a falling car is wrecked or picked up before it meets the ground. Where the land lies within 9 m of a level stretch it is raised to carry it (an embankment); deeper, the road bridges and `roadFurniture` stands piers on the land. `createTerrain` builds 256 m tiles at four levels of detail by distance from the road (4 m cells beside it; 8 m on LOW), one triplanar material in world metres (sand on the flat, strata on the walls, from `sceneryTextures`), with sun visibility and ambient occlusion baked per vertex for what the shadow map does not reach. Presentation only: physics never reads it. |
| `src/render/groundCover.js` | Plants and loose rock beside the road (`ThemeDef.cover = { seed, groups }`, pieces from `modelKit.js`). `planCover(plan, spec, density)` is pure: one hash draw per 3 m square picks a group by its share, its patches and the distance to the road; nothing stands on a road, its level verge or (in a jet race) the flight corridor; a lower density is the full plan filtered by `rank`. `createCover` draws one `InstancedMesh` per square and piece under a three.js `LOD`, so each square is culled by the frustum and dropped beyond the range at which its piece is a few pixels across (`coverRange`). |
| `src/render/sunShadow.js` | The sun's cast shadows: one shadow map for the one directional light over a 440 m square that follows the camera in whole texels (`SUN_SHADOW`). On when the look asks (`ThemeDef.sunShadow`) and the quality level has a map (`QualityProfile.shadowMap`). `mark(...roots)`: lit, opaque meshes cast and receive, a `userData.thin` mesh only receives; `receive(...roots)`: takes the shade, casts none; emitters, glass and the camera's own parts do neither. `shadowable` is pure. |
| `src/render/roadSkins.js` | Road skins, presentation only: `skinDef(def, 'asphalt' \| 'neon')` is the theme table the road kit sees (deck and trim painters and styles, `roadGlow` levels for deck, rail, tunnel glass and landmarks). Asphalt (default) emits nothing on the road; neon is the Stage 2 look. Chosen in the Studio (Road switch, stored) or `?road=`; `themes.setRoadSkin` then the look is re-applied. |
| `src/render/roadFurniture.js` | Guardrails and piers from the modelled kit (`modelKit.js`), per road skin (`furnitureSet`: w-beam or parapet and concrete piers for Asphalt, neon rail and pylons for Neon; street lamps every 48 m on Asphalt in the night themes). `planRails` (4 m segments on the outer lip of open, railed, solid road) and `planPiers` (every 64 m of level-enough road, down to the theme's ground, or to the land under each pier when the theme has terrain (`groundY` is then `heightAt`), never through another stretch of road) are pure. Built by `worldScene` on load and on every look; hidden in a jet corridor like the scenery. |
| `src/render/shipRig.js` | The stock car (lofted hull, 14 meshes, 2,228 triangles; port of the reference `ship.js`), `RIVAL_GLOWS`, and the rig: pose on the drawn deck (`contactOffset`), wheels, steering, spin, flames, Limp Mode flicker, blob shadows, the respawn drone, `getMatrix`. A model comes from `hooks.parts.createShipModel` or the stock kit. |
| `src/render/combatVfx.js` | `VFX`; `createRibbonPool` (one mesh for a pool of fading ribbons; exported for Stage 3 car trails); `createCombatVfx`: projectiles drawn from `race.projectiles` with the four point lights on the nearest bolts and seekers, seeker ribbons, Aegis domes, sparks and shock rings from a ring of 32 events and the scrape and drift state, camera-space speed lines. Every pool is built at load; a full pool overwrites its oldest slot. |
| `src/render/targeting.js` | `TARGETING`, `pickTarget`: what the held weapon would be aimed at (seeker 320 m ahead, bolt 140 m and 1.5 m across), the HUD reticle's numbers. Pure. |
| `src/render/cockpitVisor.js` | `CAR_VISOR` (a layout: Stage 4 passes a canopy) and `createCockpitVisor`: struts and cowl fixed to the camera, the HUD band (Capacitor, speed, Flow, weapon; a canvas redrawn at most 15 times a second) on a critically damped G-force spring, the lock marker billboard in the scene. |
| `src/render/worldScene.js` | The Stage 2 scene with the debug scene's API plus `setLook`, `setQuality`, `setFogScale`, `setFirstPerson`, `setReducedMotion`, `onEvent`, `info`: one Scene, one `FogExp2`, six lights, the cockpit visor (created once), the kits per track (road, signs, obstacles, landmarks, ships, combat effects), the theme overrides, the theme hooks, the target of the frame. It owns the sun's shadows (`sunShadow.js`): who casts is marked after every build (the world's groups cast; a jet casts, a car keeps its blob shadow and only receives), and a look with land is rebuilt with a wider verge when a jet race starts or ends. |
| `src/dev/artCheck.js` | `/?artcheck=1`: leak, glow budget and invalid pixels over 72 views of the three tour tracks, memory over 20 track and look switches, theme overrides. Loaded only on request. |
| `src/themes/cyberGrid.js`, `astralVortex.js`, `solarRuins.js`, `arcticOverdrive.js` | One frozen `ThemeDef` each (sky, fog, light rig, deck and trim styles, reflection panels, the scenery kit, and optionally `terrain`, `cover` and `sunShadow`: land under the road, what grows and lies on it, and cast shadows; the desert has all three); `palette` is `THEME_PALETTES[id]` itself. |
| `src/themes/skyShader.js` | `SKY_VERT`, `SKY_FRAG` (four modes; below the horizon is always darker than above), `createSkyMaterial`. |
| `src/themes/themeManager.js` | `THEME_DEFS`; `createThemeManager`: per-theme assets built once and cached (maps, sky, reflection capture), `hooksFor(id)` (fog, lights, environment, sky dome, scenery; the hemisphere light leans toward the road normal), `setQuality` (anisotropy, the density of live scenery). |
| `scripts/lib/rivalChecks.mjs` | `humanRace`: a scripted casual, average or good driver against the pack; the `rivals` check of `validate.mjs` holds their places on Rookie, Pro and Elite inside a band. |
| `scripts/lib/roadMeasure.mjs`, `artMeasure.mjs` | The measurements behind `validate.mjs`'s `road` and `art` checks (ports of the reference scripts). |

- **Load** (`scene.loadTrack`): dispose the previous kits and theme hooks; `prepFrames`, `buildRings`, then the kits (road, signs, obstacles, landmarks, ships, combat effects); `skinRoad`, `skinObstacle`, `buildAnchor` (a returned object replaces the kit's parts for that obstacle or anchor); `buildEnvironment`; the fog scale; `pipeline.compile` with every hidden object shown for the compile (visor, lock marker, speed lines), so no program compiles mid-race.
- **Obstacle set** (`scene.setObstacles(defs)`): the skins show exactly `defs` and the obstacle deck paint is rebuilt for them; an overridden obstacle is shown only while it is active.
- **Update** (in this order): render clock (kept modulo 3,600 s), `tau` = race time or the Studio's time, road, obstacles (at `tau`), signs, landmarks, ships, combat effects (queued events first, then projectiles, lights, domes, sparks, rings, speed lines), the target (`pickTarget`, first person only), the visor. Nothing reads the camera's pose, so the scene updates before the camera.
- **Look** (keys `1` to `4`, `0`; `main.setLook` is the one entry): new theme hooks, every kit restyled from the new `ThemeDef` (maps, colours, uniforms; no geometry; the car models are built again in the new palette on the next frame), `buildEnvironment`, fog scale, `compile`. The one geometry exception: a theme whose `buildAnchor` answers differ rebuilds the landmark kit. Not stored; the music stays on the track's theme.
- **Quality** (`V`): `pipeline.setQuality` (pixel ratio, samples, target), `themes.setQuality` (anisotropy, scenery and ground-cover density: counts only, no prop moves), `scene.setQuality` (the sun's shadow map on, off or resized; the land keeps the detail it was built with until the next track or look); stored unless `?quality=` is in the URL.
- **First person**: `main.js` calls `scene.setFirstPerson(app !== 'studio' && camera.mode === 'FIRST_PERSON')` on every camera or app change; the ship rig hides the player's car and its shadow, the visor shows, and `main.js` hides the DOM speed, Flow, Capacitor and weapon readouts (`hud.hide`) that the band replaces.
- **Frame**: `scene.onEvent` joins the event drain, `view.alpha` carries the interpolation factor, and `pipeline.render(scene.scene, camera, dt)` replaces `renderer.render`.

### Stage 3 — Garage and aero lab

Layer order: `contracts ← engine ← tracks ← render ← garage ← main`, with `ui` beside `render`. `src/garage/` may import `contracts.js`, `engine/prng.js`, `engine/tuning.js`, `render/glow.js` and three; nothing under `engine/`, `tracks/`, `render/`, `themes/` or `ui/` imports `garage/`: cars reach the race through `hooks.parts`. `src/dev/artCheck.js` (development only) may import the garage for its part 6.

| File | Responsibility |
|---|---|
| `src/garage/carParts.js` | `SLOTS`, `PARTS` (sixteen parts, four slots, 112 builds and what each part does to a `VehicleSpec`; twelve code-drawn parts and 81 builds until the catalog became the modelled cars), `RETIRED_PART_IDS`, `DEFAULT_PARTS`, `AERO_BALANCE`, `resolveSpec`, `allBuilds`, `fastestTopSpeed` (the design speed, with the floor `DESIGN_SPEED_FLOOR`). Pure. The only home of part numbers. |
| `src/garage/loadouts.js` | Eighteen paints (eight of them the metallics), six glow palettes, `DEFAULT_LOADOUT`, `STARTER`, `sanitizeLoadout`, the stored form, `rivalLoadouts` (deterministic rival grids). Pure. |
| `src/garage/garageStats.js` | Ten stats computed from a spec with the solver's own constants, bars, `compareStats`, `traits`, `partEffects`, `PART_TEXT`. Pure. |
| `src/garage/aeroFlow.js` | The wind tunnel and drift test numbers: seeds, silhouette, streamlines, forces, tyre temperatures. Pure. |
| `src/garage/carGeo.js`, `carMaterial.js`, `carVisuals.js` | Geometry helpers; the one bloom-guarded car material (paint and lamps by uniform, `CAR_GLOW`); the twelve code-drawn parts as geometry (`ENV`, `QUALITY`, `REACTOR_ZONE`); the game draws four of them as stand-ins, the other eight are retired. three, no DOM. |
| `src/garage/carAssembler.js` | `RIG`, `createCarKit` (every car geometry, built once per part and detail level, and the recycled car materials), `buildCarModel` (a `ShipModel` that owns only its scene nodes). three, no DOM. |
| `src/garage/garageHooks.js` | `createGarageHooks`: the `PartLoadoutHooks` implementation, the fitted build under `STORAGE_KEYS.garage`, the two kits; `kitLevel`. The only Stage 3 file that touches storage. |
| `src/garage/showroom.js` | `STUDIO`, the floor shader, `createStudio`: an infinity cove in neutral grey, a polished floor (three's `Reflector`, dropped at LOW), two lights and the studio's own reflection capture through `pipeline.makeEnvironment`. The only Stage 3 file that needs the pipeline. |
| `src/garage/aeroLab.js` | `LAB`, `heatSkin`, `createAeroLab`: streamlines (on a layer of their own, so not in the floor mirror), three force arrows, tyre heat skins and the drift test's marks. Every emitter below the bloom threshold. |
| `src/garage/aeroLabScene.js` | `GARAGE_CAM`, `RIDE`, `fitDistance`, `createAeroLabScene`: the studio, the shown car, the lab and the camera, fitted to the free rectangle the panels leave open. No DOM. |
| `src/garage/garageUi.js` | `GARAGE_UI`, `withItem`, `buildName`, `createGarageUi`: the overlay (tabs, cards, stats, modes, readout, labels), plain DOM with `data-own-keys`. The only Stage 3 file that touches the DOM. |
| `src/ui/garage.css` | Every style of the overlay: flat neutral panels, one green and one red, no glow. |
| `src/render/carEnv.js` | `CAR_ENV`, `carEnvPanels(theme)`: the three neutral light panels the cars reflect in a race. `themes.assets(id).carEnv` is the cars' own capture of each look (the look's sky and panels plus these three); the world scene hands it to the rig at load and at a look change. |
| `src/render/carTrails.js` | `TRAIL`, `createCarTrails({ parent, ships })`: two thin ribbons per racer (ids 0 to 7, never the ghost) from a garage model's trail anchors, in its palette colour at level 0.30, while it is on the road at 30 m/s or more, in play and drifting at tier 1, boosting or in Overdrive. One ribbon pool of its own. |
| `scripts/lib/garageChecks.mjs`, `carChecks.mjs` | The `garage` and `balance` checks; the `cars` check (every code-drawn part, and every build of the catalog as its code-drawn stand-in, at both detail levels, and their streamlines). |

- **The kit owns geometry and materials.** A model never builds, clones or disposes a geometry; it takes its materials from the kit and hands them back on `dispose()`, so showing another build links no shader program.
- **Identity.** With the seven optional spec fields at 1 and no `rivalSpecs`, `loadouts` or `designTopSpeed`, every car computes what it computed before Stage 3. `validate` holds four physics fingerprints as hard limits per Node major, recorded before the engine edits; since the hardening pass they are `laps` `0x6d82543b`, `race-speed` `0x4ec453ae`, `race-combat` `0x7e5220b1`, `race-fast` `0xe2a3e2cb` on Node 22 and 24 (the table under "Hardening pass").
- **The engine's ghost record** gains an optional `loadout` (not a contract type); a stored ghost carries it back as `race.ghost.loadout`.
- **Race start.** `main.js` makes one `createGarageHooks({ storage, isUnlocked })` per session and passes `parts: garage.hooks` to `createStageHooks`. `raceConfigFor(track, hooks, raceOpts, raceSeed)` builds every `RaceConfig`: the fitted build, `rivalLoadouts` for the track seed and race seed (the same race has the same grid), their specs and one `designTopSpeed` (the fastest build's top speed). With stock hooks it builds the Stage 1 race.
- **Detail levels** (`kitLevel`): HIGH every car from the high kit; MEDIUM the player high, rivals and the ghost low; LOW every car low. The rig takes the level when a track loads.
- **Art check part 5** (`cars`): the grid of `gridRace(seed)` under every look; nothing above the bloom threshold with every emitter off, the glow budget with them on, and memory and the program list unchanged over grid changes.
- **Build.** `vite.config.js` puts three.js in a chunk of its own, which keeps the game's chunk under the 900 kB warning limit.

#### Garage

`state.app` has a fourth value, `'garage'`, reached from the Studio only (the **Garage** button, or `KEYMAP.garage` `B` inside or outside the Studio panel). Two scenes exist and one is drawn per frame, both through the one pipeline: in the garage the frame loop updates the garage scene, hands its readout and labels to the overlay, renders it and returns, so the world is neither updated nor drawn. The look keys and the quality key are consumed and ignored there; Escape or `B` closes it; `T` starts a test drive in the fitted build, and leaving that test drive returns to the garage. A quality change drops the kept view (the floor mirror exists only above LOW). The first open links every garage program, the lab's included, so no mode switch and no other build links a shader.

```
main.js
├─ garage = createGarageHooks({ storage, isUnlocked })      one per session
│    ├─ hooks                     PartLoadoutHooks, handed to createStageHooks({ parts })
│    ├─ the fitted loadout        STORAGE_KEYS.garage
│    └─ kit('high'), kit('low')   own every car geometry and car material of the session
├─ themes → assets(id).carEnv     the cars' reflection capture of a look
├─ scene (world)
│    ├─ ships → a ShipModel per racer (owns its scene nodes; geometry and materials are the kit's)
│    └─ trails = createCarTrails({ parent, ships })
└─ state.garageView               built at the first open, then kept
     ├─ scene = createAeroLabScene({ pipeline, kit: garage.kit('high'), reflect, base })
     │    ├─ studio, lab, the shown car (swapped when a part changes, recoloured in place)
     └─ ui = createGarageUi({ parent: #ui, ... })
```

| `PartLoadoutHooks` member (implemented by `garage/garageHooks.js`) | Called by |
|---|---|
| `getDefaultLoadout`, `resolveVehicleSpec`, `rivalLoadouts`, `fastestTopSpeed` | `main.js` (`raceConfigFor`) |
| `createShipModel`, `describeLivery` | `render/shipRig.js` (and `debugScene.js` for the livery) |
| `onLoadoutChanged(spec, loadout)` | the garage hooks, after a fitted build was stored (Stage 5 listens) |

**Validation.** `garage` (the part table inside the spec ranges, 1,120 rival grids, a lap of every build on four tracks), `cars` (every build as geometry at both detail levels: faults, the envelope, tyre and fender clearance, the reactor zone, counts, a kit that builds nothing twice; and their streamlines) and, with `--balance`, `balance` (4,480 time trials and 360 pack races of the 112 builds; 3,240 trials when there were 81 code-drawn ones). The four physics fingerprints prove that a car with no parts drives exactly as before Stage 3. The in-browser art check (`/?artcheck=1`, a local gate) adds part 5 (`cars`) and part 6 (`garage`: glow in the three views, no shader link for another build, memory over two builds of the view, a locked card, the overlay's keys).

**Left ready for Stages 4 and 5.** `resolveVehicleSpec` returns a non-car base unchanged and `createShipModel` returns `null` for `vehicleType !== 'car'` (the rig falls back to its stock model); the garage UI is built from `SLOTS` and `partsOf` and never names a part. Every card asks `isUnlocked(kind, id)` (`'part'`, `'livery'`, `'glow'`); `sanitizeLoadout(raw, isUnlocked)` replaces a locked item with its slot's starter and `STARTER` items are never locked; a locked card previews, does not fit, and reports `onAction('locked', id)`. A build is a `PartLoadout` with `toStored` / `fromStored` as its one serial form; `race.config.loadouts[0]` travels with the race and the ghost record. The garage scene is a plain scene and camera pair rendered through the pipeline (photo mode).

### Stage 4 — Jet flight

A second vehicle class, `vehicleType: 'jet'`, next to the car. Cars stay the primary vehicle: `carPhysics.js` is unchanged since Stage 3 and the four car fingerprints prove it.

| File | What it does |
|---|---|
| `src/engine/jetPhysics.js` | `prepJet(tk)` (the corridor), `deckHeight` and `canopy` (the solid surfaces), `jetSolver` (registered as `jet`), `jetBumps`, `resetJet`, `createJetAux`, `jetToWorld`. |
| `src/engine/jetElements.js` | `planJetElements` (rings and aerial hazards), `validateJetElements` (their fairness), `aerialBox`, `jetHazardHit`, `jetRowHit`, `jetElementsStep` (the per-step crossings). |
| `src/engine/jetAi.js` | `prepJetAi` (line, cruise height, speed profile) and `jetDrive` (the stick, every step), called from `ai.js`. |
| `src/tracks/jetCourses.js` | The six jet chunks, `buildJetCourse`, `jetSequenceIssues`, the 30 Jet-Extreme recipes and `buildCourse`. |
| `src/engine/race.js`, `flowEnergy.js`, `combat.js`, `ai.js` | Jet branches, each guarded by `race.jetRace` or `aux.jet` (see the invariants). |
| `src/engine/trackGrammar.js` | `finalize(recipe, attempt, chain, ret, ext)` exported; without `ext` it computes exactly what it did. |
| `src/engine/ghost.js` | A jet's roll in five free flag bits (11 to 15); `createGhost(record, vehicleType)`. |
| `src/tracks/catalog.js` | `recordKey(recipe, vehicleType)`. |
| `src/ui/input.js` | Roll keys (`Z`, `X`, pad stick presses), the double tap of a steer key, `setDoubleTap`. |
| `scripts/lib/jetChecks.mjs`, `scripts/golden/jetCourses.v1.json` | The `jets` check and the fixture of the 30 courses. |
| `src/render/jetRig.js` | `JET`, `createJetKit({ quality })`, `buildJetModel(kit, request)`: the jet as a `ShipModel` (sweep, nozzles and flames, air-brake, navigation lights, paint); `garageHooks.createShipModel` returns it for `vehicleType: 'jet'`. |
| `src/render/jetPose.js` | `jetBasis` (a jet's position and axes from `t, x, y, heading, pitch, roll`) and `shortRoll` (a roll interpolated the short way round). |
| `src/render/jetElementSkins.js` | Rings, the four aerial hazards with gate posts and deck markings, the corridor grids and the tunnel funnel, built once per race from `race.jetElements` and `race.tk.jet`. |
| `src/render/jetCorridor.js` | The scenery-in-corridor rule: `hideInCorridor`, `restoreHidden`, `countIntrusions`. |
| `src/render/shipRig.js`, `cameraRig.js`, `worldScene.js`, `src/main.js` | Jet branches: the pose and shadow; CHASE and FIRST_PERSON for a jet (`TUNING.camera.JET`); `worldScene.setJetRace({ elements, corridor })` (`null` clears; it also switches the visor layout, the pitch ladder and the wingtip ribbons); `?vehicle=car\|jet` (sets the Studio's switch for the page), `?assist=0`, jet courses by id, `recordKey` for records and ghosts; the pause menu's jet settings. |
| `src/render/cockpitVisor.js` | `JET_VISOR` (the fighter canopy: a bow frame and two side rails) next to `CAR_VISOR`; `visor.setLayout(layout)` rebuilds the struts, cowl and HUD band for the other layout. |
| `src/render/jetLadder.js` | `createPitchLadder({ camera })`: the jet's first-person pitch ladder (rungs every 10°, turned with the jet's roll less the camera's) and its instruments (altitude tape, speed, roll or VORTEX, CORRIDOR with an arrow back), two camera-bound canvases redrawn at most 30 times a second and only on change. |
| `src/render/jetTips.js` | `createTipRibbons({ parent, ships })` and `tipLoad(p)`: wingtip vapour in place of the car trails, its own ribbon pool, shown only above 55 % of the turn load, points pushed every 1.2 m along the path. |
| `src/render/combatVfx.js`, `src/render/targeting.js` | A jet race places projectiles and rings with `jetToWorld`; the `deflect` ring; `pickTarget(…, jet)` reproduces the engine's `jetAim` (range and cone of the seeker and the bolt) from public state. |
| `src/ui/hud.js` | Toasts for `ring` (`+15 %`), `deflect` (`DEFLECTED`) and `wreck` `'corridor'` (`OUT OF BOUNDS`); in a jet race the altitude bar, the corridor edge (`LEAVING CORRIDOR`), the roll indicator in place of the drift readout and the ring counter of the lap; `JET_KEYS` (the pause menu's controls card) and `pauseItems(jet, settings)` (the four jet settings in a jet race). |
| `src/engine/audio.js` | `JET_AUDIO`: two detuned turbine saws through a band-pass that opens with speed, a low roar, a hiss with the air-brake and a corridor warning pulse; car engine, tyres and scrape are silent in a jet race; sounds for the roll (panned), the ring, the deflect and the Vortex. |
| `src/engine/storage.js` | Settings `vehicle` (`'car'`), `flightAssist` (true), `invertPitch` (false), `doubleTapRoll` (true), `rollCamera` (`'steady'`); a stored word outside its list falls back to the default. |
| `src/ui/trackStudio.js` | The Car \| Jet switch; the fifth group Jet-Extreme (locked with "jets only" while Car is selected; opening a course selects Jet); best laps read under `recordKey`; with Jet selected the jet's card and its four options, and the note that garage parts fit cars. The chunk editor, Approve and the par lap stay car-only. `vehicleOf(recipe, setting)` and `raceable(recipe, setting)` are the two rules main and the Studio share. |
| `src/dev/artCheck.js` | Part 7, `jets`: grid, hazard, ring, shadow, ceiling, canopy and six-direction views of a jet on one course per theme, each measured for leaks, glow share and NaN. |

#### Settings and the Studio
`settings.vehicle` is the Car \| Jet switch. A Jet-Extreme course is always raced by jets, whatever the switch (it cannot be raced with Car selected); any of the 120 circuits is raced by the switch's vehicle. The four jet settings show only with Jet selected (Studio) or in a jet race (pause menu). Flight assist takes effect at the next race (it is part of `RaceConfig`); invert pitch is read every step; the double tap and the roll camera apply at once (`input.setDoubleTap`, `cameraRig.setRollCamera`; `?rollCamera=` wins over the setting). The crest-hops option is a URL parameter only, so there is nothing to hide for a jet.

#### Drawing a jet
- **Pose.** A jet is placed with `jetBasis`, which builds on `jetToWorld`: heading and pitch turn the forward axis in the plain frame, the roll turns about it. Rivals' and ghosts' rolls between two steps go through `shortRoll`, so a roll across ±π does not spin the long way.
- **Cameras.** CHASE follows in track coordinates: its offset is smoothed in `(t, x, y)` and clamped above the deck, inside a tube and inside the side walls, and it banks at most 16° with the jet. FIRST_PERSON sits at the pilot's eye and keeps the horizon level through a barrel roll unless the roll camera is `spin` and reduced motion is off.
- **The model.** The wings sweep about a pivot at `(0.90, 0.90)` in the model's frame (span 5.41 m to 4.17 m); a pivot further aft would not shrink the span. Its light is restrained (ground rule 8): the nozzles, two navigation lights and one thin racer-colour band, all through `glowColor` and `bloomGuard`.
- **Hazards are their boxes.** Each hazard's blocking parts (`skins.hitParts`) cover exactly its `aerialBox`, clipped to the space a jet can be in; `jetSkins.test.mjs` compares them at 16 phases. Masts and gate posts stand outside the side walls (`xs + SIDE_MARGIN + 0.5`), where no jet can be, so nothing drawn in the corridor is harmless. A debris slab tumbles ±2° and is scaled so its turned shape stays inside its box.
- **Scenery inside the corridor.** In a jet race any landmark, board or prop instance that reaches inside `|x| ≤ xs + 2`, `0 ≤ y ≤ yh + 2` is hidden (zero-scale matrix; a plain mesh is made invisible) and given back when the race ends. The test uses the instance's bounding box in the plain frame of each frame it crosses; the bounding sphere only picks those frames, since a tall thin mast's sphere would reach far outside it. The `jets` check counts these instances on all 150 courses: 3,280 of 63,793 are hidden (at most 51 on one course), and none is drawn inside after the rule.

#### The plain frame
A car's `(t, x, y)` follows the road surface (`trackToWorld` bends `x` around a halfpipe or a tube). A jet's does not:

```
world(t, x, y) = P(t) + x · B(t) + y · N(t)        jetToWorld(track, t, x, y, out, frame)
```

with `P`, `B` (to the right) and `N` (up from the deck) of the `TrackFrame` at `t`. Every consumer that draws or measures a jet uses `jetToWorld`: the ship rig, both cameras, trails, weapon effects, targeting, shadows, the lock marker. `trackToWorld` for a jet is the bug to look for when a jet is drawn inside a halfpipe wall. `y` is measured along `N` from the deck's centre line, and there is no gravity in this frame: a jet with a centred stick holds its height above the track through loops, shafts and inverted pieces.

#### One vehicle class per race
The class of a race is `config.playerSpec.type`. In a jet race every racer is a jet (`createJetSpec()` when `rivalSpecs` gives none); a racer of the other class throws `createRace: racer <id> is a '<type>' in a '<type>' race`, and a car race on a jet course throws `a jet course needs a jet race`. `createRace` adds `race.jetRace` (boolean) and `race.jetElements` (the ring and hazard plan, or `null`); `race.aux[id].jet` is a jet's private state and `null` for a car. There is no mixed grid: a car and a jet share no collision model, racing line, obstacle set or fair lap time. A jet race's design speed is `speedScale · 110`, so its row spacing floor is 148.5 m.

#### The corridor and its curvature rule
`prepJet(tk)` writes `tk.jet = { xs, yh, tube }`: per frame, the soft corridor is `|x| ≤ xs`, `Y_MIN (1.5) ≤ y ≤ yh`, starting from `xs = 0.85 · W` and `yh = 48`.

- **Curvature rule.** A metre flown at `(x, y)` covers `1 / (1 − kL·x − kV·y)` metres of track. The corridor keeps `1 − |kL|·xs − max(0, kV)·yh ≥ 0.5`: first the ceiling comes down (not below 14 m), then the sides come in (not narrower than 9 m). The solver still guards the division at 0.35 outside the soft bounds.
- **Tubes.** In a tunnel the corridor lies inside the canopy's circle (`canopy(W, blend)`), 1.6 m clear of it and 0.8 m more for the soft bound; `tube[i] = 1`.
- **No steps.** The corridor narrows ahead of a constriction by at most 0.06 m/m at the sides and 0.16 at the ceiling, and widens behind it by at most 0.12 and 0.32.
- **Solid surfaces.** `deckHeight(profileType, W, blend, x, lift)` is the surface under plain-frame `x` (a flat road, a halfpipe wall, a tube, or on a vertical fork a ramp between the two decks, `−lift · clamp(x / 3, −1, 1)`). On every frame that is not a gap the jet stays at least `Y_MIN` above it. Over a gap there is no deck, and `Y_MIN` is the corridor's bottom: below it the jet is outside the corridor, and below `HARD_DOWN` it is lost (`wreck` `'gap'`). Elsewhere the deck is the floor: the lower deck of a vertical fork lies up to `splitLift` (7 m) below the centre line and is legal.
- Outside the soft corridor the jet drains `wallScrapeDrain` (18 %/s), `isScraping` is true, `boundary` rises toward 1 (with a `boundary` event on leaving and on coming back) and the jet is pushed back; a side wall stands `SIDE_MARGIN` further out. Past the hard ceiling it is wrecked (`wreck` `'corridor'`). With the flight assist on (`RaceConfig.flightAssist`, missing or true) the envelope assist limits the climb and dive angle to the room left, read ahead, so the stick alone never takes the jet out of the top or the bottom.

The barrel roll (0.45 s, 12 % charge, 1.8 s cooldown from its start, never when it would empty the Capacitor) side-steps the jet 5 m, deflects bolts and seekers that reach it (`deflect`; an Aegis Shield is not consumed), and ends with the Vortex burst (`boost` `'vortex'`). A car never rolls: the car solver does not read `input.roll`, and the race harness fails any car race with a jet event or a non-zero jet field.

#### The element plan and its fairness rule
`planJetElements` is a pure function of the track, the race's active rows and its spacing floor `F = max(135 m, 1.35 s · designSpeed)`, on the stream `hash32(recipe.seed, 0x4A455453)`. It returns `{ rings, hazards, planes, cursor }`; `cursor = { rows: planes, L }` lets `nextRowAfter` and `rowAfter` walk the planes like obstacle rows.

- **Aerial hazards** (`AERIAL_KINDS`: `sky_net`, `drone_curtain`, `debris_block`, `shutter`) stand only on open, gap-free frames with the full corridor and `|kL| ≤ 1/140`, from 260 m after to 150 m before the start line, at the tier's spacing, and at least `F` from every active road row and every other hazard plane around the lap: the 1.35 s reaction spacing in three dimensions and across both obstacle sets. The validator checks at 64 moments of each cycle that every hazard leaves a free window at least 10 m wide or 7 m tall.
- **Road rows** still count for a jet up to their height (`TUNING.jet.OBS_HEIGHT`, `jetRowHit`): the deck is not a safe lane.
- **Rings** chain through the corridor every 230 to 330 m (110 to 150 m in `inverted_sky_rings`), never in a tunnel, never within 70 m of a hazard, at `y ∈ [8, 38]`, on the inside half of a turn. A pass within 4.6 m gives 15 % charge, a small boost (`boost` `'ring'`) and Flow, and emits `ring`. Rings are not consumed.

#### Jet courses and `buildCourse`
`src/tracks/jetCourses.js` builds a jet course with the grammar's own machinery, so it is an ordinary `TrackDef`: `buildJetChain` (curated sequence; car chunks from the chunk library, jet chunks from `JET_BUILD`), the grammar's closed-loop Hermite return, then `finalize(…, ext)` with `ext = { ids: JET_CHUNK_IDS, hazardFree, anchorKind }`, accepted by the grammar's gates with the pitch gate at 80° instead of 66°. `buildCourse(recipe)` is `buildJetCourse` for `recipe.vehicle === 'jet'` and `buildTrack` otherwise. The 30 Jet-Extreme recipes (`jet-<theme>-<tier>-0N`) are pinned by `scripts/golden/jetCourses.v1.json`; `node scripts/lib/jetChecks.mjs --write` rewrites it, only in a commit whose purpose is to change the jet courses. `GRAMMAR_VERSION` is unchanged: no chunk table, grammar constant or car track changed.

#### `recordKey`
`recordKey(recipe, vehicleType)` is `trackKey(recipe)` for a car and `trackKey(recipe) + '-jet'` for a jet. Best laps and ghosts are stored under it, so a jet lap of a car circuit never replaces the car's record and no stored car record moves. A ghost keeps a jet's roll in flag bits 11 to 15 (32 steps of 11.25°); for a car those bits are 0, as in every older recording, so the ghost format version is unchanged.

#### The `jets` check
`validate --only=jets` (about 40 s): the 30 courses against their fixture; 600 element plans (150 courses at four speed classes) with 0 faults; held-stick flights that must stay in the corridor; 8-jet races on every course in both modes with the harness's jet invariants; and four jet fingerprints (circuits and jet courses, Speed and Combat) next to the four car fingerprints. Soft limits cover time outside the corridor, bumps, hazard hits, rings taken, lap times, top speed and the share of shots a roll deflects.

### Stage 5 — Progression and sharing

Everything that gives a race a reason: medals, credits and a shop, cups, a daily challenge, share links and Photo Mode. All of it runs in the browser: `localStorage` under `STORAGE_KEYS.progression`, and the URL hash. Nothing under `src/engine/` changed, and the eight physics fingerprints are unchanged.

```
main.js ── createMetaGame({ storage, today, officialKey }) ──► src/meta/metaGame.js
   │            hooks (ProgressionHooks)                          │ owns the stored state, answers the hooks
   │            begin() · lastSummary() · daily() · startCup()    ├── progression.js   medals, credits, unlocks, state, migration
   │                                                              ├── cups.js          16 cups, points, standings, trophies
   │                                                              └── dailyChallenge.js  the day's challenge, bounties, streak
   ├── shareCodec.js   encodeShare / decodeShare / ghostRecordFromShare      (no state)
   ├── render/photoRig.js (pure numbers) ◄── render/photoMode.js (camera, panel, PNG)
   └── ui/  award list · shop in the Garage · medals in the Studio · cups screen · daily card · challenge banner
```

| File | What it does |
|---|---|
| `src/meta/progression.js` | Medal times from a track's lengths by speed class and its turning (`medalTimes`, `medalFor`); `raceAward` (place, first-time medals, bonuses, the factors and caps); `UNLOCKS` and `priceOf` (25 priced things, 95,500 credits: ten of them parts, see "The catalog"; a part that comes with its chassis, `carParts.comesWith`, is not listed and is unlocked with the chassis), `isUnlocked`, `buyUnlock`; the stored state, `migrateProgression` (which pays back 2,500 credits for each retired part a save had bought) and `createProgression` (the one writer of the progression key). |
| `src/meta/cups.js` | The 16 cups (`cup-<theme>-<difficulty>`), seeds per cup race, points, `cupStandings`, `finishCup`, trophies, prizes and the difficulty that opens with two trophies below. |
| `src/meta/dailyChallenge.js` | `dayKeyOf` (the UTC date since the hardening pass; called from `main.js` only), `dailyChallenge` and `resolveDaily`, the bounties as shares of what a race offers, the ×3 rule and the streak on calendar day numbers. |
| `src/meta/shareCodec.js` | The `#c=` code: `encodeShare`, the total `decodeShare` (never throws), `framesFromGhost`, `ghostRecordFromShare`. |
| `src/meta/metaGame.js` | The one object `main.js` talks to: `hooks`, `begin` (the frozen `RaceMeta` of `ctx.meta`), `lastSummary`, the shop, the cup in progress and the day's card. |
| `src/meta/officialTracks.js` | The 150 medal pairs (the catalog circuits as a car, the Jet-Extreme courses as a jet): `officialKeys`, `officialKey`, `shareCatalog`. |
| `src/render/photoRig.js` | Photo Mode's camera numbers (pure). |
| `src/render/photoMode.js` | Photo Mode itself: a second `PerspectiveCamera`, the panel (roll, FOV and bloom sliders, Hide HUD, Reset view, Save PNG, Leave), held keys, pointer orbit, pan and dolly, the pad, and Save PNG through `photoFileName`. It never touches the race, the camera rig or the race camera; closing puts the bloom back to its value at opening. |
| `src/ui/shareLink.js` | `buildShareLink({ recipe, vehicle, ghost, base })` (the only place a share link is built: the catalog index when the track is one of the 150, otherwise the recipe) and `createSharePanel` (copy inside the click, a selected field when the clipboard refuses, the length, the "include my best lap" switch). |
| `src/ui/awardView.js` | The award on the results screen (lines, total, balance, the medal row) and the medal and credit marks the screens share. |
| `src/ui/hud.js` | `setMedals(times)`: the next medal time under the lap timer in a standard race and a line on a better lap; the award, the cup and daily summaries and the challenge line on the results screen; `resultItems(summary)` (Share on every results screen); `setConcealed(on)` hides the race HUD for Photo Mode without resetting it. |
| `src/ui/trackStudio.js` | `deps.meta`: the credits, the medal held per track, the medal times of the selected track, the locked Jet-Extreme tiers with their price and Unlock, Reset progress with a typed confirmation, the newer-save and memory-only lines. |
| `src/ui/metaScreens.js` | `createCupsScreen` (the 4 × 4 grid of cups, start with mode and vehicle, Continue and Abandon), `createDailyCard` (the day's facts, the three bounties with ticks, the ×3 and streak lines, the earlier-date message) and `createChallengeBanner` (a friend's track and lap: race the ghost, look in the Studio, or dismiss). |
| `src/main.js` | The race kinds `single`, `testDrive`, `cup`, `daily`, `challenge`. A cup, daily or challenge race takes its options from `state.raceSpec` (only `autopilot` of the URL's developer parameters applies). `raceConfigFor` takes `raceOpts.rivalSeed`: a cup's rivals keep their cars through its four races. After a cup race the results offer Next race (or Cups after the fourth), never a restart of a booked race. The daily track is built once per day key; a race begins for the day of the card on screen, and a card of another day is redrawn instead. A `#c=` hash is read at boot and on `hashchange` (never with a track in the query), decoded through `shareCatalog`, and cleared with `history.replaceState` once the banner is answered; a challenge race uses the friend's ghost in place of the stored one and the results say who was faster. The `'photo'` app state (below). |
| `src/garage/garageUi.js` | `shop`: a price in place of the fit on a card the player does not own (one click asks, the second buys and fits), the credits, the Sandbox switch. |

#### The stored progression
One object under `STORAGE_KEYS.progression`: `{ v: 1, schema: 1, credits, earned, sandbox, owned: { part, livery, glow, jetTier }, medals: { [recordKey]: 0..3 }, cups, cupRun, daily, stats }`. `PROGRESSION_SCHEMA` is 1. `MIGRATIONS[n]` turns schema `n` into `n + 1`: a later change to the shape adds one entry and raises the constant, and never edits an old entry. `migrateProgression(raw)` is the only way a stored value becomes a state; it never throws and returns a fresh default for anything it cannot read. A value written by a newer build is neither used nor overwritten (the session plays in memory and the Studio says so). Another tab's write arrives through the `storage` event and `meta.reload()`, which writes nothing.

#### Medals and the 150 official tracks
On the 120 circuits (generator version 2) the Ace time comes from a speed profile, see "Circuits pass". On jet courses and version 1 tracks `aceTime = ACE_K · (Σ Lc / V[c] + B · K)` over the lengths by speed class and the curvature integral; Gold, Silver and Bronze are 1.04, 1.09 and 1.16 times Ace (the hardening pass re-fitted the constants to full-race laps: see below). A medal is earned by the best lap of a standard race (speed scale 1, crest hops on, the breaking switch off) that the player finished and drove. It is stored and paid only on the 150 official pairs (`officialKey`); other tracks show medal times but keep none. `scripts/golden/medals.v1.json` freezes the 150 Ace times; `node scripts/lib/metaChecks.mjs --write` rewrites it, only in a commit whose purpose is to change the formula or the tracks.

#### Share links
A link is `<origin><path>#c=<code>`; the code is `shareCodec.js`'s bit stream in base64url: 4 bits version (the `layoutVersion` of the track, 1 or 2), 1 vehicle, 1 catalog flag (then an 8-bit index into the 150, or theme, tier, 32-bit seed and an optional chunk list), 1 ghost flag (then rate, lap time, frame count, a raw first frame and blocks of up to 16 delta-coded frames per field), and a 16-bit FNV-1a checksum. A lap at 10 Hz is sent at 5 Hz when the link would pass 2,000 characters. `decodeShare` never throws: a damaged or foreign code shows "This challenge link is damaged or from another version" and the Studio opens as usual. A friend's ghost is raced, never stored.

#### Photo Mode
`P` (`KEYMAP.photoMode`) opens it wherever a race exists: the countdown, the race, the pause menu or the results; never the Studio or the Garage. `main.js` sets `state.app = 'photo'` and from then on the fixed-step loop does not run (it runs only in `'race'`), the accumulator is cleared, audio is told `paused`, `scene.update` and the theme run at dt 0, `cameraRig.update` is not called, and the frame is drawn with `photo.camera`. In first person the vehicle is drawn and the visor hidden. The frame it opens on is the player as drawn, the road's own normal (`surfaceBasis`, so a wall or a halfpipe orbits on the road's side) or the jet frame's normal, the tangent, and the race camera's position and FOV: opening does not move the picture. Photo Mode owns its keys; `uiActions` drains the race and menu actions. Leaving returns to the pause menu (never straight into the race) or to the results. Save PNG renders and calls `canvas.toBlob` in one task, so `preserveDrawingBuffer` stays off; the name comes from `photoFileName` and the extension from `PHOTO.FILE_EXT`.

The art check's part 8 (`photo`) steps a car race 8 s from the grid, freezes it and holds 120 frames at dt 0: every world matrix, instance matrix and uniform stays finite and unchanged and the race time does not move. It drives each control to both ends, checks that leaving restores the bloom and the race camera, and saves a picture that must have the drawing buffer's size, more than one colour and the name `slipstream-<track>-<yyyymmdd>-<hhmmss>`.

#### The `meta` check
`validate --only=meta` (about 11 s; `--full` about 35 s): the Ace times against the fixture, the band of Ace over the reference lap, every day of 2028 builds a challenge, share codes come back exactly and the decoder refuses damage, the 16 cups, the 23 prices, and the pacing band of the economy.

### Hardening pass — gameplay, automation and systems

Not a stage: an audit of `main` after Stage 5 and its fixes. The package of tested code changed four engine files as one unit, the meta modules and the checks; the UI around it was written on top.

| File | What it does |
|---|---|
| `src/meta/qrCode.js` | A QR generator (pure): byte mode, levels L and M, versions 1 to 40, all eight masks. `qrEncode`, `qrCapacity`, `qrVersionFor`, `qrScale`, `drawQr` (paints on a 2D context it is handed). Pinned by fixture hashes of 80 symbols; checked module for module against two independent programs. |
| `src/meta/shareQr.js` | Which link a QR code carries: the lap at 10 Hz, at 5 Hz, or the track alone, whichever fits a version 25 symbol (117 modules, 1,273 characters at level L). |
| `src/ui/shareLink.js` | `buildQrPlan`, `qrCaption`, `qrFileName`, `qrLayout`, `codeFromInput`; the share panel's QR block (Track / Track + my lap, the canvas, the caption, Save image). |
| `src/ui/resumeHold.js` | The resume hold as a pure rule: `needsHold(phase)`, `holdCount(elapsed)`, `holdStep(app, elapsed, pauseKey)`. |
| `src/ui/hud.js` | `WRECK_CAUSES` (car and jet), `lapDeltaText`, `toastFor(e, { jet, lapRef })`, `setHold(text)`. |
| `src/ui/metaScreens.js` | The daily card on the UTC date: the track tag, the countdown to the next track (`msLeft`, `onNewDay`), today's best (`dailyBestText`), earlier days (`dailyLogLines`), Share today's track. |
| `src/garage/loadouts.js` | `rivalBasis(loadout, daily)`: a daily's rivals are drawn around `DEFAULT_LOADOUT`. |
| `scripts/lib/hardeningChecks.mjs` | The `seams` check (chunk joints against `adjacency` plus the two `STRUCTURAL_JOINTS`, width rate, curvature, pitch and banking steps, frame spacing, gap lengths and falls) and the `feel` check (random-stick races, the rail tap and hard hit, a lap without steering, falls from the open bridge). |

#### The engine changes
- **The end of a fall.** A car over a gap or an open edge falls until it is `FALL_DEPTH` 12 m down, or `FALL_LIP` 1 m under a road that is whole again (rails, no gap): it hits the far side instead of driving on under the deck and through the land. The land a theme draws keeps `FALL_DEPTH` clear below gaps and open edges.
- **The rail.** A falling car is never clamped to a rail. The rail costs speed only while the car presses on it (the larger of its closing speed and `pen / dt`, so a narrowing road still costs); a real impact leaves the rail with 12 % of its closing speed (at most 2.5 m/s) and the body turns along the rail. `WALL_TOUCH 0.06`, `WALL_PRESS_REF 0.15`, `WALL_REBOUND 0.12`, `WALL_REBOUND_MAX 2.5`; `WALL_HEADING_KEEP` is gone.
- **The tunnel mouth and the lip.** `tk.jet.mouth` names, for every frame within 250 m ahead of a tube, the tube's first frame; the canopy's radial clamp applies ahead of it as a cone (`MOUTH_FUNNEL` 0.2 m per m). A half-pipe lip that rises more than `WALL_RISE` 0.4 m in a step stops a jet sideways.
- **Row rules at race time.** `prepRows` drops a row within the clear distance before a demanding chunk (110 m before `narrow_abyss_bridge`, 90 before `zero_g_launch_ramp`, 80 before a split, 70 before a corkscrew, Möbius or hairpin, 60 before a chicane, dive or spire, 50 before a half-pipe; scaled with the spacing floor; gauntlet rows exempt) and a timed gate (`crusher`, `pulse_ring`) where the road banks more than 15°. `track.obstacles` never changes; the Studio preview and the race both draw `activeObstacles(track)`.
- **Steer keys.** With both held, the one pressed last wins.

#### Fingerprints since the hardening pass (Node 22 and 24 alike)

| Check | Value |
|---|---|
| laps | `0x6d82543b` |
| race-speed | `0xb6d92289` (`0x4ec453ae` before the impact pass) |
| race-combat | `0x19d62d29` (`0x7e5220b1`) |
| race-fast | `0xfcabef84` (`0xe2a3e2cb`) |
| jets on circuits, speed | `0xc22a1b3a` |
| jets on circuits, combat | `0x3b9e266c` |
| jet courses, speed | `0xf11cf8e4` |
| jet courses, combat | `0x547bfe6e` |

#### Medals, prices and the daily
`MEDAL.FACTORS` 1.16, 1.09, 1.04, 1; `MEDAL.V.car` 0, 98, 98, 104, 104; `MEDAL.V.jet` 0, 82, 98, 123, 138; `MEDAL.B` 0.67 (car), 1.07 (jet); `MEDAL.ACE_K` 0.970, 0.998, fitted to the fastest lap of full races at full skill on all 270 pairs. Prices: part 2,500, livery 1,500, glow 1,000, jet tiers 8,000, 16,000, 26,000 (85,500 in all). The day key is the UTC date; `daily.log` keeps the best lap, race time, place and runs of up to 14 days (fair runs only, no schema bump). A daily race counts for the day it started on.

#### The resume hold
Resuming a pause taken while racing enters the `'resuming'` app state for 1.2 s of wall-clock time (3, 2, 1 in the HUD's count). Nothing is stepped and the scene is drawn still; the pause key, a blur or a hidden tab go back to the pause menu. A pause on the grid, in the countdown or after the finish resumes at once. Leaving Photo Mode goes to the pause menu, so it resumes through the hold too.

### Mobile — touch controls, Tilt and the phone layout

| File | Responsibility |
|---|---|
| `src/ui/touchCore.js` | The on-screen controls' rules, pure: `layout` (buttons as circles, the stick's zone; shrinks until `fits`), `hitTest`, `stickMove`, `throttleOf`, and `createTouchCore` (the fingers: `down`, `move`, `up`, `tick`, `release`). Owns every size and dead zone (`TOUCH`). |
| `src/ui/touchControls.js` | The DOM half: one layer takes every pointer, the circles are drawn where `layout` says, `frame({ visible, race, dt })` writes `input.touch` and `input.press`. Reads the race, never writes it. |
| `src/ui/tiltCore.js` | Tilt mode's rules, pure: `upOf` turns the browser's angles into one "up" vector in screen axes, `steerAngle` and `leanAngle` read it, `createTiltCore` smooths it, keeps the level and returns `steer`, `pitch`, `throttle`, `brake`. Owns every angle (`TILT`). |
| `src/ui/tilt.js` | The motion sensor: iOS's question, the readings, and `onFail('refused' \| 'missing')`, after which `main.js` goes back to Touch. |
| `src/ui/device.js` | Is this a touch device, a small one, held sideways? Puts `touch` and `compact` on `<html>`, shows the "turn your phone" card, takes a phone's race to full screen and landscape where the browser can. `?touch=1` or `0` forces it. |
| `src/ui/viewport.js` | The part of the window a player can really see. `viewSize()` is the only place that reads the window's height; `watchViewport` keeps it in `--vh`, keeps `--guard`, and sends the `resize` that Safari forgets. |
| `src/ui/mobile.css` | Every phone rule, scoped to those two classes. |
| `src/ui/haptics.js` | `hapticFor(event)`, pure: the vibration pattern of a race event of the player, or null. `createHaptics(settings)` buzzes where the browser can (`settings.haptics`, default on). |
| `src/ui/controlsCard.js` | The on-screen controls in words, pure (`controlRows(jet, settings)`): the pause menu's rows on a phone, and the card shown once before the first race with each vehicle. |
| `src/ui/input.js` | A third source next to keys and pad: `touch` (held values), `press(name)`, `releaseTouch()`, `lastDevice`, `useDevice(name)`. |

- **GAS is the throttle key.** It is held in every phase, so it revs the start in the countdown. The finger that pressed it keeps the gas on while it slides onto DRIFT, OVERDRIVE, FIRE or ABSORB; only while it is on BRAKE is the gas cut. A test drives the same race by key and by GAS and compares it step for step.
- **OVERDRIVE is a switch** over the engine's held input. It falls back when `isOverdrive` ends, or when the engine has not taken it within 0.25 s.
- **A jet** has no GAS: AIR BRAKE takes the big place, REV stands there until GO, and ROLL rolls the way the stick points.
- **Tilt mode** (`settings.controlMode: 'tilt'`, default `'touch'`; chosen in the Studio or the pause menu, on a touch device only). The phone steers against the horizon; BRAKE (a jet's AIR BRAKE) and LEVEL take the stick's place. Leaning is a jet's pitch, and a car's gas and brake with `settings.tiltGas` (default off), measured from how the phone is held when the controls appear and as the countdown begins; LEVEL takes that again, steering included. The values join the fingers' in `touchCore.tick`, so tilt reaches the engine as `input.touch` does. It needs a secure context (HTTPS or localhost).
- **The device used last wins** (`input.lastDevice`). A bound key or any pad input hides the controls and lets go of their values; a finger brings them back.
- **`touch`** means a finger was used last: the controls show and the race readouts move clear of the thumbs. **`compact`** means a touch device under 500 px on its short side or narrower than 900 px: the phone layout, which stays with a pad connected.
- **The player's own layout** (Studio, Settings tab): `touchScale` (0.85, 1, 1.15, 1.3; a layout that does not fit shrinks), `touchSwap` (mirrored; `#ui` gets `swap` and the race readouts change sides), `touchSteer` (`'stick'` or `'arrows'`, cars only) and `touchThrottle` (`'hold'`, the default, or `'auto'`: the car drives by itself from GO, and the big button revs until then).
- **The visible height.** With a second tab open, Safari on an iPhone held sideways adds a bar of tabs (33 px) and may tell the page nothing: `100%` and `bottom: 0` then end behind the screen's edge. On a touch device `#ui` and the canvas are therefore `--vh` high, read every 250 ms, and `#ui` has a transform, so every `position: fixed` screen inside it is placed against `#ui`. Where Safari reports the old height everywhere, `--guard` (part of `--sb`) keeps the missing height free. New screens go inside `#ui`, use `%` and `var(--sb)`, never `vh`, and size code calls `viewSize()`, never `innerHeight`. While a text field has the focus the height does not change. A computer is not affected.
- **One game, one DOM.** The phone layout is `mobile.css` over the desktop's nodes; no screen is built twice.
  - *Studio:* every row carries `data-tab` and the panel `data-show`; in `compact` only the rows of the shown tab are displayed (Track, Race setup, Events, Settings). The panel is the left half; a fixed RACE button is at the top right, where no browser bar can cover it, and the strip at the bottom right. `previewOffset` in `main.js` centres the track in what is left.
  - *Garage:* the parts take the left 46 %. `More` (class `more` on the root) puts Reset, Test Drive and the Sandbox switch in the view switch's place; the performance panel is a seventh tab, `Stats` (class `stats`).
  - *Cups, Daily, a received challenge, Share:* full-screen pages with a sticky header.
  - *Photo Mode:* one finger orbits, two pan, a pinch dollies; `Hide panel` clears the picture and a tap brings the panel back. The pause menu and the results get a `Photo` item when a finger was used last, because a phone has no P key.
- **Every control of the phone layout is at least 44 px tall**, and text fields use 16 px type (smaller makes iOS zoom the page). Checked in a browser at 640 × 290, 734 × 309, 750 × 342 and 932 × 430, not by `npm test`.
- **Phone fit.**
  - *Picture.* A touch device that has never chosen a quality starts on `LOW`, and `LOW` there is `PHONE_LOW` (`quality.js`): a pixel ratio up to 2 inside 1.2 million pixels, where a computer's `LOW` keeps its ratio of 1. `createPipeline({ phone })` picks the profile.
  - *Automatic resolution.* In a race on a touch device, `resolutionStep` (pure) lowers `pipeline.setScale` by 0.85 after 3 s under 50 fps, to 0.6 at most, and raises it again after 10 s over 58 fps, twice a race at most. At the floor and no faster than at full size, it restores the full size and stops for that race.
  - *A lost WebGL context* pauses the race and shows a card; a tap reloads the page. Nothing is rebuilt in place: the reflection captures live only on the GPU.
  - *The screen stays awake* in a race (`device.setAwake`, the Screen Wake Lock API; it needs HTTPS and refusals are ignored).
  - *Home Screen.* `public/manifest.webmanifest` (`display: fullscreen`, `orientation: landscape`) with `public/icon.svg`, and the two `web-app-capable` meta tags. The icon is the one hand-written file that is not code: it is text, and none of the formats `CLAUDE.md` rules out.
- **Sound** unlocks on `pointerup`, `touchend` and `click` too, because a landing finger is no user gesture, and resumes a context iOS has `interrupted`.

### Impact pass — what a car does when it hits an obstacle

Not a stage: physics only, cars only. Nothing draws `RacerState.damage` yet, and a jet's hit is unchanged.

| File | What it does |
|---|---|
| `src/engine/impact.js` | `impactGeometry`, `impactKeep`, `impactSpeed`, `impactDamage`, `applyCarImpact`, `stepSpin`. |
| `src/engine/race.js` | `obstacleRows` applies the impact and emits `IMPACT`; the damage level and its repair; `race.brokenUntil`. |
| `src/ui/hud.js` | The toast rule below; `damage` and `breakables` in the debug overlay. |
| `src/render/obstacleSkins.js`, `worldScene.js` | `update(tau, brokenUntil)`: an obstacle that is down is not drawn. No debris, no fade. |
| `scripts/lib/impactChecks.mjs` | The rig (one car, one obstacle, a flat straight), the rammer (30 circuits) and the `impact` check: the cost, throw, fishtail and hop of a hit, no wreck or fall from an impact, with the breaking switch off and on. |

- **The hit.** `square` is the share of the car's front inside the blocked interval. It scales the kept speed (`lerp(KEEP_CLIP, keep, square)`, never under `V_FLOOR`), the shove away from the obstacle's middle (inward when the obstacle reaches a road edge), the fishtail, the dive and the damage. The shove turns the path (`aux.psiV`); the fishtail is only added to `yawSlip`, and rests at exactly 0. A low barrier met squarely enough launches the car in the crest-hop state. Laser and ring do not push.
- **Events.** `IMPACT` carries side and squareness and is separate from `HIT`; a later look and sound scale with it. `RACE_EVENTS` order is part of the race fingerprints: append, never insert.
- **Damage.** `RacerState.damage` (0 to 1) rises with obstacle, weapon and hard rail hits, repairs after 4 s without one, and is cleared by a wreck. No engine rule reads it.
- **Toasts.** No word for what the car itself shows: a car that drives into an obstacle, falls into a gap or drives off an edge gets no toast. Weapon hits, `BLOCKED`, `SYSTEM LIMP`, `FLOW LOST`, `OUT OF BOUNDS`, `WRECKED`, `RESET` and everything of a jet keep theirs. In `WRECK_CAUSES`, `''` is "no toast" and `null` is "does not occur".
- **The breaking switch.** `RaceConfig.breakables` (off; `?break=1` in the URL, no menu entry; never in a cup, daily, challenge or jet race). A pylon or low barrier goes down for 7 s when a car drives into it and never comes back with a car within 300 m behind it. `race.brokenUntil[id]` is the race time it is back; rivals, projectiles and the renderer read it. Such a race is not a standard race: no records, ghosts or medals.
- **An outward shove relies on rails.** Every obstacle row stands on a railed frame (generator rule V4). If that rule changes, `impactGeometry` must throw inward at an open edge.

### Car customization standard — more slots, looks, and cars saved as model files

Not a stage: the garage only. The physics does not change. The catalog is the four modelled cars and their own parts (112 builds); the code-drawn parts of Stage 3 are retired from it (see "The catalog" below).

| File | What it does |
|---|---|
| `src/contracts.js` | Set 8: `CAR_PART_SLOTS`, `CAR_KIT_SLOTS`, `CAR_LOOK_SLOTS`, `CAR_KIT_REMOVABLE`, `KIT_STOCK`, `KIT_NONE`, `CAR_FOOTPRINT`, `CAR_MOUNTS`, `CAR_BODY_NODE`, `kitNodeName`, `CAR_MATERIALS`, `carMaterialRole`; `PartLoadout.look` and `kit`. |
| `src/garage/carParts.js` | `KITS` (the body kit pieces each chassis offers), `kitOptions`, `sanitizeKit`, `KIT_LABEL`, `KIT_PIECES`. |
| `src/garage/loadouts.js` | `LOOKS` (finish, accent, rims, tint, decal, trail), `DEFAULT_LOOK`, `sanitizeLook`, `paintOf(loadout)`, `trailOf(loadout)`, `copyLoadout`; rivals draw their looks from a generator of their own. |
| `src/garage/lookAlikes.js` | `ALIKE`, `looksAlike`, `sharedPieces`, `paintDistance`, `twinsOf`, `settleGrid`, `paintChoices`, `repaint`: cars of one race that look alike, and the paint that tells them apart. Pure. |
| `src/ui/paintCard.js` | `createPaintCard`, `paintCardText`: the card that offers the player another colour before the race. Keyboard, gamepad and touch. |
| `src/garage/carMaterial.js` | Paint slots 3 (rims), 4 (windows) and 5 (accent), the decal, the pearl tone, `MATERIAL_SURFACE`, `STOCK_TRIM`, `paneMaterial`. |
| `src/garage/carVisuals.js` | `chassisMounts(hard, fender)`; each chassis returns its diffuser as a kit piece of its own. |
| `src/garage/carAssembler.js` | Parts are placed from the chassis' mounts and scaled to its seats; `kit.chassis(id, pieces)`; a chassis, wheel, reactor or wing adopted from a file, and `partFiles: false` or the `GEN` suffix for the generated stand-in; `setTrail`. |
| `src/garage/partStandard.js` | `readChassis(object)`, `adoptChassis(id, object)`, `adoptedChassis`, `dropChassis`: a chassis model file read into the assembler's record, or the reasons it is rejected. `adoptChassisFar(id, object)` attaches a reduced copy. `readPart(slot, object)`, `adoptPart(slot, id, object)`, `adoptPartFar`, `adoptedPart`, `dropPart`, `partKind` do the same for a wheel, reactor or wing file. |
| `src/garage/garageUi.js` | A tab lists several slots in titled sections; the `Body` tab; `setHover(slot, id)`. |
| `src/garage/carFiles.js` | `CHASSIS_FILES` (chassis id to its file in `public/cars/`), `CHASSIS_FAR_FILES` (its reduced copy), `PART_FILES[slot]` (wheel, reactor and wing ids to theirs), `PART_FAR_FILES` (their reduced copies), `carFiles()`, `loadCarFiles()`. |
| `scripts/check-part.mjs` | `node scripts/check-part.mjs part.glb`: what the game reads from a chassis, wheel, reactor or wing file, and exit code 1 when it rejects it. |

- **One file per part, never one per build.** A build is put together at load. The game has three kinds of slot. Four **part** slots (chassis, wheels, reactor, wing) change the `VehicleSpec` and each plugs into a mount. Six **body kit** slots (splitter, skirts, diffuser, scoop, vents, cover) are pieces that follow one body's skin, so each chassis lists its own in `KITS`; vents and cover close a hole and cannot be taken off. Six **look** slots are settings of the shared material and need no model at all.
- **Mounts.** Every chassis has the markers of `CAR_MOUNTS`, each with a seat. A wheel mount is the hub centre of the seat's wheel; a narrower wheel is set flush with the seat's outer face and every wheel stands on the road. A chassis file may save its own seat sizes on a marker (glTF extras): wheels are scaled in radius and width, the reactor uniformly, from the contract's seat to that one. The generated chassis compute the same mounts from their hard points, so both kinds go through one code path.
- **Materials.** A part file's material whose name starts with a `CAR_MATERIALS` name is driven by the build; the longest name wins (`ss_glass_quarter` is glass). Any other material keeps its colour, metalness and roughness. `COLOR_0` multiplies the colour in both cases. Glass saved see-through is drawn apart from the solid car at its saved opacity, with a material that shares the car's uniforms. Only the front of a face is drawn, so every visible face points outward, and textures are not drawn.
- **One material, one program.** Looks are uniforms of the car material. `setLivery` writes every one of them on every call, because materials are recycled between cars.
- **The decal is car-space mathematics, not a texture:** up to two stripes along the car and a sill band, in the livery's second colour, on surfaces tagged `paint`. A part built in a space of its own uses `panel`.
- **Defaults are the old look.** The first id of every `LOOKS` table reproduces the car as it was. A stored build, a ghost or a rival without `look` or `kit` gets the defaults; `STORED_VERSION` stays 1.
- **Free for now.** `isUnlocked` is not asked for looks or kit pieces, so the price ladder is unchanged.
- **The first modelled chassis.** `public/cars/white_hypercar.glb` (the white hypercar: 265,000 triangles, 1.25 MB meshopt-compressed) is the body of `interceptor_v8`, the default chassis; `carFiles.js` loads it behind the first screen and the garage swaps to it when it arrives. The generated Interceptor stays as its stand-in: before the file is there, if it fails, and with `partFiles: false`. The part's numbers and its id do not change. A chassis from a file gets no front element from the aero kit and no wishbones.
- **Reduced copies.** `CHASSIS_FAR_FILES` and `PART_FAR_FILES` give a file a second file with the same nodes, markers and materials and a quarter of the triangles (the white car whole: 354,000 in full, about 100,000 in the copy), made from the full file with `gltf-transform simplify --ratio 0.25 --error 0.01`, never by hand. Up close the copy's glossy panels show uneven reflections; a few car lengths away the two look the same. `adoptChassisFar` and `adoptPartFar` turn down a copy that is not the same part. `buildCarModel`'s `detail` is `full` or `far`; `garageHooks.fileDetail(quality, role)` gives the player's own car `full` and every rival, the ghost, and every car on LOW `far` (the requester's choice). The garage always shows the full model. Kit pieces come off both.
- **The starter build** is that car as its reference sheet shows it: the paint `ceramic_white` (white over carbon), finish `gloss`, accent `teal`. `arctic_silver` stays a free starter paint. A stored build, ghost or rival that names a paint but no look keeps the first id of every look table. Rivals never wear `ceramic_white` (`RIVAL_LIVERY_IDS`) and a daily's grid is drawn around the fixed `DAILY_BASIS`, so every rival grid that could be drawn before is drawn the same now.
- **Wheels, reactors and wings from files.** `CAR_PART_NODES` names the node of each (`wheel`, `reactor`, `wing`); the node's origin is the part's origin and goes on the mount, whatever the node's place in the file. A file is the model of a part id of `PARTS` (`PART_FILES`). Its stand-in (shown until the file has loaded, when it fails, and with `partFiles: false`) is the code-drawn shape of the same id where there is one, else that of the default part of the slot. One wheel file serves four corners: mirrored for the left, scaled in radius and width from its own `radius` and `width` to each seat, with `wheel_fixed` for what does not spin; a chassis with fenders still adds its own. A reactor is scaled uniformly from its own `width` and `height` to the seat and slid forward until it is inside the footprint; every `nozzle*` empty is a flame. A wing is never stretched, only shrunk to a smaller pad or to the room above and behind the mount; it is the rear element alone, so a chassis that takes the kit's front element keeps the generated one; its optional `flap` is the air brake, at rest as saved. A reactor from a file has no iris.
- **The first modelled parts.** The white car's own wheel (18,300 triangles, drawn four times), reactor (10,900, two outlets) and wing (3,800) are the models of the default parts `hybrid_tread`, `capacitor_bank` and `active_canards`, on every chassis. On a generated chassis the reactor is scaled up to the larger seat, the wing is shrunk to the room above and behind its mount, and the kit's generated front element stays.
- **The second modelled car.** `public/cars/green_prototype.glb` (a Le Mans style prototype, 219,000 triangles in its refined second version) is the body of `basilisk_xp`, and its wheel (12,700 triangles), reactor (346) and wing (2,100) are the models of `vortex_blades`, `hex_drive` and `swan_neck_wing`: parts that exist only as files. Its body is 4.40 m long, 10 cm past the footprint at each end, and its rear axle is at z 1.50: the physics does not see either. Its paint is the tenth livery, `emerald_green` (0x0f6b40 over carbon), a free starter paint that rivals never wear. A build keeps its paint when the chassis changes: no chassis has a paint of its own. A part of a few thousand triangles has no reduced copy.
- **Look-alikes are repainted** (the requester's rule; `src/garage/lookAlikes.js`, pure). Two cars of a race look alike when they have the same chassis, at least 80 % of their nine other pieces in common (three parts, six body kit pieces: one part may differ, two may not) and body colours that look the same. Colours are compared in OKLab with lightness at half weight and the limit 0.07, not by id: the two whites and silver are one colour, and so are the two greens. `raceConfigFor` passes the grid through `settleGrid(grid, seed)`, which gives the later rival of a pair a metallic paint no other car comes near, chosen by the race seed (a cup's `rivalSeed`, a daily's seed). It runs after `rivalLoadouts`, so no draw of a grid moves, and it changes paint only: specs, physics and fingerprints are those of the grid as dealt.
- **The player is asked, not repainted.** When a rival looks like the player's car, `startRace` first opens `src/ui/paintCard.js` (`askPaint`): the paints that are free or owned and near no car on the grid, or the player's own. A pick is fitted and stored like a paint chosen in the garage, so the next race does not ask. Keeping the colour stores its id in `settings.keptPaint`, is not asked about again for that paint, and leaves the repainting to `settleGrid`. No card with `?autopilot=1`, in a test drive or for a jet. In a daily the parts and the deal stay the same for every player; only the colour of a rival that looks like the player's car can differ.
- **The metallics** (`METALLIC_IDS`, eight paints) exist for this. They are free starter paints in the garage, `rivalLoadouts` never deals them, and each is at least 0.09 from every other paint.
- **The third and fourth modelled cars.** `silver_streamliner.glb` (a long-tail streamliner, 242,800 triangles) is the body of `argent_lt`; `blue_roadster.glb` (an open two-seater, 213,300) that of `riptide_rs`. Their wheels, reactors and wings are parts that exist only as files, like the green car's. The roadster has no roof, so its file has no `kit_scoop` and no spare `roof` or side mounts, and its `KITS` entry has no scoop. Every part over a few thousand triangles has a reduced copy at a quarter; the roadster's wheel (44,100 triangles, drawn four times a car) is reduced to an eighth. Neither car has a paint of its own: Arctic Silver and Glacier Blue, both free, are the nearest.
- **The catalog is the modelled cars** (the requester's decision: the code-drawn cars "are not in the same league"). `PARTS` has four parts per slot, the white car's first:

  | Slot | White car (starter, free) | Green car | Silver car | Blue car |
  |---|---|---|---|---|
  | chassis | `interceptor_v8` Vesper GT | `basilisk_xp` Basilisk XP | `argent_lt` Argent LT | `riptide_rs` Riptide RS |
  | wheels | `hybrid_tread` Halo Spokes | `vortex_blades` Vortex Blades | `aero_discs` Aero Discs | `drift_forged` Drift Forged |
  | reactor | `capacitor_bank` Gemini Core | `hex_drive` Hex Drive | `triport_siphon` Tri-Port Siphon | `quad_pulse` Quad Pulse |
  | wing | `active_canards` Active Wing | `swan_neck_wing` Swan-Neck Wing | `longtail_fin` Longtail Fin | `clubsport_wing` Clubsport Wing |

  Every part that is sold costs 2,500 credits. The silver car's reactor and wing come with it and are not sold: the Argent LT costs 7,500, so each car is 10,000 in all.

  The white car's four keep their ids and numbers from Stage 3; only their names changed. The green car's four carry the numbers of the retired Dart Mk1, Mag Claws, Overdrive Turbine and Tri-Wing Downforce, and the blue car's wheels those of Drift Slicks, which were balanced against them. The silver car's chassis, reactor and wing started from Titan Rig, Slipstream Siphon and Low-Drag Fin; as one car that takes nothing else those were slow (mean place 5.42 in pack races), so the chassis launches a little harder (`accel` x 0.97, was 0.95), the reactor adds top speed (x 1.01) and the wing keeps more downforce (x 0.96, was 0.94). The silver car's wheels and the blue car's chassis, reactor and wing have numbers of their own. `--balance` over the 112 builds: spread 1.32%, largest gap between the parts of a slot 0.51% of lap time, mean place per part 4.12 to 4.84. What follows from the catalog:
  - **Stored builds.** `sanitizeLoadout` replaces a retired id by the default part of its slot; `STORED_VERSION` stays 1. A save that had bought a retired part gets its 2,500 credits back in `migrateProgression` (once: the save written next no longer lists it; the schema stays 1).
  - **Rival grids change with the catalog.** Each slot deals its four parts in turn, so on a grid of seven every chassis appears once or twice; the other slots then follow the chassis (a silver car gets its own reactor and wing, and a silver reactor dealt to another car gives way to that car's own). The builds of every race and every daily differ from those drawn before a catalog change. `DAILY_BASIS` and `RIVAL_LIVERY_IDS` are unchanged. Every rival is a modelled car, drawn from its reduced copy.
  - **Track layouts do not change.** A race spaces the rows of a track for `fastestTopSpeed`. The fastest build is now 103.525 m/s (the silver car: its reactor and wing are kept under the old maximum on purpose), so `fastestTopSpeed` has a floor at the 104.0375 m/s of the first catalog (`DESIGN_SPEED_FLOOR`): every track, medal time, ghost and physics fingerprint is as it was.
  - **The code-drawn shapes stay in `carVisuals.js`.** Four are stand-ins; the other eight are built only by tests and the `cars` check, and can be deleted with those tests. In Node no file is loaded, so the `cars` check and most tests see every build as the default stand-in; `scripts/lib/testParts.mjs` adopts a small wheel where a test needs two builds to differ, and `carStandard.test.mjs` loads the shipped files.
- **What fits what** (the requester: slots that do not fit a car must not be offered, "so players don't choose forcibly and make abominations").
  - **Kit slots** are per chassis: a chassis has the kit pieces its file has `kit_<slot>` nodes for, `KITS` lists them, and the Body tab shows no section for a slot a car lacks (an open roadster has no `kit_scoop`, so no roof scoop).
  - **Wheels, reactors and wings** go on every chassis unless a file carries the custom property `own_only` (`CAR_OWN_ONLY`, 1 or true): on a mount marker (`mount_wheel_*` all four, `mount_reactor`, `mount_wing`) the chassis takes only the part made for it in that slot; on a part's node the part goes only on the chassis it was made for. `check-part.mjs` prints what a file says.
  - **The table repeats the files**, because builds are checked before a file has loaded: a part names its chassis (`PARTS[id].of`), a chassis lists `ownOnly: [slot, ...]`, a part may have `ownOnly: true`. `carStandard.test.mjs` compares the table with the shipped files. `fits`, `partsFor`, `ownPart`, `fallbackPart` and `fitParts` in `carParts.js` are the only readers.
  - **Enforced in four places.** The garage lists `partsFor(chassis, slot)`, and fitting another chassis keeps the parts that fit it and swaps the rest (`withItem`, `partEffects`). `sanitizeLoadout` repairs a stored build, a ghost's or a shared one: a part that does not fit gives way to the default part where that fits, else to the chassis' own, which therefore comes with the chassis even when it is locked. `allBuilds` lists only builds that fit. `rivalLoadouts` swaps a dealt part that does not fit for the chassis' own, keeps its repair swaps to builds that fit, and as a last resort gives a rival any other fitting part that makes its build unique.
  - **Today the silver car is restricted:** its file has `own_only` on `mount_reactor` and `mount_wing`, and its reactor and wing files have it on their nodes. So the Argent LT has four builds (any wheels), its Reactor and Aero tabs show one card and a line that says why, and the other three cars are never offered its reactor or wing. The white, green and blue cars swap everything among themselves.
  - **A part that comes with its car is not sold apart** (`comesWith`, `partsWith`): one that goes only on its own chassis, or whose chassis takes nothing else in the slot. `progression.js` leaves it out of `UNLOCKS`, prices the chassis one part price higher for each, and answers `isUnlocked` for it with the chassis. Without this a bought car could not be built.
  - **A restricted car needs enough builds for a grid.** A chassis is dealt to one or two of seven rivals, and the silver car's four builds cover that. `rivalLoadouts` with an `allow` that leaves only that chassis cannot give seven different builds (no caller does this).
  - **A car without a wing** is not supported: `mount_wing` stays required, because every build has a wing part with numbers. It needs a "no wing" part in the catalog first.
- **Not done yet.** The spare mounts (`roof`, `nose`, `side_l`, `side_r`) carry nothing. Jets have no mounts. The `cars` check does not measure the shipped files (clearance of a modelled wheel in a modelled arch is checked by eye and by the `carStandard` tests). No frame rate has been measured on a real GPU with eight modelled cars on a grid. `loadCarFiles` fetches every car file when the game starts (6.5 MB for the four cars and their copies, 2.3 MB when there were two): fetch a car when a build first needs it before many more are added.

### Circuits pass — folded circuits (generator version 2)

The requester's verdict on version 1: "the tracks aren't really good and complex. simple circles mostly". It was right: a version 1 lap walks 65 % of its length and closes with one arc, which leaves 5 to 6 corners a lap, nearly all to one side. Version 2 starts from a closed, folded plan.

| Per lap (mean), Rookie / Pro / Elite / Master | Version 1 | Version 2 |
|---|---|---|
| corners (25° or more) | 5.5 / 5.8 / 5.5 / 6.4 | 9.7 / 11.7 / 14.5 / 16.3 |
| ... of them to the other side | 1.0 / 1.2 / 1.3 / 1.8 | 3.3 / 4.8 / 6.3 / 6.5 |
| degrees turned | 383 / 379 / 391 / 435 | 770 / 866 / 1,016 / 1,117 |
| places where the lap crosses itself | 0 | 0.3 / 0.5 / 0.8 / 1.3 |
| height between the lowest and highest point (m) | 18 / 51 / 79 / 83 | 59 / 82 / 101 / 130 |
| length (m) | 4,298 / 5,270 / 6,322 / 6,736 | 4,126 / 5,004 / 5,930 / 6,687 |
| obstacle rows | 4.9 / 9.4 / 12.3 / 16.0 | 8.9 / 12.8 / 17.1 / 20.5 |

- **The plan** (`trackLayout.js`, steps 1 to 7 in its header). A random tree of grid cells is outlined; two facing sides may swap ends, so the lap crosses itself; uneven columns, jitter and shear make a polygon of it; corners become turns with eased ends, close pairs hairpins, long sides esses; set pieces of the chunk library go on the long sides. 48 to 100 plans are drawn per attempt and scored (corner count, both hands, a mix of radii, crossings, signature pieces, no long empty side). The four themes have a hand of their own (`TL.FLOW`): square city blocks in Cyber Grid, slanted sweepers in Arctic Overdrive.
- **Heights.** `raise` adds hills and lifts one road of each crossing. The two roads of a crossing are at least 24 m apart (30 m planned); two other stretches keep 40 m from edge to edge or 24 m of height. `TrackDef.crossings` lists every crossing.
- **Chunks stay the vocabulary.** Every stretch is a chunk instance of `chunkLibrary.js` and every joint obeys `adjacency`, so surfaces, cameras, anchors, hazards and the scenery needed no change. All 120 recipes, and 800 random seeds, build.
- **Obstacles** (`O2` in `obstacles.js`). Rows are planned closer (190, 165, 145, 137 m by tier), may stand in wide corners (radius 130 m and more) and nearer to pads (15 m), keep 40 m before and 20 m after a tighter corner and 60 m from a crossing, and obey the race rules (`rowRule`) when planned: all 1,750 rows of the catalog race.
- **What an older thing does.** `trackKey` starts with `g1-` or `g2-`, so best laps, ghosts and medals of the 120 circuits start fresh and the old ones stay stored under their old keys; credits and unlocks are untouched. A saved track or a random recipe with `v: 1` keeps its layout. A share code with version nibble 1 that names a catalog circuit opens that circuit's old layout as `<id>-v1`, a shared track without medals. Jet courses are chunk sequences: their layouts, keys, records and medals did not change.
- **Medals.** `aceTime` of a version 2 circuit is `K · profileTime(track, MEDAL.PROFILE[vehicle])`: the lap time of a point that takes each corner at the speed its grip allows, brakes ahead and picks up after it. Fitted to the fastest full-race laps at full skill on the 120 circuits; the `meta` check holds it between 0.91 and 1.07 of them, and the mean between 0.98 and 1.02.
- **Rivals.** `TUNING.ai` was tuned again on these circuits (a lower pace at low skill, `MISTAKE`, `RUBBER`). With more corners a mistake costs more, and rivals crash 4 to 24 times in a three-lap race of seven.
- **Turn boards** (`trackSigns.js`): no board stands ahead of or inside the corner before the one it announces.
- **Tests with reference numbers use version 1 circuits** (`catalogV1()`, `recipeV1(id)` in `scripts/lib/synthTracks.mjs`), so they still prove that the solver did not move. `trackLayout.test.mjs` holds the shape of version 2: corners by tier, both hands, crossings found from the frames alone, the room between two stretches, repeatability. The physics fingerprints in `LIMITS.physics` were re-pinned for the new circuits on Node 22 and 24; no solver code changed.

## 5. Extension Seams for Later Stages

| Seam | Where | Used by |
|---|---|---|
| `ThemeHooks` (`buildEnvironment`, `skinRoad`, `skinObstacle`, `buildAnchor`, `update`, `dispose`, `palette`) | passed to the render layer by `main.js` | Stage 2 (in use: `themeManager.hooksFor`; `ThemeBuildContext` adds `density`, `pipeline`, `lights`, `road`) |
| `TrackDef.anchors`, `TrackFrame.profileBlend`, `engine/trackProfile.js` | road and surroundings data | Stage 2 (in use: the road is drawn from `getFrameAt` and `trackProfile.js`) |
| `RaceEvent` stream | `race.events` | Stage 2 VFX (in use: `scene.onEvent` → `combatVfx`), Stage 5 progression |
| `race.obstacles`, `race.projectiles`, `obstacles.blockedIntervals` | the active obstacle set and live projectiles of a race | Stage 2 skins and combat VFX (in use: `scene.setObstacles(race.obstacles)`; `obstaclePose.obstacleParts` poses from `blockedIntervals`) |
| `race.designSpeed` (`speedScale ×` fastest `topSpeed`) | obstacle rows thin automatically for faster cars | Stage 3 parts (in use: `RaceConfig.designTopSpeed` from `fastestTopSpeed`), Stage 4 |
| `PartLoadoutHooks.resolveVehicleSpec` | called by `main.js` before a race | Stage 3 (in use: `raceConfigFor`, with `rivalLoadouts` and `fastestTopSpeed`) |
| Vehicle solver registry keyed by `vehicleType` | `race.registerSolver` (`car` registered in Stage 1) | Stage 4 (in use: `jet` registered by `race.js`) |
| `ProgressionHooks` | called by `main.js` from the event drain and by `trackStudio.js` on Approve; the engine never calls a hook | Stage 5 |
| `TrackRecipe` + `GRAMMAR_VERSION` | deterministic rebuild from a few bytes | Stage 5 share codec, daily seed |
| `STORAGE_KEYS` | all persistence | Stages 3 and 5 (in use: `STORAGE_KEYS.garage`) |
| `PartLoadoutHooks.createShipModel(request)` → `ShipModel` (`null` or missing: the stock car) | the ship rig talks only to the `ShipModel` shape (in use: `shipRig.js`; `ShipCue` per frame, `model.update` replaces the rig's animation) | Stage 3 liveries and parts (in use: `garageHooks.js`), Stage 4 jets (in use: `request.vehicleType: 'jet'` returns `buildJetModel`) |
| `ThemeHooks.skinObstacle(def, ctx)`, `buildAnchor(anchor, ctx)` returning an `Object3D` | replaces the kit's parts for one obstacle (skip set) or anchor (landmark rebuild) | Stage 3 and 5 themed sets |
| `ThemeDef.scenery` (a kit of three props) and `PROP_SHAPES` | macro scenery | new themes |
| `pipeline.makeEnvironment(envScene, sigma)`, `themes.assets(id).env` | reflection captures | Stage 3 showroom (in use: `assets(id).carEnv`, the cars' capture in a race) |
| `glowColor`, `glowGain`, `bloomGuard`; the pure generators of `proceduralTextures.js` take a `style` object | glow palettes and livery textures | Stage 3 |
| `createRibbonPool({ parent, count, points, width })` | fading ribbons in one mesh | Stage 3 car trails (in use: `carTrails.js`) |
| `createCockpitVisor({ camera, scene, layout })` with `CAR_VISOR` | every size and position comes from the layout | Stage 4 jet canopy (in use: `JET_VISOR` through `visor.setLayout`) |
| `pipeline.setBloomStrength`, `getBloomStrength`; a frame can be read from the canvas in the task of `pipeline.render` | photo mode | Stage 5 |
| `main.setLook(themeId)` asks `hooks.progression.isUnlocked('theme', id)` | the one place a look changes | Stage 5 unlockable themes |
| `isUnlocked(kind, id)` with kinds `'part'`, `'livery'`, `'glow'`; `sanitizeLoadout(raw, isUnlocked)`; `onAction('locked', id)` of the garage overlay | every garage card and every stored or shared build | Stage 5 unlocks and prices |
| `PartLoadoutHooks.onLoadoutChanged(spec, loadout)`; `toStored` / `fromStored` | the fitted build after it was stored; the one serial form of a build | Stage 5 progression and share codes |
| `rivalLoadouts({ seed, raceSeed, count, player, allow })` | deterministic rival grids, limited by `allow` | Stage 5 cups |
| `race.config.loadouts[0]`, `race.ghost.loadout` | the build that drove a race or a ghost lap | Stage 5 medals and best laps per build |
| The garage scene (`state.garageView.scene.scene`, `.camera`) through `pipeline.render` | a plain scene and camera pair | Stage 5 photo mode |

## 6. Invariants

- Cars have no roll degree of freedom. `VEHICLE_CAPABILITIES.car.barrelRoll` is `false` and `carPhysics.js` rejects any spec whose `type` is not `car`.
- `carPhysics.js` contains no jet code and never reads `input.roll`. Jet branches in shared engine files (`race.js`, `flowEnergy.js`, `combat.js`, `ai.js`) are guarded by `race.jetRace` or `aux.jet` and do not run in a car race. The car fingerprints prove it.
- One vehicle class per race: a jet race has only jets and a car race only cars; a jet course takes only a jet race.
- Any change to chunk tables or generator constants bumps `GRAMMAR_VERSION`, adds a golden fixture for the new version and keeps the old generator for old recipes, in the same PR. Because both versions read `chunkLibrary.js`, a change there must leave `catalog.v1.json` matching. A failing golden check is never fixed by regenerating the fixture alone. The only other way the fixture changes is curation: `npm run curate -- --write`, for the slots named in `CURATED_OVERRIDES`.
- Generator files follow the arithmetic rule of section 1. `exactHash` fails on every track at once if that rule, or the pinned three.js vector arithmetic, is ever broken.
- Nothing is retained by the fixed step: typed arrays per track, module-scope scratch vectors, a pooled projectile array, the ghost's double buffer, `out` parameters. `RaceEvent`s are plain objects that `main.js` drains every frame, so a consumer may keep one. `scripts/tests/alloc.test.mjs` runs 10 000 steps of an 8-car Combat race and allows under 1 MB of heap growth.
- No number is typed in two modules: gameplay constants in `tuning.js`, generator and obstacle constants beside the generator.
- Obstacle fairness is validated, not assumed: spacing of at least `1.35 s` at the race's design speed (135 m at 100 m/s; faster races thin the rows), a free corridor of at least 38% of the width at every instant, `130 m` clear zones after the start line, jump landings, roll exits and the other signature chunks, `120 m` before the start line and `40 m` around every pad. (Generator version 2: 90 m after those chunks and 15 m around a pad, and 60 m from a crossing.)
- A car leaves the road in three ways only: a ramp jump, a fall, or a crest hop. A crest hop is a float of at most 1.4 m and under a second; a hopping car still counts as on the road for pads, slipstream, bumps and obstacles.
- No asset files of any kind in the repository.
- Only emitters bloom: every lit material is bloom-guarded and every emitter takes its level from `GLOW`.
- No GLSL `pow()` takes a base that can go negative. On a multisampled target an edge pixel's centre sample can read a varying a hair outside its vertex range (so `1.0 - vT` dips below 0 where every vertex kept it at 0), and `pow` with a negative base is NaN on Metal (ANGLE); one NaN pixel under additive blending poisons the half-float scene buffer and the bloom mip chain blacks the whole frame — the Apple-silicon black-screen-on-throttle bug. Bases of the shape `1.0 - x` are wrapped in `max(..., 0.0)` unless `x` is clamped to `[0, 1]`; `scripts/tests/shaderSafety.test.mjs` enforces it.
- The scene always holds exactly six lights.
- The road is drawn from `getFrameAt` and `trackProfile.js`; the car stands on the drawn deck through `contactOffset`.
- Render updates allocate nothing per frame.
- An obstacle skin is posed from `blockedIntervals`: the parts marked HIT are the engine's blocked intervals, checked at 96 moments of every obstacle's cycle by `validate`'s `art` check.
- The ship rig adds no roll: a car's only lean is the physics `roll` (at most 0.21 rad).
- Presentation never writes engine state.
- The day key is the UTC date and is read in `main.js` only. A daily race is the same for every player (track, hazards, theme, vehicle, mode, rivals, bounties) and counts for the day it started on.
- The race rules for rows act at race time and never change `track.obstacles`.
- A falling car is never clamped to a rail. No physics step moves a racer by a metre sideways (the `feel` check).
- A computer without a touch screen never gets the classes `touch` or `compact`, and every rule of `mobile.css` needs one of them or styles a node only the phone shows.
- Touch reaches the engine through `InputState` only, like the keys and the pad.
- A QR module is a whole number of canvas pixels, black on white, with a 4-module quiet zone.

## 7. Contract change log

`src/contracts.js` changes by addition only. Nothing has been renamed, retyped or removed.

| Set | What was added |
|---|---|
| 1 (Stage 1 foundation) | `ChunkInstance.role`; `TrackDef.geometryHash`, `attrHash`, `stats`; `RaceConfig.raceSeed`; event details (`wreck` `manual`, `jump_land` `perfect`, `hit` value, `near_miss` detail, `slipstream` `otherId`). |
| 2 (Stage 1, the eight adopted improvements) | `TrackDef.exactHash`; `RaceConfig.crestHops`; `RACE_EVENTS.PROJECTILE_BLOCK` (31st member); event details `jump_launch` `crest` and `jump_land` `hop`; `GAMEPAD_MAP`; `KEYMAP.musicToggle`; `STORAGE_KEYS.curation`. |
| 4 (Stage 3) | Part (a): seven optional `VehicleSpec` fields neutral at 1 (`highSpeedGrip`, `bankedGrip`, `landingStability`, `landingBoost`, `driftScrub`, `siphonGain`, `padRecharge`), `VEHICLE_SPEC_OPTIONAL_RANGES`, `completeVehicleSpec`; optional `RaceConfig.rivalSpecs`, `loadouts`, `designTopSpeed`. Part (b): `CONTRACT_VERSION` 3; `KEYMAP.garage` (`KeyB`); `STORAGE_KEYS.garage`; `isUnlocked` kinds `livery` and `glow`; optional `PartLoadoutHooks.onLoadoutChanged(spec, loadout)`, `rivalLoadouts`, `fastestTopSpeed`; optional `ShipCue.bank`, `ShipModel.anchors`, `ShipModelRequest.racerId`, `envMap`, `envMapIntensity`. |
| 3 (Stage 2) | `CONTRACT_VERSION` 2; `QUALITY_LEVELS`; `KEYMAP.qualityCycle` and `themeReset`; `ThemeBuildContext`; `ShipCue`, `ShipModel`, `ShipModelRequest`, `ShipModelFactory`; `PartLoadoutHooks.createShipModel` (optional, default `null`); the stored setting `quality`. |
| 5 (Stage 4) | `CONTRACT_VERSION` 4; `JET_DIMENSIONS`, `JET_CHUNK_IDS`, `AERIAL_KINDS`; `RACE_EVENTS` `barrel_roll`, `deflect`, `ring`, `boundary` (35 members, the first 31 in their order); event details `boost` `'vortex'` and `'ring'`, `wreck` `'corridor'`, `hit` and `near_miss` with an aerial kind, a negative `projectile_block` value for an aerial hazard; `InputState.roll`; `RacerState.barrelTimer`, `barrelCooldown`, `boundary` (0 for a car); `DEFAULT_JET_SPEC` and `createJetSpec`; optional `TrackRecipe.vehicle` and `RaceConfig.flightAssist`; `KEYMAP.rollLeft` / `rollRight` (`KeyZ`, `KeyX`) and `GAMEPAD_MAP.rollLeft` / `rollRight` (10, 11). |
| 6 (Stage 5) | `CONTRACT_VERSION` 5; `RaceMeta` (`kind`, `recipe`, `vehicle`, `standard`, `autopilot`, `multiplier`, `dayKey`, `attempt`) and the optional `RaceContext.meta` and `RaceContext.race`; `ProgressionHooks.isUnlocked` kind `'jetTier'` (ids `jet-tier-0` to `jet-tier-3`); `KEYMAP.photoMode` (`KeyP`; `reservedPhotoMode` stays, deprecated). `TrackRecipe.source` `'daily'` and `'shared'` are produced for the first time; `STORAGE_KEYS.progression` is in use. |
| — (hardening pass) | Comments only, `CONTRACT_VERSION` stays 5: `RaceMeta.dayKey` is the UTC date. Outside `contracts.js`: `TUNING.car` gains `WALL_TOUCH`, `WALL_PRESS_REF`, `WALL_REBOUND`, `WALL_REBOUND_MAX` and loses `WALL_HEADING_KEEP`; `TUNING.jet` gains `WALL_RISE`, `MOUTH_FUNNEL`, `MOUTH_LEAD`; `tk.jet.mouth`; the stored `daily.log`; `encodeShare({ compact })`; `dailyRun`'s fifth parameter. |
| — (mobile) | No contract change, `CONTRACT_VERSION` stays 5. `createInput` gains `touch`, `press`, `releaseTouch`, `useDevice`, `lastDevice`; `createHud` takes an optional `isTouch`. Settings `controlMode` (`'touch'`), `tiltGas` (false), `touchThrottle` (`'hold'`), `touchSteer` (`'stick'`), `touchSwap` (false), `touchScale` (1), `seenCarCard` and `seenJetCard` (false), `haptics` (true). `createPipeline` takes `phone` and gains `setScale`; `effectivePixelRatio` takes a fifth parameter, `scale`. `pauseItems` and `resultItems` take a `touch` flag and then end with `Photo`. |
| 7 (impact pass) | `CONTRACT_VERSION` 6; `RacerState.damage` (0); `RaceConfig.breakables` (`false`); `RACE_EVENTS.IMPACT` and `OBSTACLE_BREAK`, appended last (37 members). Outside `contracts.js`: `TUNING.impact`; `race.brokenUntil` (read-only for rendering); `applyHeavyHit` takes `keep` and `square` and returns a `HEAVY` code. `GRAMMAR_VERSION`, the share code, saves and ghosts do not change. |
| 8 (car customization standard) | `CONTRACT_VERSION` 7; the constants and helpers listed under "Car customization standard"; `CAR_PART_NODES`, `CAR_WHEEL_FIXED_NODE`, `CAR_WING_FLAP_NODE`, `CAR_NOZZLE_PREFIX`, `CAR_NOZZLE_MAX`; optional `PartLoadout.look` and `kit`; optional `trail` in the result of `describeLivery` and in `ShipModelRequest`. Outside `contracts.js`: the paints `ceramic_white` and `emerald_green` (ten in all) and the new `DEFAULT_LOADOUT`; `STARTER.livery` has three ids; `DAILY_BASIS`, `RIVAL_LIVERY_IDS`; `buildCarModel` takes `pieces` and `trail` and its model gains `setTrail` and `anchors.mounts`; `setLivery` takes `pearl`, `accent`, `rim`, `glass`, `decal`; `createGarageUi().setHover(slot, id)`; `GARAGE_UI.tabs` gains `body`. Added after the first merge, still set 8 and version 7: `CAR_OWN_ONLY`, `CAR_MOUNT_SLOT` (what fits what). Ghosts, the share code and the physics fingerprints do not change. With the catalog cut to the two modelled cars: `PARTS` has eight ids (four new: `basilisk_xp`, `vortex_blades`, `hex_drive`, `swan_neck_wing`; eight retired, `RETIRED_PART_IDS`), a stored build falls back per slot, rival grids are drawn from two parts per slot, `UNLOCKS` has 19 entries, and `fastestTopSpeed` keeps its value through `DESIGN_SPEED_FLOOR`. |
| 9 (circuits pass) | `CONTRACT_VERSION` 8; `GRAMMAR_VERSION` 2 and `layoutVersion(recipe)`; `TrackDef.crossings` (`{ tA, tB, over }[]`, empty for version 1); `TrackDef.grammarVersion` is the version that built the track. Outside `contracts.js`: `trackKey` starts with `g1-` or `g2-`; `SHARE.VERSION` 2, codes of version 1 still open; `MEDAL.PROFILE`; `tierWindow(tier, version)`. |
