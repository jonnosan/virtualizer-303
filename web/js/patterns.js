/**
 * The built-in patterns as data, the numbered random patterns worked out the way the firmware does, and what each kit plays on
 * which note. @module patterns
 */

/** @typedef {{note: number, name: string, accent: boolean, slide: boolean} | null} BassStep null: a rest. A slide goes into the
 *  next step's note. */
/** @typedef {{kick: boolean, snare: boolean, closed: boolean, open: boolean, clap: boolean}} DrumStep clap: only the max 606 plays it,
 *  and only in builds that have it there */

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** A note's name, 60 = C4. @param {number} n */
export const noteName = (n) => NAMES[n % 12] + (Math.floor(n / 12) - 1);

/** The note number of a name such as A1 or C#3. @param {string} name */
export function noteNumber(name) {
  const m = /^([A-G]#?)(-?\d+)$/.exec(name);
  if (!m || !NAMES.includes(m[1])) throw new RangeError(`no such note: ${name}`);
  return 12 * (Number(m[2]) + 1) + NAMES.indexOf(m[1]);
}

/** @returns {BassStep} */
const bassStep = (note, accent, slide) => (note ? { note, name: noteName(note), accent, slide } : null);

/** 16 steps: a note, then ! accent and ~ slide into the next note; - is a rest. @param {string} text @returns {BassStep[]} */
export function parseBass(text) {
  return text.trim().split(/\s+/).map((t) =>
    (t === '-' ? null : bassStep(noteNumber(t.replace(/[!~]/g, '')), t.includes('!'), t.includes('~'))));
}

/** The number of the empty pattern: a MIDI Start then plays nothing of the unit's own, and keys play as when it is stopped. */
export const EMPTY_PATTERN = 8;

/** The eight bass patterns (CC 102), and the empty one. @type {ReadonlyArray<BassStep[]>} */
export const BASS_PATTERNS = Object.freeze([
  'A1 - A1 A2! - C2~ D2 - A1 - E2! - G1 - A1~ A2',
  'A1 A1 A2 A1! C2 A1 A2! A1 A1 G1~ A1 E2! A1 A2~ G2 E2',
  'A1! - - A1 - - A2~ A1 - A1! - - C2~ D2 - E2',
  'A1~ A2~ A1 - A1! - G1~ A1 - C2 - A1! - E2~ D2 C2',
  'A1 - A2 - A1 - A2 - G1 - G2 - E1! - E2~ G2',
  'A1! A1 A1 A2~ A1 A1 C3! A1 A1 A2 A1! A1 G2~ E2 D2 C2',
  'E2~ E2 - A1! - A1 A2! - D2~ C2 - A1 - G1! A1~ A2',
  'A1 - - - A1! - - - C2 - - - G1~ A1 E2! -',
  '- - - - - - - - - - - - - - - -',
].map(parseBass));

/** A drum step from its mask: bit 0 kick, 1 snare, 2 closed hat, 3 open hat, 4 clap. @param {number} m @returns {DrumStep} */
const drumStep = (m) => ({ kick: !!(m & 1), snare: !!(m & 2), closed: !!(m & 4), open: !!(m & 8), clap: !!(m & 16) });

/** Rows of 16: kick, snare, closed hat, open hat, and the clap where there is one. @param {string[]} rows */
const parseDrums = (rows) =>
  Array.from({ length: 16 }, (_, i) => drumStep(rows.reduce((m, r, bit) => m | (r[i] === 'x' ? 1 << bit : 0), 0)));

/** The eight drum patterns (CC 103), and the empty one. The max 606 accents every hit on steps 1, 5, 9 and 13.
 *  @type {ReadonlyArray<DrumStep[]>} */
export const DRUM_PATTERNS = Object.freeze([
  ['x...x...x...x...', '....x.......x...', 'x.x.x.x.x.x.x.x.', '......x.......x.'],
  ['x...x...x...x...', '....x.......x...', 'xx.xxx.xxx.xxx.x', '..x...x...x...x.', '....x.......x...'],
  ['x.....x.x.......', '....x.......x...', 'x.x.x.x.x.x.x.x.', '................'],
  ['x...x...x...x...', '................', '..x...x...x...x.', '................', '....x.......x...'],
  ['x.........x.....', '....x.......x..x', 'x.xxx.xxx.xxx.xx', '................'],
  ['x..x..x...x..x..', '....x.......x...', 'xxxxxxxxxxxxxx.x', '..............x.'],
  ['x.x.......xx....', '....x.......x...', 'x.x.x.x.x.x.x.x.', '................'],
  ['x...x...x...x.x.', '....x..x.x..x.xx', '................', 'x.x.x.x.x.x.x.x.'],
  [],
].map(parseDrums));

/** The firmware's byte mixer. @param {number} a */
function hash(a) {
  const mix = (x, k) => {
    const p = (x & 0xFF) * k;
    return (p & 0xFF) ^ (p >> 8);
  };
  return mix(mix(a, 181) + 29, 117);
}

const BASS_NOTES = [0, 0, 0, 33, 33, 33, 33, 45, 45, 36, 38, 40, 43, 48, 31, 28];
const seed = (n, step) => hash(step * 37 + n);

/** @param {number} n */
function checkNumber(n) {
  if (!Number.isInteger(n) || n < 1 || n > 127) throw new RangeError(`random pattern ${n}: 1-127`);
}

/** Random bass pattern n, 1-127 (CC 115). @param {number} n @returns {BassStep[]} */
export function randomBass(n) {
  checkNumber(n);
  return Array.from({ length: 16 }, (_, step) => {
    if (step === 0) return bassStep(33, true, false);
    const s = seed(n, step);
    const f = hash(s + 101);
    return bassStep(BASS_NOTES[hash(s) & 15], (f & 3) === 0, (f & 0x30) === 0);
  });
}

/** Random drum pattern n, 1-127 (CC 116). @param {number} n @returns {DrumStep[]} */
export function randomDrums(n) {
  checkNumber(n);
  return Array.from({ length: 16 }, (_, step) => {
    const s = seed(n, step);
    const [k, sn, h] = [hash(s), hash(s + 101), hash(s + 202)];
    const kick = step === 0 || (step % 4 === 0 ? (k & 3) !== 0 : (k & 7) === 0);
    const snare = step % 8 === 4 ? (sn & 7) !== 0 : (sn & 15) === 0;
    const open = step % 4 === 2 && (h & 0x18) === 0;
    return { kick, snare, closed: !open && (h & 7) < 5, open, clap: false };
  });
}

/** The voices of the kits. @type {Readonly<Record<string, string>>} */
export const VOICES = Object.freeze({
  kick: 'Kick', snare: 'Snare', clap: 'Clap', closed: 'Closed hat', open: 'Open hat', cowbell: 'Cowbell', lt: 'Low tom',
  mt: 'Mid tom', ht: 'High tom', claves: 'Claves', rim: 'Rim shot', cymbal: 'Cymbal',
});

const SMALL = { kick: [36], snare: [38], closed: [42], open: [46] };
const MAX = { ...SMALL, lt: [41, 43], ht: [48], cymbal: [49, 51] };
/** Per kit (KITS in params.js): the note(s) of every voice, the usual one first. @type {Readonly<Record<string, Record<string, number[]>>>} */
export const DRUM_NOTES = Object.freeze({
  606: SMALL,
  '808s': SMALL,
  '808l': SMALL,
  808: { kick: [36], snare: [38], clap: [39], closed: [42], open: [46], cowbell: [56], lt: [41], mt: [45], ht: [48],
    claves: [75], rim: [37] },
  max606: { ...MAX, clap: [39] },
  max606c: MAX,
});

/** Velocity at and above which the 303 plays an accent, and the max 606 an accented hit. The other kits ignore velocity. */
export const ACCENT_VELOCITY = Object.freeze({ 303: 100, max606: 112, max606c: 112 });
