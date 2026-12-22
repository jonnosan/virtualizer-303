// @ts-check
/**
 * Program packages: a DSP program with its name, starting values and controls in one JSON file.
 * The format is described in docs/dsp-program-format.md.
 *
 * All texts of a package come from whoever made it: show them with textContent, never as HTML.
 */
import { AsmError, MAX_INSTRUCTIONS, PROGRAM_WORDS, assemble, disassembleProgram, hex } from './asm.js';
import { KINDS, toWord } from './coef.js';
import { checkProgram } from './check.js';
import { ACCENT_VELOCITY, FIRMWARE_NOTE_SLOTS, HOST_SLOT, POWER_ON, LIVE_SLOTS, POWER_ON_SLOTS, firmwarePitch, firmwareWrites } from './firmware.js';

export const FORMAT = 'virtualizer-303/dsp-program';
export const VERSION = 1;

/** @typedef {import('./check.js').Finding} Finding */

/**
 * @typedef {object} Control
 * @property {string} id
 * @property {string} label
 * @property {number} slot
 * @property {string} curve       a kind of coef.js, or 'switch'
 * @property {number} min
 * @property {number} max
 * @property {number} default
 * @property {number} scale
 * @property {string} help
 * @property {[number, number]} [ends]  switch: the words for off and on
 */

/** @typedef {'pitch'|'pitchJump'|'gate'|'velocity'|'gateVelocity'|'trigger'|'accent'} NoteRole */

/**
 * @typedef {object} Compiled
 * @property {string} name
 * @property {string} author
 * @property {string} notes
 * @property {string} source                    the source text (made from the words if the package has none)
 * @property {number[]} words                   st0, st1, instructions
 * @property {number[]} lines                   source line of each word
 * @property {import('./check.js').CheckResult} check
 * @property {Map<number, number>} start        slot -> starting word, for every slot the program uses
 * @property {number[]} missing                 slots the firmware writes and the program does not read: builds without program 5 write them all the
 *   same, and each such write spoils the next one
 * @property {number[]} missingAtPowerOn        the same for the further slots it writes when the program starts at power-on
 * @property {Control[]} controls
 * @property {Partial<Record<NoteRole, number[]>>} midi
 * @property {boolean} firmwareNotes            true: MIDI notes and the sequencer play it without this page
 * @property {Finding[]} errors                 not empty: do not upload
 * @property {Finding[]} warnings
 */

const LIMITS = { name: 60, author: 60, notes: 4000, label: 24, help: 200, source: 65536, controls: 64 };
/** @type {NoteRole[]} */
const ROLES = ['pitch', 'pitchJump', 'gate', 'velocity', 'gateVelocity', 'trigger', 'accent'];
const TOP_KEYS = new Set(['format', 'version', 'name', 'author', 'notes', 'source', 'words', 'coefs', 'controls', 'midi']);

/** A slot written as 20 (decimal number), "0x14" or "c(14)". @param {unknown} s @returns {number} */
export function parseSlot(s) {
  const m = typeof s === 'string' ? /^(?:0x([0-9a-f]{1,2})|c\(([0-9a-f]{2})\))$/i.exec(s.trim()) : null;
  const n = m ? parseInt(m[1] ?? m[2], 16) : s;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 0xFE) {
    throw new Error(`${JSON.stringify(s)} is no slot: write "0x14" or "c(14)", from 0x00 to 0xfe`);
  }
  return n;
}

