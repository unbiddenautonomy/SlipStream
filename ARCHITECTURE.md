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

- **Source of truth (`src/contracts.js`):** `TrackFrame`, `VehicleSpec`, `ObstacleDef`, `RacerState`, `InputState`, `TrackRecipe`, `TrackDef`, `RaceConfig`, `RaceEvent`, the enums, `KEYMAP`, `STORAGE_KEYS`, and the stage hooks (`ThemeHooks`, `PartLoadoutHooks`, `ProgressionHooks`). After Stage 1 merges, changes there are additive only.
- **One-way dependencies:** `contracts` ← `engine` ← `tracks` ← (`render`, `ui`) ← `main`. Engine modules never import `render/` or `ui/`. `main.js` is the only module that knows every layer.
- **One-way imports inside the engine, no cycles:** `race → ai → combat → flowEnergy → carPhysics → { trackProfile, obstacles, tuning, prng, contracts }`; `trackGrammar → { chunkLibrary, spline, obstacles, prng, contracts }`; `spline → trackProfile`; `ghost → storage`. A module never imports a module to its left. Where a lower module must reach upward it is handed a function: `env.emit`, `env.grantWeapon` (set by `race.js` in Combat mode, `null` otherwise) and the `race` object itself (`combat.applyHeavyHit(race, racer, kind, attackerId)` calls `race.wreck`).
- **Engine to presentation is events and state only.** The engine pushes `RaceEvent` objects onto `race.events`. `main.js` drains them once per rendered frame and fans them out to the HUD, camera, audio and the progression hooks. Nothing in the engine calls presentation code or a hook.
- **Determinism:** fixed `1/120 s` step, `Mulberry32` seeded randomness, no `Math.random()` and no wall-clock reads inside `src/engine/` or `src/tracks/`. The same recipe and inputs always produce the same race.
- **Generation is pinned by a golden fixture.** `scripts/golden/catalog.v1.json` holds the attempt count, the length and four hashes (`geometryHash`, `attrHash`, `padHash`, `obstacleHash`) of each of the 120 catalog tracks. Every JavaScript engine must reproduce it; it came out identical on Node 22, 24 and 26 and in Chromium. Two rules keep it that way: a comparison that can tie in floating point states its tolerance (`TIE_EPS` in the obstacle planner), and a frame lookup at an exact frame position snaps to that frame (`i = floor(wrap01(t) · N + 1e−9)`).
- **Zero external media:** every mesh, colour, sound and texture is generated in code. No asset files, ever.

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

- **Road frames:** closed centripetal `CatmullRomCurve3`, `N = 800` uniform arc-length frames. Parallel transport runs first, then a level-lock twist that removes transport drift, then the designed `roll(t)`. Frame `800` is frame `0`; orientation is always interpolated on vectors, never on the scalar `roll`.
- **Cross-section is engine math.** `engine/trackProfile.js` maps a lateral coordinate to a surface point for `open`, `halfpipe`, `tunnel` and `split`, blended by `TrackFrame.profileBlend`. Physics and every renderer call the same functions.
- **Circuit closure:** about 65% of the lap is an outbound chain of grammar chunks; the remaining 35% is a quintic Hermite return spine with zero end curvature, laid with gentle banked chunks. Generation retries deterministically, up to 24 attempts per recipe, until the curvature, pitch, self-clearance, length and fairness gates all pass.
- **Themes never change geometry.** Per-theme generation bias is engine data keyed by `ThemeId`. `ThemeHooks` is presentation only.
- **A `TrackDef` also carries its own identity:** `recipe`, `grammarVersion`, `attempt`, `baseWidth`, build diagnostics (`stats`) and two fingerprints (`geometryHash`, `attrHash`). The golden check compares them, the Studio shows them, and they are there for the Stage 5 share codec to confirm a rebuild.

## 4. Module Map

### Stage 1 — Core engine, Track Studio, dual camera, physics, combat, audio

