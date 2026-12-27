/**
 * The unit's board, emulated: an 8051-family CPU (8032: 256 bytes of internal RAM, Timer 0 and 2, UART, INT0) at
 * 12 MHz with 1 machine cycle = 1 us, and what the firmware talks to: the DSP's host port, the 24C08 EEPROM, the key
 * matrix, the data wheel, the display strobes and the MIDI UART.
 *
 * It is a port of the Python board emulator the firmware's own tests run on, kept identical to it instruction by
 * instruction (tests/test_demo.py proves that on a long mixed script). It models what the firmware expects of the
 * board, which is not the same thing as a measurement of a real board.
 *
 * I/O (XDATA, decoded on the low address byte): 0x00 DSP status, 0x10 DSP data, 0x20 DSP command, 0x30 display strobe,
 * 0x31 display segments.
 */

const PSW = 0xD0, ACC = 0xE0, B = 0xF0, SP = 0x81, DPL = 0x82, DPH = 0x83;
const P0 = 0x80, P1 = 0x90, P2 = 0xA0, P3 = 0xB0;
const PCON = 0x87, TCON = 0x88, TMOD = 0x89, TL0 = 0x8A, TH0 = 0x8C, TH1 = 0x8D;
const SCON = 0x98, SBUF = 0x99, IE = 0xA8, IP = 0xB8;
const T2CON = 0xC8, RCAP2L = 0xCA, RCAP2H = 0xCB, TL2 = 0xCC, TH2 = 0xCD;

/** Machine cycles for one MIDI byte: 10 bits at 31250 baud. */
export const MIDI_BYTE_CYCLES = 320;

/** The codes the key matrix gives (row nibble, column nibble); two keys held give the OR of theirs. */
export const KEYCODES = Object.freeze({
  'EFFECT': 0x28, 'VARIATION': 0x24, 'EDIT A': 0x18, 'EDIT B': 0x14, 'EQ LO': 0x12, 'EQ HI': 0x11,
  'ENGINE L': 0x42, 'ENGINE R': 0x41, 'IN/OUT': 0x22, 'STORE': 0x21,
});

/** Interrupt flags that were set in an instruction's last cycle: the CPU sees them one instruction later. */
const LATE_T0 = 1, LATE_SERIAL = 2;

// Machine cycles per opcode (the 8051 instruction set table).
const CYCLES = new Uint8Array(256).fill(1);
for (const op of [0x02, 0x12, 0x22, 0x32, 0x80, 0x90, 0x73, 0x83, 0x93, 0xA3, 0xC0, 0xD0, 0x10, 0x20, 0x30, 0x40, 0x50,
  0x60, 0x70, 0x43, 0x53, 0x63, 0x75, 0x85, 0x86, 0x87, 0x92, 0xA0, 0xA2, 0xA6, 0xA7, 0xB0, 0xB4, 0xB5, 0xB6, 0xB7, 0xD5,
  0x72, 0x82, 0xE0, 0xE2, 0xE3, 0xF0, 0xF2, 0xF3]) CYCLES[op] = 2;
for (let op = 0x01; op < 0x100; op += 0x10) CYCLES[op] = 2;             // AJMP, ACALL
for (const base of [0x88, 0xA8, 0xB8, 0xD8]) for (let i = 0; i < 8; i++) CYCLES[base + i] = 2;
CYCLES[0x84] = CYCLES[0xA4] = 4;

const PARITY = new Uint8Array(256);
for (let i = 1; i < 256; i++) PARITY[i] = PARITY[i >> 1] ^ (i & 1);

/** 24C08: device code 1010, two address bits in the device byte, 1 KB, 16-byte page writes. */
export class Eeprom {
  mem: Uint8Array<ArrayBuffer>;
  writeCycles: number;
  busyUntil: number;
  pending: boolean;
  scl: number;
  sda: number;
  state: string;
  next: string;
  bits: number;
  nbits: number;
  addr: number;
  read: boolean;
  drive: number;
  out: number;
  writes: number;

  /**
   * @param data 1024 bytes
   * @param writeCycles machine cycles a write keeps the chip busy after the STOP; meanwhile it does not
   *   answer its address. 0: writes take no time.
   */
  constructor(data: Uint8Array | null = null, writeCycles: number = 0) {
    this.mem = new Uint8Array(1024);
    if (data) this.mem.set(data.subarray(0, 1024));
    this.writeCycles = writeCycles;
    this.busyUntil = 0;
    this.pending = false;       // data came in since the last START
    this.scl = 1;
    this.sda = 1;
    this.state = 'idle';
    this.next = 'idle';
    this.bits = 0;
    this.nbits = 0;
    this.addr = 0;
    this.read = false;
    this.drive = 1;             // what the chip pulls SDA to; 1 = released
    this.out = 0;
    this.writes = 0;            // bytes written since power-on
  }

