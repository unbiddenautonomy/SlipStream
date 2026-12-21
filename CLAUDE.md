# Project Rules — Orbital & Mag-Lock Arcade Racer (Fable -> Opus Pipeline)

## Core Stack & Rendering Standards
- **Stack:** Vite + Vanilla ES6 JS + Three.js (`r187`, `WebGLRenderer` + `EffectComposer` + `UnrealBloomPass` + `PMREMGenerator` + `ACESFilmicToneMapping`).
- **3D Model Files Allowed; Other Media Procedural:** Saved model files (`.glb`, `.gltf`, `.obj`, `.fbx`, e.g. Blender exports for scenery, props and vehicles) may be committed and loaded. Do not reference image or audio files (`.png`, `.jpg`, `.jpeg`, `.webp`, `.hdr`, `.exr`, `.mp3`, `.wav`) on their own: standalone textures (offscreen HTML5 `<canvas>` PBR maps), the skybox (GLSL `ShaderMaterial`) and audio (`WebAudio API` synthesizer) stay procedural. Textures embedded inside a model file are fine.
- **Space Cars Primary, Tactile Grip + Mag-Lock, Jets Prepared Cleanly:** Primary target is space cars with magnetic traction (`mag-lock`), wheel suspension, rear-wheel drift, jump-ramp suspension compression, and **no barrel rolls**. Support both mag-lock/hover and tactile surface grip/asphalt feel cleanly, and keep `vehicleType: 'jet'` represented in `src/contracts.js` for Stage 4 without leaking jet mechanics into car physics.
- **Strict Modularity & Contracts:** Never put an entire stage or game into a single monolithic file. `src/contracts.js` and `ARCHITECTURE.md` are the cross-thread source of truth; keep interfaces stable across stages so `src/engine/` does not require rewrites later.

## Fable Planning & Improvement Mandate
- **Critique & Suggest Before Locking:** In every stage plan, include a dedicated **"Fable Critique & Suggested Improvements"** section identifying edge cases, math traps, or gameplay/UX upgrades worth adding (clearly marking what is adopted into the baseline plan vs. proposed as an optional toggle).
- **Feature-Slice Build Order:** Every stage plan must end with a logical, numbered **feature-slice** build order for Opus.

## Token & Output Discipline
- **Cohesive Slices, No File-Count Cap (Opus):** Implement cohesive multi-file features or slices naturally in a turn, without artificial file-count caps.
- **No Unrequested Rewrites:** Never rewrite unrelated or unchanged files or dump boilerplate diffs unless requested.

## Git, PRs & CI Minute Budget
- **Stage Branches:** Work on dedicated branches (`stage/1-core-engine`, `stage/2-art-themes`, `stage/3-garage-aero`, `stage/4-jet-flight`, `stage/5-progression-sharing`).
- **Batch Into Milestone PRs:** Group completed slices into focused PRs on the stage branch and squash-merge into `main` so commit history stays clean and `main` always stays green.
- **Skip CI on Docs & Plans:** Prefix documentation and `ARCHITECTURE.md` commits with `[skip ci]` (and exclude `*.md` / `docs/**` from build workflows) so docs never burn CI minutes. Planning and prompt docs stay out of Git; `ARCHITECTURE.md` and `CLAUDE.md` are the only docs tracked here.
- **Minimize Cloudflare & GitHub Minutes:** Avoid triggering deployments on every intermediate WIP branch commit; use `concurrency` with `cancel-in-progress: true` in GitHub Actions, cache dependencies, and deploy only on `main` merges while testing locally via `npm run dev`.
