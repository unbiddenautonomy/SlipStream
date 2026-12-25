// scripts/lib/iconFiles.mjs — the game's icon as bitmaps, drawn from public/icon.svg while the page is built. Phones take no
// vector picture for the home screen (an iPhone before iOS 26, most Android launchers), and the repo holds no picture files,
// so the build makes them (ICON_FILES).
//
//   rasterize(svg, size, { bleed, art }) -> RGBA bytes   the shapes icon.svg uses: rect, ellipse, path (M L C Z, absolute), g
//                                                   (translate, scale) and linearGradient (userSpaceOnUse). Anything else throws.
//     bleed: the backdrop fills the square to its corners; the phone cuts its own shape out of it
//     art: the size of everything on the backdrop, 1 = as drawn
//   encodePng(rgba, w, h) -> Buffer
//   iconPlugin() -> the vite plugin: writes the files into the build, serves them in dev, and links them in the page's head
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

/** File name -> pixels a side and how it is drawn. The page's head names the first two, public/manifest.webmanifest the others. */
export const ICON_FILES = Object.freeze({
  'apple-touch-icon.png': Object.freeze({ size: 180, bleed: true }),                // an iPhone's or iPad's home screen
  'icon-48.png': Object.freeze({ size: 48 }),                                       // the tab of a browser that cannot show the SVG
  'icon-192.png': Object.freeze({ size: 192 }),
  'icon-512.png': Object.freeze({ size: 512 }),
  'icon-maskable-512.png': Object.freeze({ size: 512, bleed: true, art: 0.82 }),    // Android, which may cut a circle
});
const SUB = 4;                         // samples a pixel, each way
const CURVE = 14;                      // straight pieces a curve is drawn with

const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v, d = 0) => (v === undefined ? d : Number(v));
const rgb = (hex) => { if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`icon: colour ${hex}`); return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); };

function parseTransform(text) {
  let [k, x, y] = [1, 0, 0];
  for (const [, name, args] of (text || '').matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a, b = name === 'scale' ? a : 0] = args.trim().split(/[\s,]+/).map(Number);
    if (name === 'translate') { x += k * a; y += k * b; } else if (name === 'scale' && a === b) k *= a; else throw new Error(`icon: transform ${name}`);
  }
  return { k, x, y };
}
/** A path's d as closed rings of points. */
function rings(d) {
  const out = []; let ring = null, p = [0, 0];
  for (const [, cmd, args] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const n = (args.match(/-?\d*\.?\d+/g) || []).map(Number);
    if (cmd === 'M' || cmd === 'L') for (let i = 0; i < n.length; i += 2) { p = [n[i], n[i + 1]]; if (cmd === 'M' && i === 0) out.push(ring = []); ring.push(p); }
    else if (cmd === 'C') for (let i = 0; i < n.length; i += 6) {
      const [a, b, c, e] = [p, [n[i], n[i + 1]], [n[i + 2], n[i + 3]], [n[i + 4], n[i + 5]]];
      for (let j = 1; j <= CURVE; j++) { const t = j / CURVE, u = 1 - t; ring.push([0, 1].map((q) => u * u * u * a[q] + 3 * u * u * t * b[q] + 3 * u * t * t * c[q] + t * t * t * e[q])); }
      p = e;
    } else if (cmd !== 'Z') throw new Error(`icon: path command ${cmd}`);
  }
  return out;
}
function roundRect(x, y, w, h, r) {
  const out = [];
  for (const [cx, cy, a0] of [[x + w - r, y + r, -90], [x + w - r, y + h - r, 0], [x + r, y + h - r, 90], [x + r, y + r, 180]]) for (let i = 0; i <= 12; i++) { const a = (a0 + i * 7.5) * Math.PI / 180; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return out;
}
/** The picture's shapes, back to front, in the viewBox's units: { rings, paint(x, y) -> [r, g, b] }. */
function shapesOf(svg, box, bleed, art) {
  const whole = { k: 1, x: 0, y: 0 }, grads = {}, shapes = [], stack = [{ k: art, x: (1 - art) * (box[0] + box[2] / 2), y: (1 - art) * (box[1] + box[3] / 2) }];
  for (const [, head, body] of svg.matchAll(/<linearGradient([^>]*)>(.*?)<\/linearGradient>/gs)) {
    const a = attrsOf(head); if (a.gradientUnits !== 'userSpaceOnUse') throw new Error('icon: gradient units');
    const x1 = num(a.x1), y1 = num(a.y1), dx = num(a.x2) - x1, dy = num(a.y2) - y1, l2 = dx * dx + dy * dy;
    const stops = [...body.matchAll(/<stop([^>]*)\/>/g)].map((m) => { const s = attrsOf(m[1]); return { at: num(s.offset), c: rgb(s['stop-color']) }; });
    grads[a.id] = (x, y) => {
      const t = Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / l2));
      let i = 0; while (i < stops.length - 2 && t > stops[i + 1].at) i++;
      const [p, q] = [stops[i], stops[i + 1]], f = Math.min(1, Math.max(0, (t - p.at) / (q.at - p.at)));
      return p.c.map((v, n) => v + f * (q.c[n] - v));
    };
  }
  for (const [, close, tag, text] of svg.matchAll(/<(\/?)([\w]+)([^>]*)>/g)) {
    if (tag === 'g') { if (close) stack.pop(); else { const m = stack[stack.length - 1], t = parseTransform(attrsOf(text).transform); stack.push({ k: m.k * t.k, x: m.x + m.k * t.x, y: m.y + m.k * t.y }); } continue; }
    if (close || ['svg', 'defs', 'linearGradient', 'stop'].includes(tag)) continue;
    const a = attrsOf(text), backdrop = bleed && !shapes.length, m = backdrop ? whole : stack[stack.length - 1]; let list;
    if (tag === 'path') list = rings(a.d);
    else if (tag === 'rect') list = [roundRect(num(a.x), num(a.y), num(a.width), num(a.height), backdrop ? 0 : num(a.rx))];
    else if (tag === 'ellipse') list = [Array.from({ length: 48 }, (_, i) => [num(a.cx) + num(a.rx) * Math.cos(i * Math.PI / 24), num(a.cy) + num(a.ry) * Math.sin(i * Math.PI / 24)])];
    else throw new Error(`icon: <${tag}>`);
    const url = /^url\(#(.+)\)$/.exec(a.fill || ''), flat = url ? null : rgb(a.fill || '#000000'), g = url && grads[url[1]];
    if (url && !g) throw new Error(`icon: ${a.fill}`);
    shapes.push({ rings: list.map((r) => r.map(([x, y]) => [m.x + m.k * x, m.y + m.k * y])), paint: flat ? () => flat : (x, y) => g((x - m.x) / m.k, (y - m.y) / m.k) });
  }
  return shapes;
}

