// src/ui/titleScreen.js — the landing menu: the logo, the way into every part of the game, and the player's car beside it
// (the picture itself is src/render/titleScene.js; this file is DOM only).
//
//   createTitleScreen(root, { view(), onPick(id) }) -> { open(), close(), isOpen(), refresh(), move(step), pick(), freeRect(w, h),
//                                                        setNote(text), cover(on), focus(), root, dispose() }
//   view() = { race: { name, detail }, tracks, car: { name, detail }, cups, daily, credits, touch }   the lines under the names
//   onPick(id)   one of TITLE_ITEMS' ids
//
// Keyboard and gamepad come through input.js: main.js calls move() and pick() on the menu edges, so both work the same way.
// The chosen line has the DOM focus as well, so Tab and a screen reader see the same choice. A mouse chooses by hovering.
// cover(true): a screen (cups, the daily card, settings) lies over the picture; the menu stays, the car's name goes.
import { lettering } from './lettering.js';

/** The menu, top to bottom: id, label. */
export const TITLE_ITEMS = Object.freeze([['race', 'Race'], ['tracks', 'Tracks'], ['garage', 'Garage'], ['cups', 'Cups'], ['daily', 'Daily'], ['settings', 'Settings']]);

/** The next line for a step up or down: the menu is a ring. */
export const stepItem = (index, step, count = TITLE_ITEMS.length) => (((index + step) % count) + count) % count;

/** The line under every name (pure). */
export function titleLines(v) {
  return {
    race: v.race.detail,
    tracks: v.tracks, garage: v.car.name, cups: v.cups, daily: v.daily,
    settings: v.touch ? 'Controls, sound, picture' : 'Sound, picture, progress',
  };
}

const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };

export function createTitleScreen(root, deps) {
  const screen = el('div', 'title-screen hidden', root), side = el('div', 'tt-side', screen);
  const logo = el('img', 'tt-logo', side); logo.src = 'logo/slipstream.svg'; logo.alt = 'Slipstream'; logo.draggable = false;
  const nav = el('nav', 'tt-menu', side); nav.setAttribute('aria-label', 'Main menu');
  let index = 0, open = false;
  const items = TITLE_ITEMS.map(([id, label], k) => {
    const b = el('button', `tt-item tt-${id}`, nav); b.type = 'button';
    b.appendChild(lettering(label));
    const sub = el('span', 'tt-sub', b);
    b.addEventListener('click', () => { choose(k, false); deps.onPick(id); });
    b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') choose(k, false); });
    b.addEventListener('focus', () => choose(k, false));
    return { id, b, sub };
  });
  const foot = el('div', 'tt-foot', screen);
  const carEl = el('div', 'tt-car', foot), carName = el('div', 'tt-carname', carEl), carText = el('div', 'tt-cartext', carEl);
  const credits = el('div', 'tt-credits', screen); el('span', 'coin', credits); const creditsText = el('span', '', credits); el('span', 'tt-unit', credits, 'credits');
  const keys = el('div', 'tt-keys', foot);
  for (const [k, what] of [['↑ ↓', 'choose'], ['Enter', 'open']]) { const s = el('span', '', keys); el('kbd', '', s, k); s.append(` ${what}`); }
  const note = el('div', 'tt-note', side);

  function choose(k, focus = true) {
    index = k;
    items.forEach((x, i) => x.b.classList.toggle('hi', i === k));
    if (focus) items[k].b.focus({ preventScroll: true });
  }
  function refresh() {
    if (!open) return;
    const v = deps.view(), lines = titleLines(v);
    for (const x of items) x.sub.textContent = lines[x.id] || '';
    items[0].sub.prepend(el('b', '', null, v.race.name));
    carName.replaceChildren(lettering(v.car.name)); carText.textContent = v.car.detail;
    creditsText.textContent = v.credits;
    keys.classList.toggle('hidden', !!v.touch);
  }
  return {
    root: screen,
    open() { open = true; screen.classList.remove('hidden', 'covered'); refresh(); choose(index); },
    close() { open = false; screen.classList.add('hidden'); if (screen.contains(document.activeElement)) document.activeElement.blur(); },
    isOpen: () => open,
    refresh,
    /** One line up (-1) or down (1), from the keyboard or a gamepad. */
    move: (step) => choose(stepItem(index, step)),
    pick: () => deps.onPick(items[index].id),
    focus: () => choose(index),
    cover(on) { screen.classList.toggle('covered', on); },
    setNote(text) { note.textContent = text; },
    /** The part of the window beside the menu, for the car. */
    freeRect(w, h) {
      const r = side.getBoundingClientRect(), left = Math.min(r.right, 0.5 * w);
      return h < 500 ? { x: left, y: 0.10 * h, w: 0.97 * w - left, h: 0.74 * h } : { x: left, y: 0.14 * h, w: 0.97 * w - left, h: 0.70 * h };
    },
    dispose() { screen.remove(); },
  };
}
