// @ts-check
/**
 * Runs a DSP program on a unit with firmware 3.03, and puts the unit back as it was.
 *
 * Build 2 can load a program only from its EEPROM, where the 8 setups live. (Build 3 also takes one straight over SysEx, which is not
 * used here: this way works with every build.) So an upload borrows that space, and with it part of the stored program 5:
 *
 *   back up the EEPROM -> keep the backup in the browser -> write the program, read it back -> load it into the DSP ->
 *   starting values -> write the backup over it again, read it back -> drop the kept backup
 *
 * The program goes on running from the DSP's own memory. If anything breaks in between (a pulled cable, a closed tab), the kept
 * backup is found by pendingRepair() the next time and repair() writes it back. A program that fails after it was loaded is
 * replaced by the firmware's own again.
 *
 * The browser's storage is shared by all tabs and all units. So a job holds a lock against the other tabs, and a backup carries a
 * copy of the program that was going in: what lies in the unit then shows whether the backup belongs to it (belongs()).
 *
 * `unit` is a Unit of js/unit.js; used are peek(space, addr, n), poke(space, addr, bytes), eeload(words), romload() and
 * programChange(n), plus noteOn / noteOff for playing; readSound() and readSettings() are called when it has them, so that it
 * follows the changes made here. To store a program as the unit's program 5 see store.js. Do not save or load setups while an upload runs.
 */
import { PROGRAM_WORDS, disassembleWord, toBytes } from './asm.js';
import { bytesWord, wordBytes } from './coef.js';
import { EEPROM, RAM } from './firmware.js';
import { BASE as STORED, HEAD as STORED_HEAD, head as storedHead, parse as parseStored } from '../stored.js';
import { LAST_PROGRAM, USER_PROGRAM } from '../params.js';
import { freeLock, takeLock } from './locks.js';
import { compilePackage, controlWord, noteWrites } from './package.js';
import * as wire from '../wire.js';

const SPACE = { IRAM: 0, CODE: 1, EEPROM: 2, DSP: 3 };
const ID_ADDR = 0x30;
const ID_TEXT = 'DSP1000P fw 3.03';
/** Time the unit needs to read a program from its EEPROM: up to 220 ms, so the usual limit is too short. */
const EELOAD_TIMEOUT = 1500;

/** Keys of the browser storage. */
export const KEYS = { pending: 'virtualizer-303.dsp.pending', running: 'virtualizer-303.dsp.running', installed: 'virtualizer-303.dsp.installed',
  storing: 'virtualizer-303.dsp.storing' };

export const INSTALL_WARNING = 'The program will be stored in the unit and start by itself at every power-on. It takes the place of the ' +
  '8 setups: they are gone from the unit until you remove the program here. This page keeps a copy of them in this browser; save it as ' +
  'a file too. While the program is installed, do not store setups on the unit (STORE key, CC 117): that would damage the program. ' +
  'At power-on the unit fills the program\'s slots with the values of its own 303 voice, not with the ones of this package.';

/**
 * @typedef {'bad-program'|'wrong-firmware'|'pending-backup'|'no-storage'|'verify'|'no-answer'|'cancelled'|'needs-confirm'|'bad-backup'|'link'|
 *   'other-tab'|'other-unit'|'kept-backup'|'old-build'|'installed'|'stored-program'|'pending-program'} UploadCode
 */
