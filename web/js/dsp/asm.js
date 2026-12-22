// @ts-check
/**
 * TMS57002 assembler and disassembler: the same language and the same words as the firmware's `tms57002asm.py`.
 *
 * One instruction word a line; `#` starts a comment:
 *
 *     mac d*+,c*+ ; add c(05),a     # an arithmetic half and a store / mode half, either may be absent
 *     bioz 1f                       # a branch: the instruction's number in hex
 *     nop
 *     st0 diri plri diro plro sel m=2      # the two setup words that start a program
 *     st1 movm
 *
 * A line may end with `{mem=0x123}` to force the 11-bit operand field. Added to the Python version: labels
 * (`end: idle`, used as `bioz @end`), upper case, free spacing, and errors that name the line and what is wrong.
 *
 * A word is 24 bits: 23-18 the category-1 code, 17-11 the category-2 code, 10-0 the memory operand; or 0x3F in 23-18 for
 * category 3, with the code in 17-11 and an immediate in 7-0.
 */
import { BY_TEXT, OPS, opByCode } from './optable.js';

/** Words of a full program: ST0, ST1 and 256 instructions. */
export const MAX_INSTRUCTIONS = 256;
export const PROGRAM_WORDS = MAX_INSTRUCTIONS + 2;
export const PROGRAM_BYTES = PROGRAM_WORDS * 3;

/** @typedef {[name: string, low: number, bits: number]} Field */
/** @type {Field[]} */
export const ST0_FIELDS = [['incs', 0, 1], ['diri', 1, 1], ['fi', 2, 1], ['sim', 3, 1], ['plri', 5, 1], ['pbci', 6, 1],
  ['diro', 7, 1], ['fo', 8, 1], ['som', 9, 2], ['plro', 11, 1], ['pbco', 12, 1], ['cns', 13, 1], ['word', 14, 1],
  ['sel', 15, 1], ['m', 16, 2], ['sram', 21, 1]];
/** @type {Field[]} */
export const ST1_FIELDS = [['aov', 0, 1], ['sfai', 1, 1], ['sfao', 2, 1], ['aovm', 3, 1], ['movm', 5, 1], ['mov', 6, 1],
  ['sfma', 7, 2], ['sfmo', 11, 2], ['rnd', 15, 3], ['crm', 18, 2], ['dbp', 20, 1], ['cas', 21, 1]];

/**
 * @typedef {object} Problem
 * @property {string} message
 * @property {number} [line]   1-based source line
 * @property {number} [index]  instruction number (0 = the first after st0, st1)
 */

/** Everything wrong with a source text: `problems` has one entry per bad line, `message` all of them as text. */
export class AsmError extends Error {
  /** @param {Problem[]} problems */
  constructor(problems) {
    super(problems.map((p) => (p.line ? `line ${p.line}: ` : '') + p.message).join('\n'));
    this.name = 'AsmError';
    this.problems = problems;
  }
}

/** @param {number} v @param {number} [n] */
export const hex = (v, n = 2) => v.toString(16).padStart(n, '0');

/**
 * @typedef {{direct?: number, inc?: boolean}} Operand   d(xx) / c(xx): direct; d* / c*: neither; d*+ / c*+: inc
 */

/** @param {string} s @returns {Operand} */
function operand(s) {
  const m = /\(([0-9a-f]{2})\)/.exec(s);
  return m ? { direct: parseInt(m[1], 16) } : { inc: s.endsWith('+') };
}

/**
 * The 11-bit operand field.
 * @param {Operand|null} d
 * @param {Operand|null} c
 */
function memField(d, c) {
  if (c && c.direct !== undefined) {
    if (d && d.direct !== undefined) {
      throw new Error(`d(${hex(d.direct)}) and c(${hex(c.direct)}) in one instruction: only one operand can have an address, ` +
        'the other must be d* or c* (set by lirk / lcak)');
    }
    return 0x500 | c.direct | (d?.inc ? 0x200 : 0);
  }
  if (d && d.direct !== undefined) return 0x100 | d.direct | (c?.inc ? 0x200 : 0);
  return (d?.inc ? 0x80 : 0) | (c?.inc ? 0x200 : 0);
}

/** The instruction names, for the "did you mean" of an unknown one. */
const NAMES = new Map();
for (const o of OPS) {
  const n = o.text.split(' ')[0];
  NAMES.set(n, [...(NAMES.get(n) ?? []), o.text]);
}

