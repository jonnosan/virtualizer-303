// @ts-nocheck: these tests are as they were for version 5 of the page, in plain JavaScript
/**
 * A small stand-in for a unit, for the upload tests: EEPROM, RAM, coefficient memory and the running DSP program, with the
 * methods of js/unit.js that the uploader uses. As on the chip, a coefficient write lands if the running program reads the slot; one
 * to a slot it does not read is held, and the next write is stored with its data (fw(): the firmware's own writes; a poke reads its
 * slot back, which clears it). Slots the program writes itself keep moving.
 */
import { fromBytes } from 'jtx-panel-kit/chips/tms57002/asm';
import { checkProgram } from '../../src/dsp/package';
import { featuresOf } from '../../src/params';
import * as stored from '../../src/stored';

/** The start of the ID string of builds 2 and 3, and the build. */
const ID = 'DSP1000P fw 3.03 b';

export class FakeUnit {
  /** @param {number} [build] @param {number} [flags] the last byte of its answer to a ping: 1 and it has program 5 */
  constructor(build = 3, flags = 0) {
    this.features = featuresOf(flags);
    /** How often it had to check a whole program 5: each time it stands still for a while. */
    this.checks = 0;
    this.ee = Uint8Array.from({ length: 1024 }, (_, i) => (i * 37 + (i >> 5)) & 0xFF);
    this.ee[0x3E8] = 1; this.ee[0x3EA] = 3; this.ee[0x3EB] = 3; this.ee[0x3F8] = 0xFF;
    this.ram = new Uint8Array(256);
    this.ram[0x39] = 1; this.ram[0x3B] = 1; this.ram[0x79] = 3;
    this.coef = new Uint32Array(256).fill(0x12345678);        // what the program before left
    /** @type {{reads: Set<number>, states: Set<number>, words: number[]}} */
    this.dsp = { reads: new Set([0x10, 0x45]), states: new Set(), words: [] };
    this.id = ID + build;
    /** @type {string[]} */
    this.log = [];
    this.calls = 0;
    this.dieAt = Infinity;       // every request from this one on fails
    this.garbleAt = -1;          // this EEPROM poke stores a wrong byte
    this.pokes = 0;
    this.deaf = false;           // the loaded program ignores coefficient writes
    this.eeWritten = 0;
    /** @type {{slot: number, word: number} | null} */
    this.held = null;
  }

  /** A coefficient write of the firmware. @param {number} slot @param {number} word */
  fw(slot, word) {
    if (this.dsp.reads.has(slot)) {
      this.coef[slot] = this.held?.word ?? word;
      this.held = null;
    } else this.held ??= { slot, word };
  }

  /** @param {string} what */
  use(what) {
    this.log.push(what);
    if (++this.calls >= this.dieAt) throw new Error('no answer');
  }

  /** @param {number} space @param {number} addr @param {number} n */
  async peek(space, addr, n) {
    this.use(`peek ${space} ${addr.toString(16)}`);
    if (space === 0) return this.ram.slice(addr, addr + n);
    if (space === 1) return Uint8Array.from({ length: n }, (_, i) => this.id.charCodeAt(addr - 0x30 + i) || 0);
    if (space === 2) return this.ee.slice(addr, addr + n);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const slot = (addr + i) >> 2;
      if (this.dsp.states.has(slot)) this.coef[slot] += 0x01010101;
      out[i] = this.coef[slot] >>> (24 - 8 * ((addr + i) & 3));
    }
    return out;
  }

  /** @param {number} space @param {number} addr @param {Uint8Array} bytes */
  async poke(space, addr, bytes) {
    this.use(`poke ${space} ${addr.toString(16)}`);
    if (space === 0) this.ram.set(bytes, addr);
    else if (space === 2) {
      this.ee.set(bytes, addr);
      this.eeWritten += bytes.length;
      if (this.pokes++ === this.garbleAt) this.ee[addr] ^= 0x10;
      if (this.features.user && addr < stored.END && stored.head(this.ee.slice(stored.BASE, stored.BASE + stored.HEAD))) this.checks++;
    } else if (space === 3) {
      if (addr & 3 || bytes.length !== 4) throw new Error('refused');
      const slot = addr >> 2;
      if (!this.deaf) this.fw(slot, (bytes[0] << 24 | bytes[1] << 16 | bytes[2] << 8 | bytes[3]) >>> 0);
      if (this.held?.slot === slot) this.held = null;                                           // it reads back
      if (this.dsp.states.has(slot)) throw new Error('the unit read back something else');       // a strict Unit
    } else throw new Error('refused');
  }

  async readSound() {}

  async readSettings() {}

  /** The unit's own verdict on what lies in the place of program 5. */
  get stored() {
    return this.features.user && stored.parse(this.ee.slice(stored.BASE, stored.END)) !== null;
  }

  async readStored() {
    this.use('stored');
    return this.stored ? stored.head(this.ee.slice(stored.BASE, stored.END)) : null;
  }

  /** @param {number} words */
  async eeload(words) {
    this.use('eeload');
    const w = fromBytes(this.ee.slice(0, 3 * words));
    const c = checkProgram(w);
    this.dsp = { reads: new Set(c.reads), states: new Set(c.states), words: w };
  }

  own() { this.dsp = { reads: new Set([0x10, 0x45, 0x4B]), states: new Set(), words: [] }; this.coef[0x45] = 0x7FFFFFFF; }

  async romload() { this.use('romload'); this.own(); }

  /** @param {number} n */
  async programChange(n) {
    this.use(`pc ${n}`);
    if (!(this.ram[0x3B] & 1) || this.ram[0x79] === n) return;
    this.ram[0x79] = n;
    this.ram[0x7F] = 0;
    this.own();
  }

  /** @param {number} n @param {number} v */
  async noteOn(n, v) { this.use(`on ${n} ${v}`); }
  /** @param {number} n */
  async noteOff(n) { this.use(`off ${n}`); }
}

/** Browser storage in memory. */
export class FakeStore {
  constructor() { /** @type {Map<string, string>} */ this.map = new Map(); this.full = false; }
  /** @param {string} k */
  getItem(k) { return this.map.get(k) ?? null; }
  /** @param {string} k @param {string} v */
  setItem(k, v) { if (this.full) throw new Error('quota'); this.map.set(k, v); }
  /** @param {string} k */
  removeItem(k) { this.map.delete(k); }
}