  /** @param now machine cycles */
  pins(scl: number, sda: number, now: number) {
    if (this.scl && scl && this.sda !== sda) {                          // SDA moves while SCL is high
      if (!sda) {                                                       // START
        this.state = this.busyUntil > now ? 'idle' : 'dev';
        this.bits = this.nbits = 0;
        this.pending = false;
      } else {                                                          // STOP
        this.state = 'idle';
        if (this.pending && this.writeCycles) this.busyUntil = now + this.writeCycles;
        this.pending = false;
      }
      this.drive = 1;
    } else if (!this.scl && scl) {
      this._rise(sda);
    } else if (this.scl && !scl) {
      this._fall();
    }
    this.scl = scl;
    this.sda = sda;
  }

  _rise(sda: number) {
    const st = this.state;
    if (st === 'dev' || st === 'word' || st === 'data') {
      if (this.nbits < 8) {
        this.bits = (this.bits << 1) | sda;
        this.nbits++;
      }
    } else if (st === 'rd') {
      if (this.nbits < 8) {
        this.nbits++;
      } else if (this.nbits === 8) {                                    // the master's acknowledge
        if (sda) {
          this.state = 'idle';
          this.drive = 1;
        } else {
          this.nbits = 9;
        }
      }
    }
  }

  _fall() {
    const st = this.state;
    if (st === 'dev' || st === 'word' || st === 'data') {
      if (this.nbits === 8) {                                           // 8 bits in: acknowledge on the 9th clock
        const b = this.bits;
        if (st === 'dev') {
          if (b >> 4 !== 0xA) {
            this.state = 'idle';
            this.drive = 1;
            return;
          }
          this.addr = (this.addr & 0xFF) | (((b >> 1) & 3) << 8);
          this.read = (b & 1) === 1;
          this.next = this.read ? 'rdack' : 'word';
        } else if (st === 'word') {
          this.addr = (this.addr & 0x300) | b;
          this.next = 'data';
        } else {
          this.mem[this.addr] = b;
          this.writes++;
          this.pending = true;
          this.addr = (this.addr & ~0xF) | ((this.addr + 1) & 0xF);
          this.next = 'data';
        }
        this.drive = 0;
        this.nbits = 9;
      } else if (this.nbits === 9) {                                    // the acknowledge clock is over
        this.drive = 1;
        this.bits = this.nbits = 0;
        this.state = this.next;
        if (this.state === 'rdack') this._load();
      }
    } else if (st === 'rd') {
      if (this.nbits < 8) {
        this.drive = (this.out >> (7 - this.nbits)) & 1;
      } else if (this.nbits === 8) {
        this.drive = 1;
      } else {
        this.addr = (this.addr + 1) & 0x3FF;
        this._load();
      }
    }
  }

  _load() {
    this.out = this.mem[this.addr];
    this.state = 'rd';
    this.nbits = 0;
    this.drive = (this.out >> 7) & 1;
  }
}

/**
 * The DSP's host port. Commands: 0xEA parameter write (a slot number, then 4-byte words, the slot counting up),
 * 0xFE host read (4 bytes of the coefficient that the top byte of coefficient 0xFF names), 0x62 coefficient load
 * (4-byte words from slot 0), 0x66 program load (3-byte words), 0x6F / 0xEF end.
 */
export class DspPort {
  chip: import("./dsp").DspChip | null;
  coef: Uint32Array<ArrayBuffer>;
  prog: number[];
  cmd: number;
  buf: number;
  nbuf: number;
  addr: number;
  haveAddr: boolean;
  rd: number[];
  onwrite: ((slot: number, word: number) => void)|null;

  /** @param chip the DSP that receives the writes; null: the host side alone */
  constructor(chip: import('./dsp').DspChip | null = null) {
    this.chip = chip;
    this.coef = new Uint32Array(256);       // the last word the host wrote in each slot
    this.prog = [];
    this.cmd = -1;
    this.buf = 0;
    this.nbuf = 0;
    this.addr = 0;
    this.haveAddr = false;
    this.rd = [];
    this.onwrite = null;
  }

