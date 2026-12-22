// @ts-check
/**
 * Stores a DSP program in the unit as its program 5, reads it back out and takes it away. Only for builds of the firmware with
 * `features.user`.
 *
 * The unit looks at the first bytes to tell whether there is a program, so those go last: a transfer that breaks off leaves none, never a
 * broken one. The setups are elsewhere and are not touched. A program that was there before is put back when something goes wrong.
 */
import * as stored from '../stored.js';
import { decodeWord, hex } from './asm.js';
import { BRANCHES, checkProgram } from './check.js';
import { newPackage } from './package.js';
import { KEYS, UploadError, checkFirmware, exclusive, isInstalled, readEeprom, storeOf, writeEeprom } from './upload.js';

const EEPROM = 2;
/** `lacc c(xx)`, without the slot. */
const LACC = 0x480500;
/** What a person has to know before a store. */
export const STORE_WARNING = 'It is kept through power-off and is the unit\'s program 5 from then on. It overwrites the program stored there now, '
  + 'and preset data that the original firmware keeps in this place: if you may want that back, save the unit\'s memory first, as the installing guide says. The eight setups are not touched.';

/**
 * A program as it is stored: without the plain reads in front of its ending. Those are there for earlier builds, which write slots that nobody
 * reads; a unit that can store a program leaves such writes out, and space is short.
 * @param {import('./package.js').Compiled} c an error-free one @param {Map<number, number>} [start] slot -> word
 * @returns {{words: number[], start: Map<number, number>, dropped: number}} dropped: how many reads
 */
export function storedForm(c, start = c.start) {
  const prog = c.words.slice(2, 2 + c.check.instructions);
  const bioz = prog.length - 5;
  let first = bioz;
  while (first > 0 && (prog[first - 1] & 0xFFFF00) === LACC) first--;
  const words = [...c.words.slice(0, 2), ...[...prog.slice(0, first), ...prog.slice(bioz)].map((w) => {
    const x = decodeWord(w);
    const name = x?.ops[0]?.text ?? '';
    if (!x || !BRANCHES.has(name) || name === 'lbrk %i' || x.imm < first) return w;
    return (w & 0xFFFF00) | (name === 'bioz %i' ? first + 4 : first);       // to the idle, or to the ending
  })];
  const { reads } = checkProgram(words);
  return { words, start: new Map([...start].filter(([slot]) => reads.includes(slot))), dropped: bioz - first };
}

/** Whether the browser keeps something; where it keeps nothing there is nothing. @param {import('./upload.js').Options} o @param {string} key */
function kept(o, key) {
  try { return storeOf(o).getItem(key) !== null; } catch { return false; }
}

/** @param {any} unit @param {import('./upload.js').Options} o */
async function mayStore(unit, o) {
  if (!unit.features?.user) throw new UploadError('old-build', 'This unit\'s build of the firmware has no program 5.');
  await checkFirmware(unit);
  // These jobs keep a copy of what lay in this place too: it would no longer fit.
  if (kept(o, KEYS.pending)) throw new UploadError('pending-backup', 'An earlier upload did not finish: put the setups back first.', { needsRepair: true });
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
  let before;
  try {
    at('check', 'Checking the unit')(0, 1);
    await mayStore(unit, o);
    at('backup', 'Reading what is stored now')(0, 1);
    before = await readEeprom(unit, stored.BASE, stored.SIZE);
  } catch (e) {
    throw e instanceof UploadError ? e : new UploadError('link', `${lineFailed(e)} Nothing was changed.`, { cause: e });
  }
  if (o.signal?.aborted) throw new UploadError('cancelled', 'Cancelled.');
  try {
    await put(unit, data, at('write', 'Writing the program'), o.signal);
    at('verify', 'Reading it back')(0, 1);
    const back = await readEeprom(unit, stored.BASE, data.length);
    if (back.some((/** @type {number} */ b, /** @type {number} */ i) => b !== data[i]) || !await accepted(unit)) {
      throw new UploadError('verify', 'The unit does not hold what was written to it.');
    }
  } catch (e) {
    let now = 'The unit has no program 5 now: store it again.';
    try {
      await put(unit, before, at('restore', 'Putting back what was there'));
      now = await accepted(unit) ? 'The program that was stored before is back.' : 'The unit\'s memory is as before.';
    } catch { /* told */ }
    const said = e instanceof UploadError ? e.message : lineFailed(e);
    throw new UploadError(e instanceof UploadError ? e.code : 'link', `${said} ${now}`, { cause: e });
  }
  at('done', 'The program is stored')(1, 1);
  return { name: stored.shortName(program.name), bytes: data.length };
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
export async function readStoredPackage(unit) {
  const p = stored.parse(await readEeprom(unit, stored.BASE, stored.SIZE));
  if (!p) return null;
  const { source, ...rest } = newPackage(p.name || 'Program 5', '');
  return { ...rest, notes: 'Read from the unit, where it is program 5. The unit keeps no controls and no notes.', words: p.words.map((w) => hex(w, 6)),
    coefs: Object.fromEntries([...p.coefs].map(([slot, w]) => [`0x${hex(slot)}`, { raw: `0x${hex(w, 8)}` }])) };
}
