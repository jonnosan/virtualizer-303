// @ts-nocheck: these tests are as they were for version 5 of the page, in plain JavaScript
/**
 * A small stand-in for the unit: the monitor over plain RAM, EEPROM and DSP arrays, the control changes the tests look at, and
 * the ways a line can go wrong. It has the RAM of build 2 or 3, which differ in where the monitor works. It keeps a log of all it was sent. The demo unit runs the real firmware; this one can misbehave.
 */
import { paramByCC } from '../../src/params';
import { SLOT_SIZE, parseSetup, setupFromRam } from '../../src/setup';

const HEAD = [0xF0, 0x00, 0x20, 0x32];

export class FakePort {
  /** @param {{latency?: number, program?: number, build?: number, flags?: number}} [options] latency: ms from a request to its answer (6: what a peek takes on the wire; the Unit counts on that);
   *  flags: the last byte of its answer to a ping, 0 as in the early builds */
  constructor({ latency = 6, program = 0, build = 3, flags = 0 } = {}) {
    this.build = build;
    this.flags = flags;
    /** RAM: the max 606's snare level and pan; the monitor's address; what build 2's monitor also writes to. */
    this.at = build === 2 ? { snare: 0x5A, address: 0x5A, pans: true } : { snare: 0x5B, address: 0x58, pans: false };
    this.name = 'Fake';
    this.ears = new Set();
    this.latency = latency;
    this.closed = false;
    /** @type {{t: number, bytes: number[]}[]} */
    this.log = [];
    /** Answers to leave out, from the next one on. */
    this.drop = 0;
    /** Requests not even heard. */
    this.deaf = 0;
    /** Changes an answer on its way: (bytes) => bytes. */
    this.tamper = null;
    this.pending = 0;
    this.maxPending = 0;
    this.ram = new Uint8Array(256);
    this.eeprom = new Uint8Array(1024).fill(0xFF);
    this.dsp = new Uint8Array(1024);
    this.ram.set([1, 10, 3, 3], 0x39);
    this.eeprom.set([1, 0, 3, 3], 0x3E8);
    this.eeprom[0x3F9] = 10;
    this.ram.set([0x0F, 0, 0, 0xFF, 0, 1, 0, 0, 120], 0x0A);
    this.ram.set([64, 52], this.at.snare);
    this.ram.set([104, 80, 40, 36, 48], 0x5D);
    this.ram[0x79] = program;
    this.calls = [];
  }

  space(n) {
    return [this.ram, new Uint8Array(65536), this.eeprom, this.dsp][n];
  }

  listen(fn) {
    this.ears.add(fn);
    return () => this.ears.delete(fn);
  }

  /** Something that nobody asked for. */
  say(m) {
    for (const ear of [...this.ears]) ear(m);
  }

  close() {
    this.closed = true;
  }

  send(bytes) {
    if (this.closed) throw new Error('closed');
    const b = Array.from(bytes);
    this.log.push({ t: performance.now(), bytes: b });
    if (b[0] === 0xF0) return void this.monitor(b);
    if ((b[0] & 0xF0) === 0xC0) this.ram[0x79] = b[1];
    if ((b[0] & 0xF0) === 0xB0) this.control(b[0] & 15, b[1], b[2]);
  }

  control(channel, cc, v) {
    if (channel === this.ram[0x3A] - 1 && this.ram[0x79]) {
      if (this.ram[0x79] === 2 && [72, 73, 74, 79, 80].includes(cc)) this.ram[0x5D + [72, 73, 74, 79, 80].indexOf(cc)] = v;
      if (this.ram[0x79] === 4 && cc === 24) this.ram[this.at.snare] = v;
      if (this.ram[0x79] === 4 && cc === 71) this.ram[this.at.snare + 1] = v;
      if (this.ram[0x79] === 4 && (cc === 24 || cc === 71)) this.snare = Array.from(this.ram.slice(this.at.snare, this.at.snare + 2));
      return;
    }
    if (cc === 119 && this.flags & 4) this.ram[0x0B] = this.ram[0x0B] & 0x7F | (v >= 64 ? 0x80 : 0);
    const p = paramByCC('303', cc);
    if (channel === this.ram[0x39] - 1 && p?.addr && p.fromRam(v) === v) this.ram[p.addr] = v;
  }

