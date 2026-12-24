// src/ui/paintCard.js — "choose your colour": shown before a race in which a rival looks like the player's car
// (garage/lookAlikes.js). Plain DOM over a dimmed screen; one tap answers it.
//
//   createPaintCard(root) -> { open({ rivals, current, choices, onPick }), menu(take), isOpen(), dispose() }
//     current and choices are { id, name, primary, secondary }; rivals is how many cars look like the player's.
//     onPick(id) runs once, with a choice's id, or null for the button that keeps the current colour.
//     menu(take) moves the highlight and answers from a gamepad, and from keys pressed while nothing on the card has the
//     focus: take(name) is input.consumeAction.
//
// Keyboard: arrows or Tab move, Enter or Space picks, Escape keeps the colour. Keys pressed here belong to the card.
import { lettering } from './lettering.js';

const css = (n) => '#' + n.toString(16).padStart(6, '0');
const el = (tag, cls, parent, text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };

export const paintCardText = (rivals) => (rivals === 1
  ? 'A rival in this race has almost the same car and colour as you. Pick a new colour, or keep yours and the rival is repainted.'
  : `${rivals} rivals in this race have almost the same car and colour as you. Pick a new colour, or keep yours and they are repainted.`);

export function createPaintCard(root) {
  const veil = el('div', 'paint-veil hidden', root), card = el('div', 'paint-card', veil);
  veil.dataset.ownKeys = '1';
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', 'Choose your colour');
  let answer = null, buttons = [], at = 0;
  function focus(k) { at = (k + buttons.length) % buttons.length; buttons[at].focus(); }
  function done(id) { const f = answer; if (!f) return; answer = null; buttons = []; veil.classList.add('hidden'); f(id); }
  function button(parent, paint, text, id) {
    const b = el('button', 'paint-pick', parent); b.type = 'button';
    el('span', 'paint-dot', b).style.background = `linear-gradient(135deg, ${css(paint.primary)} 0 62%, ${css(paint.secondary)} 62% 100%)`;
    el('span', 'paint-name', b, text);
    b.addEventListener('click', () => done(id));
    b.addEventListener('focus', () => { at = buttons.indexOf(b); });
    buttons.push(b);
    return b;
  }
  const STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  veil.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); done(null); }
    else if (e.repeat && e.key === 'Enter') e.preventDefault();      // Enter still held from the button that started the race
    else if (STEP[e.key]) { e.preventDefault(); focus(at + STEP[e.key]); }
  });
  return {
    open({ rivals, current, choices, onPick }) {
      card.textContent = ''; buttons = []; answer = onPick;
      el('div', 'menu-title', card).appendChild(lettering('Choose your colour'));
      el('div', 'paint-note', card, paintCardText(rivals));
      const list = el('div', 'paint-list', card);
      for (const c of choices) button(list, c, c.name, c.id);
      button(card, current, `Keep ${current.name}`, null).classList.add('paint-keep');
      el('div', 'paint-note', card, 'You can change it at any time in the Garage.');
      veil.classList.remove('hidden');
      focus(0);
    },
    menu(take) {
      const [up, down, ok, enter, back, pause] = ['menuUp', 'menuDown', 'menuOk', 'enter', 'menuBack', 'pause'].map(take);
      if (up) focus(at - 1);
      if (down) focus(at + 1);
      if (ok || enter) buttons[at].click(); else if (back || pause) done(null);
    },
    isOpen: () => answer !== null,
    dispose() { veil.remove(); },
  };
}
