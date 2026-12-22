// @ts-check
/**
 * Stores a DSP program in the unit as its program 5, reads it back out and takes it away. Only for builds of the firmware with
 * `features.user`.
 *
 * The unit looks at the first bytes to tell whether there is a program, so those go last: a transfer that breaks off leaves none, never a
 * broken one. What was there before is put back when something goes wrong; where that fails too, or the page goes away, the browser still
 * has it: pendingStore(), putBackStored().
 *
 * The setups are elsewhere. But a write whose address loses a byte on the way lands among them (the unit goes by the bytes it got), so
 * they are read before and compared after.
 */
import * as stored from '../stored.js';
import { decodeWord, hex } from './asm.js';
import { BRANCHES, checkProgram } from './check.js';
import { FIRMWARE_NOTE_SLOTS } from './firmware.js';
import { newPackage } from './package.js';
import { SETUP_LENGTH, SLOTS, SLOT_SIZE, parseSetup } from '../setup.js';
import { KEYS, UploadError, checkFirmware, checksum, exclusive, fromHex, isInstalled, readEeprom, settled, storeOf, toHex, writeEeprom } from './upload.js';

const EEPROM = 2;
/** The setups: EEPROM 0 up to here. */
const SETUPS = SLOTS * SLOT_SIZE;
/** `lacc c(xx)`, without the slot. */
const LACC = 0x480500;
/** What a person has to know before a store. */
export const STORE_WARNING = 'It is kept through power-off and is the unit\'s program 5 from then on. It overwrites the program stored there now, '
  + 'and preset data that the original firmware keeps in this place: if you may want that back, save the unit\'s memory first, as the installing guide says. The eight setups are not touched.';

/**
 * A program as it is stored: without the plain reads in front of its ending. Those are there for earlier builds, which write slots that nobody
 * reads; a unit that can store a program leaves such writes out, and space is short. A read behind an rptk stays: the rptk would repeat
 * the ending instead. Where the check finds more fault with the shorter program than with the whole one, the whole one it is.
 * @param {import('./package.js').Compiled} c an error-free one @param {Map<number, number>} [start] slot -> word
 * @returns {{words: number[], start: Map<number, number>, dropped: number}} dropped: how many reads
 */
export function storedForm(c, start = c.start) {
  const prog = c.words.slice(2, 2 + c.check.instructions);
  const bioz = prog.length - 5;
  let first = bioz;
  while (first > 0 && (prog[first - 1] & 0xFFFF00) === LACC) first--;
  if (first > 0 && first < bioz && decodeWord(prog[first - 1])?.ops[0]?.text === 'rptk %i') first++;
  const words = [...c.words.slice(0, 2), ...[...prog.slice(0, first), ...prog.slice(bioz)].map((w) => {
    const x = decodeWord(w);
    const name = x?.ops[0]?.text ?? '';
    if (!x || !BRANCHES.has(name) || name === 'lbrk %i' || x.imm < first) return w;
    return (w & 0xFFFF00) | (name === 'bioz %i' ? first + 4 : first);       // to the idle, or to the ending
  })];
  const { reads, errors, warnings } = checkProgram(words);
  if (errors.length || warnings.length > c.check.warnings.length) return { words: [...c.words.slice(0, 2), ...prog], start: new Map(start), dropped: 0 };
  return { words, start: new Map([...start].filter(([slot]) => reads.includes(slot))), dropped: bioz - first };
}

/** Whether the browser keeps something; where it keeps nothing there is nothing. @param {import('./upload.js').Options} o @param {string} key */
function kept(o, key) {
  try { return storeOf(o).getItem(key) !== null; } catch { return false; }
}

/**
 * What a store that broke off has displaced.
 * @typedef {object} Displaced
 * @property {1} v
 * @property {string} time    ISO date
 * @property {string} program the name of the one that was going in
 * @property {string} bytes   the place of program 5 before, hex
 * @property {string} setups  the setups before, hex
 * @property {string} image   what was going in, hex
 * @property {number} sum     checksum of the three
 */

