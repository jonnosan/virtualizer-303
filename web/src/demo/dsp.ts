// license:BSD-3-Clause
// copyright-holders:Olivier Galibert
// (what each instruction does follows MAME's TMS57002 core; the licence text is in THIRD_PARTY.md)
/**
 * The DSP (a TMS57002), emulated: the program the firmware loads, run one sample at a time with exact integer
 * arithmetic. Two implementations of the same thing:
 *
 *  - an interpreter (`interpret`), the plain statement of what each instruction does, which runs any program built from
 *    the instructions below;
 *  - a compiler (`compileProgram`), which turns the loaded program into one JavaScript function. It is several times
 *    faster and gives the same bits (tests/test_demo.py checks both against the Python simulator the DSP programs were
 *    written with, which in turn follows MAME's description of the chip).
 *
 * The compiler needs `new Function`; where a page's policy forbids that, or a program branches backwards, the
 * interpreter runs instead, and still keeps up with real time on a laptop.
 *
 * Numbers: coefficients and the accumulator A are 32 bits, data memory 24 bits, the multiply-accumulate register M
 * about 52 bits. Every product is split so that nothing passes 2^53, below which a JavaScript number is an exact integer:
 *   (c x d) >> 7   = (c >> 7) x d + ((c & 127) x d >> 7)
 *   (c x a) >> 15  = (c >> 15) x a + floor((c & 32767) x a / 32768)
 *
 * Not modelled, as in the Python simulator: status register 1 other than "M saturates" (0x20, what all the firmware's
 * programs set), rounding, and the overflow flags. A host write to a slot that the program reads lands between two samples. One to a
 * slot it never reads is held, as measured on a real unit: the next write is stored with the held data, and a host read of the held
 * slot clears it. (On the chip the wrong value was at times only partly the held one; here it always is.)
 */

/** Samples a second: 12 MHz / 256. */
export const SAMPLE_RATE = 46875;
/** 8051 machine cycles per sample, as a fraction: 64 / 3 = 21.33. */
export const CYCLES_NUM = 64, CYCLES_DEN = 3;

/** Through this slot the host says which one it wants to read. */
const HOST_READ = 0xFF;
const XMASK = 0x7FFFF;                  // delay memory: 512 K words of 16 bits
const P47 = 2 ** 47, P43 = 2 ** 43, P51 = 2 ** 51;

// Which operands an instruction uses (1 = c, 2 = d): only those advance their pointers. By opcode, first and second field.
const USES1: Record<number, number> = { 0x00: 0, 0x01: 0, 0x03: 2, 0x04: 1, 0x05: 2, 0x06: 1, 0x07: 3, 0x09: 2, 0x0A: 1, 0x0B: 2, 0x0C: 1, 0x0D: 3,
  0x11: 2, 0x12: 1, 0x15: 1, 0x16: 3, 0x21: 3, 0x22: 1, 0x24: 3, 0x25: 2, 0x26: 1, 0x30: 0, 0x31: 2, 0x33: 1, 0x38: 3, 0x39: 1 };
const USES2: Record<number, number> = { 0x00: 0, 0x01: 1, 0x02: 2, 0x03: 2, 0x04: 2, 0x05: 1, 0x08: 0, 0x0F: 2, 0x10: 2, 0x11: 2, 0x20: 0, 0x21: 0,
  0x31: 1, 0x3C: 0, 0x3D: 0, 0x60: 0, 0x61: 0, 0x62: 0, 0x63: 0 };
const CONTROL: Record<number, number> = { 0x08: 1, 0x18: 1, 0x20: 1, 0x50: 1, 0x58: 1, 0x60: 1, 0x70: 1 };
const isBranch = (op: number) => op === 0x50 || op === 0x58 || op === 0x60;

/** one decoded word; ctl -1: not a control instruction */
export type Instr = {ctl: number, imm: number, f1: number, f2: number, cDir: boolean, cAddr: number, dDir: boolean, dAddr: number, incC: boolean, incD: boolean};

