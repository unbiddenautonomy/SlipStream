# Project Rules — Orbital & Mag-Lock Arcade Racer (Fable -> Opus Pipeline)

## Core Stack & Rendering Standards
- **Stack:** Vite + Vanilla ES6 JS + Three.js (`r187`, `WebGLRenderer` + `EffectComposer` + `UnrealBloomPass` + `PMREMGenerator` + `ACESFilmicToneMapping`).
- **Zero External Media Assets:** Never reference or require `.glb`, `.gltf`, `.obj`, `.fbx`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.hdr`, `.exr`, `.mp3`, or `.wav` files. Every texture (offscreen HTML5 `<canvas>` PBR maps), skybox (GLSL `ShaderMaterial`), chunk-bound & macro landmarks (`THREE.InstancedMesh`), and audio (`WebAudio API` synthesizer) is 100% procedural.
- **Space Cars Primary, Tactile Grip + Mag-Lock, Jets Prepared Cleanly:** Primary target is space cars with magnetic traction (`mag-lock`), wheel suspension, rear-wheel drift, jump-ramp suspension compression, and **no barrel rolls**. Support both mag-lock/hover and tactile surface grip/asphalt feel cleanly, and keep `vehicleType: 'jet'` represented in `src/contracts.js` for Stage 4 without leaking jet mechanics into car physics.
- **Strict Modularity & Contracts:** Never put an entire stage or game into a single monolithic file. `src/contracts.js` and `ARCHITECTURE.md` are the cross-thread source of truth; keep interfaces stable across stages so `src/engine/` does not require rewrites later.

## Fable Planning & Improvement Mandate
- **Critique & Suggest Before Locking:** In every stage plan, include a dedicated **"Fable Critique & Suggested Improvements"** section identifying edge cases, math traps, or gameplay/UX upgrades worth adding (clearly marking what is adopted into the baseline plan vs. proposed as an optional toggle).
- **2-Files-Per-Turn Opus Schedule:** Every stage plan must end with an explicit, numbered **2-files-per-turn** implementation schedule for Opus.

## Token & Output Discipline
- **Max 2 Files Per Turn (Opus):** When implementing, output at most 2 complete files per turn unless explicitly instructed otherwise.
- **No Unrequested Rewrites:** Never rewrite unchanged files or dump boilerplate diffs unless requested.

## Git, PRs & CI Minute Budget
- **Stage Branches:** Work on dedicated branches (`stage/1-core-engine`, `stage/2-art-themes`, `stage/3-garage-aero`, `stage/4-jet-flight`, `stage/5-progression-sharing`).
- **Batch Into Milestone PRs:** Group 2-file turns into focused PRs and squash-merge into `main` so commit history stays clean and `main` always stays green.
- **Skip CI on Docs & Plans:** Prefix documentation, `ARCHITECTURE.md`, and prompt/plan commits with `[skip ci]` (and exclude `*.md` / `docs/**` from build workflows) so planning never burns CI minutes.
- **Minimize Cloudflare & GitHub Minutes:** Avoid triggering deployments on every intermediate WIP branch commit; use `concurrency` with `cancel-in-progress: true` in GitHub Actions, cache dependencies, and deploy only on `main` merges while testing locally via `npm run dev`.
