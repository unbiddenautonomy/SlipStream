// src/engine/musicPattern.js — the seeded song generator of the procedural race music (plan 06 section 6.9).
// Pure and deterministic: integers in, integers out (MIDI note numbers, step indexes). No WebAudio, no trigonometry, no
// clock. A generator file: the purity scan holds it to exact arithmetic. The same (seed, themeId) gives the same song on
// every engine; scripts/tests/music.test.mjs holds the test vectors. Port of plan reference/music.mjs: the order of the
// random draws is part of the format, change it and every hash changes.
import { mulberry32, hash32, hashStep, weightedIndex } from './prng.js';

export const MUSIC_VERSION = 1;
export const STREAM_MUSIC = 0x4D555349;          // 'MUSI'
export const BARS = 8, STEPS = 16, TOTAL = BARS * STEPS;   // one loop: 8 bars of 16 sixteenth-note steps
export const LEAD_LO = 0, LEAD_HI = 11;          // lead range in scale degrees above the tonic of its octave
export const OCT = { bass: 0, pad: 1, arp: 2, lead: 3 };   // octave of each layer above `root`

const DUR = [2, 3, 4, 6, 8], DUR_W = [4, 2, 3, 1, 1];      // lead note lengths in steps, and their weights
const MOVE = [-2, -1, 0, 1, 2], MOVE_W = [1, 3, 2, 3, 1];  // lead melodic steps in scale degrees, and their weights
const REST_P = 0.2;                                        // chance that a lead slot is a rest
const SNAP = [0, -1, 1, -2, 2];                            // search order for the nearest chord tone
const ARP_ORDERS = [[0, 1, 2, 3], [0, 2, 1, 3], [3, 2, 1, 0], [0, 1, 2, 1], [0, 2, 3, 2], [0, 3, 2, 3]];
const ARP_TONES = [0, 2, 4, 7];                            // chord root, third, fifth, octave (in scale degrees)
const PAD_TONES = [0, 4, 6, 9];                            // root, fifth, seventh, tenth

/**
 * Per theme: tempo range (inclusive), tonic range (MIDI, inclusive), scale (semitones), chord progressions (scale degree
 * of the chord root for each of the 8 bars) and the rhythm vocabularies. Pattern strings are 16 steps long.
 *   kick:  x = hit            snare: 'back' = steps 4 and 12, 'half' = step 8
 *   hat:   x = closed, o = open
 *   bass:  x = chord root, o = root one octave up, 5 = fifth, - = hold the previous note, . = rest
 *   arp:   x = next arpeggio tone
 */
export const MUSIC_THEMES = {
  cyber_grid: {                                   // synthwave: natural minor, four on the floor
    bpm: [124, 132], root: [33, 38], scale: [0, 2, 3, 5, 7, 8, 10],
    progressions: [[0, 0, 5, 5, 2, 2, 6, 6], [0, 0, 5, 5, 3, 3, 4, 4], [0, 0, 2, 2, 5, 5, 6, 6], [0, 0, 3, 3, 0, 0, 6, 6]],
    kick: ['x...x...x...x...', 'x...x...x...x.x.'], snare: 'back',
    hat: ['..o...o...o...o.', 'x.x.x.x.x.x.x.x.', 'x.o.x.o.x.o.x.o.'],
    bass: ['x.o.x.o.x.o.x.o.', '..x...x...x...x.', 'x.x.x.x.x.x.x.x.', 'x..x..x.x..x..o.'],
    arp: ['x.x.x.x.x.x.x.x.', 'xxxxxxxxxxxxxxxx', 'x..x..x.x..x..x.'],
  },
  astral_vortex: {                                // trance: dorian, off-beat bass, rolling arpeggio
    bpm: [132, 138], root: [33, 38], scale: [0, 2, 3, 5, 7, 9, 10],
    progressions: [[0, 0, 3, 3, 6, 6, 4, 4], [0, 0, 6, 6, 3, 3, 4, 4], [0, 0, 2, 2, 3, 3, 6, 6], [0, 0, 3, 3, 0, 0, 6, 6]],
    kick: ['x...x...x...x...'], snare: 'back',
    hat: ['..o...o...o...o.', 'x.o.x.o.x.o.x.o.', 'xxoxxxoxxxoxxxox'],
    bass: ['..x...x...x...x.', '..x..x..x.x...x.', 'x.xxx.xxx.xxx.xx'],
    arp: ['xxxxxxxxxxxxxxxx', 'x.xx.xx.x.xx.xx.', 'x..x..x.x..x..x.'],
  },
  solar_ruins: {                                  // heavy half-time: phrygian dominant
    bpm: [100, 108], root: [31, 36], scale: [0, 1, 4, 5, 7, 8, 10],
    progressions: [[0, 0, 1, 1, 6, 6, 0, 0], [0, 0, 3, 3, 1, 1, 0, 0], [0, 0, 1, 1, 0, 0, 6, 6], [0, 0, 5, 5, 1, 1, 0, 0]],
    kick: ['x.....x...x.....', 'x..x..x.....x...', 'x.....x.x.......'], snare: 'half',
    hat: ['x.x.x.x.x.x.x.x.', 'x..x..x.x..x..x.', 'x.xxx.xxx.xxx.xx'],
    bass: ['x-----x---x-----', 'x--x--x-....x-5-', 'x-----..x-x-----'],
    arp: ['x..x..x.x..x..x.', 'x.x.x.x.x.x.x.x.', '..x.x.x...x.x.x.'],
  },
  arctic_overdrive: {                             // fast and bright: lydian, two-step break
    bpm: [140, 148], root: [33, 38], scale: [0, 2, 4, 6, 7, 9, 11],
    progressions: [[0, 0, 1, 1, 5, 5, 4, 4], [0, 0, 4, 4, 5, 5, 1, 1], [0, 0, 2, 2, 5, 5, 1, 1], [5, 5, 1, 1, 0, 0, 4, 4]],
    kick: ['x.........x.....', 'x......x..x.....', 'x.....x...x..x..'], snare: 'back',
    hat: ['x.x.x.x.x.x.x.x.', 'xxxxxxxxxxxxxxxx', 'x.xxx.xxx.xxx.xx'],
    bass: ['x-----..x-x---5-', 'x--x--x-x--x--o-', 'x.x.x.x.x.x.x.o.'],
    arp: ['xxxxxxxxxxxxxxxx', 'x.xx.xx.x.xx.xx.', 'x.x.x.x.x.x.x.x.'],
  },
};

