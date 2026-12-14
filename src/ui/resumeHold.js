// src/ui/resumeHold.js — the resume hold (hardening prompt 9.2 a): resuming a race that was paused while racing shows
// 3, 2, 1 for RESUME_HOLD seconds of real time before the race steps again. Wall-clock UI only: it never steps or skips
// the simulation, so no fingerprint and no ghost changes. Pure, so the rule is tested without a browser.
//
//   needsHold(phase)                      a pause taken in this race phase resumes through the hold ('racing' only)
//   holdCount(elapsed)                    the number the HUD shows after `elapsed` s: 3, 2, 1, then 0 (done)
//   holdStep(app, elapsed, pauseKey)      the app state after `elapsed` s of the hold: 'resuming', 'race', or 'paused'
//                                         when the pause key was pressed during it
export const RESUME_HOLD = 1.2;
export const HOLD_STEP = 0.4;

export const needsHold = (phase) => phase === 'racing';
export function holdCount(elapsed) {
  if (!(elapsed >= 0)) return 3;
  if (elapsed >= RESUME_HOLD) return 0;
  return 3 - Math.floor(elapsed / HOLD_STEP + 1e-9);
}
export function holdStep(app, elapsed, pauseKey = false) {
  if (app !== 'resuming') return app;
  if (pauseKey) return 'paused';
  return elapsed >= RESUME_HOLD ? 'race' : 'resuming';
}