/** @param {string} text */
function unknown(text) {
  const name = text.split(/[ (]/)[0];
  const forms = NAMES.get(name);
  if (forms) {
    const show = forms.map((/** @type {string} */ f) => f.replace(/%d/g, 'd(xx)').replace(/%c/g, 'c(xx)').replace(/%i/g, 'xx'));
    return new Error(`"${text}": ${name} is written ${show.slice(0, 6).join(' | ')}${show.length > 6 ? ' ...' : ''} ` +
      '(xx = two hex digits)');
  }
  return new Error(`unknown instruction "${text}"`);
}

/**
 * One half of an instruction.
 * @param {string} text
 * @param {(name: string) => number} label
 */
function parsePart(text, label) {
  /** @type {string[]} */
  const mem = [];
  const t = text.replace(/\b([dc])(\([0-9a-f]{2}\)|\*\+?)/g, (all, kind) => { mem.push(all); return '%' + kind; });
  let op = BY_TEXT.get(t);
  let imm = 0;
  if (!op) {
    const m = /^(.* )(?:(?:0x)?([0-9a-f]{1,2})|@(\w+))$/.exec(t);
    op = m ? BY_TEXT.get(m[1] + '%i') : undefined;
    if (!m || !op) throw unknown(text);
    imm = m[3] === undefined ? parseInt(m[2], 16) : label(m[3]);
  }
  return { op, mem, imm };
}

/**
 * One instruction (no comment, no label) as a 24-bit word.
 * @param {string} source
 * @param {(name: string) => number} [label]  the instruction number of an `@name`
 */
export function encodeWord(source, label = (n) => { throw new Error(`no label "${n}"`); }) {
  let text = source.toLowerCase().trim();
  /** @type {number|null} */
  let forced = null;
  const m = /\{mem=(0x[0-9a-f]+|\d+)\}\s*$/.exec(text);
  if (m) {
    forced = Number(m[1]);
    if (forced > 0x7FF) throw new Error(`{mem=${m[1]}}: the operand field has 11 bits`);
    text = text.slice(0, m.index).trim();
  }
  text = text.replace(/\s+/g, ' ').replace(/ ?([,()]) ?/g, '$1').replace(/([a-z])([dc]\*)/g, '$1 $2');
  if (text === '' || text === 'nop') return forced ?? 0;
  /** @type {number[]} */
  const code = [];
  /** @type {{d: Operand|null, c: Operand|null}} */
  const operands = { d: null, c: null };
  /** @type {{d: string, c: string}} */
  const seen = { d: '', c: '' };
  const halves = text.split(';').map((s) => s.trim());
  for (const half of halves) {
    if (half === '') throw new Error('nothing on one side of the ";"');
    const { op, mem, imm } = parsePart(half, label);
    if (op.cat === 3) {
      if (halves.length > 1) throw new Error(`"${half}" takes the whole word: nothing can share it`);
      const low = op.text.includes('%i') ? ((forced ?? 0) & 0x700) | imm : forced ?? 0;
      return ((0x3F << 18) | (op.op << 11) | low) >>> 0;
    }
    if (code[op.cat] !== undefined) {
      throw new Error(op.cat === 1 ? 'two arithmetic instructions in one word: a word has one, plus one store or mode change'
        : 'two store / mode instructions in one word: a word has one, plus one arithmetic instruction');
    }
    code[op.cat] = op.op;
    for (const s of mem) {
      const kind = /** @type {'d'|'c'} */ (s[0]);
      if (seen[kind] && seen[kind] !== s) {
        throw new Error(`${seen[kind]} and ${s} in one instruction: both halves share one ${kind} operand`);
      }
      seen[kind] = s;
      operands[kind] = operand(s);
    }
  }
  const mem = forced ?? memField(operands.d, operands.c);
  return (((code[1] ?? 0) << 18) | ((code[2] ?? 0) << 11) | mem) >>> 0;
}

/**
 * @param {string} text @param {Field[]} fields @param {string} which
 */
function setupWord(text, fields, which) {
  let v = 0;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    if (/^0x[0-9a-f]{1,6}$/.test(tok)) return parseInt(tok, 16);
    const [name, val] = tok.split('=');
    const f = fields.find((x) => x[0] === name);
    if (!f) throw new Error(`${which} has no field "${name}" (it has ${fields.map((x) => x[0]).join(' ')})`);
    const n = val === undefined ? 1 : Number(val);
    if (!Number.isInteger(n) || n < 0 || n >= 1 << f[2]) throw new Error(`${name}=${val}: 0 to ${(1 << f[2]) - 1}`);
    v |= n << f[1];
  }
  return v >>> 0;
}

/**
 * Assemble a source text.
 * @param {string} source
 * @returns {{words: number[], lines: number[], labels: Map<string, number>, setup: boolean}}
 *   words: 24-bit words, st0 and st1 included; lines: the source line of each word; labels: name -> instruction number;
 *   setup: the text starts with st0 and st1, and has them nowhere else
 * @throws {AsmError} with every bad line
 */
