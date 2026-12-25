// src/ui/titleScreen.js — the landing menu: the logo over a race that is running, and a row of tiles with pictures, one for
// every part of the game (the race is src/render/showRace.js, the pictures src/render/postcards.js; this file is DOM only).
//
//   createTitleScreen(root, { view(), onPick(id) }) -> { open(), close(), isOpen(), refresh(), move(step), pick(), freeRect(w, h),
//                                      setPictures(id, canvases), setFade(k), setNote(text), cover(on), focus(), root, dispose() }
//   view() = { race: { name, detail, outline }, tracks, car: { name, detail }, cups, daily, credits, touch }   the words on the tiles
//   onPick(id)   one of TITLE_ITEMS' ids
//
// Keyboard and gamepad come through input.js: main.js calls move() and pick() on the menu edges, so both work the same way.
// The chosen tile has the DOM focus as well, so Tab and a screen reader see the same choice. A mouse chooses by hovering.
// cover(true): a screen (cups, the daily card, settings) lies over the menu, whose tiles step aside; the race goes on behind it.
import { lettering } from './lettering.js';

/** The menu, left to right: id, label. */
export const TITLE_ITEMS = Object.freeze([['race', 'Race'], ['tracks', 'Tracks'], ['garage', 'Garage'], ['cups', 'Cups'], ['daily', 'Daily'], ['settings', 'Settings']]);
/** Seconds a tile with several pictures shows each. */
export const PICTURE_TIME = 4;

/** The next tile for a step left or right: the menu is a ring. */
export const stepItem = (index, step, count = TITLE_ITEMS.length) => (((index + step) % count) + count) % count;

/** The line on every tile (pure). */
export function titleLines(v) {
  return {
    race: v.race.detail,
    tracks: v.tracks, garage: v.car.name, cups: v.cups, daily: v.daily,
    settings: v.touch ? 'Controls, sound' : 'Sound, video',
  };
}

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };
const svg = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (parent) parent.appendChild(e); return e; };
const GEAR = 'M50 33a17 17 0 1 0 0 34a17 17 0 1 0 0-34zM43 8h14l3 12 9 4 11-6 10 10-6 11 4 9 12 3v14l-12 3-4 9 6 11-10 10-11-6-9 4-3 12H43l-3-12-9-4-11 6-10-10 6-11-4-9-12-3V51l12-3 4-9-6-11 10-10 11 6 9-4z';

