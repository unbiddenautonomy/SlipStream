// src/ui/viewport.js — the part of the window a player can really see (mobile plan section 4)
//
//   viewSize(win) -> { w, h }        what everything that measures the window asks, in CSS pixels
//   watchViewport({ win, every })    keeps --vh (that height) and --guard on <html>, and sends the `resize` a phone forgot
//
// Safari on an iPhone held sideways shows a bar of tabs once a second tab is open. The page then keeps the height it had
// without that bar, so `height: 100%` and `bottom: 0` end behind the screen's edge, and no `resize` event says so
// (WebKit bugs 153056 and 281063). So the height is read several times a second and set in pixels: #ui is that high, and
// every screen inside it is placed against #ui (mobile.css). Some versions report the old height everywhere. For those
// the bottom guard keeps the height of the missing bar free under every button, until the reported height has it.
//
// Opened from an iPhone's Home Screen there are no bars, and iOS makes the opposite mistake: both heights, 100% and 100dvh
// leave out the status bar's height, also where no status bar is drawn, and the screen ends in an empty strip (WebKit
// bugs 254868, 301994 and 313800). Only 100vh is the whole screen, and iOS gives the page that height only when <html> asks
// for it. index.html marks that case with the class `home`, mobile.css makes the page 100vh high, and the height read
// here is the page's. Where iOS does not give the last pixels after all, --guard keeps the buttons above them.
//
// A computer keeps its window's own size: there, viewSize is innerWidth and innerHeight and no rule reads the two values.

export const VIEWPORT = Object.freeze({
  POLL: 250,            // ms between two readings
  KEYBOARD: 0.6,        // a visible height under this share of the window is a keyboard or a wrong reading, not a bar
  PHONE: 500,           // px: the short side of a screen under which it is a phone
  TAB_BAR: 33,          // px: Safari's bar of tabs
  BARS: 81,             // px: the address bar and the bar of tabs together, on a phone held sideways
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** The visible height: the smaller of the two heights a browser reports. While a text field has the keyboard up it stays `last`. */
export function visibleHeight({ inner, visual = 0, typing = false, last = 0 }) {
  if (typing && last > 0) return last;
  return visual > VIEWPORT.KEYBOARD * inner && visual < inner ? Math.round(visual) : inner;
}

/** Pixels to keep free at the bottom: on an iPhone held sideways in a browser, what is missing of the two bars' height. */
export function bottomGuard({ ios = false, full = false, screenShort, w, h }) {
  if (!ios || full || h >= w || screenShort >= VIEWPORT.PHONE) return 0;
  return clamp(VIEWPORT.BARS - (screenShort - h), 0, VIEWPORT.TAB_BAR);
}

/** The height of a Home Screen app: the page's own (100vh), and never more than the screen has the way it is held. */
export const homeHeight = ({ page, w, screenShort, screenLong }) => Math.min(Math.round(page), w > screenShort ? screenShort : screenLong);
/** Pixels of a Home Screen app that the browser does not count as visible; `last` while a keyboard is up. */
export function homeGuard({ h, inner, typing = false, last = 0 }) {
  if (typing) return last;
  return inner > VIEWPORT.KEYBOARD * h ? Math.max(0, h - inner) : 0;
}

const isHome = (win) => win.document.documentElement.classList.contains('home');
const isPhone = (win) => { const c = win.document.documentElement.classList; return c.contains('touch') || c.contains('compact'); };
const isTyping = (win) => !!win.document.activeElement?.matches?.('textarea, input:not([type="range"]):not([type="checkbox"])');

let last = { w: 0, h: 0 };
export function viewSize(win = window) {
  const w = Math.max(1, win.innerWidth), inner = Math.max(1, win.innerHeight), v = win.visualViewport, s = win.screen;
  const h = isHome(win) ? homeHeight({ page: win.document.documentElement.getBoundingClientRect().height, w, screenShort: Math.min(s.width, s.height), screenLong: Math.max(s.width, s.height) })
    : isPhone(win) ? visibleHeight({ inner, visual: v ? v.height * v.scale : 0, typing: isTyping(win), last: last.w === w ? last.h : 0 }) : inner;
  last = { w, h };
  return last;
}

export function watchViewport({ win = window, every = VIEWPORT.POLL } = {}) {
  const html = win.document.documentElement, was = { w: 0, h: 0, guard: 0 };
  /** Read the size and write the two values; true when something changed. */
  function read() {
    const { w, h } = viewSize(win), nav = win.navigator, s = win.screen;
    const guard = isHome(win) ? homeGuard({ h, inner: win.innerHeight, typing: isTyping(win), last: was.guard })
      : bottomGuard({ ios: 'standalone' in nav, full: !!win.document.fullscreenElement, screenShort: Math.min(s.width, s.height), w, h });      // only iOS has navigator.standalone
    if (w === was.w && h === was.h && guard === was.guard) return false;
    was.w = w; was.h = h; was.guard = guard;
    html.style.setProperty('--vh', `${h}px`); html.style.setProperty('--guard', `${guard}px`);
    return true;
  }
  function poll() {
    if (!isPhone(win)) return;
    if (win.scrollY && !isTyping(win)) win.scrollTo(0, 0);        // a keyboard leaves the page pushed up
    if (read()) win.dispatchEvent(new win.Event('resize'));
  }
  // first of the window's resize listeners: the others measure what these values have laid out
  win.addEventListener('resize', read);
  const timer = win.setInterval(poll, every);
  read();
  return { poll, dispose() { win.clearInterval(timer); win.removeEventListener('resize', read); } };
}
