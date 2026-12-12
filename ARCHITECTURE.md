# ARCHITECTURE.md — Starter Blueprint (Expanded by Fable in Stage 1)

## 1. System Topology & Dataflow
- **Source of Truth (`src/contracts.js`):** Defines `TrackFrame`, `VehicleSpec`, `ObstacleDef`, `RacerState`, and stage hooks (`ThemeHooks`, `PartLoadoutHooks`, `ProgressionHooks`).
- **3-Layer World Model:**
  1. *Primary Road:* Closed-loop spline (`src/engine/spline.js`) + 20-chunk socket grammar & fairness validator (`src/engine/trackGrammar.js`) + morphing road sweeper (`src/render/roadBuilder.js` in Stage 2).
  2. *Track Obstacles:* Static & moving hazards (`ObstacleDef`) with reaction-spacing, open-lane, and post-jump/post-corkscrew/post-start clear-zone rules (`trackGrammar.js`), skinned per theme in Stage 2 (`src/render/obstacleSkins.js`).
  3. *Surroundings & Anchors:* Chunk-bound spatial landmarks (`src/render/anchors.js`) + procedural themes/skyboxes/instanced scenery (`src/themes/*`) in Stage 2.

## 2. Planned Directory Layout Across Stages 1–5
- `src/contracts.js` — Stage 1
- `src/engine/spline.js` — Stage 1 (Parallel Transport frames, `N = 800` arc-length samples, `getFrameAt(t)`, `worldToTrack(pos)`)
- `src/engine/trackGrammar.js` — Stage 1 (20 chunks, socket matrix, 65% outbound + 35% C2 Hermite return closure, obstacle fairness)
- `src/engine/carPhysics.js` — Stage 1 (Fixed `1/120s` step in `(t, x, y)`, mag-lock + surface grip, jumps without barrel rolls, start boost, 2-tier drift, slipstream, `1x–5x` Flow, Capacitor + `2.5s` Limp Mode, Speed/Combat + Absorb)
- `src/engine/ai.js`, `src/engine/ghost.js`, `src/engine/audio.js` — Stage 1
- `src/tracks/catalog.js`, `src/ui/trackStudio.js`, `src/ui/hud.js` — Stage 1
- `src/render/cameraRig.js`, `src/render/debugScene.js` — Stage 1 (`CHASE` quaternion-slerped `up` with `lambda = 6.5` + `FIRST_PERSON`)
- `src/render/pipeline.js`, `roadBuilder.js`, `obstacleSkins.js`, `anchors.js`, `cockpitVisor.js`, `combatVfx.js`, `src/themes/*` — Stage 2
- `src/garage/carParts.js`, `carAssembler.js`, `aeroLabScene.js`, `garageUi.js` — Stage 3
- `src/engine/jetPhysics.js`, `src/render/jetRig.js`, `src/engine/jetElements.js`, `src/tracks/jetCourses.js` — Stage 4
- `src/meta/progression.js`, `cups.js`, `dailyChallenge.js`, `shareCodec.js`, `src/render/photoMode.js` — Stage 5
