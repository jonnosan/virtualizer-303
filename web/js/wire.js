/**
 * The unit's SysEx monitor on the wire: builds requests, parses replies. No I/O.
 *
 *   request  F0 00 20 32 dd 07 48 op args... F7      dd = 7F: whatever channel the unit is on
 *   reply    F0 00 20 32 ch 07 08 op+40 data... F7   (7F op: refused)
 *
 * The firmware reads frames of at most 17 bytes between F0 and F7 and answers one at a time. @module wire
 */

/** The address spaces of peek and poke. DSP addresses are 4 x coefficient + byte, most significant byte first. */
export const SPACE = Object.freeze({ IRAM: 0, CODE: 1, EEPROM: 2, DSP: 3 });

/** The most bytes one peek can ask for, and one poke can write. */
export const MAX_PEEK = 64;
export const MAX_POKE = 4;

const HEAD = [0xF0, 0x00, 0x20, 0x32];
const OP = { ping: 0x00, peek: 0x01, poke: 0x02, call: 0x03, eeload: 0x05, note: 0x06, romload: 0x08 };

/** @param {number} v @param {number} lo @param {number} hi @param {string} what */
function check(v, lo, hi, what) {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new RangeError(`${what}: ${v} is not in ${lo}..${hi}`);
  return v;
}

/** A 16-bit address as its three 7-bit bytes, low first. @param {number} a */
function addr7(a) {
  check(a, 0, 0xFFFF, 'address');
  return [a & 0x7F, (a >> 7) & 0x7F, a >> 14];
}

/** @param {number} op @param {number[]} [args] @param {number} [dev] the device byte @returns {Uint8Array} */
export function frame(op, args = [], dev = 0x7F) {
  return Uint8Array.from([...HEAD, dev, 0x07, 0x48, op, ...args, 0xF7]);
}

/** Who is there: the reply carries the version. */
export const ping = () => frame(OP.ping);

/** Read n bytes. @param {number} space a SPACE @param {number} addr @param {number} n 0-64 */
export function peek(space, addr, n) {
  return frame(OP.peek, [check(space, 0, 3, 'space'), ...addr7(addr), check(n, 0, MAX_PEEK, 'length')]);
}

/** Write 1-4 bytes (the DSP: exactly one word, at a multiple of 4). @param {number} space @param {number} addr
 *  @param {ArrayLike<number>} bytes */
export function poke(space, addr, bytes) {
  const d = Array.from(bytes, (b) => check(b, 0, 255, 'data byte'));
  check(d.length, 1, MAX_POKE, 'poke length');
  const hi = d.reduce((h, b, i) => h | (b >> 7) << i, 0);
  return frame(OP.poke, [check(space, 0, 3, 'space'), ...addr7(addr), hi, ...d.map((b) => b & 0x7F)]);
}

/** Call the 8051 code at addr with registers A and B. For developers: a wrong address hangs the unit.
 *  @param {number} addr @param {number} [a] @param {number} [b] */
export function call(addr, a = 0, b = 0) {
  check(a, 0, 255, 'A');
  check(b, 0, 255, 'B');
  return frame(OP.call, [...addr7(addr), a >> 7 | (b >> 7) << 1, a & 0x7F, b & 0x7F]);
}

/** Load a DSP program of n three-byte words from the EEPROM. @param {number} addr @param {number} n */
export function eeload(addr, n) {
  check(n, 0, 0x3FFF, 'words');
  return frame(OP.eeload, [...addr7(addr), n & 0x7F, n >> 7]);
}

/** Load the running program again with the default 303 sound. */
export const romload = () => frame(OP.romload);

/** The low 7 bits of a sum, as a poke's reply carries it. @param {ArrayLike<number>} bytes */
export const sum7 = (bytes) => Array.from(bytes).reduce((s, b) => s + b, 0) & 0x7F;

/** Whether this complete MIDI message is a reply of the monitor. @param {ArrayLike<number>} m */
export function isReply(m) {
  return m.length >= 9 && HEAD.every((b, i) => m[i] === b) && m[5] === 0x07 && m[6] === 0x08 && m[m.length - 1] === 0xF7;
}

/**
 * @typedef {{op: 'ping', major: number, minor: number, build: number, flags: number, version: string}
 *   | {op: 'peek', space: number, addr: number, data: Uint8Array}
 *   | {op: 'poke', space: number, addr: number, sum: number}
 *   | {op: 'call', a: number, b: number}
 *   | {op: 'eeload', addr: number}
 *   | {op: 'note', slot: number, note: number, gate: number}
 *   | {op: 'romload'}
 *   | {op: 'refused', refused: string | number}} Reply
 */

/** Parse a monitor reply. @param {ArrayLike<number>} m one complete message
 *  @returns {Reply | null} null: not a monitor reply, or a damaged one */
export function parse(m) {
  if (!isReply(m)) return null;
  const code = m[7];
  const d = Array.from(m).slice(8, -1);
  if (d.some((b) => b > 0x7F)) return null;
  const address = (i) => d[i] | d[i + 1] << 7 | d[i + 2] << 14;
  switch (code) {
    case 0x7F:
      return d.length === 1 ? { op: 'refused', refused: Object.keys(OP).find((k) => OP[k] === d[0]) ?? d[0] } : null;
    case 0x40 | OP.ping: {
      if (d.length < 4) return null;
      const [major, minor, build, flags] = d;
      return { op: 'ping', major, minor, build, flags, version: `${major}.${String(minor).padStart(2, '0')}` };
    }
    case 0x40 | OP.peek: {
      const n = d[4];
      if (d.length !== 5 + 2 * n || d.slice(5).some((x) => x > 15)) return null;
      return { op: 'peek', space: d[0], addr: address(1), data: Uint8Array.from({ length: n }, (_, k) => d[5 + 2 * k] << 4 | d[6 + 2 * k]) };
    }
    case 0x40 | OP.poke:
      return d.length === 5 ? { op: 'poke', space: d[0], addr: address(1), sum: d[4] } : null;
    case 0x40 | OP.call:
      return d.length === 3 ? { op: 'call', a: d[1] | (d[0] & 1) << 7, b: d[2] | (d[0] >> 1 & 1) << 7 } : null;
    case 0x40 | OP.eeload:
      return d.length === 3 ? { op: 'eeload', addr: address(0) } : null;
    case 0x40 | OP.note:
      return d.length === 3 ? { op: 'note', slot: d[0], note: d[1], gate: d[2] } : null;
    case 0x40 | OP.romload:
      return d.length === 0 ? { op: 'romload' } : null;
    default:
      return null;
  }
}
