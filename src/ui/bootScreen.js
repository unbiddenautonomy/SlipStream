// src/ui/bootScreen.js — the loading screen: the logo and one thin line that fills. index.html carries its markup (#boot), so
// it is on screen before any script has run; the same screen covers the moment a track is built for a race started from the menu.
//
//   createBootScreen(node = #boot) -> { shown, progress(share, text), done(), cover(text, work) }
//     progress(share)     0 to 1; the line never runs backwards
//     done()              fade out (called when the first picture is ready)
//     cover(text, work)   show the screen, let it paint, then run `work` (which may block); done() takes it away again

export function createBootScreen(node = document.getElementById('boot')) {
  if (!node) return { shown: false, progress() {}, done() {}, cover: (text, work) => work() };
  const bar = node.querySelector('.boot-bar'), fill = node.querySelector('.boot-fill'), label = node.querySelector('.boot-text');
  let shown = true, share = 0, waiting = false;      // waiting: cover's work has not run yet
  function set(k) { share = k; fill.style.transform = `scaleX(${k})`; bar.setAttribute('aria-valuenow', String(Math.round(100 * k))); }
  return {
    get shown() { return shown; },
    progress(k, text) { if (k > share) set(Math.min(1, k)); if (text !== undefined) label.textContent = text; },
    done() { if (!shown || waiting) return; shown = false; set(1); node.classList.add('gone'); },
    cover(text, work) {
      shown = waiting = true; set(0.35); label.textContent = text; node.classList.add('quick'); node.classList.remove('gone');
      // two frames: the first one lays the screen out, the second one shows it
      requestAnimationFrame(() => requestAnimationFrame(() => { waiting = false; set(0.8); work(); }));
    },
  };
}
