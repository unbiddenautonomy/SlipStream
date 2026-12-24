// src/render/modelMaterials.js — materials of the modelled pieces that carry more than a surface name.
//
// bakedMaterial(maps, spec) -> MeshStandardMaterial   a piece sculpted at high density and baked to textures inside its .glb
//   (surface 'baked': colour, normal, roughness and metalness, glow). maps come from shapeFromObject.
//   spec = { env, emissive, fill: [hex, level], edge: [hex, level] }: fill is a soft light from the viewer's side, so a
//   rock that is back-lit by its sun still shows its colours; edge is a light along the outline, stronger on glossy parts.
// glowMaterial(level) -> MeshBasicMaterial            lit trim, light strands: the hue and brightness are in the vertex colour.
//
// officeLights(shader, windows)                      patches a facade shader: which offices of which building are lit.
//   windows = { lit, colors: [hex, hex, hex], cell }: the share of offices that are on, the three lamp colours (the first is
//   the most common, except in one building of three, where it swaps with the last) and the window grid in metres. The
//   emissive map shows every window lit, in grey.
// cityGlow(shader, glow)                             patches a wall shader: the light a city throws on its own towers.
//   glow = { sky: [hex, level], street: [hex, level, reach] }: an even light from the haze, and light from the streets that
//   fades with the height above the piece's foot (reach in metres). Patch it before officeLights, so it is added after it.
//
// keepUnderBloom(shader)                             a surface that is lit and gives off light: the sum stays under the bloom threshold.
//
// A baked piece and a wall with lit offices are no emitters for the art check, so neither may bloom; what should bloom is
// separate geometry on glowMaterial, which carries userData.glow.
import { AdditiveBlending, Color, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { bloomGuard } from './glow.js';
import { hazePatch } from './haze.js';

/** Largest luminance a baked piece may give off by itself: below the bloom threshold, like BLOOM_GUARD_CAP. */
export const SELF_LIGHT_CAP = 0.78;

const SUM_FROM = 'vec3 outgoingLight = litOnly + totalEmissiveRadiance;';   // the line bloomGuard writes; patch after it
export function keepUnderBloom(shader) {
  if (!shader.fragmentShader.includes(SUM_FROM)) throw new Error('keepUnderBloom: apply bloomGuard first');
  shader.fragmentShader = shader.fragmentShader.replace(SUM_FROM, `${SUM_FROM}\n\toutgoingLight *= min( 1.0, uBloomGuard / max( luminance( outgoingLight ), 1e-5 ) );`);
}

export function bakedMaterial(maps, spec = {}) {
  const [fillHex, fillLevel] = spec.fill || [0xffffff, 0], [edgeHex, edgeLevel] = spec.edge || [0xffffff, 0];
  const m = new MeshStandardMaterial({
    color: 0xffffff, map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: maps.orm ? 1 : 0,
    emissive: maps.emissiveMap ? 0xffffff : 0x000000, emissiveMap: maps.emissiveMap, emissiveIntensity: spec.emissive ?? 1, envMapIntensity: spec.env ?? 1,
  });
  bloomGuard(m);
  const guard = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    guard(shader, renderer); keepUnderBloom(shader);
    shader.uniforms.uFill = { value: new Color(fillHex).multiplyScalar(fillLevel) };
    shader.uniforms.uEdge = { value: new Color(edgeHex).multiplyScalar(edgeLevel) };
    shader.uniforms.uSelfCap = { value: SELF_LIGHT_CAP };
    shader.fragmentShader = 'uniform vec3 uFill;\nuniform vec3 uEdge;\nuniform float uSelfCap;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        float facing = clamp( dot( normal, normalize( vViewPosition ) ), 0.0, 1.0 ), away = clamp( 1.0 - facing, 0.0, 1.0 );
        totalEmissiveRadiance += diffuseColor.rgb * uFill * ( 0.25 + 0.75 * facing );
        totalEmissiveRadiance += uEdge * away * away * away * mix( 0.3, 1.0, clamp( 1.0 - roughnessFactor, 0.0, 1.0 ) );
        totalEmissiveRadiance *= min( 1.0, uSelfCap / max( dot( totalEmissiveRadiance, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-5 ) );
      }`);
  };
  m.customProgramCacheKey = () => 'modelBaked';
  return m;
}

export function glowMaterial(level, vertexColors = true) {
  const m = new MeshBasicMaterial({ color: new Color(level, level, level), vertexColors, blending: AdditiveBlending, transparent: true, depthWrite: false });
  m.userData.glow = true;
  // light adds to what is behind it, so distance has to dim it towards nothing, not towards the fog colour
  m.onBeforeCompile = (shader) => { hazePatch(shader, true); shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', '#include <fog_fragment>\n#ifdef USE_FOG\n\tgl_FragColor.rgb = max( gl_FragColor.rgb - fogColor * fogFactor, vec3( 0.0 ) );\n#endif'); };
  m.customProgramCacheKey = () => 'modelGlowHaze';
  return m;
}

/**
 * Offices go on a floor and a run of bays at a time, some floors all dark or all lit, each building differently (the seed is
 * the instance's position). Far away, where a window is smaller than a pixel, the pattern fades to its average so that it
 * does not shimmer. Expects `sceneryUv` (metres per tile already divided out) in the vertex shader.
 */
export function officeLights(shader, { lit = 0.35, colors = [0xffd9a0, 0xdfeaff, 0x7fe8ff], cell = 3 } = {}) {
  shader.uniforms.uOffice = { value: colors.map((c) => new Color(c)) };
  shader.uniforms.uOfficeLit = { value: lit };
  shader.vertexShader = 'varying vec2 vCell;\nvarying float vHouse;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vCell = uv * length( instanceMatrix[ 0 ].xyz ) / ${cell.toFixed(1)};
        vHouse = fract( dot( instanceMatrix[ 3 ].xz, vec2( 0.01737, 0.02931 ) ) ) * 61.0;
      #else
        vCell = uv / ${cell.toFixed(1)}; vHouse = 7.0;
      #endif`);
  shader.fragmentShader = `varying vec2 vCell;
    varying float vHouse;
    uniform vec3 uOffice[ 3 ];
    uniform float uOfficeLit;
    float officeHash( vec3 p ) { p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) ); p += dot( p, p.yzx + 33.33 ); return fract( ( p.x + p.y ) * p.z ); }
    ` + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        vec2 cell = floor( vCell + 1e-3 ), wide = fwidth( vCell ); float h = floor( vHouse );
        float tenant = floor( ( cell.x + floor( officeHash( vec3( cell.y, h, 3.0 ) ) * 7.0 ) ) / 5.0 );
        float story = officeHash( vec3( cell.y, h, 11.0 ) ), share = story < 0.12 ? 0.02 : story > 0.93 ? 0.95 : uOfficeLit * ( 0.45 + 1.1 * officeHash( vec3( floor( cell.y / 9.0 ), h, 17.0 ) ) );
        float on = step( officeHash( vec3( tenant, cell.y, h + 23.0 ) ), share ) * step( 0.16, officeHash( vec3( cell, h + 31.0 ) ) );
        float level = 0.5 + 0.5 * officeHash( vec3( cell, h + 41.0 ) ), far = smoothstep( 0.35, 1.1, max( wide.x, wide.y ) );
        float pick = officeHash( vec3( tenant, cell.y, h + 53.0 ) ), swap = step( 0.67, officeHash( vec3( h, 5.0, 59.0 ) ) );
        vec3 first = mix( uOffice[ 0 ], uOffice[ 2 ], swap ), other = mix( uOffice[ 2 ], uOffice[ 0 ], swap ); vec3 lamp = pick < 0.62 ? first : pick < 0.88 ? uOffice[ 1 ] : other;
        totalEmissiveRadiance *= mix( lamp * on * level, ( first * 0.62 + uOffice[ 1 ] * 0.26 + other * 0.12 ) * uOfficeLit * 0.62, far );
      }`);
}

export function cityGlow(shader, { sky = [0xffffff, 0], street = [0xffffff, 0, 60] } = {}) {
  shader.uniforms.uCitySky = { value: new Color(sky[0]).multiplyScalar(sky[1]) };
  shader.uniforms.uCityStreet = { value: new Color(street[0]).multiplyScalar(street[1]) };
  shader.vertexShader = 'varying float vFoot;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vFoot = position.y * length( instanceMatrix[ 1 ].xyz );
      #else
        vFoot = position.y;
      #endif`);
  shader.fragmentShader = 'varying float vFoot;\nuniform vec3 uCitySky;\nuniform vec3 uCityStreet;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += diffuseColor.rgb * ( uCitySky + uCityStreet * exp( - max( vFoot, 0.0 ) / ${street[2].toFixed(1)} ) );`);
}
