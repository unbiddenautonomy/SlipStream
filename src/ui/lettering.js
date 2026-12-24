// src/ui/lettering.js — the menus' display letters, cut like the name in the logo: tall, one stroke width, corners cut off.
//
//   lettering(text, cls = '') -> <span class="lt" role="img" aria-label="text"> with one <svg> per word
//   letterPaths(text)         -> [{ width, d }] per word, pure: `d` in units of a capital's height = 100
//   GLYPHS                    -> { char: [width, path] }
//
// The repository carries no font files (scripts/tests/purity.test.mjs), so the letters are drawn: each is the middle line of
// its stroke. title.css sets the size (`font-size` is the height of a capital) and the colour (`color`). For headings and the
// main menu only; everything that is read as text stays in the system font.

/** The stroke's width, the space between letters and between words, in units of a capital's height = 100. */
export const LETTER = Object.freeze({ stroke: 17, gap: 8, height: 100 });

const O = 'M17.5 8.5H28.5L37.5 17.5V82.5L28.5 91.5H17.5L8.5 82.5V17.5Z';
export const GLYPHS = Object.freeze({
  A: [46, 'M8.5 100V17.5L17.5 8.5H28.5L37.5 17.5V100M8.5 60H37.5'],
  B: [46, 'M8.5 8.5H28.5L37.5 17.5V41L28.5 50L37.5 59V82.5L28.5 91.5H8.5ZM8.5 50H28.5'],
  C: [46, 'M37.5 33V17.5L28.5 8.5H17.5L8.5 17.5V82.5L17.5 91.5H28.5L37.5 82.5V67'],
  D: [46, 'M8.5 8.5H28.5L37.5 17.5V82.5L28.5 91.5H8.5Z'],
  E: [41, 'M41 8.5H8.5V91.5H41M8.5 50H36'],
  F: [41, 'M41 8.5H8.5V100M8.5 50H36'],
  G: [46, 'M37.5 33V17.5L28.5 8.5H17.5L8.5 17.5V82.5L17.5 91.5H28.5L37.5 82.5V54H22'],
  H: [46, 'M8.5 0V100M37.5 0V100M8.5 50H37.5'],
  I: [17, 'M8.5 0V100'],
  J: [44, 'M35.5 0V82.5L26.5 91.5H17.5L8.5 82.5V66'],
  K: [47, 'M8.5 0V100M38.5 0V29L20 50L38.5 71V100M8.5 50H20'],
  L: [40, 'M8.5 0V91.5H40'],
  M: [60, 'M8.5 100V8.5H16L30 40L44 8.5H51.5V100'],
  N: [48, 'M8.5 100V8.5H14L34 91.5H39.5V0'],
  O: [46, O],
  P: [46, 'M8.5 100V8.5H28.5L37.5 17.5V47L28.5 56H8.5'],
  Q: [48, `${O}M24 68L44 100`],
  R: [46, 'M8.5 100V8.5H28.5L37.5 17.5V42L28.5 51H8.5M28.5 51L37.5 61V100'],
  S: [46, 'M37.5 31V17.5L28.5 8.5H17.5L8.5 17.5V41L17.5 50H28.5L37.5 59V82.5L28.5 91.5H17.5L8.5 82.5V69'],
  T: [46, 'M0 8.5H46M23 8.5V100'],
  U: [46, 'M8.5 0V82.5L17.5 91.5H28.5L37.5 82.5V0'],
  V: [46, 'M8.5 0V66L19 91.5H27L37.5 66V0'],
  W: [60, 'M8.5 0V91.5H16L30 60L44 91.5H51.5V0'],
  X: [46, 'M8.5 0V32L37.5 68V100M37.5 0V32L8.5 68V100'],
  Y: [46, 'M8.5 0V41L17.5 50H28.5L37.5 41V0M23 50V100'],
  Z: [44, 'M2 8.5H35.5V24L8.5 76V91.5H42'],
  0: [46, O],
  1: [27, 'M2 14L18.5 8.5V100'],
  2: [46, 'M8.5 31V17.5L17.5 8.5H28.5L37.5 17.5V38L8.5 74V91.5H44'],
  3: [46, 'M8.5 29V17.5L17.5 8.5H28.5L37.5 17.5V41L28.5 50H18M28.5 50L37.5 59V82.5L28.5 91.5H17.5L8.5 82.5V71'],
  4: [47, 'M10 0V60H47M34 34V100'],
  5: [46, 'M43 8.5H8.5V44H28.5L37.5 53V82.5L28.5 91.5H17.5L8.5 82.5V72'],
  6: [46, 'M37.5 29V17.5L28.5 8.5H17.5L8.5 17.5V82.5L17.5 91.5H28.5L37.5 82.5V55L28.5 46H8.5'],
  7: [43, 'M0 8.5H34.5V28L18 66V100'],
  8: [46, 'M17.5 8.5H28.5L37.5 17.5V41L28.5 50L37.5 59V82.5L28.5 91.5H17.5L8.5 82.5V59L17.5 50L8.5 41V17.5ZM17.5 50H28.5'],
  9: [46, 'M8.5 71V82.5L17.5 91.5H28.5L37.5 82.5V17.5L28.5 8.5H17.5L8.5 17.5V45L17.5 54H37.5'],
  '-': [32, 'M2 50H30'],
  ':': [17, 'M8.5 24V41M8.5 66V83'],
  '.': [17, 'M8.5 83V100'],
  '·': [17, 'M8.5 41.5V58.5'],
});

/** The words of `text`: the outline of each, its letters set side by side. A character without a letter is left out. */
export function letterPaths(text) {
  return String(text).toUpperCase().split(/\s+/).filter(Boolean).map((word) => {
    let x = 0; const d = [];
    for (const ch of word) {
      const g = GLYPHS[ch]; if (!g) continue;
      d.push({ x, d: g[1] }); x += g[0] + LETTER.gap;
    }
    return { width: Math.max(0, x - LETTER.gap), letters: d };
  }).filter((w) => w.letters.length);
}

const NS = 'http://www.w3.org/2000/svg';
export function lettering(text, cls = '') {
  const span = document.createElement('span');
  span.className = `lt${cls ? ` ${cls}` : ''}`; span.setAttribute('role', 'img'); span.setAttribute('aria-label', text);
  for (const w of letterPaths(text)) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w.width} ${LETTER.height}`); svg.setAttribute('aria-hidden', 'true');
    svg.style.width = `${w.width / LETTER.height}em`;
    for (const l of w.letters) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', l.d); if (l.x) p.setAttribute('transform', `translate(${l.x} 0)`);
      svg.appendChild(p);
    }
    span.appendChild(svg);
  }
  return span;
}