  command(v: number) {
    if (this.cmd === 0x66 && this.chip) this.chip.load(this.prog);      // whatever ends the load
    this.haveAddr = false;
    this.cmd = v;
    this.buf = this.nbuf = 0;
    if (v === 0x66) {
      this.prog = [];
      if (this.chip) this.chip.halt();
    } else if (v === 0x62) {
      this.addr = 0;
    } else if (v === 0xFE) {
      const slot = this.coef[0xFF] >>> 24;
      const w = this.chip ? this.chip.hostRead(slot) : this.coef[slot];
      this.rd = [(w >>> 24) & 0xFF, (w >>> 16) & 0xFF, (w >>> 8) & 0xFF, w & 0xFF];
    }
  }

  data(v: number) {
    const c = this.cmd;
    if (c === 0xEA) {
      if (this.nbuf === 0 && !this.haveAddr) {
        this.addr = v;
        this.haveAddr = true;
        return;
      }
      if (this._word(v) && this.onwrite) this.onwrite((this.addr - 1) & 0xFF, this.coef[(this.addr - 1) & 0xFF]);
    } else if (c === 0x62) {
      this._word(v);
    } else if (c === 0x66) {
      this.buf = (this.buf << 8) | v;
      if (++this.nbuf === 3) {
        this.prog.push(this.buf);
        this.buf = this.nbuf = 0;
      }
    }
  }

  _word(v: number) {
    this.buf = (this.buf << 8) | v;
    if (++this.nbuf < 4) return false;
    this.coef[this.addr] = this.buf;
    if (this.chip) this.chip.poke(this.addr, this.buf);
    this.addr = (this.addr + 1) & 0xFF;
    this.buf = this.nbuf = 0;
    return true;
  }

  read(): number {
    return this.rd.shift() ?? 0;
  }
}

export class Board {
  code: Uint8Array<ArrayBuffer>;
  iram: Uint8Array<ArrayBuffer>;
  sfr: Uint8Array<ArrayBuffer>;
  pc: number;
  cycles: number;
  ee: Eeprom;
  dsp: DspPort;
  /** Each display bank's segments as last written with its strobe on (a 0 bit is lit). */
  digits: Uint8Array<ArrayBuffer>;
  /** What a person sees: each bank's segments when its strobe last came on (a 0 bit is lit). */
  shown: Uint8Array<ArrayBuffer>;
  strobe: number;
  segments: number;
  /** bytes sent on MIDI OUT, until takeTx() */
  tx: number[];
  /** bytes waiting to come in on MIDI IN */
  rxq: number[];
  rxHead: number;
  rxNext: number;
  rxbuf: number;
  rxLost: number;
  txDone: number;
  hold: boolean;
  late: number;
  key: number;
  pinsLow: number;
  inprio: number[];
  maxSp: number;
  /** every write to the I/O ports */
  onxwrite: ((address: number, value: number) => void)|null;

  /**
   * @param code the firmware, as the CPU sees it (up to 64 KB)
   * @param eeprom 1024 bytes, or null for zeros
   */
  constructor(code: Uint8Array, eeprom: Uint8Array | null = null, { chip = null, eepromWriteCycles = 0 }: { chip?: import('./dsp').DspChip | null; eepromWriteCycles?: number; } = {}) {
    this.code = new Uint8Array(65536);
    this.code.set(code);
    this.iram = new Uint8Array(256).fill(0x5A);                         // RAM powers up as garbage
    this.sfr = new Uint8Array(256);
    this.sfr[SP] = 7;
    this.sfr[P0] = this.sfr[P1] = this.sfr[P2] = this.sfr[P3] = 0xFF;
    this.pc = 0;
    this.cycles = 0;
    this.ee = new Eeprom(eeprom, eepromWriteCycles);
    this.dsp = new DspPort(chip);
    this.digits = new Uint8Array(8);
    this.shown = new Uint8Array(8).fill(0xFF);
    this.strobe = 0;
    this.segments = 0xFF;
    this.tx = [];
    this.rxq = [];
    this.rxHead = 0;
    this.rxNext = 0;
    this.rxbuf = 0;
    this.rxLost = 0;                                                    // bytes that came and could not be received
    this.txDone = -1;
    this.hold = false;                                                  // no interrupt yet: after RETI, a write to IE or IP
    this.late = 0;                                                      // LATE_*: flags set in the last cycle
    this.key = 0;                                                       // the held key code, 0 = none
    this.pinsLow = 0;                                                   // P3 pins held low from outside
    this.inprio = [];                                                   // priorities of the interrupts being served
    this.maxSp = 0;
    this.onxwrite = null;
  }

