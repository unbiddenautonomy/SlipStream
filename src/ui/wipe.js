// src/ui/wipe.js — the move from one screen to another: a dark red blade with the logo's gold edge crosses the picture, the
// screen changes behind it, and it leaves on the other side. What a change costs (a garage or a race to set up) is hidden by it.
//
//   createWipe(root) -> { busy, run(work) }
//     run(work)   cover, work(), uncover. With `still()` true (reduced motion), or while one is running, nothing moves:
//                 work() is done at once, or left out.
export const WIPE = Object.freeze({ cover: 0.27, leave: 0.36 });      // seconds, as in title.css

export function createWipe(root, { still = () => false } = {}) {
  const node = document.createElement('div'); node.className = 'wipe hidden'; node.setAttribute('aria-hidden', 'true');
  node.appendChild(document.createElement('i')); root.appendChild(node);
  let busy = false;
  const show = (phase) => { node.className = `wipe ${phase}`; };
  return {
    get busy() { return busy; },
    run(work) {
      if (busy) return;
      if (still()) { work(); return; }
      busy = true; show('in');
      setTimeout(() => {
        show('full');
        try { work(); } finally {
          busy = false;
          // two frames: what work() made has been drawn once before it is uncovered
          requestAnimationFrame(() => requestAnimationFrame(() => { if (busy) return; show('out'); setTimeout(() => { if (!busy) show('hidden'); }, 1000 * WIPE.leave + 60); }));
        }
      }, 1000 * WIPE.cover + 20);
    },
  };
}