export function assemble(source) {
  /** @type {{text: string, line: number}[]} */
  const items = [];
  /** @type {Problem[]} */
  const problems = [];
  /** @type {Map<string, number>} */
  const labels = new Map();
  let instructions = 0;
  let over = 0;                     // the line of the first instruction too many
  source.split(/\r\n|\r|\n/).forEach((raw, i) => {
    let text = raw.split('#')[0].trim();
    for (let m; (m = /^([a-z_]\w*)\s*:\s*/i.exec(text)); text = text.slice(m[0].length)) {
      const name = m[1].toLowerCase();
      if (labels.has(name)) problems.push({ line: i + 1, message: `label "${name}" is already used` });
      labels.set(name, instructions);
    }
    if (!text) return;
    items.push({ text, line: i + 1 });
    if (!/^st[01]\b/i.test(text) && ++instructions === MAX_INSTRUCTIONS + 1) over = i + 1;
  });
  if (over) problems.push({ line: over, message: `the program has ${instructions} instructions: the chip runs at most ${MAX_INSTRUCTIONS} a sample` });
  const lookup = (/** @type {string} */ name) => {
    const at = labels.get(name);
    if (at === undefined) throw new Error(`no label "${name}"`);
    return at & 0xFF;               // past 255 only in a program that is too long, which is an error of its own
  };
  /** @type {number[]} */
  const words = [];
  for (const { text, line } of items) {
    try {
      const m = /^(st0|st1)\b\s*(?:=\s*)?(.*)$/.exec(text.toLowerCase());
      words.push(m ? setupWord(m[2], m[1] === 'st0' ? ST0_FIELDS : ST1_FIELDS, m[1]) : encodeWord(text, lookup));
    } catch (e) {
      problems.push({ line, message: /** @type {Error} */ (e).message });
      words.push(0);
    }
  }
  if (problems.length) throw new AsmError(problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)));
  const setup = items.length >= 2 && items.every((x, i) => (i < 2 ? x.text.toLowerCase().startsWith(`st${i}`) : !/^st[01]\b/i.test(x.text)));
  return { words, lines: items.map((x) => x.line), labels, setup };
}

/**
 * What a word consists of. `null` for a word that is no instruction.
 * @param {number} w
 * @returns {{ops: import('./optable.js').Op[], imm: number, d: Operand, c: Operand}|null}
 */
export function decodeWord(w) {
  const mem = w & 0x7FF;
  const second = (w >>> 11) & 0x7F;
  if (w >>> 18 === 0x3F) {
    const op = opByCode(3, second);
    return op ? { ops: [op], imm: w & 0xFF, d: {}, c: {} } : null;
  }
  const ops = [];
  for (const [cat, code] of /** @type {[1|2, number][]} */ ([[1, w >>> 18], [2, second]])) {
    if (!code) continue;
    const op = opByCode(cat, code);
    if (!op) return null;
    ops.push(op);
  }
  /** @type {Operand} */
  const primary = mem & 0x100 ? { direct: mem & 0xFF } : { inc: !!(mem & 0x80) };
  const other = { inc: !!(mem & 0x200) };
  return { ops, imm: 0, d: mem & 0x400 ? other : primary, c: mem & 0x400 ? primary : other };
}

/** @param {string} kind @param {Operand} o */
const operandText = (kind, o) => (o.direct !== undefined ? `${kind}(${hex(o.direct)})` : `${kind}*${o.inc ? '+' : ''}`);

/**
 * One instruction word as text that assembles to the same word again (`{mem=...}` is added where the spelling alone would not).
 * @param {number} w
 */
export function disassembleWord(w) {
  const x = decodeWord(w);
  if (!x) throw new Error(`${hex(w, 6)} is no TMS57002 instruction`);
  const text = x.ops.map((o) => o.text.replace(/%d/g, operandText('d', x.d)).replace(/%c/g, operandText('c', x.c))
    .replace('%i', hex(x.imm))).join(' ; ') || 'nop';
  let same = false;
  try { same = encodeWord(text) === w; } catch { /* needs the forced field */ }
  return same ? text : `${text} {mem=0x${hex(w & 0x7FF, 3)}}`;
}

/** @param {number} w @param {Field[]} fields */
const setupText = (w, fields) => fields.map(([name, low, bits]) => {
  const v = (w >>> low) & ((1 << bits) - 1);
  return v ? (bits === 1 ? name : `${name}=${v}`) : '';
}).filter(Boolean).join(' ');

/**
 * A whole program (st0, st1, instructions) as source text. Setup bits without a name are kept by writing the word in hex.
 * @param {ArrayLike<number>} words
 */
export function disassembleProgram(words) {
  const setup = [ST0_FIELDS, ST1_FIELDS].map((f, i) => {
    const w = words[i] ?? 0;
    const text = setupText(w, f);
    return `st${i} ${setupWord(text, f, `st${i}`) === w ? text : `= 0x${hex(w, 6)}`}`.trim();
  });
  return [...setup, ...Array.from(words).slice(2).map(disassembleWord)].join('\n') + '\n';
}

/**
 * The bytes the unit loads: 3 a word, high byte first, filled up with zero words to `total` words.
 * @param {ArrayLike<number>} words
 * @param {number} [total]
 */
export function toBytes(words, total = words.length) {
  const out = new Uint8Array(total * 3);
  for (let i = 0; i < words.length; i++) out.set([words[i] >>> 16 & 0xFF, words[i] >>> 8 & 0xFF, words[i] & 0xFF], 3 * i);
  return out;
}

/** The words in 3-byte groups of `bytes`. @param {Uint8Array} bytes */
export function fromBytes(bytes) {
  const out = [];
  for (let i = 0; i + 2 < bytes.length; i += 3) out.push(bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2]);
  return out;
}
