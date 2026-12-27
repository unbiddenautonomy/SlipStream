// src/garage/garageHooks.js: the one place where the garage meets the rest of the game. It implements PartLoadoutHooks
// (contracts.js, sets 3, 4 and 11), owns the fitted car build, the fitted jet build and their storage, and owns the
// car kits and the jet part kits.
// No DOM and no WebGL calls: it runs in Node with createStorage(aFakeLocalStorage).
//
// createGarageHooks({ storage, isUnlocked, onLoadoutChanged })
//   -> { hooks, getLoadout(), setLoadout(loadout), reset(), getJetLoadout(), setJetLoadout(loadout), resetJet(),
//        kit(level), jetKit(level), dispose() }
import { STORAGE_KEYS, createPartLoadoutHooks, createVehicleSpec, completeVehicleSpec } from '../contracts.js';
import { resolveSpec, fastestTopSpeed as fastestOf } from './carParts.js';
import { LIVERIES, GLOWS, DEFAULT_LOADOUT, sanitizeLoadout, sameLoadout, toStored, fromStored, paintOf, trailOf, rivalLoadouts } from './loadouts.js';
import { createCarKit, buildCarModel } from './carAssembler.js';
import { DEFAULT_JET_LOADOUT, isJetLoadout, sanitizeJetLoadout, sameJetLoadout, jetToStored, jetFromStored, jetPaintOf, describeJet, rivalJetLoadouts } from './jetLoadouts.js';
import { createJetPartKit, assembleJet, stockJetPaint } from './jetAssembler.js';

/**
 * The kit a racer's model is built from. HIGH: every car from the high kit. MEDIUM: the player from the high kit, rivals
 * and the ghost from the low kit. LOW: every car from the low kit. (The garage itself always shows the high kit.)
 */
export const kitLevel = (quality, role) => (quality === 'HIGH' || (quality === 'MEDIUM' && role === 'player') ? 'high' : 'low');

/**
 * How a racer's car draws the parts that are saved with a reduced copy (carFiles.js; buildCarModel's `detail`). The
 * modelled car is 350,000 triangles with its own wheels, reactor and wing, eight times a generated car, and its reduced
 * copy a quarter of that: up close the copy's glossy panels show uneven reflections, a few car lengths away the two
 * look the same. The player's own car is the full model; every rival, the ghost, and every car on LOW is the copy.
 */
export const fileDetail = (quality, role) => (quality === 'LOW' || role !== 'player' ? 'far' : 'full');

const frozen = (l) => Object.freeze({ parts: Object.freeze({ ...l.parts }), liveryId: l.liveryId, glowId: l.glowId, look: Object.freeze({ ...l.look }), kit: Object.freeze({ ...l.kit }) });
const frozenJet = (l) => Object.freeze({ vehicle: 'jet', ...frozen(l) });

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
  let jetEquipped = frozenJet(jetFromStored(storage.get(STORAGE_KEYS.jetGarage, null), isUnlocked));
  const jetKits = { high: null, low: null };
  /** The session's jet part kit of a detail level, built on first use (contract set 11). It owns the jets' geometry and recycles their materials. */
  const jetKit = (level) => { const l = level === 'low' ? 'low' : 'high'; return jetKits[l] || (jetKits[l] = createJetPartKit({ quality: l })); };

  const hooks = createPartLoadoutHooks({
    getDefaultLoadout: () => equipped,
    // NOT sanitized: the contract's stock loadout ({ parts: {} }) must resolve to the base unchanged, so that a caller who
    // never heard of the garage still gets the Stage 1 car. A base that is not a car (Stage 4) passes through untouched.
    resolveVehicleSpec: (loadout, base) => (base.type !== 'car' ? { ...base } : resolveSpec((loadout && loadout.parts) || {}, completeVehicleSpec(base))),
    describeLivery: (loadout) => { if (isJetLoadout(loadout)) return describeJet(loadout); const l = sanitizeLoadout(loadout); return { body: LIVERIES[l.liveryId].primary, glow: GLOWS[l.glowId].color, trail: trailOf(l) }; },
    createShipModel: (request) => {
      if (request.vehicleType === 'jet') {
        // contract set 11: a jet build decides the airframe, its parts and its paint. Anything else (no build, a car's
        // build) is the built-in jet in the request's body colour, as every jet was before jets had builds.
        const built = isJetLoadout(request.loadout), l = built ? sanitizeJetLoadout(request.loadout) : DEFAULT_JET_LOADOUT;
        return assembleJet(jetKit(kitLevel(request.quality, request.role)), {
          parts: l.parts, pieces: l.kit, detail: fileDetail(request.quality, request.role), livery: built ? jetPaintOf(l) : stockJetPaint(request.body),
          glow: request.glow, trail: built ? request.trail ?? request.glow : request.glow, role: request.role, envMap: request.envMap ?? null, envMapIntensity: request.envMapIntensity ?? 1,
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
    getJetLoadout: () => jetEquipped,
    rivalJetLoadouts: ({ seed, raceSeed, count, player }) => rivalJetLoadouts({ seed, raceSeed, count, player: isJetLoadout(player) ? sanitizeJetLoadout(player) : null }),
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

  /**
   * Fit a jet build: sanitized against the unlocks and stored. Returns the fitted build (the old one if nothing
   * changed). A jet's parts change its look and nothing else, so no spec changes and nobody is told.
   */
  function setJetLoadout(loadout) {
    const next = sanitizeJetLoadout(loadout, isUnlocked);
    if (sameJetLoadout(next, jetEquipped)) return jetEquipped;
    jetEquipped = frozenJet(next);
    storage.set(STORAGE_KEYS.jetGarage, jetToStored(jetEquipped));
    return jetEquipped;
  }

  return {
    hooks,
    /** The fitted build. Immutable: fit another one with setLoadout. */
    getLoadout: () => equipped,
    setLoadout,
    /** Back to the default build in the default paint. */
    reset: () => setLoadout(DEFAULT_LOADOUT),
    /** The fitted jet build (a JetLoadout). Immutable: fit another one with setJetLoadout. */
    getJetLoadout: () => jetEquipped,
    setJetLoadout,
    /** Back to the built-in jet in its own paint. */
    resetJet: () => setJetLoadout(DEFAULT_JET_LOADOUT),
    kit,
    jetKit,
    /** Frees the car and jet kits (every geometry and every waiting material). Models built from them must be disposed first or after: both orders are safe. */
    dispose() { for (const l of ['high', 'low']) { if (kits[l]) { kits[l].dispose(); kits[l] = null; } if (jetKits[l]) { jetKits[l].dispose(); jetKits[l] = null; } } },
  };
}