/** @param w a 24-bit word @returns null: an instruction this emulator does not have */
export function decode(w: number): Instr | null {
  const f1 = w >>> 18, f2 = (w >>> 11) & 0x7F, mem = w & 0x7FF;
  if (f1 === 0x3F) {
    return f2 in CONTROL ? { ctl: f2, imm: w & 0xFF, f1: 0, f2: 0, cDir: false, cAddr: 0, dDir: false, dAddr: 0,
      incC: false, incD: false } : null;
  }
  if (!(f1 in USES1) || !(f2 in USES2)) return null;
  const uses = USES1[f1] | USES2[f2], dir = (mem & 0x100) !== 0, primaryC = (mem & 0x400) !== 0;
  const incP = !dir && (mem & 0x80) !== 0, incS = (mem & 0x200) !== 0;  // the primary operand's pointer, the other's
  return {
    ctl: -1, imm: 0, f1, f2,
    cDir: primaryC && dir, cAddr: mem & 0xFF, dDir: !primaryC && dir, dAddr: mem & 0xFF,
    incC: (uses & 1) !== 0 && (primaryC ? incP : incS), incD: (uses & 2) !== 0 && (primaryC ? incS : incP),
  };
}

/**
 * The output of M (two instructions old) through the output shifter, saturated to 48 bits.
 * @param sfmo 0, 1, 2: shift left by 0, 2, 4; 3: right by 8
 */
export function shiftOut(m: number, sfmo: number) {
  let over = false;
  if (sfmo === 3) {
    m = Math.floor(m / 256);
  } else {
    const mask = sfmo === 0 ? 0x1F0 : sfmo === 1 ? 0x1FC : 0x1FF;       // bits 43-51 of M that must all be the sign
    const top = Math.floor(m / P43) & mask;
    over = top !== 0 && top !== mask;
    m *= sfmo === 0 ? 1 : sfmo === 1 ? 4 : 16;
  }
  const top = Math.floor(m / P47) & 0x1F;
  if (over || (top !== 0 && top !== 0x1F)) return Math.floor(m / P51) & 1 ? -P47 : P47 - 1;
  return m;
}

/** The compiled form of `shiftOut` for a shift known in advance: in range (nearly always) it is one multiplication. */
function shiftOutSource(sfmo: number) {
  if (sfmo === 3) return 'shiftOut(mr,3)';
  const k = [1, 4, 16][sfmo], lim = P47 / k;
  return `(mr<${lim}&&mr>=${-lim}?${k === 1 ? 'mr' : `mr*${k}`}:shiftOut(mr,${sfmo}))`;
}

/** Runs n samples; left and right go to out from `at` on. */
type Run = (n: number, out: Int32Array, at: number) => void;

/**
 * Compile a program of forward branches to `run(chip, n, out, at)`. Null if it has an unknown instruction, a backward
 * branch, no end, or if this page may not compile code.
 * @param prog the 256 instruction words
 */