/** A starting value: a number (fraction) or {kind: number, scale: number}. @param {unknown} v @returns {number} the word */
export function parseValue(v) {
  if (typeof v === 'number') return toWord('linear', v);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${JSON.stringify(v)} is no value: write 0.5 or {"hz": 800}`);
  const { scale, ...rest } = /** @type {Record<string, any>} */ (v);
  const keys = Object.keys(rest);
  if (keys.length !== 1) throw new Error(`${JSON.stringify(v)}: one kind of value, plus "scale" if needed`);
  let x = rest[keys[0]];
  if (keys[0] === 'raw' && typeof x === 'string') {
    if (!/^0x[0-9a-f]{1,8}$/i.test(x)) throw new Error(`raw: "${x}" is not like "0x7fffffff"`);
    x = parseInt(x, 16);
  }
  return toWord(keys[0], x, scale ?? 1);
}

/** @param {unknown} v @param {number} max @param {string} what @param {boolean} [needed] */
function str(v, max, what, needed = false) {
  if (v === undefined && !needed) return '';
  if (typeof v !== 'string') throw new Error(`${what} must be a text`);
  if (needed && !v.trim()) throw new Error(`${what} is missing`);
  if (v.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return v;
}

/** @param {any} c @returns {Control} */
function parseControl(c) {
  if (!c || typeof c !== 'object') throw new Error('not an object');
  const id = str(c.id, 40, 'id', true);
  const slot = parseSlot(c.slot);
  const curve = str(c.curve ?? 'linear', 20, 'curve');
  const base = { id, label: str(c.label ?? id, LIMITS.label, 'label'), slot, curve, help: str(c.help, LIMITS.help, 'help') };
  if (curve === 'switch') {
    const on = c.default === true || c.default === 1;
    if (!on && ![undefined, false, 0].includes(c.default)) throw new Error('a switch starts at false or true');
    return { ...base, min: 0, max: 1, default: on ? 1 : 0, scale: 1, ends: [parseValue(c.off ?? 0), parseValue(c.on ?? 1)] };
  }
  if (!Object.hasOwn(KINDS, curve)) throw new Error(`no curve "${curve}" (known: switch, ${Object.keys(KINDS).join(', ')})`);
  const min = c.min ?? (curve === 'linear' ? 0 : undefined);
  const max = c.max ?? (curve === 'linear' ? 1 : undefined);
  const def = c.default ?? min;
  if (![min, max, def].every(Number.isFinite)) throw new Error('min, max and default must be numbers');
  if (!(min < max)) throw new Error('min must be below max');
  if (def < min || def > max) throw new Error(`the default ${def} is outside ${min} to ${max}`);
  if (KINDS[curve].travel === 'exponential' && min <= 0 && !(curve === 'riseMs' && min === 0)) throw new Error(`min must be above 0 for ${curve}`);
  const scale = c.scale ?? 1;
  if (!Number.isFinite(scale)) throw new Error('scale must be a number');
  for (const v of [min, max]) toWord(curve, v, scale);          // throws when it does not fit a coefficient
  return { ...base, min, max, default: def, scale };
}

/** The coefficient word of a control at a value (in the control's unit). @param {Control} c @param {number} value */
export function controlWord(c, value) {
  if (c.ends) return c.ends[value ? 1 : 0];
  return toWord(c.curve, Math.min(c.max, Math.max(c.min, value)), c.scale);
}

/** exponential travel from 0 (riseMs): the bottom of the knob is 0, the rest starts here */
const FLOOR = 0.1;

/** The value of a control with its knob at `position` (0-1). @param {Control} c @param {number} position */
export function controlValue(c, position) {
  const p = Math.min(1, Math.max(0, position));
  if (c.ends) return p >= 0.5 ? 1 : 0;
  if (KINDS[c.curve].travel === 'linear') return c.min + p * (c.max - c.min);
  if (p === 0) return c.min;
  const low = c.min > 0 ? c.min : Math.min(FLOOR, c.max / 10);
  return p === 1 ? c.max : low * (c.max / low) ** p;
}

/** Where the knob stands (0-1) for a value: the inverse of controlValue. @param {Control} c @param {number} value */
export function controlPosition(c, value) {
  if (c.ends) return value ? 1 : 0;
  const v = Math.min(c.max, Math.max(c.min, value));
  if (KINDS[c.curve].travel === 'linear') return (v - c.min) / (c.max - c.min);
  const low = c.min > 0 ? c.min : Math.min(FLOOR, c.max / 10);
  return v <= low ? 0 : Math.log(v / low) / Math.log(c.max / low);
}

/** @param {any} m @returns {Partial<Record<NoteRole, number[]>>} */
function parseMidi(m) {
  /** @type {Partial<Record<NoteRole, number[]>>} */
  const out = {};
  if (m === undefined || m === null) return out;
  if (typeof m !== 'object' || Array.isArray(m)) throw new Error('must be an object');
  for (const [k, v] of Object.entries(m)) {
    if (!ROLES.includes(/** @type {NoteRole} */ (k))) throw new Error(`no role "${k}" (known: ${ROLES.join(', ')})`);
    out[/** @type {NoteRole} */ (k)] = (Array.isArray(v) ? v : [v]).map(parseSlot);
  }
  return out;
}

/**
 * Check and compile a package. Never throws: everything wrong is in `errors`.
 * @param {any} pkg  the parsed JSON
 * @returns {Compiled}
 */
export function compilePackage(pkg) {
  /** @type {Finding[]} */
  const errors = [];
  /** @type {Finding[]} */
  const warnings = [];
  const p = pkg && typeof pkg === 'object' && !Array.isArray(pkg) ? pkg : {};
  /** @template T @param {string} code @param {string} where @param {() => T} fn @param {T} other @returns {T} */
  const attempt = (code, where, fn, other) => {
    try { return fn(); } catch (e) {
      errors.push({ code, message: `${where}: ${/** @type {Error} */ (e).message}` });
      return other;
    }
  };
  if (p.format !== FORMAT) errors.push({ code: 'format', message: `this is no program package: "format" must be "${FORMAT}"` });
  else if (p.version !== VERSION) errors.push({ code: 'version', message: `package version ${JSON.stringify(p.version)}: this page knows version ${VERSION}` });
  for (const k of Object.keys(p)) if (!TOP_KEYS.has(k)) warnings.push({ code: 'field', message: `the field ${JSON.stringify(k)} is not used` });

  const name = attempt('name', 'name', () => str(p.name, LIMITS.name, 'the name', true), 'untitled');
  const author = attempt('author', 'author', () => str(p.author, LIMITS.author, 'the author'), '');
  const notes = attempt('notes', 'notes', () => str(Array.isArray(p.notes) ? p.notes.join('\n') : p.notes, LIMITS.notes, 'the text'), '');

  // the program
  let source = attempt('source', 'source', () => str(Array.isArray(p.source) ? p.source.join('\n') : p.source, LIMITS.source, 'the source'), '');
  /** @type {number[]} */
  let words = [];
  /** @type {number[]} */
  let lines = [];
  const given = p.words === undefined ? null : attempt('words', 'words', () => {
    if (!Array.isArray(p.words) || p.words.length > PROGRAM_WORDS) throw new Error(`a list of at most ${PROGRAM_WORDS} words`);
    return p.words.map((/** @type {unknown} */ w, /** @type {number} */ i) => {
      const n = typeof w === 'string' && /^(0x)?[0-9a-f]{6}$/i.test(w) ? parseInt(w, 16) : w;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 0xFFFFFF) throw new Error(`word ${i} is not like "0288a2"`);
      return n;
    });
  }, null);
  let assembled = false;
  if (source.trim()) {
    try {
      const a = assemble(source);
      ({ words, lines } = a);
      assembled = true;
      if (!a.setup) {
        errors.push({ code: 'setup', message: 'a program starts with the two setup lines "st0 diri plri diro plro sel m=2" and "st1 movm", and has no others' });
      }
    } catch (e) {
      if (!(e instanceof AsmError)) throw e;
      errors.push(...e.problems.map((x) => ({ code: 'syntax', ...x })));
    }
    if (assembled && given) {
      const trim = (/** @type {number[]} */ w) => { const a = [...w]; while (a.length && !a[a.length - 1]) a.pop(); return a.join(); };
      if (trim(given) !== trim(words)) errors.push({ code: 'mismatch', message: 'the words are not what the source text assembles to: remove one of them' });
    }
  } else if (given) {
    words = given;
    assembled = true;
    try { source = disassembleProgram(words); } catch { /* the check names the bad word */ }
  } else if (!errors.some((e) => e.code === 'source' || e.code === 'words')) {
    errors.push({ code: 'source', message: 'the package has neither a source text nor words' });
  }
  const check = checkProgram(assembled ? words : [], lines);
  if (assembled) { errors.push(...check.errors); warnings.push(...check.warnings); }
  const reads = new Set(check.reads);

  // starting values: 0 for every slot the program uses, then the package's, then the controls' defaults
  /** @type {Map<number, number>} */
  const start = new Map(check.reads.filter((k) => !check.dummies.includes(k)).map((k) => [k, 0]));
  const lost = (/** @type {string} */ what, /** @type {number} */ slot) => {
    if (assembled && !reads.has(slot)) warnings.push({ code: 'unread', message: `${what}: the program never reads c(${hex(slot)}), so a value there does nothing` });
    return reads.has(slot);
  };
  const coefs = p.coefs ?? {};
  if (typeof coefs !== 'object' || Array.isArray(coefs)) errors.push({ code: 'coefs', message: 'coefs must be an object: slot -> value' });
  else {
    /** @type {Set<number>} */
    const seen = new Set();
    for (const [k, v] of Object.entries(coefs)) {
      attempt('coefs', `coefs ${k}`, () => {
        const slot = parseSlot(k);
        const word = parseValue(v);
        if (seen.has(slot)) throw new Error('this slot is given twice');
        seen.add(slot);
        if (lost(`coefs ${k}`, slot)) start.set(slot, word);
      }, undefined);
    }
  }
  /** @type {Control[]} */
  const controls = [];
  const list = p.controls ?? [];
  if (!Array.isArray(list) || list.length > LIMITS.controls) errors.push({ code: 'controls', message: `controls must be a list of at most ${LIMITS.controls}` });
  else {
    list.forEach((c, i) => attempt('controls', `control ${i + 1} (${typeof c?.id === 'string' ? c.id.slice(0, 40) : '?'})`, () => {
      const x = parseControl(c);
      if (controls.some((y) => y.id === x.id)) throw new Error('another control has the same id');
      if (controls.some((y) => y.slot === x.slot)) throw new Error(`another control has the same slot, c(${hex(x.slot)})`);
      controls.push(x);
      if (lost(`control ${x.id}`, x.slot)) start.set(x.slot, controlWord(x, x.default));
      if (check.states.includes(x.slot)) warnings.push({ code: 'state', message: `control ${x.id}: the program itself writes c(${hex(x.slot)}), so the setting does not last` });
    }, undefined));
  }
  const midi = attempt('midi', 'midi', () => parseMidi(p.midi), {});
  for (const [role, slots] of Object.entries(midi)) slots.forEach((s) => lost(`midi ${role}`, s));
  const firmwareNotes = Object.keys(midi).length > 0 && Object.entries(midi).every(([role, slots]) =>
    slots.every((s) => (/** @type {Record<string, number[]>} */ (FIRMWARE_NOTE_SLOTS))[role]?.includes(s)));
  const missing = assembled && !errors.length ? LIVE_SLOTS.filter((s) => !reads.has(s)) : [];
  const missingAtPowerOn = assembled && !errors.length ? POWER_ON_SLOTS.filter((s) => !reads.has(s) && !LIVE_SLOTS.includes(s)) : [];
  const names = (/** @type {number[]} */ slots) => slots.map((s) => `c(${hex(s)})`).join(' ');
  if (missing.length) {
    warnings.push({ code: 'missing', message: `on notes and controllers the firmware writes ${names(missing)}, which the program does not read. `
      + 'In a unit with an earlier build of the firmware each such write spoils the next one, so a pitch, a level or the filter can get a wrong value, even full scale. Read each of them once a sample: a lacc before the bioz is enough' });
  }
  if (missingAtPowerOn.length) {
    warnings.push({ code: 'missing-at-power-on', message: `to start at power-on in a unit with an earlier build it must also read ${names(missingAtPowerOn)}: the firmware writes them then` });
  }
  const late = assembled && !errors.length ? LIVE_SLOTS.filter((s) => reads.has(s) && !check.sure.includes(s)) : [];
  if (late.length) {
    warnings.push({ code: 'late', message: `the program reads ${names(late)} only behind a branch, or through a pointer that is not set by an lcak just before. `
      + 'Later builds of the firmware cannot count on that and do not write them, so notes or controllers do nothing there. Read them before the first branch' });
  }
  return { name, author, notes, source, words, lines, check, start, missing, missingAtPowerOn, controls, midi, firmwareNotes, errors, warnings };
}

/**
 * Read a package file.
 * @param {string} text
 * @returns {any} the package, for compilePackage
 */
export function parsePackage(text) {
  try { return JSON.parse(text); } catch (e) {
    throw new Error(`this file is no JSON: ${/** @type {Error} */ (e).message}`);
  }
}

/** A package as a file: long texts become lists of lines, so that a change is easy to see. @param {any} pkg */
export function packageToJson(pkg) {
  const lines = (/** @type {any} */ t) => (typeof t === 'string' && t.includes('\n') ? t.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n') : t);
  return JSON.stringify({ ...pkg, notes: lines(pkg.notes), source: lines(pkg.source) }, null, 2) + '\n';
}

/**
 * The source text with a plain read of each slot, put before the ending. @param {string} source @param {number[]} slots
 * @returns {string} unchanged if it has no `bioz` line
 */
export function addReads(source, slots) {
  const lines = source.split('\n');
  const at = lines.findLastIndex((l) => /^\s*([a-z_]\w*:\s*)?bioz\b/i.test(l));
  if (at < 0 || !slots.length) return source;
  // a target given as a number moves along
  lines[at] = lines[at].replace(/(bioz\s+)([0-9a-f]{2})\b/i, (_, a, n) => a + hex(parseInt(n, 16) + slots.length));
  lines.splice(at, 0, '# ---- slots the firmware writes and this program does not use: read, or in earlier builds each write to one would spoil the next',
    ...slots.map((s) => `lacc c(${hex(s)})`), '');
  return lines.join('\n');
}

/** A new, empty package around a source text. @param {string} name @param {string} source */
export const newPackage = (name, source) => ({ format: FORMAT, version: VERSION, name, author: '', notes: '', source, coefs: {}, controls: [], midi: {} });

/**
 * What the firmware itself writes to the program's slots, for the editor: `slot` -> the events. Slots it leaves alone are absent.
 * @param {Compiled} c
 */
export function firmwareEffects(c) {
  return c.check.reads.filter((slot) => !c.check.dummies.includes(slot)).map((slot) => ({ slot, writes: firmwareWrites(slot) })).filter((x) => x.writes.length);
}

/**
 * Slots that start differently when the unit loads the program by itself at power-on (the firmware then writes the 303 voice's
 * values, not the package's).
 * @param {Compiled} c
 * @returns {{slot: number, wanted: number, powerOn: number}[]}
 */
export function powerOnDifferences(c) {
  return [...c.start].map(([slot, wanted]) => ({ slot, wanted, powerOn: POWER_ON.get(slot) ?? 0 })).filter((x) => x.wanted !== x.powerOn);
}

/**
 * The coefficient writes of a note, for a program whose note slots are not the firmware's.
 * @param {Compiled} c
 * @param {{on: boolean, note: number, velocity?: number, legato?: boolean}} event  legato: a note is already held
 * @returns {{slot: number, word: number}[]} in the order to write them
 */
export function noteWrites(c, { on, note, velocity = 0, legato = false }) {
  /** @type {{slot: number, word: number}[]} */
  const out = [];
  const put = (/** @type {NoteRole} */ role, /** @type {number} */ word) => { for (const slot of c.midi[role] ?? []) out.push({ slot, word }); };
  const level = ((velocity & 0x7F) * 0x1000000 + 0xFFFFFF) >>> 0;
  if (on) {
    put('pitch', firmwarePitch(note));
    if (!legato) put('pitchJump', firmwarePitch(note));
    if (!legato) put('trigger', 0x7FFFFFFF);
    put('velocity', level);
  }
  put('gateVelocity', on ? level : 0);
  put('gate', on ? 0x7FFFFFFF : 0);
  put('accent', on && velocity >= ACCENT_VELOCITY ? 0x7FFFFFFF : 0);
  return out;
}

export { HOST_SLOT, MAX_INSTRUCTIONS };
