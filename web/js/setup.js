/**
 * A stored setup: 40 bytes in one of the EEPROM's eight slots of 48. A marker, 38 values, a checksum. An exported setup is these
 * same 40 bytes. No I/O. @module setup
 */
import { DUO_PROGRAM, LAST_PROGRAM, NO_FEATURES, USER_PROGRAM, valuesFromRam } from './params.js';

export const SLOTS = 8;
/** Bytes from one slot to the next, from EEPROM address 0. */
export const SLOT_SIZE = 48;
export const SLOT_MARK = 0xD5;
const SUM_START = 0x5A;
/** The tempo byte (ms a 16th, 50-250) is stored less this. */
const STEP_MS = 0x12;
const STEP_MIN = 50;
/** Of the sequencer's two bytes a setup keeps the pattern's number, and in the second also which kit programs 1 and 3 play. */
const PATTERN = 0x70;
const BOX = 0x80;
const SEQSP = 0x0A;
const SEQF = 0x0B;

/** What a setup keeps, in its order: [RAM address, largest value]. Earlier builds stop at program 4 or 5, and some have no choice of kit: their
 *  setups have the 606. @type {ReadonlyArray<[number, number]>} */
export const SOUND = Object.freeze([
  [0x79, LAST_PROGRAM], [0x7A, 1], [0x7B, 48], [0x7C, 100], [0x7D, 127], [0x7E, 127], [0x7F, 127],
  .../** @type {[number, number][]} */ (Array.from({ length: 17 }, (_, i) => [0x24 + i, 127])),
  [0xC4, 127], [0xC5, 127], [0xC6, 8], [STEP_MS, 200], [SEQSP, PATTERN], [SEQF, BOX | PATTERN],
  [0xD1, 0xD4], [0xD2, 127], [0xD3, 127], [0xD7, 127], [0xD8, 0xD4], [0xD9, 127], [0xDA, 127], [0xDE, 127],
]);

/** Bytes of a setup: marker, values, checksum. */
export const SETUP_LENGTH = SOUND.length + 2;

/** @param {ArrayLike<number>} raw the stored values @returns {number} */
export const checksum = (raw) => Array.from(raw).reduce((s, v) => ((s << 1 | s >> 7) + v) & 0xFF, SUM_START);

/**
 * @typedef {object} Setup
 * @property {boolean} ok marker, checksum and every value are good; the unit treats any other slot as empty
 * @property {number} program
 * @property {Record<string, number>} values the controls it sets, by id, as CC values
 * @property {Uint8Array} bytes
 */

/** Read a slot's bytes. @param {ArrayLike<number>} data at least SETUP_LENGTH bytes; what follows is ignored @returns {Setup} */
export function parseSetup(data) {
  const bytes = Uint8Array.from(data).slice(0, SETUP_LENGTH);
  const raw = bytes.slice(1, -1);
  const ok = bytes.length === SETUP_LENGTH && bytes[0] === SLOT_MARK && bytes[SETUP_LENGTH - 1] === checksum(raw)
    && SOUND.every(([, max], i) => raw[i] <= max);
  if (!ok) return { ok, program: 0, values: {}, bytes };
  const ram = new Map(SOUND.map(([addr], i) => [addr, addr === STEP_MS ? raw[i] + STEP_MIN : raw[i]]));
  const values = valuesFromRam((addr) => ram.get(addr), null);
  delete values.run; // in the same bytes as the patterns, but not stored
  delete values.fxMode;
  return { ok, program: raw[0], values, bytes };
}

/** Why a unit would not take a setup, or null: it counts as empty in a build that lacks what it asks for.
 *  @param {Setup} setup @param {import('./params.js').Features} [features] @returns {string | null} */
export function tooNew(setup, features = NO_FEATURES) {
  if (setup.program === USER_PROGRAM && !features.user) return 'It uses program 5, which this unit\'s build of the firmware does not have.';
  if (setup.program === DUO_PROGRAM && !features.duo) return 'It uses program 6, which this unit\'s build of the firmware does not have.';
  if (setup.values.drumBox && !features.box) return 'It has the 808 kit for programs 1 and 3, which this unit\'s build of the firmware does not have.';
  return null;
}

/** The setup the unit would store with this in its RAM (LFO depths and all). @param {(addr: number) => number} ram
 *  @returns {Uint8Array} */
export function setupFromRam(ram) {
  const raw = SOUND.map(([addr, max]) => (addr === STEP_MS ? ram(addr) - STEP_MIN : addr === SEQSP || addr === SEQF ? ram(addr) & max : ram(addr)));
  return Uint8Array.from([SLOT_MARK, ...raw, checksum(raw)]);
}
