/**
 * The unit before and after: what the page asks a DSP1000P that still has its original firmware, its memory dump, the files for the
 * new chip, and a make-believe unit to try the steps on. @module stock
 */
import * as wire from './wire.js';

const HEAD = [0xF0, 0x00, 0x20, 0x32];
/** Requests to the original firmware (it answers on any channel but "off"). */
export const IDENTIFY = Uint8Array.of(...HEAD, 0x7F, 0x07, 0x40, 0xF7);
export const DUMP = Uint8Array.of(...HEAD, 0x7F, 0x07, 0x4F, 0xF7);

const isStock = (m, code) => m.length >= 8 && HEAD.every((b, i) => m[i] === b) && m[5] === 0x07 && m[6] === code && m[m.length - 1] === 0xF7;
/** @param {ArrayLike<number>} m */
export const isIdentity = (m) => isStock(m, 0x00) && m.length === 10;
/** @param {ArrayLike<number>} m */
export const isDump = (m) => isStock(m, 0x0F);

/** A whole dump: 7 bytes before the data, 147 blocks of 8, F7. */
export const DUMP_LENGTH = 1184;
const MEMORY = 1024;
const END = 'AllOK';
/** Where the make-believe unit's dump says what it is, so that it never goes into a real one. */
const DEMO_MARK = 'virtualizer-303 demo';

/** The unit's 1 KB of memory from a dump: 8 bytes of 7 bits hold 7 whole ones, the first bits first.
 *  @param {ArrayLike<number>} dump @returns {Uint8Array} */
export function unpack(dump) {
  const bits = Array.from(dump).slice(7, -1);
  const out = [];
  let held = 0;
  let n = 0;
  for (const b of bits) {
    held = held << 7 | b;
    n += 7;
    if (n >= 8) {
      n -= 8;
      out.push(held >> n & 0xFF);
      held &= (1 << n) - 1;
    }
  }
  return Uint8Array.from(out);
}

/** The dump of a memory. @param {ArrayLike<number>} memory 1024 bytes @param {number} [channel] 0-15 */
export function pack(memory, channel = 0) {
  const bytes = [...Array.from(memory), ...Array.from(END, (c) => c.charCodeAt(0))];
  const out = [];
  let held = 0;
  let n = 0;
  for (const b of bytes) {
    held = held << 8 | b;
    n += 8;
    while (n >= 7) {
      n -= 7;
      out.push(held >> n & 0x7F);
      held &= (1 << n) - 1;
    }
  }
  if (n) out.push(held << 7 - n & 0x7F);
  return Uint8Array.of(...HEAD, channel, 0x07, 0x0F, ...out, 0xF7);
}

/** What is wrong with a dump, or null. @param {ArrayLike<number>} dump @returns {string | null} */
export function dumpProblem(dump) {
  if (!isDump(dump)) return 'This is not a memory dump of a DSP1000P.';
  if (dump.length !== DUMP_LENGTH) return `The dump is not whole: ${dump.length} bytes of ${DUMP_LENGTH}.`;
  if (Array.from(dump).slice(7, -1).some((b) => b > 0x7F)) return 'The dump is damaged.';
  const memory = unpack(dump);
  if (String.fromCharCode(...memory.slice(MEMORY, MEMORY + END.length)) !== END) return 'The dump is damaged: its end mark is missing.';
  return null;
}

/** Whether a dump came from the make-believe unit. @param {ArrayLike<number>} dump */
export const isDemoDump = (dump) => String.fromCharCode(...unpack(dump).slice(0, MEMORY)).includes(DEMO_MARK);

// ---- the chip ---------------------------------------------------------------------------------------------------------------------

/** The files to burn, as INSTALL.md names them: size, the sum of all bytes as programmers show it, SHA-256. */
export const IMAGES = Object.freeze([
  { chip: '27C512 or W27C512', name: 'dsp1000p-303-3.03-27c512.bin', copies: 2, sum: '0063C14E', sha256: '4dc6475bd4301b8ebdfdb27ad8c332fbb49814d043bb2f5cdba94b07a9a4bc21' },
  { chip: '27C256 (not tried on a unit)', name: 'dsp1000p-303-3.03-27c256.bin', copies: 1, sum: '0031E0A7', sha256: 'b84f9379b4d34b33d237cb58746c8da765cb58a9d602f1023fe000437c18e1a6' },
]);
/** The build these files are. */
export const IMAGE_BUILD = 5;

/** A file for the chip from the image as the unit's processor sees it, which the demo unit runs: the board crosses two data lines.
 *  @param {Uint8Array} plain @param {number} copies */