export function compileProgram(prog: Uint32Array): { run: (h: DspChip, shift: typeof shiftOut) => Run; source: string } | null {
  const ins: (Instr | null)[] = Array.from(prog, decode);
  // 1. Follow every path with the state that decides the code: output shift (0-3), saturating A (0/1), and what the delay
  //    memory port is doing (0 idle; 1, 2 a write, 3, 4 a read, with 1 or 2 steps to go). Each sample starts with what the
  //    last one left, so repeat until nothing is added.
  const at = Array.from({ length: 256 }, () => new Set<number>());
  const exits = new Set();
  const key = (sfmo: number, aovm: number, port: number) => sfmo + 4 * aovm + 8 * port;
  const work = [[0, key(0, 0, 0)]];
  const targets = new Set<number>();
  const go = (pc: number, st: number) => {
    if (!at[pc].has(st)) {
      at[pc].add(st);
      work.push([pc, st]);
    }
  };
  at[0].add(work[0][1]);
  while (work.length) {
    const [pc, st] = (work.pop() as number[]);
    const i = ins[pc];
    if (!i) return null;
    let sfmo = st & 3, aovm = (st >> 2) & 1, port = st >> 3;
    port = port === 2 ? 1 : port === 4 ? 3 : 0;
    if (i.ctl === 0x08) {
      const e = key(sfmo, aovm, port);
      if (!exits.has(e)) {
        exits.add(e);
        go(0, e);
      }
      continue;
    }
    if (i.ctl < 0) {
      if (i.f1 === 0x38 && !port) port = 2;
      if (i.f1 === 0x39 && !port) port = 4;
      if (i.f2 >= 0x60) sfmo = i.f2 - 0x60;
      else if (i.f2 === 0x3C) aovm = 0;
      else if (i.f2 === 0x3D) aovm = 1;
    }
    const next = key(sfmo, aovm, port);
    if (isBranch(i.ctl)) {
      if (i.imm <= pc) return null;
      targets.add(i.imm);
      go(i.imm, next);
    }
    if (pc === 255) return null;
    go(pc + 1, next);
  }
  // 2. One block of code per instruction. A branch to t leaves the labelled block that ends just before t.
  const lines = [...targets].sort((a, b) => b - a).map((t) => `L${t}:{`);
  for (let pc = 0; pc < 256; pc++) {
    if (targets.has(pc)) lines.push('}');
    if (!at[pc].size) continue;
    const i = (ins[pc] as Instr), states = [...at[pc]];
    const one = (f: (s: number) => number) => states.every((s) => f(s) === f(states[0])) ? f(states[0]) : -1;
    const sfmo = one((s: number) => s & 3), aovm = one((s: number) => (s >> 2) & 1), port = one((s: number) => s >> 3);
    const o = [];
    if (port !== 0) {
      o.push(port === 4 || port === 2 ? 'xl=1;' : port === 3 ? 'xl=0;xrd=x[xa]<<8;' : port === 1 ? 'xl=0;'
        : 'if(xl!==0&&--xl===0&&xk===1)xrd=x[xa]<<8;');
    }
    o.push('mr=mw;mw=m;');
    if (i.ctl >= 0) {
      if (i.ctl === 0x08) o.push('break S;');
      else if (i.ctl === 0x18) o.push(`ca=${i.imm};`);
      else if (i.ctl === 0x20) o.push(`id=${i.imm};`);
      else if (isBranch(i.ctl)) o.push(`if(a${i.ctl === 0x50 ? '>' : i.ctl === 0x58 ? '<' : '!=='}0)break L${i.imm};`);
      lines.push(o.join(''));
      continue;
    }
    const C = i.cDir ? `c[${i.cAddr}]` : 'c[ca]';
    const D = i.dDir ? `d[${i.dAddr}+ba&255]` : 'd[id+ba&255]';
    const MO = sfmo >= 0 ? shiftOutSource(sfmo) : 'shiftOut(mr,sfmo)';
    const MO16 = `Math.floor(${MO}/65536)`;
    const wa = (e: string) => aovm === 0 ? `a=${e}|0;` : aovm === 1 ? `t=${e};a=t>2147483647?2147483647:t<-2147483648?-2147483648:t|0;`
      : `t=${e};a=aovm?(t>2147483647?2147483647:t<-2147483648?-2147483648:t|0):t|0;`;
    switch (i.f2) {
      case 0x01: o.push(`${C}=a;`); break;
      case 0x02: o.push(`${D}=a>>8;`); break;
      case 0x03: o.push(`${D}=Math.floor(${MO}/16777216)<<8>>8;`); break;
      case 0x05: o.push(`${C}=${MO16};`); break;
      case 0x08: o.push('ca=a>>>24;'); break;
      case 0x0F: o.push(`${D}=xrd<<8>>8;`); break;
      case 0x10: o.push(`${D}=inl;`); break;
      case 0x11: o.push(`${D}=inr;`); break;
      case 0x20: o.push(`ol=Math.floor(${MO}/16777216)<<8>>8;`); break;
      case 0x21: o.push(`or=Math.floor(${MO}/16777216)<<8>>8;`); break;
    }
    const ca = (sum: string) => `k=${C};m=${sum}((k>>15)*a+Math.floor((k&32767)*a/32768));`;
    const cd = (sum: string) => `k=${C};t=${D};m=${sum}((k>>7)*t+((k&127)*t>>7));`;
    switch (i.f1) {
      case 0x01: o.push('if(a<0)a=-a|0;'); break;
      case 0x03: o.push(wa(`(${D}<<8)+a`)); break;
      case 0x04: o.push(wa(`${C}+a`)); break;
      case 0x05: o.push(wa(`(${D}<<8)+${MO16}`)); break;
      case 0x06: o.push(wa(`${C}+${MO16}`)); break;
      case 0x07: o.push(wa(`(${D}<<8)+${C}`)); break;
      case 0x09: o.push(wa(`(${D}<<8)-a`)); break;
      case 0x0A: o.push(wa(`${C}-a`)); break;
      case 0x0B: o.push(wa(`(${D}<<8)-${MO16}`)); break;
      case 0x0C: o.push(wa(`${C}-${MO16}`)); break;
      case 0x0D: o.push(wa(`(${D}<<8)-${C}`)); break;
      case 0x11: o.push(`a=${D}<<8;`); break;
      case 0x12: o.push(`a=${C};`); break;
      case 0x15: o.push(`a&=${C};`); break;
      case 0x16: o.push(`a=${C}&${D}<<8;`); break;
      case 0x21: o.push(cd('')); break;
      case 0x22: o.push(ca('')); break;
      case 0x24: o.push(cd('m+')); break;
      case 0x25: o.push(`t=${D};m=m+((a>>7)*t+((a&127)*t>>7));`); break;
      case 0x26: o.push(ca('m+')); break;
      case 0x30: o.push('m=0;'); break;
      case 0x31: o.push(`m=mw=${D}*16777216;`); break;
      case 0x33: o.push(`m=mw=${C}*65536;`); break;
      case 0x38: case 0x39: {
        const start = i.f1 === 0x38 ? `x[xa=${C}+xb&${XMASK}]=${D}>>8;xl=2;xk=0;` : `xa=${C}+xb&${XMASK};xl=2;xk=1;`;
        o.push(port >= 0 && port !== 2 && port !== 4 ? start : `if(xl===0){${start}}`);
        break;
      }
    }
    if (i.f2 >= 0x60) o.push(`sfmo=${i.f2 - 0x60};`);
    else if (i.f2 === 0x3C) o.push('aovm=0;');
    else if (i.f2 === 0x3D) o.push('aovm=1;');
    if (i.incC) o.push('ca=ca+1&255;');
    if (i.incD) o.push('id=id+1&255;');
    lines.push(o.join(''));
  }
  const source = `'use strict';
const c=h.c,d=h.d,x=h.x;
return function run(n,out,at){
let a=h.a,m=h.m,mr=h.mr,mw=h.mw,ba=h.ba,xb=h.xb,ca=0,id=0,sfmo=h.sfmo,aovm=h.aovm,xl=h.xl,xk=h.xk,xa=h.xa,xrd=h.xrd,
ol=h.outL,or=h.outR,t=0,k=0;
const inl=h.inL,inr=h.inR;
for(let e=at+2*n;at<e;at+=2){
ba=ba-1&255;xb=xb-1&${XMASK};ca=0;id=0;
S:{
${lines.join('\n')}
}
out[at]=ol;out[at+1]=or;
}
h.a=a;h.m=m;h.mr=mr;h.mw=mw;h.ba=ba;h.xb=xb;h.sfmo=sfmo;h.aovm=aovm;h.xl=xl;h.xk=xk;h.xa=xa;h.xrd=xrd;h.outL=ol;h.outR=or;
};`;
  try {
    return { run: new Function('h', 'shiftOut', source) as (h: DspChip, shift: typeof shiftOut) => Run, source };
  } catch {
    return null;                                                        // the page's policy forbids compiling
  }
}

