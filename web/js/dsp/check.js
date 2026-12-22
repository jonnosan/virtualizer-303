// @ts-check
/**
 * Static check of a TMS57002 program before it goes to a unit. The first aim is that the unit keeps answering: the 8051 reads
 * coefficients through the last five instructions of the running program, so those must be there and must be reached.
 *
 * It cannot prove that a program sounds right, only that it follows the rules the firmware's own programs follow.
 */
import { MAX_INSTRUCTIONS, decodeWord, disassembleWord, encodeWord, hex } from './asm.js';
import { HOST_SLOT, ST0_BOARD, ST1_USUAL } from './firmware.js';

/** @typedef {import('./asm.js').Problem & {code: string}} Finding */

/**
 * @typedef {object} CheckResult
 * @property {Finding[]} errors      the program must not be uploaded
 * @property {Finding[]} warnings    it may be uploaded, but look at these
 * @property {number} instructions   up to and including `idle`
 * @property {number[]} reads        coefficient slots the program reads (without the host-read slot): only these can be set
 * @property {number[]} states       those of them that the program also writes itself
 * @property {number[]} sure         those that a build with program 5 finds when it looks for what the program reads (surelyRead)
 * @property {number[]} dummies      those it reads and does nothing with: only there because the firmware writes them
 */

const WORD = { idle: encodeWord('idle'), lacc: encodeWord('lacc c(ff)'), lcaa: encodeWord('lcaa'), lpc: encodeWord('lpc c*') };
export const BRANCHES = new Set(['b %i', 'bgz %i', 'blz %i', 'bnz %i', 'bv %i', 'lbrk %i', 'bioz %i']);
/** Names MAME gives no meaning, but which the firmware's programs use. */
const PROVEN = new Set(['bioz %i', 'zmac']);
/** Instruction slots one access of the delay memory takes (measured on a unit). */
export const DELAY_SLOTS = 14;

export const ENDING_HELP = `A program must end with these five instructions, or the unit cannot read coefficients any more:
    bioz @end
    lacc c(ff)
    lcaa
    lpc c*
    end: idle`;

/**
 * The slots that the firmware counts as read when it looks through a program (fw303.asm rm_word): c(xx), and c* after an lcak, up to the
 * first branch. It leaves out its writes to every other one.
 * @param {number[]} prog instructions @returns {Set<number>}
 */
export function surelyRead(prog) {
  /** @type {Set<number>} */
  const out = new Set();
  /** @type {number|null} */
  let ca = null;
  for (const w of prog) {
    const x = decodeWord(w);
    const names = x?.ops.map((o) => o.text) ?? [];
    if (!x || names.some((n) => n === 'idle' || n === 'lcac %i' || (BRANCHES.has(n) && n !== 'lbrk %i'))) break;
    if (names[0] === 'lcak %i') ca = x.imm || null;
    else if (names[0] === 'rptk %i') ca = null;                 // what it repeats may move the pointer many times
    else if (x.c) {
      const read = names.some((n) => n.includes('%c') && n !== 'sacc %c' && n !== 'smhc %c');
      const slot = x.c.direct ?? ca;
      if (read && slot !== null && slot !== HOST_SLOT) out.add(slot);
      if (x.c.inc) ca = read && ca !== null ? (ca + 1) & 0xFF || null : null;
      if (names.includes('lcaa')) ca = null;
    }
  }
  return out;
}

/**
 * @param {ArrayLike<number>} words  st0, st1, instructions
 * @param {number[]} [lines]         source line of each word
 * @returns {CheckResult}
 */