/** @param {Pick<Displaced, 'bytes' | 'setups' | 'image'>} r */
const sumOf = (r) => checksum(fromHex(r.bytes + r.setups + r.image));

/** What the browser keeps of a store that did not finish, or null; a damaged record is of no use and counts as none.
 *  @param {import('./upload.js').Options} [o] @returns {Displaced | null} */
export function pendingStore(o) {
  try {
    const r = JSON.parse(storeOf(o).getItem(KEYS.storing) ?? 'null');
    const good = r?.v === 1 && [r.bytes, r.setups, r.image].every((x) => typeof x === 'string' && /^([0-9a-f]{2})+$/.test(x))
      && r.bytes.length === 2 * stored.SIZE && r.setups.length === 2 * SETUPS && r.image.length <= r.bytes.length && sumOf(r) === r.sum;
    return good ? { ...r, time: String(r.time ?? ''), program: String(r.program ?? '') } : null;
  } catch { return null; }
}

/** The program that a store displaced, as a package, or null: there was none, but perhaps other data. @param {Displaced} r */
export const displacedPackage = (r) => packageOf(fromHex(r.bytes));

/** Forget what a store displaced. @param {import('./upload.js').Options} [o] */
export const discardStore = (o) => exclusive(o, async () => storeOf(o).removeItem(KEYS.storing));

/** The slots with a good setup before that are broken now. One that was saved or erased since is nobody's fault.
 *  @param {Uint8Array} have @param {Uint8Array} want @returns {number[]} */
function broken(have, want) {
  return Array.from({ length: SLOTS }, (_, i) => i).filter((i) => {
    const [a, b] = [have, want].map((x) => x.slice(i * SLOT_SIZE, i * SLOT_SIZE + SETUP_LENGTH));
    const erased = a[0] === 0 && toHex(a.slice(1)) === toHex(b.slice(1));
    return parseSetup(b).ok && !parseSetup(a).ok && !erased;
  });
}

/**
 * How the unit stands to what a store has displaced.
 * @param {any} unit @param {Displaced} r @returns {Promise<{belongs: boolean, unchanged: boolean, complete: boolean, broken: number[]}>}
 *   belongs: every 4 bytes of the place are the old or the new ones, so it is this unit; unchanged: nothing is missing; complete: the
 *   new program is all in; broken: setups that a stray write has hit
 */
export async function lookAtStore(unit, r) {
  const have = await readEeprom(unit, stored.BASE, stored.SIZE);
  const [old, image] = [fromHex(r.bytes), fromHex(r.image)];
  const fresh = Uint8Array.from(old, (b, i) => image[i] ?? b);
  const is = (/** @type {Uint8Array} */ want, /** @type {number} */ i) =>
    toHex(have.slice(i || (have[0] ? 0 : 1), i + 4)) === toHex(want.slice(i || (have[0] ? 0 : 1), i + 4));      // the first byte is taken away first
  let belongs = true;
  for (let i = 0; i < have.length; i += 4) belongs &&= is(old, i) || is(fresh, i);
  const bad = belongs ? broken(await readEeprom(unit, 0, SETUPS), fromHex(r.setups)) : [];
  return { belongs, unchanged: toHex(have) === r.bytes && !bad.length, complete: toHex(have) === toHex(fresh), broken: bad };
}

/** @param {any} unit @param {import('./upload.js').Options} o */
async function mayStore(unit, o) {
  if (!unit.features?.user) throw new UploadError('old-build', 'This unit\'s build of the firmware has no program 5.');
  await checkFirmware(unit);
  // These jobs keep a copy of what lay in this place too: it would no longer fit.
  if (kept(o, KEYS.pending)) throw new UploadError('pending-backup', 'An earlier upload did not finish: put the setups back first.', { needsRepair: true });
  if (pendingStore(o)) throw new UploadError('pending-program', 'An earlier store did not finish: put back what was there before, or forget it, first.');
  await clear(unit);
}

/** @param {any} unit */
async function clear(unit) {
  if (await isInstalled(unit)) throw new UploadError('installed', 'A program that starts at power-on lies in the same place. Remove it first.');
}