/** The coefficient slots a program reads, c* followed in program order; a pointer computed while it runs is not known. */
function slotsRead(ins: (Instr | null)[]) {
  const reads = new Set<number>();

  let ca: number | null = 0;
  for (const i of ins) {
    if (!i || i.ctl === 0x08) break;
    if (i.ctl === 0x18) ca = i.imm;
    if (i.ctl >= 0) continue;
    const slot = i.cDir ? i.cAddr : ca;
    if (slot !== null && ((USES1[i.f1] & 1) || i.f2 === 0x31)) reads.add(slot);
    if (i.incC && ca !== null) ca = (ca + 1) & 0xFF;
    if (i.f2 === 0x08) ca = null;
  }
  return reads;
}

/** The chip: its memories, its registers and the program it runs. */
export class DspChip {
  compile: boolean;
  c: Int32Array<ArrayBuffer>;
  d: Int32Array<ArrayBuffer>;
  x: Uint16Array<ArrayBuffer>;
  prog: Uint32Array<ArrayBuffer>;
  ba: number;
  xb: number;
  inL: number;
  inR: number;
  outL: number;
  outR: number;
  running: boolean;
  compiled: boolean;
  /** Set when the program has an instruction this emulator does not have: the chip is then silent. */
  error: string;
  _run: Run | null;
  _ins: (Instr | null)[];
  /** The slots the program reads. */
  reads: Set<number>;
  /** A write to a slot that the program does not read. */
  held: {slot: number, word: number} | null;
  a = 0;
  m = 0;
  mr = 0;
  mw = 0;
  sfmo = 0;
  aovm = 0;
  xl = 0;
  xk = 0;
  xa = 0;
  xrd = 0;