/**
 * Song = { v, seed, themeId, bpm, root, scale, chords[8],
 *          kick, snare, hat: Uint8Array(128)   (0 rest; kick/snare 1 hit; hat 1 closed, 2 open)
 *          bass, arp, lead: Int8Array(128)     (-1 rest, else a MIDI note that starts on this step)
 *          bassLen, leadLen: Uint8Array(128)   (note length in steps; 0 where no note starts)
 *          pad: number[8][4]                   (MIDI notes held for the whole bar)
 *          hash: uint32 }
 * The order of the random draws below is part of the format: change it and every hash changes.
 */
export function buildSong(seed, themeId) {
  const th = MUSIC_THEMES[themeId] || MUSIC_THEMES.cyber_grid;
  const r = mulberry32(hash32(seed >>> 0, STREAM_MUSIC));
  const ri = (n) => Math.min(n - 1, Math.floor(r() * n));
  const pick = (a) => a[ri(a.length)];

  // 1. key, tempo, harmony                                    draws: bpm, root, progression
  const bpm = th.bpm[0] + ri(th.bpm[1] - th.bpm[0] + 1);
  const root = th.root[0] + ri(th.root[1] - th.root[0] + 1);
  const scale = th.scale, chords = pick(th.progressions).slice();
  const note = (deg, oct) => root + 12 * (oct + Math.floor(deg / 7)) + scale[((deg % 7) + 7) % 7];
  const isChordTone = (deg, d) => { const k = (((deg - d) % 7) + 7) % 7; return k === 0 || k === 2 || k === 4; };

  const kick = new Uint8Array(TOTAL), snare = new Uint8Array(TOTAL), hat = new Uint8Array(TOTAL);
  const bass = new Int8Array(TOTAL).fill(-1), arp = new Int8Array(TOTAL).fill(-1), lead = new Int8Array(TOTAL).fill(-1);
  const bassLen = new Uint8Array(TOTAL), leadLen = new Uint8Array(TOTAL);

  // 2. drums                                                   draws: kick pattern, hat pattern, fill
  const kickP = pick(th.kick), hatP = pick(th.hat), fill = ri(3);
  for (let b = 0; b < BARS; b++) for (let s = 0; s < STEPS; s++) {
    const i = b * STEPS + s;
    kick[i] = kickP[s] === 'x' ? 1 : 0;
    snare[i] = th.snare === 'half' ? (s === 8 ? 1 : 0) : (s === 4 || s === 12 ? 1 : 0);
    hat[i] = hatP[s] === 'x' ? 1 : hatP[s] === 'o' ? 2 : 0;
  }
  const last = (BARS - 1) * STEPS;                              // the turnaround in bar 8
  if (fill >= 1) { snare[last + 13] = 1; snare[last + 14] = 1; snare[last + 15] = 1; }
  if (fill === 2) { kick[last + 12] = 0; kick[last + 14] = 0; hat[last + 12] = 0; hat[last + 13] = 0; hat[last + 14] = 0; hat[last + 15] = 0; }

  // 3. bass                                                    draws: bass pattern, approach
  const bassP = pick(th.bass), approach = ri(2);
  for (let b = 0; b < BARS; b++) {
    const d = chords[b]; let open = -1;
    for (let s = 0; s < STEPS; s++) {
      const i = b * STEPS + s, c = bassP[s];
      if (c === '-') { if (open >= 0) bassLen[open]++; continue; }
      open = -1;
      if (c === '.') continue;
      bass[i] = c === 'o' ? note(d, OCT.bass + 1) : c === '5' ? note(d + 4, OCT.bass) : note(d, OCT.bass);
      bassLen[i] = 1; open = i;
    }
  }
  if (approach === 1) {                                         // two notes that walk back to bar 1
    for (let s = 12; s < STEPS; s++) { bass[last + s] = -1; bassLen[last + s] = 0; }
    for (let s = 0; s < 12; s++) if (bassLen[last + s] > 12 - s) bassLen[last + s] = 12 - s;
    bass[last + 12] = note(chords[BARS - 1] + 4, OCT.bass); bassLen[last + 12] = 2;
    bass[last + 14] = note(chords[0] - 1, OCT.bass + 1); bassLen[last + 14] = 2;
  }

  // 4. arpeggio                                                draws: arp pattern, tone order
  const arpP = pick(th.arp), order = pick(ARP_ORDERS);
  for (let b = 0; b < BARS; b++) {
    let k = 0;
    for (let s = 0; s < STEPS; s++) if (arpP[s] === 'x') { arp[b * STEPS + s] = note(chords[b] + ARP_TONES[order[k % 4]], OCT.arp); k++; }
  }

  // 5. lead: two 2-bar phrases, played A A B A, each one re-fitted to the chords under it
  const makePhrase = () => {                                    // draws: first, pick-up, then per slot: length, rest, (move)
    const first = ri(3), onset = [], len = [], move = [];
    let pos = ri(3) === 0 ? 2 : 0;
    while (pos < 2 * STEPS) {
      const d = Math.min(DUR[weightedIndex(r, DUR_W)], 2 * STEPS - pos);
      const u = r();
      if (!(onset.length > 0 && u < REST_P)) { onset.push(pos); len.push(d); move.push(MOVE[weightedIndex(r, MOVE_W)]); }
      pos += d;
    }
    return { first, onset, len, move };
  };
  const snap = (deg, d) => { for (const o of SNAP) { const q = deg + o; if (q >= LEAD_LO && q <= LEAD_HI && isChordTone(q, d)) return q; } return deg; };
  const realize = (ph, barStart, closing) => {
    let deg = chords[barStart] + [0, 2, 4][ph.first];
    while (deg > LEAD_HI) deg -= 7;
    const n = ph.onset.length;
    for (let k = 0; k < n; k++) {
      if (k > 0) { let q = deg + ph.move[k]; if (q > LEAD_HI || q < LEAD_LO) q = deg - ph.move[k]; deg = q; }
      const bar = barStart + (ph.onset[k] >> 4);
      if ((ph.onset[k] & 7) === 0 || (closing && k === n - 1)) deg = snap(deg, chords[bar]);
      const i = barStart * STEPS + ph.onset[k];
      lead[i] = note(deg, OCT.lead); leadLen[i] = ph.len[k];
    }
  };
  const A = makePhrase(), B = makePhrase();
  realize(A, 0, false); realize(A, 2, false); realize(B, 4, false); realize(A, 6, true);

  // 6. pad: one chord per bar
  const pad = chords.map((d) => PAD_TONES.map((o) => note(d + o, OCT.pad)));

  const song = { v: MUSIC_VERSION, seed: seed >>> 0, themeId, bpm, root, scale, chords, kick, snare, hat, bass, bassLen, arp, lead, leadLen, pad, hash: 0 };
  song.hash = songHash(song);
  return song;
}

/** uint32 fingerprint of every number in a song. */
export function songHash(song) {
  let h = hashStep(hashStep(0x811c9dc5, song.bpm), song.root);
  for (const d of song.chords) h = hashStep(h, d);
  for (const a of [song.kick, song.snare, song.hat, song.bass, song.bassLen, song.arp, song.lead, song.leadLen]) for (let i = 0; i < TOTAL; i++) h = hashStep(h, a[i] & 0xff);
  for (const c of song.pad) for (const n of c) h = hashStep(h, n);
  return h >>> 0;
}