| File | Responsibility |
|---|---|
| `src/contracts.js` | Schemas, enums, default specs, hook factories, shared pure helpers. |
| `src/main.js` | Composition root: renderer, app states (Studio, race, paused, results), RAF loop with fixed-step accumulator, wiring, event drain, every hook call site. |
| `src/engine/tuning.js` | Every gameplay constant in one frozen tree: `car`, `flow`, `energy`, `boost`, `launch`, `slip`, `bump`, `hit`, `combat`, `race`, `ai`, `camera`, `audio`. No logic. Generator and obstacle constants do not live here: they sit beside the generator (`G` in `trackGrammar.js`, `O` in `obstacles.js`, the tables in `chunkLibrary.js`) and are covered by `GRAMMAR_VERSION`. |
| `src/engine/prng.js` | `mulberry32`, `hash32`, `hashStep`, `fnv1a`, range, weighted-pick and easing helpers. |
| `src/engine/spline.js` | Control points to 800 frames (`buildFrames`): arc-length resampling, transport frames, level lock, roll, curvature. `attachQueries` gives a `TrackDef` its `getFrameAt`, `worldToTrack` and `trackToWorld`. |
| `src/engine/trackProfile.js` | Cross-section mapping and surface tilt per profile type: `tilt`, `offset`, `surfaceBasis`, `inverse`. |
| `src/engine/chunkLibrary.js` | The 20 chunk definitions, sockets, adjacency matrix, tier and theme weight tables. Data only. |
| `src/engine/trackGrammar.js` | Outbound chain builder, return-spine solver, the gates and the retry loop, assembly into `TrackDef` (pads, gaps, grid, anchors, fingerprints), `validateSequence`, `buildTrack(recipe)`. |
| `src/engine/obstacles.js` | Obstacle planner, fairness validator, time-dependent blocked intervals, hit and near-miss tests, `obstacleHash`, `padHash`, obstacle rows for the race step (`prepRows`). |
| `src/engine/carPhysics.js` | Car solver in `(t, x, y)`: grip model, drift, rails, jumps, landing. No barrel rolls. Also the per-track physics data (`prepTrack`) and `giveBoost`. |
| `src/engine/flowEnergy.js` | Start launch, timed boosts, slipstream, Flow, Capacitor, Overdrive, Limp Mode, pads. `pre` computes the modifiers the solver reads; `post` applies what the step earned. |
| `src/engine/combat.js` | Weapons, projectiles, mines, shield, Absorb, hit application (`applyHeavyHit`, also used for obstacle hits). |
| `src/engine/race.js` | Race director: phases, grid, countdown, step order, laps, ranking, bumps, drone-tether respawn, events, the solver registry. Owns `race.aux`, the engine-private per-racer state that never leaves `src/engine/` (`RacerState` stays public and plain). |
| `src/engine/ai.js` | Seven rivals producing `InputState` for the same solver: a pure driving controller (`prepAi`, `aiDrive`) and a game layer around it (`create`, `drive`). Also drives the player's car on autopilot and after its finish. |
| `src/engine/ghost.js` | 20 Hz best-lap recorder and player. |
| `src/engine/audio.js` | WebAudio synth driven by state and events. The only engine module that touches `AudioContext`; no other engine module imports it. |
| `src/engine/storage.js` | Versioned JSON over `localStorage`, with an in-memory fallback for headless runs. |
| `src/tracks/catalog.js` | 120 deterministic recipes (4 themes × 30, tiers 8/8/7/7) plus random-seed helpers. |
| `src/ui/input.js` | Keyboard to `InputState`. |
| `src/ui/hud.js` | DOM HUD, countdown, minimap, results. |
| `src/ui/trackStudio.js` | Track Studio: theme, tier and seed controls, catalog and saved-track lists, stats with a read-only chunk sequence, Test Drive, Approve (saves to `localStorage`) and Reject (rerolls the seed). Editing the chunk sequence is an optional toggle outside the Stage 1 baseline; the engine already builds custom sequences. |
| `src/ui/ui.css` | HUD and Studio styling. |
| `src/render/cameraRig.js` | `CHASE` and `FIRST_PERSON` cameras, dynamic FOV, landing thump, shake, and an internal `ORBIT` mode for the Studio preview. |
| `src/render/debugScene.js` | Flat-shaded road, rails, pads, obstacles, anchors, cars, ghost, projectiles. |
| `src/dev/verifyCatalog.js` | The golden check inside the browser (`?verify=1`), loaded only on request. |
| `scripts/validate.mjs` | Headless checks: the golden fixture, frame invariants, an AI lap on all 120 tracks, 8-car races in both modes, determinism. |
| `scripts/golden/catalog.v1.json` | The golden fixture. Regenerated only together with a `GRAMMAR_VERSION` bump. |
| `scripts/lib/*.mjs` | Synthetic test tracks, the lap harness and the race harness. |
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
7. Obstacle hit and near-miss tests.
8. `combat.step` (Combat mode only): projectiles, mines, shield, hits.
9. Laps, lap times, finish, respawn timers.
10. Ranking.
11. Ghost record and playback on every sixth step.
12. Race end check: phase `finished`, results final.