  /** @param options compile: false = always interpret */
  constructor({ compile = true }: { compile?: boolean; } = {}) {
    this.compile = compile;
    this.c = new Int32Array(256);                       // coefficient memory
    this.d = new Int32Array(256);                       // data memory, 24 bits, kept sign-extended
    this.x = new Uint16Array(XMASK + 1);                // delay memory
    this.prog = new Uint32Array(256);
    this.ba = 0;                                        // the base addresses that move by one a sample
    this.xb = 0;
    this.inL = 0;                                       // the live input, signed 24 bits
    this.inR = 0;
    this.outL = 0;
    this.outR = 0;
    this.running = false;
    this.compiled = false;
    this.error = '';
    this._reset();
    this._run = null;
    this._ins = [];
    this.reads = new Set();
    this.held = null;
  }

  _reset() {
    this.a = this.m = this.mr = this.mw = 0;
    this.sfmo = this.aovm = 0;
    this.xl = this.xk = this.xa = this.xrd = 0;         // the delay memory port: steps to go, 1 = a read, address, data
  }

  /** A coefficient written by the host. */
  poke(slot: number, word: number) {
    if (!this.running || slot === HOST_READ) this.c[slot] = word;
    else if (this.reads.has(slot)) {
      this.c[slot] = this.held ? this.held.word : word;
      this.held = null;
    } else this.held ??= { slot, word };
  }

  /** A coefficient read by the host: the program's last instructions read the slot for it, so a write held for it lands. */
  hostRead(slot: number) {
    if (this.held?.slot === slot) {
      this.c[slot] = this.held.word;
      this.held = null;
    }
    return this.c[slot];
  }

  halt() {
    this.running = false;
    this.outL = this.outR = 0;
  }

  /** Start a program: status words 0 and 1, then up to 256 instructions. The memories keep what they hold. */
  load(words: number[]) {
    this.halt();
    this._reset();
    this.prog.fill(0);
    this.prog.set(words.slice(2, 258));
    this.error = words.length >= 3 && words[1] !== 0x20 ? `status word 1 = ${words[1].toString(16)} is not supported` : '';
    const f = this.compile ? compileProgram(this.prog) : null;
    this.compiled = f !== null;
    this._run = f ? f.run(this, shiftOut) : null;
    this._ins = Array.from(this.prog, decode);
    this.reads = slotsRead(this._ins);
    this.held = null;
    this.running = words.length >= 3 && !this.error;
  }

  /**
   * Run n samples; writes left, right (signed 24-bit integers) to out from index `at`.
   */
  run(n: number, out: Int32Array, at: number = 0) {
    if (!this.running) {
      out.fill(0, at, at + 2 * n);
    } else if (this._run) {
      this._run(n, out, at);
    } else {
      for (let i = 0; i < n; i++) {
        if (this.running) this.interpret();
        out[at + 2 * i] = this.outL;
        out[at + 2 * i + 1] = this.outR;
      }
    }
  }

