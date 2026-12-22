/**
 * Program 5, the DSP program stored in the unit's EEPROM: its bytes (../MANUAL.md, "How it is stored"). No I/O. @module stored
 *
 *   50 35  "P5" | 01 version | n instructions | m coefficients | 00 | a name, 8 characters | n x 3 bytes | m x (slot, 4 bytes) | 2 sums
 */

/** Where it lies in the EEPROM; the unit's settings follow at END. */
export const BASE = 0x180;
export const END = 0x3E8;
/** The most it can take, bytes. */
export const SIZE = END - BASE;
/** The bytes before the instructions. */
export const HEAD = 14;
export const NAME_LENGTH = 8;
/** The most instructions, without the two set-up words. */
export const MAX_WORDS = 200;
const MAX_BODY = 600;
const VERSION = 1;
/** The set-up words ST0 and ST1 are not stored: the unit sends these. */
const SETUP = [0x0288A2, 0x000020];

/** The two sums over the bytes before them. @param {ArrayLike<number>} bytes @returns {[number, number]} */
export function sums(bytes) {
  let [a, b] = [0, 0];
  for (const x of Array.from(bytes)) {
    a = (a + x) & 0xFF;
    b = (b + a) & 0xFF;
  }
  return [a, b];
}

/** A name as the unit keeps it: 8 printable ASCII characters at most. @param {string} text */
export const shortName = (text) => text.normalize('NFD').replace(/[^ -~]/g, '').trim().slice(0, NAME_LENGTH).trim();

/** The slots worth storing: every other one is set to 0 by the unit. @param {Iterable<[number, number]>} coefs */
const listed = (coefs) => [...coefs].filter(([, word]) => word !== 0).sort((a, b) => a[0] - b[0]);

/** @param {number[]} words st0, st1, instructions @returns {number[]} the instructions, without zero words at the end */
function instructions(words) {
  const out = words.slice(2);
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

/** How many bytes a program takes, and why it cannot be stored. @param {number[]} words st0, st1, instructions
 *  @param {Iterable<[number, number]>} coefs slot -> 32-bit word @returns {{bytes: number, problems: string[]}} */
export function measure(words, coefs) {
  const [n, m] = [instructions(words).length, listed(coefs).length];
  const problems = [];
  if (words[0] !== SETUP[0] || words[1] !== SETUP[1]) problems.push('it has other set-up lines (st0, st1) than the usual ones, which the unit does not store');
  if (!n) problems.push('it has no instructions');
  if (n > MAX_WORDS) problems.push(`it has ${n} instructions: the unit stores ${MAX_WORDS} at most`);
  else if (3 * n + 5 * m > MAX_BODY) problems.push(`its ${n} instructions and ${m} starting values take ${3 * n + 5 * m} bytes: there is room for ${MAX_BODY} (3 for an instruction, 5 for a value that is not 0)`);
  return { bytes: HEAD + 3 * n + 5 * m + 2, problems };
}

/** The stored form. @param {string} name @param {number[]} words st0, st1, instructions @param {Iterable<[number, number]>} coefs
 *  @returns {Uint8Array} */
export function build(name, words, coefs) {
  const { problems } = measure(words, coefs);
  if (problems.length) throw new Error(`This program cannot be stored: ${problems.join('; ')}.`);
  const [code, list] = [instructions(words), listed(coefs)];
  if (list.some(([slot]) => slot > 0xFE)) throw new Error('This program cannot be stored: c(ff) belongs to the host read.');
  const data = [0x50, 0x35, VERSION, code.length, list.length, 0, ...Array.from(shortName(name).padEnd(NAME_LENGTH), (c) => c.charCodeAt(0)),
    ...code.flatMap((w) => [w >> 16, w >> 8 & 0xFF, w & 0xFF]),
    ...list.flatMap(([slot, w]) => [slot, w >>> 24, w >>> 16 & 0xFF, w >>> 8 & 0xFF, w & 0xFF])];
  return Uint8Array.from([...data, ...sums(data)]);
}

/** What the first HEAD bytes say, or null when they are not a program's. @param {ArrayLike<number>} b
 *  @returns {{name: string, instructions: number, coefs: number, bytes: number} | null} */
export function head(b) {
  const [n, m] = [b[3], b[4]];
  if (b.length < HEAD || b[0] !== 0x50 || b[1] !== 0x35 || b[2] !== VERSION || !n || 3 * n + 5 * m > MAX_BODY) return null;
  const name = Array.from(b).slice(6, HEAD).map((c) => (c >= 0x20 && c < 0x7F ? String.fromCharCode(c) : '?')).join('').trim();
  return { name, instructions: n, coefs: m, bytes: HEAD + 3 * n + 5 * m + 2 };
}

/** Read the stored form back. @param {ArrayLike<number>} bytes from BASE on; what follows it is ignored
 *  @returns {{name: string, words: number[], coefs: Map<number, number>} | null} null: no good program, for the unit neither */
export function parse(bytes) {
  const h = head(bytes);
  if (!h || bytes.length < h.bytes) return null;
  const b = Array.from(bytes).slice(0, h.bytes);
  const want = sums(b.slice(0, -2));
  if (b.at(-2) !== want[0] || b.at(-1) !== want[1]) return null;
  const at = HEAD + 3 * h.instructions;
  return {
    name: h.name,
    words: [...SETUP, ...Array.from({ length: h.instructions }, (_, i) => b[HEAD + 3 * i] << 16 | b[HEAD + 3 * i + 1] << 8 | b[HEAD + 3 * i + 2])],
    coefs: new Map(Array.from({ length: h.coefs }, (_, i) => {
      const k = at + 5 * i;
      return [b[k], (b[k + 1] << 24 | b[k + 2] << 16 | b[k + 3] << 8 | b[k + 4]) >>> 0];
    })),
  };
}