export function createTitleScreen(root, deps) {
  const screen = el('div', 'title-screen hidden', root);
  const veil = el('div', 'tt-veil', screen);
  el('div', 'tt-shade', screen);
  const logo = el('img', 'tt-logo', screen); logo.src = 'logo/slipstream.svg'; logo.alt = 'Slipstream'; logo.draggable = false;
  const credits = el('div', 'tt-credits', screen); el('span', 'coin', credits); const creditsText = el('span', '', credits); el('span', 'tt-unit', credits, 'credits');
  const foot = el('div', 'tt-foot', screen), note = el('div', 'tt-note', foot);
  const nav = el('nav', 'tt-menu', foot); nav.setAttribute('aria-label', 'Main menu');
  let index = 0, open = false, timer = 0;
  const items = TITLE_ITEMS.map(([id, label], k) => {
    const b = el('button', `tt-tile tt-${id}`, nav); b.type = 'button';
    const face = el('span', 'tt-face', b), pics = el('span', 'tt-pics', face);
    const text = el('span', 'tt-text', face); text.appendChild(lettering(label));
    const sub = el('span', 'tt-sub', text);
    b.addEventListener('click', () => { choose(k, false); deps.onPick(id); });
    b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') choose(k, false); });
    b.addEventListener('focus', () => choose(k, false));
    return { id, b, sub, pics, shown: 0 };
  });
  const by = Object.fromEntries(items.map((x) => [x.id, x]));
  // RACE: the lap's shape, and a car that goes round it
  const map = svg('svg', { class: 'tt-map', viewBox: '0 0 200 120', preserveAspectRatio: 'xMaxYMid meet', 'aria-hidden': 'true' }, by.race.pics);
  const line = svg('path', { class: 'tt-line' }, map), dot = svg('circle', { class: 'tt-dot', r: 4.5 }, map), lap = svg('animateMotion', { dur: '9s', repeatCount: 'indefinite' }, dot);
  const gear = svg('svg', { class: 'tt-gear', viewBox: '0 0 100 100', 'aria-hidden': 'true' }, by.settings.pics); svg('path', { d: GEAR }, gear);
  const keys = el('div', 'tt-keys', foot);
  for (const [k, what] of [['← →', 'choose'], ['Enter', 'open']]) { const s = el('span', '', keys); el('kbd', '', s, k); s.append(` ${what}`); }

  function choose(k, focus = true) {
    index = k;
    items.forEach((x, i) => x.b.classList.toggle('hi', i === k));
    if (focus) items[k].b.focus({ preventScroll: true });
  }
  function refresh() {
    if (!open) return;
    const v = deps.view(), lines = titleLines(v);
    for (const x of items) x.sub.textContent = lines[x.id] || '';
    by.race.sub.prepend(el('b', '', null, v.race.name));
    const d = v.race.outline || '';
    if (line.getAttribute('d') !== d) { line.setAttribute('d', d); lap.setAttribute('path', d); }
    map.classList.toggle('hidden', !d);
    creditsText.textContent = v.credits;
    keys.classList.toggle('hidden', !!v.touch);
  }
  /** A tile with several pictures shows them in turn. */
  function turnPictures() {
    for (const x of items) {
      const list = [...x.pics.querySelectorAll('canvas')]; if (list.length < 2) continue;
      const before = x.shown; x.shown = (x.shown + 1) % list.length;
      list.forEach((c, i) => { c.classList.toggle('on', i === x.shown); c.classList.toggle('was', i === before); });      // the next one fades in over the last one
    }
  }
  return {
    root: screen,
    open() { open = true; screen.classList.remove('hidden', 'covered'); refresh(); choose(index); clearInterval(timer); timer = setInterval(turnPictures, PICTURE_TIME * 1000); },
    close() { open = false; clearInterval(timer); screen.classList.add('hidden'); if (screen.contains(document.activeElement)) document.activeElement.blur(); },
    isOpen: () => open,
    refresh,
    /** One tile left (-1) or right (1), from the keyboard or a gamepad. */
    move: (step) => choose(stepItem(index, step)),
    pick: () => deps.onPick(items[index].id),
    focus: () => choose(index),
    cover(on) { screen.classList.toggle('covered', on); },
    /** The pictures of a tile, in the order they are shown. They fade in. */
    setPictures(id, canvases) {
      const x = by[id], old = [...x.pics.querySelectorAll('canvas')], list = canvases.filter(Boolean);
      if (!list.length) return;
      if (x.shown >= list.length) x.shown = 0;
      for (const c of list) if (c.parentNode !== x.pics) x.pics.appendChild(c);
      requestAnimationFrame(() => list.forEach((c, i) => c.classList.toggle('on', i === x.shown)));
      for (const c of old) if (!list.includes(c)) c.remove();
    },
    /** How dark the race is: 0 = in full view, 1 = not seen (between two races). */
    setFade(k) { const v = k.toFixed(2); if (veil.style.opacity !== v) veil.style.opacity = v; },
    setNote(text) { note.textContent = text; },
    /** The part of the window over the tiles, for the race's cameras. */
    freeRect(w, h) {
      const top = foot.getBoundingClientRect().top || 0.7 * h, phone = h < 500;
      return { x: (phone ? 0.10 : 0.06) * w, y: 0, w: (phone ? 0.84 : 0.88) * w, h: Math.max(0.4 * h, top + 0.04 * h) };
    },
    dispose() { clearInterval(timer); screen.remove(); },
  };
}