  // ---- memory ------------------------------------------------------------------------------------------------------
  rdDir(a: number) {
    if (a < 0x80) return this.iram[a];
    if (a === P1) return this._readP1();
    if (a === P3) {
      let v = this.sfr[P3] & ~this.pinsLow;
      if (!this.ee.drive) v &= ~0x10;
      return v;
    }
    if (a === SBUF) return this.rxbuf;
    return this.sfr[a];
  }

  rdLatch(a: number) {
    return a < 0x80 ? this.iram[a] : this.sfr[a];
  }

  wrDir(a: number, v: number) {
    v &= 0xFF;
    if (a < 0x80) {
      this.iram[a] = v;
      return;
    }
    this.sfr[a] = v;
    if (a === P3) {
      this.ee.pins((v >> 5) & 1, (v >> 4) & 1, this.cycles);
    } else if (a === SBUF) {
      this.tx.push(v);
      this.txDone = this.cycles + 10 * (this.bitTime() || MIDI_BYTE_CYCLES / 10);
    } else if (a === IE || a === IP) {
      this.hold = true;
    }
  }

  /** Machine cycles a bit of the serial port takes in mode 1; 0: another mode, or no baud clock. */
  bitTime() {
    const s = this.sfr;
    if ((s[SCON] & 0xC0) !== 0x40) return 0;
    if (s[T2CON] & 0x30) {
      return (s[T2CON] & 0x34) === 0x34 ? (65536 - (s[RCAP2H] << 8 | s[RCAP2L])) * 32 / 12 : 0;
    }
    if (!(s[TCON] & 0x40) || (s[TMOD] & 0xF0) !== 0x20) return 0;
    return (256 - s[TH1]) * (s[PCON] & 0x80 ? 16 : 32);
  }

  /** A held key ties its lines together: one of them driven low pulls the others down. */
  _readP1() {
    const drive = this.sfr[P1], k = this.key;
    return k && (drive & k) !== k ? drive & ~k & 0xFF : drive;
  }

  rdBit(b: number) {
    return (this.rdDir(b < 0x80 ? 0x20 + (b >> 3) : b & 0xF8) >> (b & 7)) & 1;
  }

  wrBit(b: number, v: number) {
    const a = b < 0x80 ? 0x20 + (b >> 3) : b & 0xF8, m = 1 << (b & 7), cur = this.rdLatch(a);
    this.wrDir(a, v ? cur | m : cur & ~m);
  }

  xrd(addr: number) {
    const lo = addr & 0xFF;
    if (lo === 0x00) return 0x02;                                       // the DSP: ready for a write, no read under way
    if (lo === 0x10) return this.dsp.read();
    return 0xFF;
  }

  xwr(addr: number, v: number) {
    const lo = addr & 0xFF;
    if (lo === 0x20) {
      this.dsp.command(v);
    } else if (lo === 0x10) {
      this.dsp.data(v);
    } else if (lo === 0x30) {
      this.strobe = v;
      for (let i = 0; i < 8; i++) if (v & (1 << i)) this.shown[i] = this.segments;
    } else if (lo === 0x31) {
      this.segments = v;
      for (let i = 0; i < 8; i++) if (this.strobe & (1 << i)) this.digits[i] = this.shown[i] = v;
    }
    if (this.onxwrite) this.onxwrite(lo, v);
  }

  // ---- registers ---------------------------------------------------------------------------------------------------
  /** The IRAM address of register n in the selected bank. */
  ra(n: number) {
    return (this.sfr[PSW] & 0x18) + n;
  }

  get cy() {
    return this.sfr[PSW] >> 7;
  }

  setCy(c: number | boolean) {
    this.sfr[PSW] = (this.sfr[PSW] & 0x7F) | (c ? 0x80 : 0);
  }

  dptr(): number {
    return (this.sfr[DPH] << 8) | this.sfr[DPL];
  }

  push(v: number) {
    const sp = (this.sfr[SP] + 1) & 0xFF;
    this.sfr[SP] = sp;
    this.iram[sp] = v;
    if (sp > this.maxSp) this.maxSp = sp;
  }

  pop() {
    const v = this.iram[this.sfr[SP]];
    this.sfr[SP]--;
    return v;
  }

