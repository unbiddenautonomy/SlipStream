// src/garage/garageHooks.js: the one place where the garage meets the rest of the game. It implements PartLoadoutHooks
// (contracts.js, sets 3 and 4), owns the fitted build and its storage, and owns the two car kits.
// No DOM and no WebGL calls: it runs in Node with createStorage(aFakeLocalStorage).
//
// createGarageHooks({ storage, isUnlocked, onLoadoutChanged })
//   -> { hooks, getLoadout(), setLoadout(loadout), reset(), kit(level), jetKit(level), dispose() }
import { STORAGE_KEYS, createPartLoadoutHooks, createVehicleSpec, completeVehicleSpec } from '../contracts.js';
import { resolveSpec, fastestTopSpeed as fastestOf } from './carParts.js';
import { LIVERIES, GLOWS, DEFAULT_LOADOUT, sanitizeLoadout, sameLoadout, toStored, fromStored, paintOf, trailOf, rivalLoadouts } from './loadouts.js';
import { createCarKit, buildCarModel } from './carAssembler.js';
import { createJetKit, buildJetModel } from '../render/jetRig.js';

/**
 * The kit a racer's model is built from. HIGH: every car from the high kit. MEDIUM: the player from the high kit, rivals
 * and the ghost from the low kit. LOW: every car from the low kit. (The garage itself always shows the high kit.)
 */
export const kitLevel = (quality, role) => (quality === 'HIGH' || (quality === 'MEDIUM' && role === 'player') ? 'high' : 'low');

/**
 * How a racer's car draws a chassis that is saved with a reduced copy (carFiles.CHASSIS_FAR_FILES; buildCarModel's
 * `detail`). The first modelled chassis is 265,000 triangles, six times a generated car, and its reduced copy a quarter
 * of that: up close the copy's glossy panels show uneven reflections, a few car lengths away the two look the same.
 * So the player's car is always the full model, every other car is the full model near the camera and the copy
 * beyond, and LOW draws the copy on every car.
 */
export const fileDetail = (quality, role) => (quality === 'LOW' ? 'far' : role === 'player' ? 'full' : 'swap');

const frozen = (l) => Object.freeze({ parts: Object.freeze({ ...l.parts }), liveryId: l.liveryId, glowId: l.glowId, look: Object.freeze({ ...l.look }), kit: Object.freeze({ ...l.kit }) });

/**
 * @param {Object} deps
 * @param {{get: Function, set: Function}} deps.storage  The game's storage (engine/storage.js).
 * @param {(kind: string, id: string) => boolean} [deps.isUnlocked]  ProgressionHooks.isUnlocked. Asked for the stored and
 *   the fitted build only: rivals and ghosts are not checked against the player's unlocks.
 * @param {(spec: Object, loadout: Object) => void} [deps.onLoadoutChanged]  Called after the fitted build changed and
 *   was stored. It becomes hooks.onLoadoutChanged.
 */
export function createGarageHooks({ storage, isUnlocked = () => true, onLoadoutChanged = () => {} }) {
  let equipped = frozen(fromStored(storage.get(STORAGE_KEYS.garage, null), isUnlocked));
  const kits = { high: null, low: null };
  /** The session's kit of a detail level ('high' or 'low'), built on first use. It owns every car geometry and recycles the materials. */
  const kit = (level) => { const l = level === 'low' ? 'low' : 'high'; return kits[l] || (kits[l] = createCarKit({ quality: l })); };
  const jetKits = { high: null, low: null };
  /** The session's jet kit of a detail level, built on first use (Stage 4). */
  const jetKit = (level) => { const l = level === 'low' ? 'low' : 'high'; return jetKits[l] || (jetKits[l] = createJetKit({ quality: l })); };

  const hooks = createPartLoadoutHooks({
    getDefaultLoadout: () => equipped,
    // NOT sanitized: the contract's stock loadout ({ parts: {} }) must resolve to the base unchanged, so that a caller who
    // never heard of the garage still gets the Stage 1 car. A base that is not a car (Stage 4) passes through untouched.
    resolveVehicleSpec: (loadout, base) => (base.type !== 'car' ? { ...base } : resolveSpec((loadout && loadout.parts) || {}, completeVehicleSpec(base))),
    describeLivery: (loadout) => { const l = sanitizeLoadout(loadout); return { body: LIVERIES[l.liveryId].primary, glow: GLOWS[l.glowId].color, trail: trailOf(l) }; },
    createShipModel: (request) => {
      if (request.vehicleType === 'jet') {                            // Stage 4: no parts and no build; the livery's colours or the theme's
        return buildJetModel(jetKit(kitLevel(request.quality, request.role)), {
          role: request.role, body: request.body, glow: request.glow, envMap: request.envMap ?? null, envMapIntensity: request.envMapIntensity ?? 1,
        });
      }
      if (request.vehicleType !== 'car') return null;                 // any other class falls back to the rig's own model
      const l = sanitizeLoadout(request.loadout);                     // null (no build) gives the default build in the default paint
      return buildCarModel(kit(kitLevel(request.quality, request.role)), {
        parts: l.parts, pieces: l.kit, detail: fileDetail(request.quality, request.role), livery: paintOf(l), glow: request.glow, trail: request.trail ?? request.glow, role: request.role,
        envMap: request.envMap ?? null, envMapIntensity: request.envMapIntensity ?? 1,
      });
    },
    onLoadoutChanged,
    rivalLoadouts: ({ seed, raceSeed, count, player }) => rivalLoadouts({ seed, raceSeed, count, player: sanitizeLoadout(player) }),
    fastestTopSpeed: (base) => fastestOf(completeVehicleSpec(base)),
  });

  /** Fit a build: sanitized against the unlocks, stored, announced. Returns the fitted build (the old one if nothing changed). */
  function setLoadout(loadout) {
    const next = sanitizeLoadout(loadout, isUnlocked);
    if (sameLoadout(next, equipped)) return equipped;
    equipped = frozen(next);
    storage.set(STORAGE_KEYS.garage, toStored(equipped));
    hooks.onLoadoutChanged(hooks.resolveVehicleSpec(equipped, createVehicleSpec()), equipped);
    return equipped;
  }

  return {
    hooks,
    /** The fitted build. Immutable: fit another one with setLoadout. */
    getLoadout: () => equipped,
    setLoadout,
    /** Back to the default build in the default paint. */
    reset: () => setLoadout(DEFAULT_LOADOUT),
    kit,
    jetKit,
    /** Frees the car and jet kits (every geometry and every waiting material). Models built from them must be disposed first or after: both orders are safe. */
    dispose() { for (const l of ['high', 'low']) { if (kits[l]) { kits[l].dispose(); kits[l] = null; } if (jetKits[l]) { jetKits[l].dispose(); jetKits[l] = null; } } },
  };
}
