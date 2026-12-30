// src/render/cells.js — a long list of instances split into groups of neighbours, so that the renderer can leave out the
// groups that are outside the picture (or outside the sun's shadow map). One InstancedMesh over a whole lap is always drawn
// whole, wherever the camera looks.
//
// cellsOf(points, most) -> [[index, ...], ...]   pure: `points` are [x, y, z]; no cell holds more than `most`; every index is
//                                                in one cell, and inside a cell the indices rise (a list sorted by rank stays sorted)
// cellSize(count, triangles, draws) -> most      how many of `count` instances of a piece go into a cell: `triangles` in one of
//                                                them, `draws` the draw calls a mesh of it takes (one per material)
// bounded(mesh)         -> mesh                  gives an InstancedMesh the bounds of all its instances and lets the renderer cull it
export const CELL = Object.freeze({
  triangles: 16000,     // a cell holds this many for each draw call it takes: smaller cells leave out more and cost more calls
  fewest: 3,            // a list that would make this many full cells or fewer stays whole: the camera stands inside halves of a lap
});

export function cellSize(count, triangles, draws = 1) {
  const most = Math.max(1, Math.floor((CELL.triangles * draws) / Math.max(1, triangles)));
  return count <= most * CELL.fewest ? count : most;
}

/** Halved across the longer side, seen from above, until each cell is small enough. */
export function cellsOf(points, most) {
  const cells = [], size = Math.max(1, most);
  const split = (list) => {
    if (list.length <= size) { if (list.length) cells.push(list.sort((a, b) => a - b)); return; }
    const span = (axis) => { let lo = Infinity, hi = -Infinity; for (const i of list) { const v = points[i][axis]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };
    const axis = span(0) >= span(2) ? 0 : 2, half = list.length >> 1;
    list.sort((a, b) => points[a][axis] - points[b][axis] || a - b);
    const rest = list.slice(half);
    split(list.slice(0, half)); split(rest);
  };
  split(points.map((_, i) => i));
  return cells;
}

/** Call it while `count` is the number of all instances: a lower count later (the scenery density) stays inside these bounds. */
export function bounded(mesh) {
  mesh.computeBoundingSphere();
  mesh.frustumCulled = true;
  return mesh;
}