  fetch() {
    const v = this.code[this.pc];
    this.pc = (this.pc + 1) & 0xFFFF;
    return v;
  }

  rel(o: number) {
    this.pc = (this.pc + ((o << 24) >> 24)) & 0xFFFF;
  }

  _flags(cy: boolean, ac: boolean, ov: boolean) {
    this.sfr[PSW] = (this.sfr[PSW] & 0x3B) | (cy ? 0x80 : 0) | (ac ? 0x40 : 0) | (ov ? 0x04 : 0);
  }

  add(v: number, c: number) {
    const a = this.sfr[ACC], r = a + v + c;
    this.sfr[ACC] = r;
    this._flags(r > 0xFF, (a & 0xF) + (v & 0xF) + c > 0xF, ((a ^ r) & (v ^ r) & 0x80) !== 0);
  }

  subb(v: number) {
    const a = this.sfr[ACC], c = this.cy, r = a - v - c;
    this.sfr[ACC] = r;
    this._flags(r < 0, (a & 0xF) - (v & 0xF) - c < 0, ((a ^ v) & (a ^ r) & 0x80) !== 0);
  }

  /** A source operand by the opcode's low nibble: 4 immediate, 5 direct, 6-7 @Ri, 8-15 Rn. */
  src(lo: number) {
    if (lo >= 8) return this.iram[this.ra(lo - 8)];
    if (lo >= 6) return this.iram[this.iram[this.ra(lo - 6)]];
    if (lo === 5) return this.rdDir(this.fetch());
    return this.fetch();
  }

  /** The IRAM address of a register operand: 6-7 @Ri, 8-15 Rn. */
  loc(lo: number) {
    return lo >= 8 ? this.ra(lo - 8) : this.iram[this.ra(lo - 6)];
  }

