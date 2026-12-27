// src/ui/trackOutline.js — a track's shape from above as an SVG path (pure): the picture on the landing menu's RACE tile.

/**
 * @param {{x: number, z: number}[]} points  places along the lap, in order.
 * @returns {string} the path's d, closed, inside a box of w x h with `pad` round it; '' without a shape.
 */
export function outlinePath(points, w = 200, h = 120, pad = 8) {
  if (points.length < 3) return '';
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  // the long side of the lap lies along the long side of the box
  const turn = (x1 - x0 < z1 - z0) !== (w < h), W = turn ? z1 - z0 : x1 - x0, H = turn ? x1 - x0 : z1 - z0;
  if (!(W > 0) || !(H > 0)) return '';
  const k = Math.min((w - 2 * pad) / W, (h - 2 * pad) / H), ox = (w - k * W) / 2, oy = (h - k * H) / 2;
  const at = (p) => (turn ? [ox + k * (p.z - z0), oy + k * (x1 - p.x)] : [ox + k * (p.x - x0), oy + k * (p.z - z0)]);
  return points.map((p, i) => { const [x, y] = at(p); return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }).join('') + 'Z';
}
/** The shape of a built track, one point every ten metres or so. */
export function trackOutline(track, w, h, pad) {
  const f = track.frames, step = Math.max(1, Math.round((10 / track.length) * f.length)), pts = [];
  for (let i = 0; i < f.length; i += step) pts.push({ x: f[i].position.x, z: f[i].position.z });
  return outlinePath(pts, w, h, pad);
}
