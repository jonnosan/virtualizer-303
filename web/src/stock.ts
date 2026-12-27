/**
 * The unit before and after: what the page asks a DSP1000P that still has its original firmware, its memory dump, the files for the
 * new chip, and a make-believe unit to try the steps on. @module stock
 */
import { type Port, tellAll } from 'jtx-panel-kit/core/port';
import { later } from 'jtx-panel-kit/core/timer';
import { FIRMWARE_IMAGE, served } from './served';
import * as wire from './wire';

const HEAD = [0xF0, 0x00, 0x20, 0x32];
/** Requests to the original firmware (it answers on any channel but "off"). */
export const IDENTIFY = Uint8Array.of(...HEAD, 0x7F, 0x07, 0x40, 0xF7);
export const DUMP = Uint8Array.of(...HEAD, 0x7F, 0x07, 0x4F, 0xF7);

const isStock = (m: ArrayLike<number>, code: number) => m.length >= 8 && HEAD.every((b, i) => m[i] === b) && m[5] === 0x07 && m[6] === code && m[m.length - 1] === 0xF7;

export const isIdentity = (m: ArrayLike<number>) => isStock(m, 0x00) && m.length === 10;

export const isDump = (m: ArrayLike<number>) => isStock(m, 0x0F);

/** A whole dump: 7 bytes before the data, 147 blocks of 8, F7. */
export const DUMP_LENGTH = 1184;
const MEMORY = 1024;
const END = 'AllOK';
/** Where the make-believe unit's dump says what it is, so that it never goes into a real one. */
const DEMO_MARK = 'virtualizer-303 demo';

/** The unit's 1 KB of memory from a dump: 8 bytes of 7 bits hold 7 whole ones, the first bits first. */
export function unpack(dump: ArrayLike<number>): Uint8Array {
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

/** The dump of a memory. @param memory 1024 bytes @param channel 0-15 */
export function pack(memory: ArrayLike<number>, channel: number = 0) {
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

/** What is wrong with a dump, or null. */
export function dumpProblem(dump: ArrayLike<number>): string | null {
  if (!isDump(dump)) return 'This is not a memory dump of a DSP1000P.';
  if (dump.length !== DUMP_LENGTH) return `The dump is not whole: ${dump.length} bytes of ${DUMP_LENGTH}.`;
  if (Array.from(dump).slice(7, -1).some((b) => b > 0x7F)) return 'The dump is damaged.';
  const memory = unpack(dump);
  if (String.fromCharCode(...memory.slice(MEMORY, MEMORY + END.length)) !== END) return 'The dump is damaged: its end mark is missing.';
  return null;
}

/** Whether a dump came from the make-believe unit. */
export const isDemoDump = (dump: ArrayLike<number>) => String.fromCharCode(...unpack(dump).slice(0, MEMORY)).includes(DEMO_MARK);

// ---- the chip ---------------------------------------------------------------------------------------------------------------------

/** The files to burn, as INSTALL.md names them: size, the sum of all bytes as programmers show it, SHA-256. */
export const IMAGES = Object.freeze([
  { chip: '27C512 or W27C512', name: 'dsp1000p-303-3.03-27c512.bin', copies: 2, sum: '0063C14E', sha256: '4dc6475bd4301b8ebdfdb27ad8c332fbb49814d043bb2f5cdba94b07a9a4bc21' },
  { chip: '27C256 (not tried on a unit)', name: 'dsp1000p-303-3.03-27c256.bin', copies: 1, sum: '0031E0A7', sha256: 'b84f9379b4d34b33d237cb58746c8da765cb58a9d602f1023fe000437c18e1a6' },
]);
/** The build these files are. */
export const IMAGE_BUILD = 5;

/** A file for the chip from the image as the unit's processor sees it, which the demo unit runs: the board crosses two data lines. */
export function chipFile(plain: Uint8Array, copies: number) {
  const one = plain.map((b) => (b & 0xE7) | (b & 0x08) << 1 | (b & 0x10) >> 1);
  const out = new Uint8Array(one.length * copies);
  for (let i = 0; i < copies; i++) out.set(one, i * one.length);
  return out;
}

export async function sha256(bytes: Uint8Array) {
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The file for a chip, checked. */
export async function imageFile(image: typeof IMAGES[0]): Promise<Uint8Array> {
  const r = await fetch(served(FIRMWARE_IMAGE));
  if (!r.ok) throw new Error('The firmware could not be loaded from this site.');
  const file = chipFile(new Uint8Array(await r.arrayBuffer()), image.copies);
  if (await sha256(file) !== image.sha256) throw new Error('The firmware arrived damaged. Load the page again.');
  return file;
}

// ---- asking -----------------------------------------------------------------------------------------------------------------------

/** Send a request and wait for its answer. A unit with its original firmware must hear nothing but what its owner asked for: so this talks to the
 *  port itself, once, with no ping before it. @param timeout ms @returns null: none came */
export function ask(port: Port, request: Uint8Array, match: (m: Uint8Array) => boolean, timeout: number): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const done = (m: Uint8Array | null) => {
      cancel();
      stop();
      resolve(m);
    };
    const cancel = later(() => done(null), timeout);
    const stop = port.listen((m) => { if (match(m)) done(m); });
    try {
      port.send(request);
    } catch (e) {
      cancel();
      stop();
      reject(e);
    }
  });
}

export type Who = { kind: 'ours'; version: string; build: number } | { kind: 'stock' } | { kind: 'silent' };

/** Who is at the port. */
export async function whoIsThere(port: Port, timeout: number = 700): Promise<Who> {
  const isPing = (m: ArrayLike<number>) => wire.parse(m)?.op === 'ping';
  for (let i = 0; i < 2; i++) {
    const reply = await ask(port, wire.ping(), isPing, timeout);
    const p = reply && wire.parse(reply);
    if (p?.op === 'ping') return { kind: 'ours', version: p.version, build: p.build };
  }
  return await ask(port, IDENTIFY, isIdentity, timeout) ? { kind: 'stock' } : { kind: 'silent' };
}

// ---- a make-believe unit ------------------------------------------------------------------------------------------------------------

/** Answers like a unit with its original firmware, until `chip` is '3.03'. Its presets are invented. */
export class StockDemo implements Port {
  readonly name = 'demo: original firmware';
  private readonly ears = new Set<(m: Uint8Array) => void>();
  chip: 'original' | '3.03';
  /** what goes wrong: the dump breaks off; the MIDI channel is off, so nothing is answered */
  trouble: 'none' | 'cut' | 'silent';
  /** The memory it was last given. */
  restored: Uint8Array | null;
  memory: Uint8Array<ArrayBuffer>;

  constructor() {
    this.chip = 'original';
    this.trouble = 'none';
    this.restored = null;
    this.memory = Uint8Array.from({ length: MEMORY }, (_, i) => (i < 200 ? (i & 1 ? i % 9 : i % 32) : i < 1000 ? (i * 37) & 0x3F : 0xFF));
    Array.from(DEMO_MARK).forEach((c, i) => { this.memory[600 + i] = c.charCodeAt(0); });
    [1, 0, 3, 3].forEach((b, i) => { this.memory[1000 + i] = b; });
  }

  send(bytes: ArrayLike<number>) {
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

  _answer(bytes: Iterable<number>, ms: number) {
    later(() => tellAll(this.ears, Uint8Array.from(bytes)), ms);
  }

  listen(fn: (m: Uint8Array) => void) {
    this.ears.add(fn);
    return () => void this.ears.delete(fn);
  }

  close() {
    this.ears.clear();
  }
}