export function rasterize(svg, size, { bleed = false, art = 1 } = {}) {
  const box = attrsOf(/<svg([^>]*)>/.exec(svg)[1]).viewBox.split(/\s+/).map(Number), scale = size / box[2], n = size * SUB, out = new Uint8ClampedArray(size * size * 4);
  const cover = new Uint16Array(size * size);
  for (const shape of shapesOf(svg, box, bleed, art)) {
    const edges = [];
    for (const r of shape.rings) for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; if (p[1] !== q[1]) edges.push([p[0], p[1], q[0], q[1]].map((v, j) => (v - box[j % 2]) * scale * SUB)); }
    cover.fill(0);
    for (let row = 0; row < n; row++) {
      const y = row + 0.5, hits = [];
      for (const [x0, y0, x1, y1] of edges) if ((y0 <= y) !== (y1 <= y)) hits.push([x0 + (y - y0) / (y1 - y0) * (x1 - x0), y1 > y0 ? 1 : -1]);
      hits.sort((a, b) => a[0] - b[0]);
      for (let i = 0, wind = 0; i < hits.length - 1; i++) {
        wind += hits[i][1]; if (!wind) continue;
        for (let x = Math.max(0, Math.ceil(hits[i][0] - 0.5)); x < n && x + 0.5 < hits[i + 1][0]; x++) cover[((row / SUB) | 0) * size + ((x / SUB) | 0)]++;
      }
    }
    for (let i = 0; i < cover.length; i++) {
      if (!cover[i]) continue;
      const a = cover[i] / (SUB * SUB), c = shape.paint(((i % size) + 0.5) / scale + box[0], (((i / size) | 0) + 0.5) / scale + box[1]), under = out[4 * i + 3] / 255, all = a + under * (1 - a);
      for (let j = 0; j < 3; j++) out[4 * i + j] = (c[j] * a + out[4 * i + j] * under * (1 - a)) / all;
      out[4 * i + 3] = 255 * all;
    }
  }
  return out;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  let c = 0xffffffff; for (const b of body) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
export function encodePng(rgba, w, h) {
  const head = Buffer.alloc(13), raw = Buffer.alloc(h * (4 * w + 1)); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(4 * w * y, 4 * w * (y + 1)), y * (4 * w + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** One of ICON_FILES as a PNG. */
export function iconFile(name, svg = readFileSync(new URL('../../public/icon.svg', import.meta.url), 'utf8')) {
  const { size, ...how } = ICON_FILES[name];
  return encodePng(rasterize(svg, size, how), size, size);
}

/** The page's head with the two bitmaps linked: the tab's before the SVG, since a browser that can show both takes the last. */
export function linkIcons(html, base = './') {
  const svg = '<link rel="icon"';
  if (html.split(svg).length !== 2) throw new Error('icon: index.html has one <link rel="icon">, the SVG');
  return html.replace(svg, `<link rel="apple-touch-icon" href="${base}apple-touch-icon.png" />\n    <link rel="icon" href="${base}icon-48.png" type="image/png" sizes="48x48" />\n    ${svg}`);
}
export function iconPlugin() {
  let base = './';
  return {
    name: 'slipstream-icons',
    configResolved(config) { base = config.base; },
    generateBundle() { for (const name of Object.keys(ICON_FILES)) this.emitFile({ type: 'asset', fileName: name, source: iconFile(name) }); },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = (req.url || '').split('?')[0].split('/').pop();
        if (!Object.hasOwn(ICON_FILES, name)) { next(); return; }
        res.setHeader('Content-Type', 'image/png'); res.end(iconFile(name));
      });
    },
    transformIndexHtml: { order: 'post', handler: (html) => linkIcons(html, base) },
  };
}
