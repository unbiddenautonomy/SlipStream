// src/ui/haptics.js — a short buzz where a key would have clicked: the phone's vibration, where the browser has one
// (Android; iOS Safari has none, and nothing happens there).
//
//   hapticFor(e) -> a vibration pattern for a race event of the player, or null. Pure.
//   hapticForContact(feel) -> the same for a contact of its car (engine/hitFeel.js): longer with its force. Pure.
//   createHaptics(settings, nav) -> { can, pulse(pattern) }      settings.haptics false switches it off
import { RACE_EVENTS as E } from '../contracts.js';

export const HAPTIC = Object.freeze({ tap: 8, go: 30, turbo: 18, land: 22, hit: 35, wreck: Object.freeze([70, 50, 70]) });

export function hapticFor(e) {
  if (e.type === E.GO) return HAPTIC.go;
  if (e.racerId !== 0) return null;
  if (e.type === E.WRECK) return e.detail === 'crash' ? null : HAPTIC.wreck;      // a crash buzzed when it happened
  if (e.type === E.HIT || e.type === E.BUMP) return HAPTIC.hit;
  if (e.type === E.JUMP_LAND && e.detail !== 'hop') return HAPTIC.land;
  if (e.type === E.DRIFT_RELEASE && e.value > 0) return HAPTIC.turbo;
  return null;
}

export const CONTACT_MIN = 0.1;      // force: a lighter touch does not buzz
export function hapticForContact(f) {
  if (f.id !== 0 || f.force < CONTACT_MIN) return null;
  const ms = Math.round(10 + 60 * f.force);
  if (f.kind === 'crunch') return [ms, 40, ms];
  if (f.kind === 'smash') return [ms, 30, 15, 25, 15];
  return ms;
}

export function createHaptics(settings, nav = globalThis.navigator) {
  const can = !!nav && typeof nav.vibrate === 'function';
  return {
    can,
    pulse(pattern) {
      if (!can || !pattern || settings.haptics === false) return;
      try { nav.vibrate(pattern); } catch { /* not allowed before the first tap */ }
    },
  };
}