  // ---- one instruction ---------------------------------------------------------------------------------------------
  step() {
    const s = this.sfr, m = this.iram, pc0 = this.pc, op = this.fetch();
    this.cycles += CYCLES[op];
    const hi = op >> 4, lo = op & 0xF;
    if (lo === 1) {                                                     // AJMP / ACALL
      const page = this.pc & 0xF800;
      const t = page | ((op >> 5) << 8) | this.fetch();
      if (op & 0x10) {
        this.push(this.pc & 0xFF);
        this.push(this.pc >> 8);
      }
      this.pc = t;
    } else if (lo >= 6) {
      this._regs(hi, lo);
    } else {
      switch (op) {
        case 0x00: break;
        case 0x02: { const h = this.fetch(); this.pc = (h << 8) | this.fetch(); break; }
        case 0x12: {
          const h = this.fetch(), t = (h << 8) | this.fetch();
          this.push(this.pc & 0xFF);
          this.push(this.pc >> 8);
          this.pc = t;
          break;
        }
        case 0x22: case 0x32: {
          const h = this.pop();
          this.pc = (h << 8) | this.pop();
          if (op === 0x32) {
            this.hold = true;
            this.inprio.pop();
          }
          break;
        }
        case 0x03: s[ACC] = (s[ACC] >> 1) | (s[ACC] << 7); break;
        case 0x13: { const v = s[ACC]; s[ACC] = (v >> 1) | (this.cy << 7); this.setCy(v & 1); break; }
        case 0x23: s[ACC] = (s[ACC] << 1) | (s[ACC] >> 7); break;
        case 0x33: { const v = s[ACC]; s[ACC] = (v << 1) | this.cy; this.setCy(v >> 7); break; }
        case 0x04: s[ACC]++; break;
        case 0x14: s[ACC]--; break;
        case 0x05: { const d = this.fetch(); this.wrDir(d, this.rdLatch(d) + 1); break; }
        case 0x15: { const d = this.fetch(); this.wrDir(d, this.rdLatch(d) - 1); break; }
        case 0xA3: { const v = this.dptr() + 1; s[DPH] = v >> 8; s[DPL] = v; break; }
        case 0x10: {                                                    // JBC
          const b = this.fetch(), o = this.fetch();
          if (this.rdBit(b)) {
            this.wrBit(b, 0);
            this.rel(o);
          }
          break;
        }
        case 0x20: { const b = this.fetch(), o = this.fetch(); if (this.rdBit(b)) this.rel(o); break; }
        case 0x30: { const b = this.fetch(), o = this.fetch(); if (!this.rdBit(b)) this.rel(o); break; }
        case 0x40: { const o = this.fetch(); if (this.cy) this.rel(o); break; }
        case 0x50: { const o = this.fetch(); if (!this.cy) this.rel(o); break; }
        case 0x60: { const o = this.fetch(); if (s[ACC] === 0) this.rel(o); break; }
        case 0x70: { const o = this.fetch(); if (s[ACC] !== 0) this.rel(o); break; }
        case 0x80: this.rel(this.fetch()); break;
        case 0x73: this.pc = (s[ACC] + this.dptr()) & 0xFFFF; break;
        case 0x83: s[ACC] = this.code[(s[ACC] + this.pc) & 0xFFFF]; break;
        case 0x93: s[ACC] = this.code[(s[ACC] + this.dptr()) & 0xFFFF]; break;
        case 0x24: case 0x25: this.add(this.src(lo), 0); break;
        case 0x34: case 0x35: this.add(this.src(lo), this.cy); break;
        case 0x94: case 0x95: this.subb(this.src(lo)); break;
        case 0x42: { const d = this.fetch(); this.wrDir(d, this.rdLatch(d) | s[ACC]); break; }
        case 0x52: { const d = this.fetch(); this.wrDir(d, this.rdLatch(d) & s[ACC]); break; }
        case 0x62: { const d = this.fetch(); this.wrDir(d, this.rdLatch(d) ^ s[ACC]); break; }
        case 0x43: { const d = this.fetch(), v = this.rdLatch(d); this.wrDir(d, v | this.fetch()); break; }
        case 0x53: { const d = this.fetch(), v = this.rdLatch(d); this.wrDir(d, v & this.fetch()); break; }
        case 0x63: { const d = this.fetch(), v = this.rdLatch(d); this.wrDir(d, v ^ this.fetch()); break; }
        case 0x44: case 0x45: s[ACC] |= this.src(lo); break;
        case 0x54: case 0x55: s[ACC] &= this.src(lo); break;
        case 0x64: case 0x65: s[ACC] ^= this.src(lo); break;
        case 0x72: { const b = this.rdBit(this.fetch()); this.setCy(this.cy | b); break; }
        case 0x82: { const b = this.rdBit(this.fetch()); this.setCy(this.cy & b); break; }
        case 0xA0: { const b = this.rdBit(this.fetch()) ^ 1; this.setCy(this.cy | b); break; }
        case 0xB0: { const b = this.rdBit(this.fetch()) ^ 1; this.setCy(this.cy & b); break; }
        case 0x74: s[ACC] = this.fetch(); break;
        case 0x75: { const d = this.fetch(); this.wrDir(d, this.fetch()); break; }
        case 0x84: {                                                    // DIV
          const a = s[ACC], b = s[B], psw = s[PSW] & 0x7B;
          if (b === 0) {
            s[PSW] = psw | 0x04;
          } else {
            s[ACC] = (a / b) | 0;
            s[B] = a % b;
            s[PSW] = psw;
          }
          break;
        }
        case 0xA4: {                                                    // MUL
          const r = s[ACC] * s[B];
          s[ACC] = r;
          s[B] = r >> 8;
          s[PSW] = (s[PSW] & 0x7B) | (r > 0xFF ? 0x04 : 0);
          break;
        }
        case 0x85: { const a = this.fetch(), d = this.fetch(); this.wrDir(d, this.rdDir(a)); break; }
        case 0x90: s[DPH] = this.fetch(); s[DPL] = this.fetch(); break;
        case 0x92: this.wrBit(this.fetch(), this.cy); break;
        case 0xA2: this.setCy(this.rdBit(this.fetch())); break;
        case 0xB2: {
          const b = this.fetch(), a = b < 0x80 ? 0x20 + (b >> 3) : b & 0xF8;
          this.wrBit(b, ((this.rdLatch(a) >> (b & 7)) & 1) ^ 1);
          break;
        }
        case 0xB3: this.setCy(this.cy ^ 1); break;
        case 0xB4: { const y = this.fetch(); this._cjne(s[ACC], y); break; }
        case 0xB5: { const y = this.rdDir(this.fetch()); this._cjne(s[ACC], y); break; }
        case 0xC0: this.push(this.rdDir(this.fetch())); break;
        case 0xD0: { const d = this.fetch(); this.wrDir(d, this.pop()); break; }
        case 0xC2: this.wrBit(this.fetch(), 0); break;
        case 0xD2: this.wrBit(this.fetch(), 1); break;
        case 0xC3: this.setCy(0); break;
        case 0xD3: this.setCy(1); break;
        case 0xC4: s[ACC] = (s[ACC] >> 4) | (s[ACC] << 4); break;
        case 0xC5: { const d = this.fetch(), v = this.rdDir(d); this.wrDir(d, s[ACC]); s[ACC] = v; break; }
        case 0xD4: {                                                    // DA A
          let a = s[ACC], c = this.cy;
          if ((a & 0xF) > 9 || (s[PSW] & 0x40)) a += 6;
          if (a >> 4 > 9 || c || a > 0xFF) a += 0x60;
          if (a > 0xFF) c = 1;
          s[ACC] = a;
          this.setCy(c);
          break;
        }
        case 0xD5: {
          const d = this.fetch(), o = this.fetch(), v = this.rdLatch(d) - 1;
          this.wrDir(d, v);
          if (v & 0xFF) this.rel(o);
          break;
        }
        case 0xE0: s[ACC] = this.xrd(this.dptr()); break;
        case 0xE2: case 0xE3: s[ACC] = this.xrd(m[this.ra(op - 0xE2)]); break;
        case 0xF0: this.xwr(this.dptr(), s[ACC]); break;
        case 0xF2: case 0xF3: this.xwr(m[this.ra(op - 0xF2)], s[ACC]); break;
        case 0xE4: s[ACC] = 0; break;
        case 0xF4: s[ACC] = ~s[ACC]; break;
        case 0xE5: s[ACC] = this.rdDir(this.fetch()); break;
        case 0xF5: this.wrDir(this.fetch(), s[ACC]); break;
        default: throw new Error(`unknown opcode ${op.toString(16)} at ${pc0.toString(16)}`);
      }
    }
    s[PSW] = (s[PSW] & 0xFE) | PARITY[s[ACC]];
  }

