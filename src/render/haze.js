// src/render/haze.js — a floor of haze under the road (environment rebuild: the city).
//
// setHaze(spec, levelAt)   spec = ThemeDef.haze = { top, depth, max, color } or null; levelAt(x, z) -> the road's level there
// followHaze(camera)       once a frame: the haze lies under the road where the camera is
// hazePatch(shader, light?) adds the haze to a material's shader (scenery.js surfaceMaterial, modelMaterials.js glowMaterial);
//                          `light`: the material adds light to what is behind it, so the haze dims it to nothing instead
//
// A theme with haze shows no ground. What stands under its road (towers, piers) fades into the haze's colour from `top`
// metres under the road's level down to `top + depth`, where `max` of it is haze. The level is the road's own
// (terrain.js datumAt), taken where the camera is: the haze follows the road up and down a lap the way the towers' feet
// do. Every patched material shares one set of uniforms; a theme without haze sets `max` to 0 and nothing changes.
// Presentation only.
import { Color } from 'three';

const U = { uHazeTop: { value: 0 }, uHazeDepth: { value: 1 }, uHazeMax: { value: 0 }, uHazeColor: { value: new Color(0x000000) } };
let top = 0, level = null;

/** @param {?{top: number, depth: number, max: number, color: number}} spec  @param {?function(number, number): number} levelAt */
export function setHaze(spec, levelAt = null) {
  level = spec && levelAt ? levelAt : null;
  top = level ? spec.top : 0;
  U.uHazeMax.value = level ? spec.max : 0;
  if (level) { U.uHazeDepth.value = Math.max(1, spec.depth); U.uHazeColor.value.setHex(spec.color); }
}

/** The height the haze begins at for a camera at (x, z); null without haze. */
export function hazeTopAt(x, z) { return level ? level(x, z) - top : null; }

export function followHaze(camera) { if (level) U.uHazeTop.value = level(camera.position.x, camera.position.z) - top; }

/** World height from the view-space position: the view matrix is a rotation and a shift, so its second column is the world's up. */
export function hazePatch(shader, light = false) {
  Object.assign(shader.uniforms, U);
  shader.vertexShader = 'varying float vHazeY;\n' + shader.vertexShader.replace('#include <project_vertex>',
    '#include <project_vertex>\n\tvHazeY = dot( viewMatrix[ 1 ].xyz, mvPosition.xyz ) + cameraPosition.y;');
  shader.fragmentShader = 'uniform float uHazeTop; uniform float uHazeDepth; uniform float uHazeMax; uniform vec3 uHazeColor; varying float vHazeY;\n'
    + shader.fragmentShader.replace('#include <fog_fragment>',
      `gl_FragColor.rgb = mix( gl_FragColor.rgb, ${light ? 'vec3( 0.0 )' : 'uHazeColor'}, uHazeMax * smoothstep( 0.0, 1.0, ( uHazeTop - vHazeY ) / uHazeDepth ) );\n\t#include <fog_fragment>`);
}
