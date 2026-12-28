// src/ui/controlsCard.js — what the on-screen controls do, in words: the rows of the pause menu on a phone, and the card
// that shows them once, before the first race with each vehicle.
//
//   controlRows(jet, settings) -> [[control, what it does], ...]     for Touch or Tilt, as the settings say. Pure.
//   createControlsCard(root) -> { open(jet, settings, onClose), close(), isOpen(), dispose() }
//     onClose() runs when the player taps the card away; close() closes it without.
import { lettering } from './lettering.js';

const REV = 'hold; in the countdown it revs, let go in the green';
const GAS = ['GAS', REV], OVERDRIVE = ['OVERDRIVE', 'tap on, tap off'], WEAPONS = ['FIRE / ABSORB', 'Combat'];
const LEVEL = ['LEVEL', 'the way you hold it now is level'];
const SLIDE = 'hold while you steer; your thumb can slide here from GAS';

export function controlRows(jet, settings = {}) {
  const tilt = settings.controlMode === 'tilt', lean = tilt && settings.tiltGas === true, auto = !lean && settings.touchThrottle === 'auto', side = settings.touchSwap === true ? 'right' : 'left';
  if (jet) {
    return [...(tilt ? [['Turn the phone', 'bank and turn'], ['Lean back / forward', 'climb / dive'], LEVEL]
      : [['Stick left / right', 'bank and turn'], ['Stick down / up', 'climb / dive']]),
    ['AIR BRAKE', 'hold; the thrust is automatic'], ['ROLL', 'barrel roll, the way you steer'], OVERDRIVE, WEAPONS];
  }
  return [...(tilt ? [['Turn the phone', 'steer'], ...(lean ? [['Lean forward / back', 'gas / brake']] : []), LEVEL]
    : settings.touchSteer === 'arrows' ? [['◀ ▶', 'steer']] : [['Stick', `steer; put your thumb anywhere on the ${side}`]]),
  ...(lean ? [] : auto ? [['REV', `${REV}; from GO the car drives by itself`]] : [GAS]), ['DRIFT', lean || auto ? 'hold while you steer' : SLIDE], ['BRAKE', 'hold'], OVERDRIVE, WEAPONS];
}

/** The rows as a two-column list in `parent`. */
export function drawRows(parent, rows) {
  for (const row of rows) {
    const line = document.createElement('div'); line.className = 'key-row';
    row.forEach((text, i) => { const e = document.createElement('span'); e.className = i === 0 ? 'key' : 'what'; e.textContent = text; line.appendChild(e); });
    parent.appendChild(line);
  }
}

export function createControlsCard(root) {
  const card = document.createElement('button');
  card.type = 'button'; card.className = 'controls-card hidden';
  root.appendChild(card);
  let done = null;
  function close() { done = null; card.classList.add('hidden'); }
  card.addEventListener('click', () => { const f = done; close(); if (f) f(); });
  return {
    open(jet, settings, onClose) {
      card.textContent = '';
      const add = (cls, text) => { const e = document.createElement('div'); e.className = cls; e.textContent = text; card.appendChild(e); return e; };
      add('menu-title', '').appendChild(lettering(jet ? 'Flying' : 'Driving'));
      drawRows(add('menu-keys', ''), controlRows(jet, settings));
      add('controls-go', 'Tap to start');
      done = onClose; card.classList.remove('hidden');
    },
    close, isOpen: () => done !== null,
    dispose() { card.remove(); },
  };
}