  /** One sample, instruction by instruction. */
  interpret() {
    const { c, d, x } = this;
    this.ba = (this.ba - 1) & 0xFF;
    this.xb = (this.xb - 1) & XMASK;
    const { ba, xb } = this;
    let ca = 0, id = 0, pc = 0;
    for (let steps = 0; ; steps++) {
      const i = this._ins[pc];
      if (!i || steps >= 400) {
        this.error = i ? 'the program does not end' : `unknown instruction ${this.prog[pc].toString(16)} at ${pc}`;
        this.halt();
        return;
      }
      if (this.xl && --this.xl === 0 && this.xk) this.xrd = x[this.xa] << 8;
      this.mr = this.mw;
      this.mw = this.m;
      pc = (pc + 1) & 0xFF;
      const a = this.a;
      if (i.ctl >= 0) {
        if (i.ctl === 0x08) return;
        if (i.ctl === 0x18) ca = i.imm;
        else if (i.ctl === 0x20) id = i.imm;
        else if ((i.ctl === 0x50 && a > 0) || (i.ctl === 0x58 && a < 0) || (i.ctl === 0x60 && a !== 0)) pc = i.imm;
        continue;
      }
      // the second field: stores and moves, before the arithmetic (its shift and saturation settings take effect after it)
      let cs = i.cDir ? i.cAddr : ca;
      const ds = ((i.dDir ? i.dAddr : id) + ba) & 0xFF;
      const { f1, f2 } = i;
      if (f2) {
        if (f2 === 0x01) c[cs] = a;
        else if (f2 === 0x02) d[ds] = a >> 8;
        else if (f2 === 0x03) d[ds] = (Math.floor(shiftOut(this.mr, this.sfmo) / 0x1000000) << 8) >> 8;
        else if (f2 === 0x05) c[cs] = Math.floor(shiftOut(this.mr, this.sfmo) / 0x10000);
        else if (f2 === 0x08) ca = a >>> 24;
        else if (f2 === 0x0F) d[ds] = (this.xrd << 8) >> 8;
        else if (f2 === 0x10) d[ds] = this.inL;
        else if (f2 === 0x11) d[ds] = this.inR;
        else if (f2 === 0x20) this.outL = (Math.floor(shiftOut(this.mr, this.sfmo) / 0x1000000) << 8) >> 8;
        else if (f2 === 0x21) this.outR = (Math.floor(shiftOut(this.mr, this.sfmo) / 0x1000000) << 8) >> 8;
      }
      cs = i.cDir ? i.cAddr : ca;
      if (f1) {
        const cv = c[cs], dv = d[ds];
        switch (f1) {
          case 0x01: if (a < 0) this.a = -a | 0; break;
          case 0x03: this._wa((dv << 8) + a); break;
          case 0x04: this._wa(cv + a); break;
          case 0x05: this._wa((dv << 8) + this._mo16()); break;
          case 0x06: this._wa(cv + this._mo16()); break;
          case 0x07: this._wa((dv << 8) + cv); break;
          case 0x09: this._wa((dv << 8) - a); break;
          case 0x0A: this._wa(cv - a); break;
          case 0x0B: this._wa((dv << 8) - this._mo16()); break;
          case 0x0C: this._wa(cv - this._mo16()); break;
          case 0x0D: this._wa((dv << 8) - cv); break;
          case 0x11: this.a = dv << 8; break;
          case 0x12: this.a = cv; break;
          case 0x15: this.a = a & cv; break;
          case 0x16: this.a = cv & (dv << 8); break;
          case 0x21: this.m = timesD(cv, dv); break;
          case 0x22: this.m = timesA(cv, a); break;
          case 0x24: this.m += timesD(cv, dv); break;
          case 0x25: this.m += timesD(a, dv); break;
          case 0x26: this.m += timesA(cv, a); break;
          case 0x30: this.m = 0; break;
          case 0x31: this.m = this.mw = dv * 0x1000000; break;
          case 0x33: this.m = this.mw = cv * 0x10000; break;
          case 0x38: case 0x39:
            if (!this.xl) {
              this.xa = (cv + xb) & XMASK;
              this.xl = 2;
              this.xk = f1 & 1;
              if (f1 === 0x38) x[this.xa] = dv >> 8;
            }
            break;
        }
      }
      if (f2 >= 0x60) this.sfmo = f2 - 0x60;
      else if (f2 === 0x3C) this.aovm = 0;
      else if (f2 === 0x3D) this.aovm = 1;
      if (i.incC) ca = (ca + 1) & 0xFF;
      if (i.incD) id = (id + 1) & 0xFF;
    }
  }

  _mo16() {
    return Math.floor(shiftOut(this.mr, this.sfmo) / 0x10000);
  }

  _wa(r: number) {
    this.a = this.aovm ? Math.max(-0x80000000, Math.min(0x7FFFFFFF, r)) | 0 : r | 0;
  }
}

/** (c x d) >> 7, c 32 bits, d 24 bits. */
function timesD(c: number, d: number) {
  return (c >> 7) * d + (((c & 127) * d) >> 7);
}

/** (c x a) >> 15, both 32 bits. */
function timesA(c: number, a: number) {
  return (c >> 15) * a + Math.floor(((c & 32767) * a) / 32768);
}