export function chipFile(plain, copies) {
  const one = plain.map((b) => (b & 0xE7) | (b & 0x08) << 1 | (b & 0x10) >> 1);
  const out = new Uint8Array(one.length * copies);
  for (let i = 0; i < copies; i++) out.set(one, i * one.length);
  return out;
}

/** @param {Uint8Array} bytes */
export async function sha256(bytes) {
  const d = await crypto.subtle.digest('SHA-256', /** @type {any} */ (bytes));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The file for a chip, checked. @param {typeof IMAGES[0]} image @returns {Promise<Uint8Array>} */
export async function imageFile(image) {
  const r = await fetch(new URL('../assets/firmware-3.03-plain.bin', import.meta.url));
  if (!r.ok) throw new Error('The firmware could not be loaded from this site.');
  const file = chipFile(new Uint8Array(await r.arrayBuffer()), image.copies);
  if (await sha256(file) !== image.sha256) throw new Error('The firmware arrived damaged. Load the page again.');
  return file;
}

// ---- asking -----------------------------------------------------------------------------------------------------------------------

/** Send a request and wait for its answer. @param {import('./webmidi.js').Port} port @param {Uint8Array} request
 *  @param {(m: Uint8Array) => boolean} match @param {number} timeout ms @returns {Promise<Uint8Array | null>} null: none came */
export function ask(port, request, match, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(null), timeout);
    /** @param {Uint8Array | null} m */
    function done(m) {
      clearTimeout(timer);
      port.onmessage = null;
      resolve(m);
    }
    port.onmessage = (m) => { if (match(m)) done(m); };
    try {
      port.send(request);
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

/**
 * Who is at the port.
 * @param {import('./webmidi.js').Port} port @param {number} [timeout]
 * @returns {Promise<{kind: 'ours', version: string, build: number} | {kind: 'stock'} | {kind: 'silent'}>}
 */
export async function whoIsThere(port, timeout = 700) {
  const isPing = (m) => wire.parse(m)?.op === 'ping';
  for (let i = 0; i < 2; i++) {
    const reply = await ask(port, wire.ping(), isPing, timeout);
    const p = /** @type {any} */ (reply && wire.parse(reply));
    if (p) return { kind: 'ours', version: p.version, build: p.build };
  }
  return await ask(port, IDENTIFY, isIdentity, timeout) ? { kind: 'stock' } : { kind: 'silent' };
}

// ---- a make-believe unit ------------------------------------------------------------------------------------------------------------

/** Answers like a unit with its original firmware, until `chip` is '3.03'. Its presets are invented. */
export class StockDemo {
  constructor() {
    this.name = 'demo: original firmware';
    /** @type {((m: Uint8Array) => void) | null} */
    this.onmessage = null;
    /** @type {'original' | '3.03'} */
    this.chip = 'original';
    /** @type {'none' | 'cut' | 'silent'} what goes wrong: the dump breaks off; the MIDI channel is off, so nothing is answered */
    this.trouble = 'none';
    /** The memory it was last given. @type {Uint8Array | null} */
    this.restored = null;
    this.memory = Uint8Array.from({ length: MEMORY }, (_, i) => (i < 200 ? (i & 1 ? i % 9 : i % 32) : i < 1000 ? (i * 37) & 0x3F : 0xFF));
    Array.from(DEMO_MARK).forEach((c, i) => { this.memory[600 + i] = c.charCodeAt(0); });
    [1, 0, 3, 3].forEach((b, i) => { this.memory[1000 + i] = b; });
  }

  /** @param {ArrayLike<number>} bytes */
  send(bytes) {
    const m = Uint8Array.from(bytes);
    if (this.trouble === 'silent') return;
    if (this.chip === '3.03') {
      if (m[6] === 0x48 && m[7] === 0) this._answer([...HEAD, 0, 7, 8, 0x40, 3, 3, IMAGE_BUILD, 15, 0xF7], 20);
    } else if (isDump(m)) this.restored = unpack(m).slice(0, MEMORY);
    else if (m[6] === 0x40) this._answer([...HEAD, 0, 7, 0, 1, 1, 0xF7], 20);
    else if (m[6] === 0x4F) {
      const dump = pack(this.memory);
      if (this.trouble === 'cut') this._answer([...dump.slice(0, 700), 0xF7], 400);
      else this._answer(dump, 600);
    }
  }

  _answer(bytes, ms) {
    setTimeout(() => this.onmessage?.(Uint8Array.from(bytes)), ms);
  }

  close() {
    this.onmessage = null;
  }
}
