// src/ui/haptics.js — a short buzz where a key would have clicked: the phone's vibration, where the browser has one
// (Android; iOS Safari has none, and nothing happens there).
//
//   hapticFor(e) -> a vibration pattern for a race event of the player, or null. Pure.
//   createHaptics(settings, nav) -> { can, pulse(pattern) }      settings.haptics false switches it off
import { RACE_EVENTS as E } from '../contracts.js';

export const HAPTIC = Object.freeze({ tap: 8, go: 30, turbo: 18, land: 22, hit: 35, wreck: Object.freeze([70, 50, 70]) });

export function hapticFor(e) {
  if (e.type === E.GO) return HAPTIC.go;
  if (e.racerId !== 0) return null;
  if (e.type === E.WRECK) return HAPTIC.wreck;
  if (e.type === E.HIT || e.type === E.BUMP) return HAPTIC.hit;
  if (e.type === E.JUMP_LAND && e.detail !== 'hop') return HAPTIC.land;
  if (e.type === E.DRIFT_RELEASE && e.value > 0) return HAPTIC.turbo;
  return null;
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
