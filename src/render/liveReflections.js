// src/render/liveReflections.js — the world as the player's car mirrors it, taken anew while the car drives: a small cube
// picture round the car, one side of it at a time. The car's lacquer shows it (garage/carMaterial.js, setLacquer).
//
// createLiveReflections({ renderer, scene, size }) -> { texture, whole, update(position, hidden), dispose() }
//   hidden: the objects that are left out of it (the car itself, which stands in the middle of it)
import { WebGLCubeRenderTarget, CubeCamera, HalfFloatType, LinearFilter, LinearMipmapLinearFilter } from 'three';

export const LIVE = Object.freeze({ size: 192, near: 0.6, far: 2500, sides: 6 });

export function createLiveReflections({ renderer, scene, size = LIVE.size }) {
  const target = new WebGLCubeRenderTarget(size, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
  const rig = new CubeCamera(LIVE.near, LIVE.far, target);
  rig.coordinateSystem = renderer.coordinateSystem; rig.updateCoordinateSystem();
  let side = 0, whole = false;
  return {
    texture: target.texture,
    /** All six sides have been taken once. */
    get whole() { return whole; },
    /** One side of the cube; the first time all six. */
    update(position, hidden = []) {
      rig.position.copy(position); rig.updateMatrixWorld(true);
      const before = renderer.getRenderTarget(), shadows = renderer.shadowMap.autoUpdate, shown = hidden.map((o) => o.visible);
      for (const o of hidden) o.visible = false;
      renderer.shadowMap.autoUpdate = false;            // the sun's shadow is the one of the picture itself
      for (let n = whole ? 1 : LIVE.sides; n > 0; n--) {
        renderer.setRenderTarget(target, side); renderer.clear(); renderer.render(scene, rig.children[side]);
        side = (side + 1) % LIVE.sides;
      }
      whole = true;
      renderer.shadowMap.autoUpdate = shadows; hidden.forEach((o, i) => { o.visible = shown[i]; });
      renderer.setRenderTarget(before);
    },
    dispose() { target.dispose(); },
  };
}