export function checkProgram(words, lines = []) {
  /** @type {Finding[]} */
  const errors = [];
  /** @type {Finding[]} */
  const warnings = [];
  const prog = Array.from(words).slice(2);
  while (prog.length && prog[prog.length - 1] === 0) prog.pop();
  /** @param {Finding[]} list @param {string} code @param {string} message @param {number} [index] */
  const say = (list, code, message, index) => {
    /** @type {Finding} */
    const f = { code, message: index === undefined ? message : `instruction ${hex(index)} (${text(index)}): ${message}` };
    if (index !== undefined) { f.index = index; if (lines[index + 2]) f.line = lines[index + 2]; }
    list.push(f);
  };
  const text = (/** @type {number} */ i) => { try { return disassembleWord(prog[i]); } catch { return hex(prog[i], 6); } };

  if (words.length < 3) say(errors, 'empty', 'there is no program');
  if (words[0] !== ST0_BOARD) {
    say(warnings, 'st0', `the first line should be "st0 diri plri diro plro sel m=2", which matches how the chip is wired; it is 0x${hex(words[0] ?? 0, 6)}`);
  }
  if (words[1] !== ST1_USUAL) say(warnings, 'st1', `the second line is usually "st1 movm"; other settings are untested on this unit (it is 0x${hex(words[1] ?? 0, 6)})`);
  if (prog.length > MAX_INSTRUCTIONS) say(errors, 'too-long', `${prog.length} instructions: the chip runs at most ${MAX_INSTRUCTIONS} a sample`);

  // the ending
  const idle = prog.length - 1;
  const bioz = idle - 4;
  const ending = bioz >= 0 && prog[idle] === WORD.idle && prog[idle - 1] === WORD.lpc && prog[idle - 2] === WORD.lcaa
    && prog[idle - 3] === WORD.lacc && (prog[bioz] & 0xFFFF00) === (encodeWord('bioz 00') & 0xFFFF00);
  if (!ending) {
    say(errors, 'ending', ENDING_HELP, idle >= 0 ? idle : undefined);
  } else if ((prog[bioz] & 0xFF) !== idle) {
    say(errors, 'bioz', `it must branch to the program's idle, ${hex(idle)}: with another target the chip never waits for the next sample`, bioz);
  }
  const body = Math.max(0, ending ? bioz : idle - 4);        // with a bad ending its last lines say nothing more

  // instruction by instruction, in program order (a branch does not change what is found)
  /** @type {Set<number>} */
  const reads = new Set();
  /** @type {Set<number>} */
  const stores = new Set();
  /** @type {Set<number>} slots whose value is used */
  const used = new Set();
  /** @type {number|null} */
  let ca = 0;                       // the c* pointer: 0 at the start of every sample
  let extra = 0;                    // cycles added by rptk
  /** @type {{at: number, name: string}[]} */
  const delay = [];
  /** A plain `lacc c(xx)` with another value going into A right after it, or the ending. @param {number} i */
  const isDummy = (i) => {
    if (decodeWord(prog[i])?.ops.map((o) => o.text).join() !== 'lacc %c') return false;
    return i + 1 === body || /^lac[cd] /.test(decodeWord(prog[i + 1])?.ops[0]?.text ?? '');
  };
  prog.forEach((w, i) => {
    const x = decodeWord(w);
    if (!x) { say(errors, 'illegal', 'this is no TMS57002 instruction', i); return; }
    const names = x.ops.map((o) => o.text);
    if (i >= body) return;          // the ending
    for (const o of x.ops) {
      if (!o.known && !PROVEN.has(o.text)) say(warnings, 'unknown', `what ${o.text.split(' ')[0]} does is not documented`, i);
    }
    if (names.includes('idle') && i !== idle) say(errors, 'idle', 'there can be only one idle, at the end', i);
    if (names.some((n) => n.startsWith('lpc') || n.startsWith('lpd'))) say(errors, 'host', 'only the ending may send data to the 8051', i);
    for (const n of names) {
      if (!BRANCHES.has(n)) continue;
      if (n === 'bioz %i') say(errors, 'bioz', 'only the ending may use bioz', i);
      else if (n === 'lbrk %i') continue;
      else if (x.imm > body) say(errors, 'branch', `it goes past the host read at ${hex(body)}: branch to ${hex(body)} at most`, i);
      else if (x.imm <= i) say(errors, 'loop', 'it goes backwards: a loop can keep the program from ending in time, and the unit from answering', i);
    }
    if (names[0] === 'rptk %i') extra += x.imm;
    if (names.some((n) => n.includes('%c'))) {
      const slot = x.c.direct ?? ca;
      const stored = names.some((n) => n === 'sacc %c' || n === 'smhc %c');
      const read = names.some((n) => n.includes('%c') && n !== 'sacc %c' && n !== 'smhc %c');
      if (slot === null) say(warnings, 'pointer', 'the address in c* is computed while it runs: the slots it uses are not checked', i);
      else {
        if (slot === HOST_SLOT) say(errors, 'host-slot', 'c(ff) belongs to the host read', i);
        else {
          if (read) reads.add(slot);
          if (read && !isDummy(i)) used.add(slot);
          if (stored) stores.add(slot);
        }
        if (x.c.inc) ca = (slot + 1) & 0xFF;
      }
    }
    if (names.includes('lcak %i')) ca = x.imm;
    if (names.includes('lcaa') || names.includes('lcac %i')) ca = null;
    for (const n of names) if (/^(wre|rde|srbd)/.test(n)) delay.push({ at: i + extra, name: n.split(' ')[0] });
    // a product is ready two instructions later
    if (names.some((n) => /^(mpyu?|mac[su]?|ampy|amac) /.test(n)) && i + 1 < body) {
      const next = decodeWord(prog[i + 1]);
      if (next?.ops.some((o) => /,m$|^dom|^smhc|^smhd|^slm|^smld/.test(o.text))) {
        say(warnings, 'early', 'it reads the product of the multiply before last: the one just above is ready only one instruction later', i + 1);
      }
    }
  });
  if (prog.length + extra > MAX_INSTRUCTIONS && prog.length <= MAX_INSTRUCTIONS) {
    say(errors, 'too-long', `${prog.length} instructions and ${extra} repeats: the chip has time for ${MAX_INSTRUCTIONS} a sample`);
  }

  // delay memory: an access needs its time before the next one, and before its answer is picked up (also across samples)
  const total = prog.length + extra;
  delay.forEach((a, k) => {
    if (a.name === 'srbd') return;
    const b = delay[(k + 1) % delay.length];
    const gap = k + 1 < delay.length ? b.at - a.at : b.at + total - a.at;
    if (gap < DELAY_SLOTS) {
      say(warnings, 'delay', `${a.name} is followed by ${b.name} after ${gap} instructions: the delay memory needs about ${DELAY_SLOTS}`);
    }
  });
  if (!errors.length && !reads.size) say(warnings, 'no-slots', 'the program reads no coefficient: nothing can control it');

  const sorted = (/** @type {Iterable<number>} */ s) => [...s].sort((a, b) => a - b);
  return { errors, warnings, instructions: prog.length, reads: sorted(reads), sure: sorted(surelyRead(prog)), states: sorted([...reads].filter((k) => stores.has(k))),
    dummies: sorted([...reads].filter((k) => !used.has(k) && !stores.has(k))) };
}
