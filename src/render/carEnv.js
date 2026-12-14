// The cars' own reflection capture in a race.
// A car body is 85% metal: it shows what it reflects, so under a dark sky it would be a dark shape. The game therefore gives
// the cars a second reflection capture per theme: the theme's sky and panels as the world has them, plus three neutral panels
// that every car reflects (a wide soft panel overhead and one long strip on each side), like the light rig of a film car.
// The panels take a little of the theme's sun colour so that the car still belongs to its world.
import { Color } from 'three';

export const CAR_ENV = Object.freeze({ intensity: 1.0, top: 1.15, side: 0.8, tint: 0.5 });
/** theme: { sunColor }. Returns [{ pos, size, color, power }] in world axes (Y up) around the capture point. */
export function carEnvPanels(theme) {
  const c = new Color(0xffffff).lerp(new Color(theme.sunColor), CAR_ENV.tint).getHex();
  return [
    { pos: [0, 9, 0], size: [16, 0.2, 16], color: c, power: CAR_ENV.top },
    { pos: [-11, 2.5, 0], size: [0.2, 2.0, 18], color: c, power: CAR_ENV.side },
    { pos: [11, 2.5, 0], size: [0.2, 2.0, 18], color: c, power: CAR_ENV.side },
  ];
}
