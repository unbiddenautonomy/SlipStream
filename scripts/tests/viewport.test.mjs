// The part of the window a player can see (src/ui/viewport.js), with Safari's bars played by a stand-in window.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { visibleHeight, bottomGuard, homeHeight, homeGuard, viewSize, watchViewport, VIEWPORT } from '../../src/ui/viewport.js';

/** An iPhone 13 held sideways: the screen is 390 x 844, Safari's address bar leaves 342 px, its bar of tabs 33 fewer. */
function phone({ h = 342, classes = ['touch', 'compact'], ios = true } = {}) {
  const props = {}, on = {}, has = new Set(classes); let tick = null;
  const win = {
    innerWidth: 750, innerHeight: h, visualViewport: { height: h, scale: 1 }, screen: { width: 390, height: 844 }, scrollY: 0, scrolled: 0, resizes: 0, page: h,
    navigator: ios ? { standalone: false } : {}, Event: class { constructor(type) { this.type = type; } },
    document: { activeElement: null, fullscreenElement: null, documentElement: { getBoundingClientRect: () => ({ height: win.page }), classList: { contains: (c) => has.has(c) }, style: { setProperty: (k, v) => { props[k] = v; } } } },
    addEventListener: (t, f) => { (on[t] ||= []).push(f); }, removeEventListener: (t, f) => { on[t] = on[t].filter((x) => x !== f); },
    dispatchEvent: (e) => { win.resizes++; for (const f of on[e.type] || []) f(e); }, setInterval: (f) => { tick = f; return 1; }, clearInterval: () => { tick = null; },
    scrollTo: (x, y) => { win.scrollY = y; win.scrolled++; },
  };
  return { win, props, on, wait: () => tick && tick(), see: (px) => { win.innerHeight = px; win.visualViewport.height = px; } };
}

test('Safari\'s bar of tabs appears without a resize event: the next reading sets the height and sends one', () => {
  const p = phone(), v = watchViewport({ win: p.win });
  assert.deepEqual(p.props, { '--vh': '342px', '--guard': '33px' });
  let seen = 0; p.win.addEventListener('resize', () => { seen = parseFloat(p.props['--vh']); });
  p.see(309); assert.equal(p.win.resizes, 0); p.wait();
  assert.equal(p.win.resizes, 1); assert.equal(seen, 309, 'the other listeners find the new height already set');
  assert.equal(p.props['--guard'], '0px', 'the reported height has the bar in it: nothing more to keep free');
  p.wait(); p.wait(); assert.equal(p.win.resizes, 1, 'the same height sends nothing');
  v.dispose(); assert.equal(p.on.resize.length, 1);
});

test('one of the two heights is enough, and a keyboard is not a bar', () => {
  assert.equal(visibleHeight({ inner: 342, visual: 308.6 }), 309);
  assert.equal(visibleHeight({ inner: 309, visual: 342 }), 309);
  assert.equal(visibleHeight({ inner: 342, visual: 130 }), 342, 'a keyboard, or the wrong reading iOS leaves after the app switcher');
  assert.equal(visibleHeight({ inner: 342, visual: -59 }), 342);
  assert.equal(visibleHeight({ inner: 342 }), 342, 'a browser without visualViewport');
  const p = phone(); watchViewport({ win: p.win });
  p.win.document.activeElement = { matches: () => true }; p.win.innerHeight = 260; p.win.scrollY = 80; p.wait();
  assert.equal(p.win.resizes, 0, 'typing a seed does not lay the page out again'); assert.equal(p.win.scrolled, 0);
  p.win.document.activeElement = null; p.win.innerHeight = 342; p.wait();
  assert.equal(p.win.scrollY, 0, 'the page the keyboard pushed up comes back');
});