  /** The opcodes with an @Ri or Rn operand. */
  _regs(hi: number, lo: number) {
    const s = this.sfr, m = this.iram;
    switch (hi) {
      case 0x0: m[this.loc(lo)]++; break;
      case 0x1: m[this.loc(lo)]--; break;
      case 0x2: this.add(m[this.loc(lo)], 0); break;
      case 0x3: this.add(m[this.loc(lo)], this.cy); break;
      case 0x4: s[ACC] |= m[this.loc(lo)]; break;
      case 0x5: s[ACC] &= m[this.loc(lo)]; break;
      case 0x6: s[ACC] ^= m[this.loc(lo)]; break;
      case 0x7: { const v = this.fetch(); m[this.loc(lo)] = v; break; }
      case 0x8: { const d = this.fetch(); this.wrDir(d, m[this.loc(lo)]); break; }
      case 0x9: this.subb(m[this.loc(lo)]); break;
      case 0xA: { const v = this.rdDir(this.fetch()); m[this.loc(lo)] = v; break; }
      case 0xB: { const x = m[this.loc(lo)]; this._cjne(x, this.fetch()); break; }
      case 0xC: { const a = this.loc(lo), v = m[a]; m[a] = s[ACC]; s[ACC] = v; break; }
      case 0xD: {
        const a = this.loc(lo);
        if (lo >= 8) {                                                  // DJNZ Rn
          const o = this.fetch();
          if (--m[a]) this.rel(o);
        } else {                                                        // XCHD
          const v = m[a];
          m[a] = (v & 0xF0) | (s[ACC] & 0x0F);
          s[ACC] = (s[ACC] & 0xF0) | (v & 0x0F);
        }
        break;
      }
      case 0xE: s[ACC] = m[this.loc(lo)]; break;
      default: m[this.loc(lo)] = s[ACC]; break;
    }
  }

  _cjne(x: number, y: number) {
    const o = this.fetch();
    this.setCy(x < y);
    if (x !== y) this.rel(o);
  }