/** @param {any} unit @param {Uint8Array} bytes from BASE on @param {(done: number, total: number) => void} step @param {AbortSignal} [signal] */
async function put(unit, bytes, step, signal) {
  await unit.poke(EEPROM, stored.BASE, [0]);
  await writeEeprom(unit, stored.BASE + 4, bytes.slice(4), step, signal);
  if (signal?.aborted) throw new UploadError('cancelled', 'Cancelled.');
  await writeEeprom(unit, stored.BASE, bytes.slice(0, 4), () => {});
}

/** @param {unknown} e */
const lineFailed = (e) => `The connection to the unit failed: ${(e instanceof Error ? e.message : String(e)).replace(/[.!?]$/, '')}.`;

/** The unit's own verdict. @param {any} unit @returns {Promise<boolean>} */
const accepted = async (unit) => !!await unit.readStored();

/** What the unit has as program 5, in words, after neither the store nor the way back has worked. @param {any} unit */
async function inWords(unit) {
  try {
    const p = await unit.readStored();
    return p ? `The unit has a good program 5 now${p.name ? `, "${p.name}"` : ''}.` : 'The unit has no program 5 now.';
  } catch { return 'It is not known what the unit has as program 5 now.'; }
}

/**
 * Store a program. About 10 seconds.
 * @param {any} unit a Unit @param {{name: string, words: number[], start: Iterable<[number, number]>}} program start: slot -> word
 * @param {import('./upload.js').OnProgress} [progress] @param {import('./upload.js').Options} [o] signal: cancels until it is all in
 * @returns {Promise<{name: string, bytes: number}>}
 * @throws {UploadError} its message says what the unit holds now
 */
export const storeProgram = (unit, program, progress = () => {}, o = {}) => exclusive(o, async () => {
  let data;
  try { data = stored.build(program.name, program.words, program.start); } catch (e) {
    throw new UploadError('bad-program', /** @type {Error} */ (e).message);
  }
  const at = (/** @type {import('./upload.js').Progress['phase']} */ phase, /** @type {string} */ text) =>
    (/** @type {number} */ done, /** @type {number} */ total) => progress({ phase, done, total, text });
  /** @type {Uint8Array} */
  let before;
  /** @type {Uint8Array} */
  let setups;
  try {
    at('check', 'Checking the unit')(0, 1);
    await mayStore(unit, o);
    at('backup', 'Reading what is stored now')(0, 1);
    await settled(unit);
    before = await readEeprom(unit, stored.BASE, stored.SIZE);
    setups = await readEeprom(unit, 0, SETUPS);
  } catch (e) {
    throw e instanceof UploadError ? e : new UploadError('link', `${lineFailed(e)} Nothing was changed.`, { cause: e });
  }
  if (o.signal?.aborted) throw new UploadError('cancelled', 'Cancelled.');
  const parts = { bytes: toHex(before), setups: toHex(setups), image: toHex(data) };
  try {
    storeOf(o).setItem(KEYS.storing, JSON.stringify({ v: 1, time: new Date().toISOString(), program: program.name, ...parts, sum: sumOf(parts) }));
  } catch (e) {
    throw new UploadError('no-storage', 'This browser does not let the page keep data, so what is stored in the unit now could be lost. Nothing was changed. Allow site data and try again.', { cause: e });
  }
  try {
    await put(unit, data, at('write', 'Writing the program'), o.signal);
    at('verify', 'Reading it back')(0, 1);
    const back = await readEeprom(unit, stored.BASE, data.length);
    if (back.some((/** @type {number} */ b, /** @type {number} */ i) => b !== data[i]) || !await accepted(unit)) {
      throw new UploadError('verify', 'The unit does not hold what was written to it.');
    }
    await writeEeprom(unit, 0, setups, () => {});         // only what a stray write has hit
  } catch (e) {
    let now;
    try {
      await writeEeprom(unit, 0, setups, () => {});
      await put(unit, before, at('restore', 'Putting back what was there'));
      await writeEeprom(unit, 0, setups, () => {});
      now = await accepted(unit) ? 'The program that was stored before is back.' : 'The unit\'s memory is as before.';
      storeOf(o).removeItem(KEYS.storing);
    } catch { now = `${await inWords(unit)} What was there before is kept in this browser.`; }
    const said = e instanceof UploadError ? e.message : lineFailed(e);
    throw new UploadError(e instanceof UploadError ? e.code : 'link', `${said} ${now}`, { cause: e });
  }
  storeOf(o).removeItem(KEYS.storing);
  at('done', 'The program is stored')(1, 1);
  return { name: stored.shortName(program.name), bytes: data.length };
});