test('the bottom guard: only an iPhone held sideways in a browser, and only what the reported height is missing', () => {
  const g = (o) => bottomGuard({ ios: true, screenShort: 390, w: 750, h: 342, ...o });
  assert.equal(g({}), VIEWPORT.TAB_BAR); assert.equal(g({ h: 309 }), 0); assert.equal(g({ h: 325 }), 16);
  assert.equal(g({ screenShort: 440, w: 956, h: 440 - 44 }), VIEWPORT.TAB_BAR);
  for (const [o, why] of [[{ ios: false }, 'Android'], [{ full: true, h: 390 }, 'Home Screen'], [{ w: 390, h: 664 }, 'upright'], [{ screenShort: 820, w: 1180, h: 760 }, 'iPad']]) assert.equal(g(o), 0, why);
});

test('a Home Screen app fills the screen, whatever iOS reports: only the page\'s own 100vh counts', () => {
  const p = phone({ classes: ['touch', 'compact', 'home'] });
  Object.assign(p.win, { innerWidth: 844, page: 390 }); p.win.navigator.standalone = true;
  p.see(370); watchViewport({ win: p.win });
  assert.deepEqual(p.props, { '--vh': '390px', '--guard': '20px' }, 'the picture is 390 high; the buttons stay in the 370 iOS counts');
  p.see(390); p.wait(); assert.deepEqual(p.props, { '--vh': '390px', '--guard': '0px' }, 'iOS has given the page its height');
  p.win.visualViewport.height = -59; p.wait(); assert.equal(p.props['--vh'], '390px', 'after the app switcher');
  p.win.document.activeElement = { matches: () => true }; p.see(180); p.wait(); assert.deepEqual(p.props, { '--vh': '390px', '--guard': '0px' }, 'a keyboard moves nothing');
  const s = { screenShort: 390, screenLong: 844 };
  assert.equal(homeHeight({ page: 843.98, w: 390, ...s }), 844); assert.equal(homeHeight({ page: 844, w: 844, ...s }), 390, 'a height left over from before the turn');
  assert.equal(homeGuard({ h: 390, inner: 150 }), 0, 'a wrong reading, not a strip'); assert.equal(homeGuard({ h: 390, inner: 400 }), 0);
});

test('the Home Screen rules: known before the first layout, and nothing in them that keeps iOS from giving the full height', () => {
  const html = fs.readFileSync('index.html', 'utf8'), css = fs.readFileSync('src/ui/mobile.css', 'utf8');
  assert.ok(html.indexOf("classList.add('home')") > 0 && html.indexOf("classList.add('home')") < html.indexOf('rel="stylesheet"'));
  assert.match(css, /\.home, \.home body \{ height: 100vh; overflow: visible; \}/);
  assert.match(css, /\.home :is\(#ui, #view, #boot\) \{ position: absolute;/);
  assert.ok(css.indexOf('.home, .home body') > css.indexOf(':is(.touch, .compact), :is(.touch, .compact) body { height:'), 'after the browser rules, which it replaces');
});

test('a computer keeps the window\'s own size, whatever else the browser reports', () => {
  const p = phone({ classes: [], ios: false });
  watchViewport({ win: p.win }); p.win.visualViewport.height = 300; p.win.document.activeElement = { matches: () => true };
  assert.deepEqual(viewSize(p.win), { w: 750, h: 342 });
  p.win.innerHeight = 500; assert.equal(viewSize(p.win).h, 500, 'also while a text field has the focus');
  p.win.scrollY = 5; p.wait(); assert.equal(p.win.resizes + p.win.scrolled, 0);
});

test('every fixed screen is placed against the visible part: one rule, and nothing measures the window past it', () => {
  const css = fs.readFileSync('src/ui/mobile.css', 'utf8');
  assert.match(css, /:is\(\.touch, \.compact\) :is\(#ui, #view\) \{[^}]*height: var\(--vh, 100%\)/);
  assert.match(css, /:is\(\.touch, \.compact\) #ui \{ transform:/);
  for (const f of ['mobile.css', 'garage.css']) assert.doesNotMatch(fs.readFileSync(`src/ui/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\.home.*$/gm, ''), /\d[dsl]?vh\b/, `${f}: a vh unit is the screen without the browser's bars`);
  for (const f of ['src/main.js', 'src/ui/device.js', 'src/ui/touchControls.js']) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /innerHeight/, f);
});