  monitor(f) {
    if (f.length > 19 || !HEAD.every((x, i) => f[i] === x) || f[5] !== 7 || f[6] !== 0x48) return;
    if (this.deaf) return void this.deaf--;
    const [op, a] = [f[7], f.slice(8, -1)];
    const addr = (i) => a[i] | a[i + 1] << 7 | a[i + 2] << 14;
    const nibbles = (data) => Array.from(data).flatMap((x) => [x >> 4, x & 15]);
    let reply = [0x7F, op];
    if (op === 0) reply = [0x40, 3, 3, this.build, this.flags];
    if (op === 1) {
      const n = a[4];
      this.ram.set([addr(1) & 0xFF, addr(1) >> 8], this.at.address);
      this.work(0x5D, n);
      const from = this.space(a[0]);
      const data = [];
      for (let i = 0; i < n; i++) {
        this.work(0x5E, from[addr(1) + i] ?? 0xFF);
        data.push(from[addr(1) + i] ?? 0xFF);
      }
      this.work(0x5D, 0);
      reply = [0x41, ...a.slice(0, 4), n, ...nibbles(data)];
    }
    if (op === 2 && a[0] !== 1) {
      const data = a.slice(5).map((x, i) => x | (a[4] >> i & 1) << 7);
      this.space(a[0]).set(data, addr(1));
      if (a[0] === 2) {
        this.ram.set([this.eeprom[0x3E8], this.eeprom[0x3F9], this.eeprom[0x3EA], this.eeprom[0x3EB]], 0x39);
        if (this.badByte !== undefined) this.eeprom[this.badByte] = 0;
      }
      const back = Array.from(this.space(a[0]).slice(addr(1), addr(1) + data.length));
      this.ram.set([addr(1) & 0xFF, addr(1) >> 8], this.at.address);
      this.work(0x5D, 0, 0, 0);
      reply = [0x42, ...a.slice(0, 4), back.reduce((s, x) => s + x, 0) & 0x7F];
      this.jobs();
    }
    if (op === 5) {
      const end = addr(0) + 3 * (a[3] | a[4] << 7);
      this.work(0x60, a[3], a[4]);
      reply = [0x45, end & 0x7F, end >> 7 & 0x7F, end >> 14];
    }
    if (op === 8) reply = [0x48];
    this.answer(reply);
  }

  /** Build 2's monitor counts in the bytes that keep the 808's pans. @param {number} at @param {...number} bytes */
  work(at, ...bytes) {
    if (this.at.pans) this.ram.set(bytes, at);
  }

  /** A save or load asked for in RAM 4E. */
  jobs() {
    const job = this.ram[0x4E];
    if (!job) return;
    this.ram[0x4E] = 0;
    this.ram[0x4D] = job;
    setTimeout(() => {
      const at = (job & 7) * SLOT_SIZE;
      if ((job & 0x70) === 0x10) this.eeprom.set(setupFromRam((x) => this.ram[x]), at);
      else this.ram[0x79] = parseSetup(this.eeprom.slice(at)).program;
      this.ram[0x4D] = 0;
    }, 40);
  }

  answer(reply) {
    let m = Uint8Array.from([...HEAD, (this.ram[0x39] - 1) & 15, 7, 8, ...reply, 0xF7]);
    this.pending++;
    this.maxPending = Math.max(this.maxPending, this.pending);
    if (this.tamper) m = this.tamper(m);
    const lost = this.drop > 0;
    if (lost) this.drop--;
    setTimeout(() => {
      this.pending--;
      if (!lost) this.say(m);
    }, this.latency);
  }

  /** The channel messages it got, as hex. */
  shorts() {
    return this.log.filter((x) => x.bytes[0] !== 0xF0).map((x) => x.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' '));
  }
}
