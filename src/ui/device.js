// src/ui/device.js — is this a phone, and is it held the right way? (mobile plan sections 4, 5 and 8.2)
//
// createDevice({ root, force, onFinger, onPortrait }) -> { isTouchDevice, portrait, setActive(name), goFullscreen(), refresh(), dispose() }
//   <html class="touch">    the on-screen controls are in use: the device used last is a finger
//   <html class="compact">  a small screen of a touch device: the phone layout. It stays when a pad is connected.
// A computer without a touch screen never gets either class, so it looks exactly as before. `force`: '1' or '0' from
// ?touch=, to see the phone layout on a computer or to switch it off.
// In portrait a phone shows a card that asks to turn it, and onPortrait runs (main.js pauses the race).

/** The phone layout: a touch device whose short side is under 500 px, or that is narrower than 900 px. */
export const isCompact = ({ touch, w, h }) => touch && (Math.min(w, h) < 500 || w < 900);
export const needsTurn = (s) => isCompact(s) && s.h > s.w;

export function createDevice({ root, force = null, onFinger = () => {}, onPortrait = () => {} }) {
  const html = document.documentElement, coarse = window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : false;
  let touch = force === '1' || (force !== '0' && coarse), active = touch ? 'touch' : 'keys', portrait = false, timer = 0;

  const card = document.createElement('div');
  card.className = 'rotate-card hidden';
  for (const [cls, text] of [['rotate-phone', ''], ['rotate-title', 'Turn your phone sideways'], ['rotate-note', 'If nothing happens, switch off the rotation lock.']]) {
    const e = document.createElement('div'); e.className = cls; e.textContent = text; card.appendChild(e);
  }
  root.appendChild(card);

  function refresh() {
    const s = { touch, w: window.innerWidth, h: window.innerHeight }, turn = needsTurn(s);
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
    /** The device used last, once per frame (input.lastDevice). */
    setActive(name) { if (name !== active) { active = name; refresh(); } },
    get isTouchDevice() { return touch; },
    get portrait() { return portrait; },
    dispose() {
      clearTimeout(timer); card.remove();
      window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('resize', refresh); window.removeEventListener('orientationchange', onTurn);
      html.classList.remove('touch', 'compact');
    },
  };
}