export class UploadError extends Error {
  /**
   * @param {UploadCode} code
   * @param {string} message
   * @param {{needsRepair?: boolean, programLoaded?: boolean, cause?: unknown}} [more]
   */
  constructor(code, message, { needsRepair = false, programLoaded = false, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'UploadError';
    this.code = code;
    /** true: the setups are not back in the unit yet; the backup is kept, call repair() */
    this.needsRepair = needsRepair;
    /** true: the program that failed may still run on the unit's DSP; call returnToFirmware() */
    this.programLoaded = programLoaded;
  }
}

/**
 * @typedef {object} Backup
 * @property {1} v
 * @property {string} time      ISO date
 * @property {string} program   the program that was going in
 * @property {string} bytes     EEPROM 0x000-0x305, hex
 * @property {number} marker    EEPROM 0x3F8
 * @property {number} prog      the firmware's program number before the upload
 * @property {number} sum       checksum of the above bytes
 * @property {string} [image]   the program's own bytes for EEPROM 0x000-0x305, hex: tells whether a unit is the one this came from
 */

/** @typedef {{phase: 'check'|'backup'|'write'|'verify'|'load'|'values'|'restore'|'done', done: number, total: number, text: string}} Progress */
/** @typedef {(p: Progress) => void} OnProgress */
/** @typedef {{getItem(k: string): string|null, setItem(k: string, v: string): void, removeItem(k: string): void}} Store */
/**
 * @typedef {object} Options
 * @property {Store} [storage]      default: the browser's
 * @property {AbortSignal} [signal]
 * @property {string} [lock]        one name for all jobs that share a storage: only one tab at a time runs one. '' for none
 */

/** @param {Options} [o] @returns {Store} */
export function storeOf(o) {
  try {
    const s = o?.storage ?? globalThis.localStorage;
    if (s) {
      s.getItem(KEYS.pending);          // some browsers refuse only here
      return s;
    }
  } catch { /* storage blocked by the browser */ }
  throw new UploadError('no-storage', 'This browser does not let the page keep data, so a backup of your setups could be lost. Allow site data and try again.');
}

export const toHex = (/** @type {Uint8Array} */ b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (/** @type {string} */ s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
/** Fletcher-style checksum: finds changed and swapped bytes. @param {Uint8Array} b */
export function checksum(b) {
  let x = 1, y = 0;
  for (const v of b) { x = (x + v) % 65521; y = (y + x) % 65521; }
  return y * 65536 + x;
}

/** @param {any} r @returns {Backup} */
function validBackup(r) {
  if (r?.v !== 1 || typeof r.bytes !== 'string' || !/^([0-9a-f]{2})+$/.test(r.bytes) || r.bytes.length !== 2 * EEPROM.PROGRAM_BYTES
    || !(Number.isInteger(r.marker) && r.marker >= 0 && r.marker < 256) || !(Number.isInteger(r.prog) && r.prog >= 0 && r.prog <= LAST_PROGRAM)
    || checksum(fromHex(r.bytes)) !== r.sum
    || (r.image !== undefined && !(typeof r.image === 'string' && r.image.length === r.bytes.length && /^[0-9a-f]+$/.test(r.image)))) {
    throw new UploadError('bad-backup', 'The backup of the setups is damaged or is not one of this page.');
  }
  return r;
}

/** @param {Store} s @param {string} key @returns {any} */
function load(s, key) {
  const t = s.getItem(key);
  if (t === null) return null;
  try { return JSON.parse(t); } catch { return {}; }
}

/** The kept backup of an upload that did not finish, or null. @param {Options} [o] @returns {Backup|null} */
export function pendingRepair(o) {
  const r = load(storeOf(o), KEYS.pending);
  return r && validBackup(r);
}

/** Forget the kept backup (only when the user says so: the setups in it are lost). @param {Options} [o] */
export const discardPending = (o) => exclusive(o, async () => storeOf(o).removeItem(KEYS.pending));

/** The same for the setups kept for an installed program. @param {Options} [o] */
export const discardInstalled = (o) => exclusive(o, async () => storeOf(o).removeItem(KEYS.installed));

const lockName = (/** @type {Options|undefined} */ o) => `virtualizer-303.dsp.${o?.lock ?? 'midi'}`;

/**
 * Run a job while no other tab runs one: they share the kept backups.
 * @template T @param {Options|undefined} o @param {() => Promise<T>} job @returns {Promise<T>}
 */
export async function exclusive(o, job) {
  if (o?.lock === '') return job();
  const release = await takeLock(lockName(o));
  if (!release) throw new UploadError('other-tab', 'Another tab of this page is working with the setups of a unit. Wait until it is done.');
  try { return await job(); } finally { await release(); }
}

/** Whether another tab runs a job now: then a kept backup is not a job that broke off. Resolves to a promise for its end, or
 *  null. @param {Options} [o] @returns {Promise<{done: Promise<void>}|null>} */
export const busyElsewhere = (o) => freeLock(lockName(o));

/**
 * How much of a backup may go into the unit as it is now. A backup reaches into the place of program 5: one that was stored after the
 * backup was made must not be lost to it.
 * @param {any} unit @param {Uint8Array} want the backup's bytes @returns {Promise<number>} bytes from 0 on: all, or only the setups
 */
async function room(unit, want) {
  const h = storedHead(await readEeprom(unit, STORED, STORED_HEAD));
  if (!h) return want.length;
  const now = await readEeprom(unit, STORED, h.bytes);
  const old = want.slice(STORED, STORED + h.bytes);
  return parseStored(now) && toHex(now.slice(0, old.length)) !== toHex(old) ? STORED : want.length;
}

/**
 * Whether the setups of a backup are missing in this unit: in each group of 4 bytes its EEPROM must hold either the backup's bytes
 * or those of the program that was going in. Another unit has something else somewhere. A program 5 stored since says nothing either way.
 * @param {any} unit @param {Backup} b @returns {Promise<boolean>} false: another unit, or the unit was changed since, or the
 *   backup does not say what program it was
 */
export async function belongs(unit, b) {
  const [have, want, image] = [await readEeprom(unit, EEPROM.PROGRAM, EEPROM.PROGRAM_BYTES), fromHex(b.bytes), fromHex(b.image ?? '')];
  const size = await room(unit, want);
  for (let i = 0; i < size; i += 4) {
    const is = (/** @type {Uint8Array} */ x) => toHex(have.slice(i, i + 4)) === toHex(x.slice(i, i + 4));
    if (!is(want) && !is(image)) return false;
  }
  return true;
}

/** @param {any} unit @param {Backup} b @param {boolean} needsRepair */
async function checkBelongs(unit, b, needsRepair) {
  if (!await belongs(unit, b)) {
    throw new UploadError('other-unit', 'What this unit holds does not go with these setups: they may be from another unit. Nothing was changed.', { needsRepair });
  }
}

/** What this page last started on the unit, or null. @param {Options} [o] @returns {{name: string, prog: number}|null} */
export const runningProgram = (o) => load(storeOf(o), KEYS.running);

/** A backup as the text of a file, and back. @param {Backup} b */
export const backupToText = (b) => JSON.stringify({ format: 'virtualizer-303/setups-backup', ...b }, null, 2) + '\n';
/** @param {string} text @returns {Backup} */
export function backupFromText(text) {
  /** @type {any} */
  let r;
  try { r = JSON.parse(text); } catch { r = null; }
  const { v, time, program, bytes, marker, prog, sum, image } = r ?? {};
  return validBackup({ v, time: String(time ?? ''), program: String(program ?? ''), bytes, marker, prog, sum, ...(image !== undefined && { image }) });
}

/** @param {any} unit @param {number} addr @param {number} n @returns {Promise<Uint8Array>} */
export async function readEeprom(unit, addr, n) {
  // The answers carry no checksum: two equal readings count.
  let last = await unit.peek(SPACE.EEPROM, addr, n);
  for (let i = 0; i < 4; i++) {
    const again = await unit.peek(SPACE.EEPROM, addr, n);
    if (again.length === n && toHex(again) === toHex(last)) return Uint8Array.from(again);
    last = again;
  }
  throw new UploadError('verify', 'The unit gives different answers when its memory is read twice. Check the MIDI cables.');
}

/**
 * Make EEPROM `addr`.. equal to `want`: writes only what differs, reads it back, writes again what went wrong.
 * @param {any} unit @param {number} addr @param {Uint8Array} want
 * @param {(done: number, total: number) => void} step
 * @param {AbortSignal} [signal]
 */
export async function writeEeprom(unit, addr, want, step, signal) {
  // One reading is enough here: it counts only when it equals what is wanted.
  let have = await unit.peek(SPACE.EEPROM, addr, want.length);
  for (let round = 0; round < 3; round++) {
    /** @type {number[]} the groups of 4 bytes (what one request can write) that differ */
    const groups = [];
    for (let i = 0; i < want.length; i += 4) if (toHex(have.slice(i, i + 4)) !== toHex(want.slice(i, i + 4))) groups.push(i);
    if (!groups.length) return;
    // While the head of a stored program 5 is there, the unit checks all of the program after every write near it, 0.15 s each: so a
    // head that is there goes first, and one that comes goes last.
    const head = groups.indexOf(STORED - addr);
    if (head >= 0) {
      const [i] = groups.splice(head, 1);
      if (have[i] === 0x50 && have[i + 1] === 0x35) groups.unshift(i);
      else groups.push(i);
    }
    for (const [n, i] of groups.entries()) {
      if (signal?.aborted) throw new UploadError('cancelled', 'Cancelled.');
      step(n, groups.length);
      await unit.poke(SPACE.EEPROM, addr + i, want.slice(i, i + 4));
    }
    step(groups.length, groups.length);
    have = await unit.peek(SPACE.EEPROM, addr, want.length);
  }
  if (toHex(have) !== toHex(want)) throw new UploadError('verify', 'The unit\'s memory does not hold what was written to it.');
}

/** @param {any} unit */
export async function checkFirmware(unit) {
  const id = String.fromCharCode(...await unit.peek(SPACE.CODE, ID_ADDR, ID_TEXT.length));
  if (id !== ID_TEXT) throw new UploadError('wrong-firmware', 'This unit does not run firmware 3.03: programs can be sent only to that one.');
}

/** @param {any} unit @param {number} addr */
const ram = async (unit, addr) => (await unit.peek(SPACE.IRAM, addr, 1))[0];
/** @param {any} unit @param {number} addr @param {number} v */
const setRam = (unit, addr, v) => unit.poke(SPACE.IRAM, addr, Uint8Array.of(v));

/**
 * The firmware's own program to go back to. An upload leaves program number 0, so then the one noted at the upload counts.
 * @param {number} now  the unit's program number @param {Store} store
 */
function programBefore(now, store) {
  const noted = load(store, KEYS.running)?.prog;
  if (now > 0 && now <= LAST_PROGRAM) return now;
  return Number.isInteger(noted) && noted >= 0 && noted <= LAST_PROGRAM ? noted : 0;
}

/** Write one coefficient of the running program. @param {any} unit @param {number} slot @param {number} word */
export const writeSlot = (unit, slot, word) => unit.poke(SPACE.DSP, 4 * slot, wordBytes(word));
/**
 * Write one coefficient and make sure of it: a write of the firmware's to a slot that the program does not read may be held in the
 * chip, and then this one is stored with that one's data. A second write is right.
 * @param {any} unit @param {number} slot @param {number} word @param {boolean} moves the program changes the slot itself, so reading it
 *   back proves nothing: it is written twice
 */
export async function writeSure(unit, slot, word, moves) {
  if (moves) {
    await writeSlot(unit, slot, word);
    await writeSlot(unit, slot, word);
    return true;
  }
  for (let n = 0; n < 3; n++) {
    await writeSlot(unit, slot, word);
    if (await readSlot(unit, slot) === word) return true;
  }
  return false;
}
/** Read one coefficient of the running program. @param {any} unit @param {number} slot @returns {Promise<number>} */
export const readSlot = async (unit, slot) => bytesWord(await unit.peek(SPACE.DSP, 4 * slot, 4));

/**
 * The program's starting values, 0 for the slots without one (a load does not clear the coefficient memory). Zeros go first:
 * they stop what the program before left in levels and gates.
 * @param {any} unit @param {import('./package.js').Compiled} c @param {(done: number, total: number) => void} [step]
 */
export async function writeStartValues(unit, c, step = () => {}) {
  const states = new Set(c.check.states);
  const list = [...c.start].sort((a, b) => Number(a[1] !== 0) - Number(b[1] !== 0) || a[0] - b[0]);
  /** @type {number[]} */
  const wrong = [];
  for (const [i, [slot, word]] of list.entries()) {
    step(i, list.length);
    if (states.has(slot)) {
      // The program changes this one all the time, so the unit's read-back may differ from what was written.
      try { await (c.missing.length ? writeSure(unit, slot, word, true) : writeSlot(unit, slot, word)); } catch { /* the check below shows whether the unit still answers */ }
      continue;
    }
    let ok = false;
    for (let n = 0; n < 3 && !ok; n++) {
      try { await writeSlot(unit, slot, word); } catch (e) { if (n === 2) throw e; }
      ok = await readSlot(unit, slot) === word;
    }
    if (!ok) wrong.push(slot);
  }
  step(list.length, list.length);
  // Notes and controllers played meanwhile may have moved one or two; none right means the program does not run.
  const checked = list.filter(([slot]) => !states.has(slot)).length;
  if (checked && wrong.length === checked) {
    throw new UploadError('no-answer', 'The program does not take its values: it does not seem to run on the unit.');
  }
  return wrong;
}

/** @param {import('./package.js').Compiled|any} program */
function ready(program) {
  const c = program?.start instanceof Map ? program : compilePackage(program);
  if (c.errors.length) {
    throw new UploadError('bad-program', c.errors.map((/** @type {any} */ e) => (e.line ? `line ${e.line}: ` : '') + e.message).join('\n'));
  }
  return /** @type {import('./package.js').Compiled} */ (c);
}

/** @param {unknown} e @param {boolean} needsRepair @param {'none'|'left'|'still'} [program] what became of a program that was loaded
 *  @returns {UploadError} */
function wrap(e, needsRepair, program = 'none') {
  const said = e instanceof UploadError ? e.message : `The connection to the unit failed: ${e instanceof Error ? e.message : e}`;
  const more = { none: '', left: ' The 303 is back.',
    still: ' The program is still loaded and may sound: go back to the 303, or switch the unit off and on.' }[program];
  return new UploadError(e instanceof UploadError ? e.code : 'link', said + (more && !/[.!?]$/.test(said) ? '.' : '') + more,
    { needsRepair, programLoaded: program === 'still', cause: e instanceof UploadError ? e.cause : e });
}

/**
 * After a failure: if the program may have reached the DSP, put the firmware's own back. The program may be loud, or silent.
 * @param {any} unit @param {Options} o @param {{loaded: boolean}} at @param {Backup} backup @returns {Promise<'none'|'left'|'still'>}
 */
async function leaveProgram(unit, o, at, backup) {
  if (!at.loaded) return 'none';
  try {
    await returnToFirmware(unit, { ...o, prog: backup.prog });
    return 'left';
  } catch { return 'still'; }
}

/** Wait until the unit has no setup to save or load. @param {any} unit */
export async function settled(unit) {
  for (let i = 0; (await unit.peek(SPACE.IRAM, RAM.JOB, 2)).some((/** @type {number} */ b) => b); i++) {
    if (i > 100) throw new UploadError('no-answer', 'The unit does not finish saving a setup.');
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
}

/**
 * The part both uploads share: backup, program in the EEPROM and in the DSP, starting values.
 * @param {any} unit @param {import('./package.js').Compiled} c @param {OnProgress} progress @param {Options} o
 * @param {(b: Backup) => void} keep
 * @param {{loaded: boolean}} state  loaded: set just before the program goes into the DSP
 */
async function putIn(unit, c, progress, o, keep, state) {
  const at = (/** @type {Progress['phase']} */ phase, /** @type {string} */ text) =>
    (/** @type {number} */ done, /** @type {number} */ total) => progress({ phase, done, total, text });
  at('backup', 'Reading the setups')(0, 1);
  await settled(unit);
  const bytes = await readEeprom(unit, EEPROM.PROGRAM, EEPROM.PROGRAM_BYTES);
  const marker = (await readEeprom(unit, EEPROM.MARKER, 1))[0];
  const now = await ram(unit, RAM.PROG);
  const prog = programBefore(now, storeOf(o));
  const image = toBytes(c.words.slice(0, PROGRAM_WORDS), PROGRAM_WORDS);
  /** @type {Backup} */
  const backup = validBackup({ v: 1, time: new Date().toISOString(), program: c.name, bytes: toHex(bytes), marker, prog, sum: checksum(bytes), image: toHex(image) });
  if (o.signal?.aborted) throw new UploadError('cancelled', 'Cancelled.');
  keep(backup);
  // An installed program: switch the start off first, so that a unit left half-way starts with its own.
  if (marker === EEPROM.AUTOLOAD) await setMarker(unit, EEPROM.NORMAL);
  await writeEeprom(unit, EEPROM.PROGRAM, image, at('write', 'Writing the program'), o.signal);
  at('load', 'Starting the program')(0, 1);
  storeOf(o).setItem(KEYS.running, JSON.stringify({ name: c.name, prog }));      // first: a lost answer does not mean a lost request
  state.loaded = true;
  await unit.eeload(PROGRAM_WORDS, { timeout: EELOAD_TIMEOUT });
  await setRam(unit, RAM.PROG, 0);                // the firmware now lets every coefficient write and note through
  const mode = await ram(unit, RAM.SEQSP);
  if (mode & 0x80) await setRam(unit, RAM.SEQSP, mode & 0x7F);      // FX mode would hold the gate open
  const wrong = await writeStartValues(unit, c, at('values', 'Setting the starting values'));
  await unit.readSound?.();                       // the Unit learns that the program number changed
  return { backup, wrong };
}

/** @param {any} unit @param {number} v */
const setMarker = (unit, v) => writeEeprom(unit, EEPROM.MARKER, Uint8Array.of(v), () => {});

/** Put back what a backup holds. The start of a program at power-on goes on only when all of it is in.
 *  @param {any} unit @param {Backup} b @param {OnProgress} progress @param {number} [size] only so many bytes: see room() */
async function putBack(unit, b, progress, size) {
  await setMarker(unit, b.marker === EEPROM.AUTOLOAD ? EEPROM.NORMAL : b.marker);
  await writeEeprom(unit, EEPROM.PROGRAM, fromHex(b.bytes).slice(0, size), (done, total) =>
    progress({ phase: 'restore', done, total, text: 'Putting the setups back' }));
  if (b.marker === EEPROM.AUTOLOAD) await setMarker(unit, b.marker);
}

/**
 * Run a program on the unit; the EEPROM is as before afterwards. Takes about 25 seconds, or 32 with
 * the Unit polling meanwhile.
 * @param {any} unit
 * @param {any} program      a package (parsed JSON) or a Compiled
 * @param {OnProgress} [progress]
 * @param {Options} [o]      signal: cancels until the program starts; the setups are put back
 * @returns {Promise<{changed: number[]}>} changed: slots whose starting value was not there when read back (moved by notes,
 *   controllers or an LFO meanwhile)
 * @throws {UploadError} `needsRepair`: the setups are not back yet, call repair(). If the program had been loaded, the firmware's own
 *   runs again; `programLoaded`: that failed too
 */
export const uploadProgram = (unit, program, progress = () => {}, o = {}) => exclusive(o, () => upload(unit, program, progress, o));

/** @param {any} unit @param {any} program @param {OnProgress} progress @param {Options} o */
async function upload(unit, program, progress, o) {
  const c = ready(program);
  const store = storeOf(o);
  if (store.getItem(KEYS.pending) !== null) {
    throw new UploadError('pending-backup', 'An earlier upload did not finish: put the setups back first.', { needsRepair: true });
  }
  progress({ phase: 'check', done: 0, total: 1, text: 'Checking the unit' });
  /** @type {Backup|null} */
  let backup = null;
  const state = { loaded: false };
  try {
    await checkFirmware(unit);
    const r = await putIn(unit, c, progress, o, (b) => {
      try { store.setItem(KEYS.pending, JSON.stringify(b)); } catch (e) {
        throw new UploadError('no-storage', 'The browser did not store the backup of the setups; nothing was changed.', { cause: e });
      }
      backup = b;
    }, state);
    await putBack(unit, r.backup, progress);
    store.removeItem(KEYS.pending);
    progress({ phase: 'done', done: 1, total: 1, text: 'The program runs' });
    return { changed: r.wrong };
  } catch (e) {
    if (!backup) throw wrap(e, false);
    let back = false;
    try {
      await putBack(unit, backup, progress);
      store.removeItem(KEYS.pending);
      back = true;
    } catch { /* told by needsRepair */ }
    throw wrap(e, !back, await leaveProgram(unit, o, state, backup));
  }
}

/**
 * Write back the setups after a job that broke off. A program 5 that was stored since the backup was made stays.
 * @param {any} unit @param {OnProgress} [progress]
 * @param {Options & {backup?: Backup, confirmed?: boolean}} [o]  backup: from a file instead (the kept one goes too, unless it is
 *   another unit's); confirmed: the user wants them in this
 *   unit although they do not seem to come from it
 * @returns {Promise<boolean>} false: there was nothing to repair, nothing was written
 * @throws {UploadError} 'other-unit': see confirmed
 */
export const repair = (unit, progress = () => {}, o = {}) => exclusive(o, () => mend(unit, progress, o));

/** Whether the kept backup is of no more use once this unit has its setups from a file: it is the same, or damaged, or this unit is
 *  the one it was taken from. Another unit's may be the only copy of its setups; where that cannot be told (all that is in this unit
 *  is the program, which any unit may have) it is kept too. @param {any} unit @param {Backup} b @param {Options} o */
async function keptBelongs(unit, b, o) {
  /** @type {Backup|null} */
  let kept;
  try { kept = pendingRepair(o); } catch (e) { return /** @type {any} */ (e).code === 'bad-backup'; }
  if (!kept || kept.bytes === b.bytes) return !!kept;
  const size = await room(unit, fromHex(kept.bytes));
  return await belongs(unit, kept) && toHex(await readEeprom(unit, EEPROM.PROGRAM, size)) !== kept.image?.slice(0, 2 * size);
}

/** @param {any} unit @param {OnProgress} progress @param {Options & {backup?: Backup, confirmed?: boolean}} o */
async function mend(unit, progress, o) {
  const b = o.backup ? validBackup(o.backup) : pendingRepair(o);
  if (!b) return false;
  let keptIsDone = !o.backup;
  try {
    await checkFirmware(unit);
    if (!o.confirmed) await checkBelongs(unit, b, true);
    if (o.backup) keptIsDone = await keptBelongs(unit, b, o);
    const size = await room(unit, fromHex(b.bytes));
    if (b.marker === EEPROM.AUTOLOAD && size === STORED) {
      throw new UploadError('stored-program', 'This backup holds a program that starts at power-on, and the unit has a program 5 in the same place. Nothing was changed.');
    }
    await putBack(unit, b, progress, size);
  } catch (e) { throw wrap(e, true); }
  if (keptIsDone) storeOf(o).removeItem(KEYS.pending);
  if (b.marker !== EEPROM.AUTOLOAD) forgetInstalled(o, b);
  else programIsBack(o, b);
  progress({ phase: 'done', done: 1, total: 1, text: 'The setups are back' });
  return true;
}

/**
 * Load the firmware's own program again. The panel's sound is kept when the unit can take a Program Change (MIDI channel not
 * off); otherwise the program starts with the power-on values. Program 5 comes as it is stored.
 * @param {any} unit @param {Options & {prog?: number}} [o]  prog: 0-5; default: the one that ran before the upload
 * @returns {Promise<{prog: number, soundKept: boolean}>}
 */
export async function returnToFirmware(unit, o = {}) {
  const store = storeOf(o);
  await checkFirmware(unit);
  const now = await ram(unit, RAM.PROG);
  let prog = o.prog ?? programBefore(now, store);
  if (!(Number.isInteger(prog) && prog >= 0 && prog <= LAST_PROGRAM)) throw new RangeError(`program ${prog}`);
  if (prog === USER_PROGRAM && !unit.stored) prog = 0;      // it has been taken away since
  const channel = await ram(unit, RAM.CHAN);
  let soundKept = false;
  if (channel >= 1 && channel <= 16) {
    // A Program Change loads a program with the panel's values, but not when the unit thinks that it already runs it.
    const receive = await ram(unit, RAM.PCMODE);
    const level = await ram(unit, RAM.INLEV);
    await setRam(unit, RAM.PCMODE, receive | 1);
    try {
      await setRam(unit, RAM.PROG, prog === 0 ? 1 : 0);
      await unit.readSettings?.();                 // or the Unit holds the message back
      await unit.programChange(prog);
      for (let i = 0; i < 10 && !soundKept; i++) soundKept = await ram(unit, RAM.PROG) === prog;
    } catch (e) {
      await setRam(unit, RAM.PROG, 0).catch(() => {});       // the lab's program still runs: 0 is its number
      throw e;
    } finally {
      await setRam(unit, RAM.PCMODE, receive);
      await unit.readSettings?.();
    }
    if (soundKept && prog === 0 && level) {         // the load switches the live input off
      await setRam(unit, RAM.INLEV, level);
      await writeSlot(unit, 0x4B, level * 0x1000000);
    }
  }
  if (!soundKept) {
    await setRam(unit, RAM.PROG, prog);
    await unit.romload();
  }
  store.removeItem(KEYS.running);
  await unit.readSound?.();
  return { prog, soundKept };
}

/** Drop the setups kept for an installed program, if they are the ones the unit has again. @param {Options} o @param {Backup} b */
function forgetInstalled(o, b) {
  try {
    if (installedBackup(o)?.bytes === b.bytes) storeOf(o).removeItem(KEYS.installed);
  } catch { /* damaged, or no storage: nothing to drop */ }
}

/** An installation over another one broke off, and the older program is in the unit again: note that with the setups kept for it.
 *  @param {Options} o @param {Backup} b */
function programIsBack(o, b) {
  try {
    const kept = installedBackup(o);
    if (kept && kept.image === b.image) storeOf(o).setItem(KEYS.installed, JSON.stringify({ ...kept, image: b.bytes }));
  } catch { /* nothing kept */ }
}

/** Whether the unit loads a program from its EEPROM at power-on. @param {any} unit */
export const isInstalled = async (unit) => (await readEeprom(unit, EEPROM.MARKER, 1))[0] === EEPROM.AUTOLOAD;

/** The setups kept for an installed program, or null. @param {Options} [o] @returns {Backup|null} */
export function installedBackup(o) {
  const r = load(storeOf(o), KEYS.installed);
  return r && validBackup(r);
}

/**
 * Store a program in the unit so that it starts at every power-on. It takes the place of the 8 setups.
 * @param {any} unit @param {any} program @param {OnProgress} [progress]
 * @param {Options & {confirmed?: boolean, replaceKept?: boolean}} [o]  confirmed: the user has read INSTALL_WARNING and agreed;
 *   replaceKept: and to lose the setups this browser keeps from an earlier installation
 * @returns {Promise<{backup: Backup}>} offer it as a file (backupToText)
 * @throws {UploadError} 'kept-backup': see replaceKept
 */
export const installAtPowerOn = (unit, program, progress = () => {}, o = {}) => exclusive(o, () => install(unit, program, progress, o));

/** @param {any} unit @param {any} program @param {OnProgress} progress @param {Options & {confirmed?: boolean, replaceKept?: boolean}} o */
async function install(unit, program, progress, o) {
  if (!o.confirmed) throw new UploadError('needs-confirm', INSTALL_WARNING);
  const c = ready(program);
  const store = storeOf(o);
  if (store.getItem(KEYS.pending) !== null) {
    throw new UploadError('pending-backup', 'An earlier upload did not finish: put the setups back first.', { needsRepair: true });
  }
  /** @type {Backup|null} */
  let fresh = null;
  /** @type {Backup|null} */
  let kept = null;
  const state = { loaded: false };
  const before = store.getItem(KEYS.installed);
  try {
    await checkFirmware(unit);
    // A second install over the first: the setups are in the first one's backup, the EEPROM holds only a program.
    if (before !== null) {
      if (await isInstalled(unit)) {
        try { kept = installedBackup(o); } catch { /* damaged: of no use, but it is the user's to drop */ }
      }
      if (kept && !await belongs(unit, kept)) kept = null;                       // another unit's
      if (!kept && !o.replaceKept) {
        throw new UploadError('kept-backup', 'This browser still keeps the setups from an earlier installation. Save them as a file or put them back first.');
      }
    }
    const r = await putIn(unit, c, progress, o, (b) => {
      try { store.setItem(KEYS.pending, JSON.stringify(b)); } catch (e) {
        throw new UploadError('no-storage', 'The browser did not store the backup of the setups; nothing was changed.', { cause: e });
      }
      fresh = b;
    }, state);
    const keep = kept ? { ...kept, image: r.backup.image } : r.backup;           // the program over them is the new one now
    store.setItem(KEYS.installed, JSON.stringify(keep));
    progress({ phase: 'verify', done: 0, total: 1, text: 'Switching on the start at power-on' });
    await setMarker(unit, EEPROM.AUTOLOAD);
    store.removeItem(KEYS.pending);
    progress({ phase: 'done', done: 1, total: 1, text: 'The program is installed' });
    return { backup: keep };
  } catch (e) {
    if (!fresh) throw wrap(e, false);
    let back = false;
    try {
      await putBack(unit, fresh, progress);
      if (before === null) store.removeItem(KEYS.installed);
      else store.setItem(KEYS.installed, before);
      store.removeItem(KEYS.pending);
      back = true;
    } catch { /* told by needsRepair */ }
    throw wrap(e, !back, await leaveProgram(unit, o, state, fresh));
  }
}

/**
 * Undo installAtPowerOn: normal start again, the setups back. Without a backup (another browser) the setups stay empty.
 * The program goes on running until returnToFirmware() or the next power-on.
 * If it breaks off, the setups are pending as after an upload: repair() finishes it, also on the next visit. It also puts the setups
 * of a backup file into a unit without an installed program. A program 5 that was stored since the backup was made stays.
 * @param {any} unit @param {OnProgress} [progress]
 * @param {Options & {backup?: Backup, confirmed?: boolean}} [o]  backup: from a file; confirmed: as for repair()
 * @returns {Promise<{setupsRestored: boolean, programKept?: true}>} programKept: the unit has another program 5 than the backup, and keeps it
 * @throws {UploadError} 'other-unit': see confirmed
 */
export const uninstall = (unit, progress = () => {}, o = {}) => exclusive(o, () => remove(unit, progress, o));

/** @param {any} unit @param {OnProgress} progress @param {Options & {backup?: Backup, confirmed?: boolean}} o */
async function remove(unit, progress, o) {
  const found = o.backup ? validBackup(o.backup) : installedBackup(o);
  const marker = found && found.marker !== EEPROM.AUTOLOAD ? found.marker : EEPROM.NORMAL;
  const b = found && { ...found, marker };
  /** @type {Store|null} */
  let store = null;
  let pending = false;
  let size = EEPROM.PROGRAM_BYTES;
  try {
    await checkFirmware(unit);
    if (b) {
      if (!o.confirmed) await checkBelongs(unit, b, false);
      size = await room(unit, fromHex(b.bytes));
      try {
        store = storeOf(o);
        const other = store.getItem(KEYS.pending);
        if (other !== null && load(store, KEYS.pending)?.bytes !== b.bytes) {
          throw new UploadError('pending-backup', 'An earlier job did not finish: put its setups back first.', { needsRepair: true });
        }
        store.setItem(KEYS.pending, JSON.stringify(b));
        pending = true;
      } catch (e) {
        if (e instanceof UploadError && e.code === 'pending-backup') throw e;
        // The person has the file; without it nothing may be touched before the backup is safe.
        if (!o.backup) throw new UploadError('no-storage', 'The browser did not store the backup of the setups; nothing was changed.', { cause: e });
      }
    }
    await setMarker(unit, marker);            // first: from here on a power cut leaves a unit that starts normally
    if (b) await putBack(unit, b, progress, size);
  } catch (e) { throw wrap(e, pending || (e instanceof UploadError && e.needsRepair)); }
  if (pending) store?.removeItem(KEYS.pending);
  if (b) forgetInstalled(o, b);
  progress({ phase: 'done', done: 1, total: 1, text: b ? 'Removed, the setups are back' : 'Removed' });
  return { setupsRestored: !!b, ...(size === STORED && { programKept: true }) };
}

/** Move a control of the running program. @param {any} unit @param {import('./package.js').Control} control @param {number} value */
export const setControl = (unit, control, value) => writeSure(unit, control.slot, controlWord(control, value), false);

/** Plays a program from the page: through the unit's own notes where the program uses the firmware's slots, else slot by slot. */
export class ProgramPlayer {
  /** @param {any} unit @param {import('./package.js').Compiled} c */
  constructor(unit, c) {
    this.unit = unit;
    this.c = c;
    /** @type {number|null} the note that sounds: one voice, the last note wins */
    this.note = null;
  }

  /** @param {number} note @param {number} [velocity] */
  async noteOn(note, velocity = 90) {
    if (this.c.firmwareNotes) return this.unit.noteOn(note, velocity);
    const legato = this.note !== null;
    this.note = note;
    for (const w of noteWrites(this.c, { on: true, note, velocity, legato })) await this._write(w);
  }

  /** With a program that reads all that the firmware writes, no write can go wrong. @param {{slot: number, word: number}} w */
  async _write({ slot, word }) {
    if (this.c.missing.length) await writeSure(this.unit, slot, word, this.c.check.states.includes(slot));
    else await writeSlot(this.unit, slot, word);
  }

  /** @param {number} note */
  async noteOff(note) {
    if (this.c.firmwareNotes) return this.unit.noteOff(note);
    if (this.note !== note) return;
    this.note = null;
    for (const w of noteWrites(this.c, { on: false, note })) await this._write(w);
  }

  /** End the note that sounds without waiting for anything: for the moment before the page lets go of the unit. (Notes the
   *  firmware plays are the Unit's to end.) */
  stopNow() {
    const { note } = this;
    this.note = null;
    if (note === null || this.c.firmwareNotes) return;
    const writes = noteWrites(this.c, { on: false, note });
    if (this.c.missing.length) writes.unshift(...writes.slice(0, 1));     // the first one may be spoiled
    for (const w of writes) this.unit.sendNow(wire.poke(SPACE.DSP, 4 * w.slot, wordBytes(w.word)));
  }
}

/**
 * The words of the program installed in the unit (disassembleProgram makes a source text of them), or null when there is none.
 * @param {any} unit @returns {Promise<number[]|null>}
 */
export async function readInstalled(unit) {
  if (!await isInstalled(unit)) return null;
  const b = await readEeprom(unit, EEPROM.PROGRAM, EEPROM.PROGRAM_BYTES);
  const words = Array.from({ length: PROGRAM_WORDS }, (_, i) => b[3 * i] << 16 | b[3 * i + 1] << 8 | b[3 * i + 2]);
  while (words.length > 3 && !words[words.length - 1]) words.pop();
  try { words.slice(2).forEach(disassembleWord); } catch { return null; }
  return words;
}
