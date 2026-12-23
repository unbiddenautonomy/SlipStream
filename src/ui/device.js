// src/ui/device.js — is this a phone, and is it held the right way? (mobile plan sections 4, 5 and 8.2)
//
// createDevice({ root, force, onFinger, onPortrait }) -> { isTouchDevice, portrait, setActive(name), goFullscreen(), setAwake(on),
//                                                           showReload(), refresh(), dispose() }
//   setAwake(on)   hold the screen awake (a race is not touched for a minute at a time in Tilt mode); refusals are ignored
//   showReload()   the picture is gone (a phone drops it in the background): a card that loads the page again on a tap
//   <html class="touch">    the on-screen controls are in use: the device used last is a finger
//   <html class="compact">  a small screen of a touch device: the phone layout. It stays when a pad is connected.
// A computer without a touch screen never gets either class, so it looks exactly as before. `force`: '1' or '0' from
// ?touch=, to see the phone layout on a computer or to switch it off.
// In portrait a phone shows a card that asks to turn it, and onPortrait runs (main.js pauses the race).

import { viewSize } from './viewport.js';

/** The phone layout: a touch device whose short side is under 500 px, or that is narrower than 900 px. */
export const isCompact = ({ touch, w, h }) => touch && (Math.min(w, h) < 500 || w < 900);
export const needsTurn = (s) => isCompact(s) && s.h > s.w;
/** Whether the page starts as a touch device: `force` is ?touch=, else a finger is the main pointer. */
export const startsAsTouch = (force, win = window) => force === '1' || (force !== '0' && !!win.matchMedia && win.matchMedia('(pointer: coarse)').matches);

export function createDevice({ root, force = null, onFinger = () => {}, onPortrait = () => {} }) {
  const html = document.documentElement;
  let touch = startsAsTouch(force), active = touch ? 'touch' : 'keys', portrait = false, timer = 0;

  const card = document.createElement('div');
  card.className = 'rotate-card hidden';
  for (const [cls, text] of [['rotate-phone', ''], ['rotate-title', 'Turn your phone sideways'], ['rotate-note', 'If nothing happens, switch off the rotation lock.']]) {
    const e = document.createElement('div'); e.className = cls; e.textContent = text; card.appendChild(e);
  }
  root.appendChild(card);

  // the screen stays on while `wanted`: the lock ends by itself when the page is hidden, and is taken again on return
  let lock = null, wanted = false, asking = false;
  async function awake() {
    if (!wanted || lock || asking || document.hidden || !navigator.wakeLock) return;
    asking = true;
    try {
      const l = await navigator.wakeLock.request('screen');
      l.addEventListener('release', () => { if (lock === l) lock = null; });
      if (wanted) lock = l; else l.release().catch(() => {});
    } catch { /* refused: a low battery, no HTTPS */ }
    asking = false;
  }
  const onShow = () => { if (!document.hidden) awake(); };
  document.addEventListener('visibilitychange', onShow);

  function refresh() {
    const s = { touch, ...viewSize() }, turn = needsTurn(s);
    html.classList.toggle('compact', isCompact(s));
    html.classList.toggle('touch', touch && active === 'touch');
    card.classList.toggle('hidden', !turn);
    if (turn && !portrait) onPortrait();
    portrait = turn;
  }
  // a finger anywhere makes this a touch device (a laptop with a touch screen shows the controls once it is touched)
  const onDown = (e) => {
    if (e.pointerType !== 'touch' || force === '0') return;
    if (!touch) { touch = true; refresh(); }
    onFinger();
  };
  // phones report the old size for a moment after a turn: measure again when it has settled
  const onTurn = () => { clearTimeout(timer); timer = setTimeout(() => window.dispatchEvent(new Event('resize')), 300); };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', refresh);
  window.addEventListener('orientationchange', onTurn);
  refresh();

  return {
    refresh,
    /** A phone's race fills the screen and stays in landscape, however far it is turned (Tilt mode), where the browser can. */
    goFullscreen() {
      if (!html.classList.contains('compact') || document.fullscreenElement || !html.requestFullscreen) return;
      Promise.resolve(html.requestFullscreen({ navigationUI: 'hide' })).then(() => (window.screen.orientation && screen.orientation.lock ? screen.orientation.lock('landscape') : null)).catch(() => {});
    },
    setAwake(on) {
      if (on === wanted) return;
      wanted = on;
      if (on) awake(); else if (lock) { lock.release().catch(() => {}); lock = null; }
    },
    showReload() {
      if (root.querySelector('.reload-card')) return;
      const c = document.createElement('button');
      c.type = 'button'; c.className = 'rotate-card reload-card';
      for (const [cls, text] of [['rotate-title', 'The picture was lost'], ['rotate-note', 'This happens when the game waits in the background. Your progress is saved.'], ['rotate-title', 'Tap to load the game again']]) {
        const e = document.createElement('div'); e.className = cls; e.textContent = text; c.appendChild(e);
      }
      c.addEventListener('click', () => window.location.reload());
      root.appendChild(c);
    },
    /** The device used last, once per frame (input.lastDevice). */
    setActive(name) { if (name !== active) { active = name; refresh(); } },
    get isTouchDevice() { return touch; },
    get portrait() { return portrait; },
    dispose() {
      clearTimeout(timer); card.remove(); wanted = false; if (lock) lock.release().catch(() => {});
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('resize', refresh); window.removeEventListener('orientationchange', onTurn);
      html.classList.remove('touch', 'compact');
    },
  };
}