  // ---- timers, UART, interrupts ------------------------------------------------------------------------------------
  tick(n: number) {
    const s = this.sfr;
    if (s[TCON] & 0x10) {                                               // Timer 0
      const mode = s[TMOD] & 3;
      if (mode === 1) {
        const v = ((s[TH0] << 8) | s[TL0]) + n;
        if (v > 0xFFFF) {
          s[TCON] |= 0x20;
          if (v === 0x10000) this.late |= LATE_T0;
        }
        s[TH0] = v >> 8;
        s[TL0] = v;
      } else if (mode === 2) {
        let v = s[TL0] + n;
        while (v > 0xFF) {
          s[TCON] |= 0x20;
          v = v - 0x100 + s[TH0];
        }
        s[TL0] = v;
      }
    }
    const t2 = s[T2CON];
    if ((t2 & 0x06) === 0x04) {                                         // Timer 2, counting machine cycles
      let v = ((s[TH2] << 8) | s[TL2]) + n;
      if (v > 0xFFFF && !(t2 & 0x30)) {                                 // (as a baud clock: no flag, no reload here)
        s[T2CON] |= 0x80;
        v -= 0x10000;
        if (!(t2 & 0x01)) v += (s[RCAP2H] << 8) | s[RCAP2L];
      }
      s[TH2] = v >> 8;
      s[TL2] = v;
    }
    if (this.rxHead < this.rxq.length && this.cycles >= this.rxNext) {
      const v = this.rxq[this.rxHead++], bit = this.bitTime();
      if (this.rxHead === this.rxq.length) this.rxq.length = this.rxHead = 0;
      if ((s[SCON] & 0x11) === 0x10 && bit && Math.abs(bit / 32 - 1) < 0.03) {
        this.rxbuf = v;
        s[SCON] |= 0x01;
        if (this.cycles === this.rxNext) this.late |= LATE_SERIAL;
      } else {
        this.rxLost++;
      }
      this.rxNext += MIDI_BYTE_CYCLES;
    }
    if (this.txDone >= 0 && this.cycles >= this.txDone) {
      s[SCON] |= 0x02;
      this.txDone = -1;
    }
  }

  irq() {
    const s = this.sfr, ie = s[IE], late = this.late;
    this.late = 0;
    if (this.hold) {
      this.hold = false;
      return;
    }
    if (!(ie & 0x80)) return;
    const cur = this.inprio.length ? this.inprio[this.inprio.length - 1] : -1;
    if (cur === 1) return;
    let best = -1, vec = 0;
    const ask = (bit: number, v: number) => {
      const p = s[IP] & bit ? 1 : 0;
      if (p > cur && p > best) {
        best = p;
        vec = v;
      }
    };
    if (ie & 0x01 && s[TCON] & 0x02) ask(0x01, 0x03);
    if (ie & 0x02 && s[TCON] & 0x20 && !(late & LATE_T0)) ask(0x02, 0x0B);
    if (ie & 0x10 && s[SCON] & 0x03 && !(late & LATE_SERIAL)) ask(0x10, 0x23);
    if (ie & 0x20 && s[T2CON] & 0xC0) ask(0x20, 0x2B);
    if (best < 0) return;
    if (vec === 0x0B) s[TCON] &= ~0x20;
    if (vec === 0x03) s[TCON] &= ~0x02;
    this.inprio.push(best);
    this.push(this.pc & 0xFF);
    this.push(this.pc >> 8);
    this.pc = vec;
    this.cycles += 2;
    this.tick(2);
  }

  /** Run whole instructions until the cycle counter reaches `end`. */
  runTo(end: number) {
    while (this.cycles < end) {
      const c0 = this.cycles;
      this.step();
      this.tick(this.cycles - c0);
      this.irq();
    }
  }

  /** @param n at least this many machine cycles */
  runCycles(n: number) {
    this.runTo(this.cycles + n);
  }

  runMs(ms: number) {
    this.runCycles(Math.trunc(ms * 1000));
  }

  // ---- the outside world -------------------------------------------------------------------------------------------
  /** Bytes arriving on MIDI IN, one every 320 us. */
  midiIn(data: Iterable<number>) {
    if (this.rxHead >= this.rxq.length) this.rxNext = Math.max(this.rxNext, this.cycles);
    for (const b of data) this.rxq.push(b & 0xFF);
  }

  /** One wheel step begins: an INT0 edge with the direction on P3.3. Call wheelEnd() about 1 ms later. */
  wheelBegin(up: boolean) {
    const s = this.sfr;
    this.pinsLow = this.pinsLow & ~0x08 | (up ? 0 : 0x08) | 0x04;
    if (s[P3] & 0x04 && s[TCON] & 0x01) s[TCON] |= 0x02;                // the edge, with the pin an input
  }

  wheelEnd() {
    this.pinsLow &= ~0x04;
  }

  /** @returns what was sent on MIDI OUT since the last call */
  takeTx(): Uint8Array {
    return Uint8Array.from(this.tx.splice(0));
  }
}
