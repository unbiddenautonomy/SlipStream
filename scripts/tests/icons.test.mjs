// The icon's bitmaps (scripts/lib/iconFiles.mjs): drawn from public/icon.svg, one for every place that names one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inflateSync } from 'node:zlib';
import { ICON_FILES, iconFile, linkIcons, rasterize } from '../lib/iconFiles.mjs';

const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
/** Size and pixels of a PNG as encodePng writes it: RGBA, no line filters. */
function decode(png) {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), len = png.readUInt32BE(33);
  assert.equal(png.subarray(37, 41).toString('latin1'), 'IDAT');
  const raw = inflateSync(png.subarray(41, 41 + len));
  return { w, h, at: (x, y) => [...raw.subarray(y * (4 * w + 1) + 1 + 4 * x, y * (4 * w + 1) + 5 + 4 * x)] };
}

test('icons: a square of full colour: red in the middle, all shapes inside, alpha by coverage', () => {
  const svg = '<svg viewBox="0 0 10 10"><rect width="10" height="10" rx="3" fill="#000080"/><g transform="translate(1 1) scale(.8)"><path fill="#ff0000" d="M2.5 2.5L7.5 2.5L7.5 7.5L2.5 7.5Z"/></g></svg>';
  const tab = rasterize(svg, 20), home = rasterize(svg, 20, { bleed: true }), at = (p, x, y) => [...p.subarray(4 * (20 * y + x), 4 * (20 * y + x) + 4)];
  assert.deepEqual(at(tab, 10, 10), [255, 0, 0, 255]); assert.deepEqual(at(tab, 10, 1), [0, 0, 128, 255]);
  assert.equal(at(tab, 0, 0)[3], 0); assert.deepEqual(at(home, 0, 0), [0, 0, 128, 255]);
  assert.deepEqual(at(tab, 6, 10), [255, 0, 0, 255]); assert.deepEqual(at(tab, 5, 10), [0, 0, 128, 255]);      // 1 + .8 * 2.5 = 3 units = 6 pixels
  assert.throws(() => rasterize('<svg viewBox="0 0 10 10"><circle r="4" fill="#ffffff"/></svg>', 20), /circle/);
});

test('icons: every bitmap has its size; the home screen\'s are opaque to the corners, the others are not', () => {
  for (const [name, { size, bleed, art = 1 }] of Object.entries(ICON_FILES)) {
    const p = decode(iconFile(name)); assert.equal(p.w, size); assert.equal(p.h, size);
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) assert.equal(p.at(x, y)[3], bleed ? 255 : 0, `${name} corner`);
    const helmet = p.at(Math.round((0.5 - 0.15 * art) * size), Math.round((0.5 - 0.02 * art) * size));
    assert.ok(helmet.every((v) => v > 215), `${name}: the white helmet is there: ${helmet}`);
  }
});

test('icons: the page and the manifest name bitmaps that the build makes, and the SVG that is there', () => {
  const html = linkIcons(read('index.html')), named = [...html.matchAll(/<link rel="(apple-touch-icon|icon)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(named, [['apple-touch-icon', './apple-touch-icon.png'], ['icon', './icon-48.png'], ['icon', '/icon.svg']]);
  const icons = JSON.parse(read('public/manifest.webmanifest')).icons;
  for (const i of icons) {
    if (i.src === 'icon.svg') continue;
    assert.ok(ICON_FILES[i.src], i.src); assert.equal(i.sizes, `${ICON_FILES[i.src].size}x${ICON_FILES[i.src].size}`);
  }
  assert.ok(icons.some((i) => i.purpose === 'maskable'));
});