/**
 * Put back what a store that broke off has displaced, and the setups that it has hit.
 * @param {any} unit @param {import('./upload.js').OnProgress} [progress]
 * @param {import('./upload.js').Options & {confirmed?: boolean}} [o] confirmed: into this unit, although it does not seem to come from it
 *   (then the setups are left alone)
 * @returns {Promise<boolean>} false: there was nothing to put back
 * @throws {UploadError} 'other-unit': see confirmed
 */
export const putBackStored = (unit, progress = () => {}, o = {}) => exclusive(o, async () => {
  const r = pendingStore(o);
  if (!r) return false;
  try {
    await checkFirmware(unit);
    if (kept(o, KEYS.pending)) throw new UploadError('pending-backup', 'An earlier upload did not finish: put the setups back first.', { needsRepair: true });
    await clear(unit);
    await settled(unit);
    const now = await lookAtStore(unit, r);
    if (!now.belongs && !o.confirmed) throw new UploadError('other-unit', 'What this unit holds does not go with what is kept here. Nothing was changed.');
    const setups = await readEeprom(unit, 0, SETUPS);
    const old = fromHex(r.setups);
    for (const i of now.broken) setups.set(old.slice(i * SLOT_SIZE, (i + 1) * SLOT_SIZE), i * SLOT_SIZE);
    await put(unit, fromHex(r.bytes), (done, total) => progress({ phase: 'restore', done, total, text: 'Putting back what was there' }));
    await writeEeprom(unit, 0, setups, () => {});
    await unit.readStored();
  } catch (e) { throw e instanceof UploadError ? e : new UploadError('link', `${lineFailed(e)} What was there before is still kept in this browser.`, { cause: e }); }
  storeOf(o).removeItem(KEYS.storing);
  progress({ phase: 'done', done: 1, total: 1, text: 'It is back' });
  return true;
});

/** Take the stored program away. (One byte: its other bytes stay until something is stored over them.) If it runs, it goes on until
 *  another one is chosen. @param {any} unit @param {import('./upload.js').Options} [o] */
export const removeStored = (unit, o = {}) => exclusive(o, async () => {
  await mayStore(unit, o);
  await writeEeprom(unit, stored.BASE, Uint8Array.of(0), () => {});
  if (await accepted(unit)) throw new UploadError('verify', 'The unit still has the program.');
});

/** The stored program as a package for the editor, or null. Its controls and texts are not in the unit. @param {any} unit
 *  @returns {Promise<any>} */
export const readStoredPackage = async (unit) => packageOf(await readEeprom(unit, stored.BASE, stored.SIZE));

/** The note slots are not in the unit either, but the firmware always plays the same ones: those that the program does something with.
 *  @param {Uint8Array} bytes from BASE on @returns {any} */
function packageOf(bytes) {
  const p = stored.parse(bytes);
  if (!p) return null;
  const { reads, dummies } = checkProgram(p.words);
  const midi = Object.entries(FIRMWARE_NOTE_SLOTS).map(([role, slots]) => [role, slots.filter((s) => reads.includes(s) && !dummies.includes(s)).map((s) => `0x${hex(s)}`)])
    .filter(([, slots]) => slots.length);
  const { source, ...rest } = newPackage(p.name || 'Program 5', '');
  return { ...rest, notes: 'Read from the unit, where it is program 5. The unit does not keep its controls and texts.', midi: Object.fromEntries(midi), words: p.words.map((w) => hex(w, 6)),
    coefs: Object.fromEntries([...p.coefs].map(([slot, w]) => [`0x${hex(slot)}`, { raw: `0x${hex(w, 8)}` }])) };
}
