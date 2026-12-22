// @ts-check
/**
 * Coefficient values: human numbers (0.5, 800 Hz, 200 ms, -12 semitones) to the 32-bit words of the TMS57002's c() slots.
 *
 * A word is a signed fraction: 0x7FFFFFFF is just under 1, 0x80000000 is -1. One sample is 1 / 46875 s.
 */

/** Samples a second in the DSP1000P (12 MHz / 256). */
export const RATE = 46875;
/** The largest coefficient, used for 1. */
export const FULL = 0x7FFFFFFF;

/** A signed fraction as a word; 1 and more give FULL. @param {number} x */
export function q31(x) {
  if (!Number.isFinite(x)) throw new Error('not a number');
  if (x < -1) throw new Error(`${x} is below -1: a coefficient goes from -1 to 1`);
  return x >= 1 ? FULL : Math.min(FULL, Math.round(x * 2 ** 31)) >>> 0;
}

/** The fraction a word stands for. @param {number} w */
export const fraction = (w) => (w | 0) / 2 ** 31;

/** @param {number} v @param {string} what */
const positive = (v, what) => { if (!(v > 0)) throw new Error(`${what} must be above 0`); return v; };

/** @param {number} v @param {string} what */
function whole(v, what) {
  if (!Number.isInteger(v) || v < 0 || v > 0xFFFFFFFF) throw new Error(`${what} must be a whole number from 0 to 4294967295`);
  return v;
}

/**
 * The kinds of value. `fraction` ones may be scaled (a program that multiplies by 16 afterwards wants 1/16 of the number);
 * `whole` ones are integers.
 * @type {Record<string, {unit: string, travel: 'linear'|'exponential', fraction?: (v: number) => number,
 *   whole?: (v: number) => number, help: string}>}
 */
export const KINDS = {
  linear: { unit: '', travel: 'linear', fraction: (v) => v, help: 'the number itself, -1 to 1' },
  exponential: { unit: '', travel: 'exponential', fraction: (v) => v, help: 'the number itself; the control moves by equal ratios' },
  hz: { unit: 'Hz', travel: 'exponential', fraction: (v) => 1 - Math.exp(-2 * Math.PI * positive(v, 'a frequency') / RATE),
    help: 'one-pole filter coefficient, 1 - exp(-2 pi f / 46875)' },
  decayMs: { unit: 'ms', travel: 'exponential', fraction: (v) => Math.exp(-1000 / (positive(v, 'a time') * RATE)),
    help: 'the factor an envelope is multiplied by every sample to fall to 37 % in this time' },
  riseMs: { unit: 'ms', travel: 'exponential', fraction: (v) => (v === 0 ? 1 : 1 - Math.exp(-1000 / (positive(v, 'a time') * RATE))),
    help: 'smoothing or glide: the part of the distance covered every sample to get 63 % there in this time; 0 = at once' },
  semitones: { unit: 'semitones', travel: 'linear', fraction: (v) => 2 ** (v / 12), help: 'a frequency ratio, 2^(v / 12); scale it to stay below 1' },
  db: { unit: 'dB', travel: 'linear', fraction: (v) => 10 ** (v / 20), help: 'a level, 0 dB = 1' },
  oscHz: { unit: 'Hz', travel: 'exponential', whole: (v) => Math.round(v / RATE * 2 ** 32), help: 'an oscillator\'s phase step a sample (v / 46875 of a cycle)' },
  note: { unit: 'MIDI note', travel: 'linear', whole: (v) => Math.round(440 * 2 ** ((v - 69) / 12) / RATE * 2 ** 32), help: 'the phase step of a MIDI note' },
  delayMs: { unit: 'ms', travel: 'exponential', whole: (v) => Math.round(v * RATE / 1000), help: 'a delay time as a number of samples' },
  samples: { unit: 'samples', travel: 'linear', whole: (v) => Math.round(v), help: 'a whole number' },
  raw: { unit: '', travel: 'linear', whole: (v) => v, help: 'the 32-bit word itself' },
};

/**
 * @param {string} kind   a key of KINDS
 * @param {number} value
 * @param {number} [scale]  multiplies the fraction (fraction kinds and oscHz only)
 * @returns {number} the 32-bit word (unsigned)
 */
export function toWord(kind, value, scale = 1) {
  const k = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  if (!k) throw new Error(`unknown kind of value "${kind}" (known: ${Object.keys(KINDS).join(', ')})`);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${kind}: ${JSON.stringify(value)} is not a number`);
  if (k.fraction) return q31(k.fraction(value) * scale);
  if (kind === 'oscHz') return whole(Math.round(value * scale / RATE * 2 ** 32), kind);     // a slow LFO may count in finer steps
  if (scale !== 1) throw new Error(`${kind}: a whole number takes no scale`);
  return whole(/** @type {(v: number) => number} */ (k.whole)(value), kind);
}

/** A word as its 4 bytes, high byte first. @param {number} w */
export const wordBytes = (w) => Uint8Array.of(w >>> 24, w >>> 16 & 0xFF, w >>> 8 & 0xFF, w & 0xFF);

/** @param {ArrayLike<number>} b @param {number} [at] */
export const bytesWord = (b, at = 0) => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;

/** What a word means, for a slot table in the UI. @param {number} w */
export const describeWord = (w) => `0x${(w >>> 0).toString(16).padStart(8, '0')} (${fraction(w).toFixed(6)})`;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** A control's value as text, with its unit. @param {string} kind @param {number} v */
export function formatValue(kind, v) {
  const round = (/** @type {number} */ x) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2));
  if ((kind === 'hz' || kind === 'oscHz') && v >= 1000) return `${round(v / 1000)} kHz`;
  if (kind.endsWith('Ms') && v >= 1000) return `${round(v / 1000)} s`;
  if (kind === 'note') return `${NOTE_NAMES[((Math.round(v) % 12) + 12) % 12]}${Math.floor(v / 12) - 1}`;
  if (kind === 'samples' || kind === 'raw') return String(Math.round(v));
  const unit = Object.hasOwn(KINDS, kind) ? KINDS[kind].unit : '';
  return unit ? `${round(v)} ${unit}` : round(v);
}