### Stage 2 — Procedural art and themes
`src/render/pipeline.js`, `roadBuilder.js`, `obstacleSkins.js`, `anchors.js`, `cockpitVisor.js`, `combatVfx.js`, `src/themes/themeManager.js`, `src/themes/*.js`.

### Stage 3 — Garage and aero lab
`src/garage/carParts.js`, `carAssembler.js`, `aeroLabScene.js`, `garageUi.js`.

### Stage 4 — Jet flight
`src/engine/jetPhysics.js`, `src/render/jetRig.js`, `src/engine/jetElements.js`, `src/tracks/jetCourses.js`.

### Stage 5 — Progression and sharing
`src/meta/progression.js`, `cups.js`, `dailyChallenge.js`, `shareCodec.js`, `src/render/photoMode.js`.

## 5. Extension Seams for Later Stages

| Seam | Where | Used by |
|---|---|---|
| `ThemeHooks` (`buildEnvironment`, `skinRoad`, `skinObstacle`, `buildAnchor`, `update`, `dispose`, `palette`) | passed to the render layer by `main.js` | Stage 2 |
| `TrackDef.anchors`, `TrackFrame.profileBlend`, `engine/trackProfile.js` | road and surroundings data | Stage 2 |
| `RaceEvent` stream | `race.events` | Stage 2 VFX, Stage 5 progression |
| `PartLoadoutHooks.resolveVehicleSpec` | called by `main.js` before a race | Stage 3 |
| Vehicle solver registry keyed by `vehicleType` | `race.registerSolver` (`car` registered in Stage 1) | Stage 4 registers `jet` |
| `ProgressionHooks` | called by `main.js` from the event drain and by `trackStudio.js` on Approve; the engine never calls a hook | Stage 5 |
| `TrackRecipe` + `GRAMMAR_VERSION` | deterministic rebuild from a few bytes | Stage 5 share codec, daily seed |
| `STORAGE_KEYS` | all persistence | Stages 3 and 5 |

## 6. Invariants

- Cars have no roll degree of freedom. `VEHICLE_CAPABILITIES.car.barrelRoll` is `false` and `carPhysics.js` rejects any spec whose `type` is not `car`.
- Jet mechanics live only in Stage 4 files. Nothing under `carPhysics.js` branches on `vehicleType`.
- Any change to chunk tables or generator constants bumps `GRAMMAR_VERSION` and regenerates the golden fixture in the same PR. A failing golden check is never fixed by regenerating the fixture alone.
- Nothing allocates inside the fixed step: typed arrays per track, module-scope scratch vectors, pooled projectiles and events, `out` parameters.
- No number is typed in two modules: gameplay constants in `tuning.js`, generator and obstacle constants beside the generator.
- Obstacle fairness is validated, not assumed: spacing of at least `1.35 s` at top speed (135 m), a free corridor of at least 38% of the width at every instant, `130 m` clear zones after the start line, jump landings, roll exits and the other signature chunks, `120 m` before the start line and `40 m` around every pad.
- No asset files of any kind in the repository.
