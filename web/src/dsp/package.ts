/**
 * Program packages: a DSP program with its name, starting values and controls in one JSON file.
 * The format is described in docs/dsp-program-format.md. It is older than the kit's (soundcode/program), which reads and writes it as it always was;
 * here is only what is this firmware's own: which slots a note sets, and which ones the firmware writes by itself.
 *
 * All texts of a package come from whoever made it: show them as text, never as HTML.
 */
import { MAX_INSTRUCTIONS, hex } from 'jtx-panel-kit/chips/tms57002/asm';
import { type TmsCheck, checkProgram as checkOn } from 'jtx-panel-kit/chips/tms57002/check';
import { SLOTS, tms57002 } from 'jtx-panel-kit/chips/tms57002/chip';
import * as kit from 'jtx-panel-kit/soundcode/program';
import { ACCENT_VELOCITY, FIRMWARE_NOTE_SLOTS, HOST_SLOT, POWER_ON, LIVE_SLOTS, POWER_ON_SLOTS, ST0_BOARD, ST1_USUAL, firmwarePitch, firmwareWrites } from './firmware';

/** How the chip is built into the unit. delaySlots was measured on a unit. */
const BOARD = { rate: 46875, hostSlot: HOST_SLOT, host: 'the 8051', setup: [ST0_BOARD, ST1_USUAL] as const, delaySlots: 14 };
export const CHIP = tms57002(BOARD);
export const FORMAT: kit.Format<TmsCheck> = { chip: CHIP, device: 'vp303', own: { format: 'virtualizer-303/dsp-program', version: 1 }, more: ['midi'] };

export type Finding = kit.Finding;
export type Control = kit.Control;
/** @param words st0, st1, instructions @param lines the source line of each word */
export const checkProgram = (words: ArrayLike<number>, lines?: readonly number[]): TmsCheck => checkOn(words, BOARD, lines);

export type NoteRole = 'pitch' | 'pitchJump' | 'gate' | 'velocity' | 'gateVelocity' | 'trigger' | 'accent';
const ROLES: NoteRole[] = ['pitch', 'pitchJump', 'gate', 'velocity', 'gateVelocity', 'trigger', 'accent'];
export type Midi = Partial<Record<NoteRole, number[]>>;

export interface Compiled extends kit.Compiled<TmsCheck> {
  /** slots the firmware writes and the program does not read: builds without program 5 write them all the same, and each such write spoils the next one */
  missing: number[];
  /** the same for the further slots it writes when the program starts at power-on */
  missingAtPowerOn: number[];
  midi: Midi;
  /** true: MIDI notes and the sequencer play it without this page */
  firmwareNotes: boolean;
}

/** The coefficient word of a control at a value (in the control's unit). */
export const controlWord = (c: Control, value: number) => kit.controlWord(CHIP.kinds, c, value);
/** The value of a control with its knob at `position` (0-1). */
export const controlValue = (c: Control, position: number) => kit.controlValue(CHIP.kinds, c, position);
/** Where the knob stands (0-1) for a value: the inverse of controlValue. */
export const controlPosition = (c: Control, value: number) => kit.controlPosition(CHIP.kinds, c, value);
/** A control's value as text, with its unit. */
export const formatValue = (kind: string, v: number) => kit.sayValue(CHIP.kinds, kind, v);

function parseMidi(m: unknown): Midi {
  const out: Midi = {};
  if (m === undefined || m === null) return out;
  if (typeof m !== 'object' || Array.isArray(m)) throw new Error('must be an object');
  for (const [k, v] of Object.entries(m)) {
    if (!ROLES.includes(k as NoteRole)) throw new Error(`no role "${k}" (known: ${ROLES.join(', ')})`);
    out[k as NoteRole] = (Array.isArray(v) ? v : [v]).map(SLOTS.read);
  }
  return out;
}

/** Check and compile a package. Never throws: everything wrong is in `errors`. @param pkg the parsed JSON */
export function compilePackage(pkg: unknown): Compiled {
  const c = kit.compile(pkg, FORMAT);
  const { check, errors, warnings, assembled } = c;
  const reads = new Set(check.reads);
  let midi: Midi = {};
  try { midi = parseMidi(c.file.midi); } catch (e) { errors.push({ code: 'midi', message: `midi: ${(e as Error).message}` }); }
  for (const [role, slots] of Object.entries(midi)) {
    for (const s of slots) if (assembled && !reads.has(s)) warnings.push(kit.unread(CHIP, `midi ${role}`, s));
  }
  const firmwareNotes = Object.keys(midi).length > 0 && Object.entries(midi).every(([role, slots]) =>
    slots.every((s) => (FIRMWARE_NOTE_SLOTS as Record<string, number[]>)[role]?.includes(s)));
  const good = assembled && !errors.length;
  const missing = good ? LIVE_SLOTS.filter((s) => !reads.has(s)) : [];
  const missingAtPowerOn = good ? POWER_ON_SLOTS.filter((s) => !reads.has(s) && !LIVE_SLOTS.includes(s)) : [];
  const names = (slots: number[]) => slots.map((s) => `c(${hex(s)})`).join(' ');
  if (missing.length) {
    warnings.push({ code: 'missing', message: `on notes and controllers the firmware writes ${names(missing)}, which the program does not read. `
      + 'In a unit with an earlier build of the firmware each such write spoils the next one, so a pitch, a level or the filter can get a wrong value, even full scale. Read each of them once a sample: a lacc before the bioz is enough' });
  }
  if (missingAtPowerOn.length) {
    warnings.push({ code: 'missing-at-power-on', message: `to start at power-on in a unit with an earlier build it must also read ${names(missingAtPowerOn)}: the firmware writes them then` });
  }
  const late = good ? LIVE_SLOTS.filter((s) => reads.has(s) && !check.sure.includes(s)) : [];
  if (late.length) {
    warnings.push({ code: 'late', message: `the program reads ${names(late)} only behind a branch, or through a pointer that is not set by an lcak just before. `
      + 'Later builds of the firmware cannot count on that and do not write them, so notes or controllers do nothing there. Read them before the first branch' });
  }
  return { ...c, midi, firmwareNotes, missing, missingAtPowerOn };
}

/** Read a package file. @returns the package, for compilePackage */
export const parsePackage = kit.parseFile;
/** A package as a file: long texts become lists of lines, so that a change is easy to see. */
export const packageToJson = kit.fileText;

/**
 * The source text with a plain read of each slot, put before the ending.
 * @returns unchanged if it has no `bioz` line
 */
export function addReads(source: string, slots: number[]): string {
  const lines = source.split('\n');
  const at = lines.findLastIndex((l) => /^\s*([a-z_]\w*:\s*)?bioz\b/i.test(l));
  if (at < 0 || !slots.length) return source;
  // a target given as a number moves along
  lines[at] = lines[at].replace(/(bioz\s+)([0-9a-f]{2})\b/i, (_, a: string, n: string) => a + hex(parseInt(n, 16) + slots.length));
  lines.splice(at, 0, '# ---- slots the firmware writes and this program does not use: read, or in earlier builds each write to one would spoil the next',
    ...slots.map((s) => `lacc c(${hex(s)})`), '');
  return lines.join('\n');
}

/** A new, empty package around a source text. */
export const newPackage = (name: string, source: string): kit.ProgramFile => ({ ...kit.newFile(FORMAT, name, source), midi: {} });

/**
 * What the firmware itself writes to the program's slots, for the editor: `slot` -> the events. Slots it leaves alone are absent.
 */
export function firmwareEffects(c: Compiled) {
  return c.check.reads.filter((slot) => !c.check.dummies.includes(slot)).map((slot) => ({ slot, writes: firmwareWrites(slot) })).filter((x) => x.writes.length);
}

/**
 * Slots that start differently when the unit loads the program by itself at power-on (the firmware then writes the 303 voice's
 * values, not the package's).
 *
 */
export function powerOnDifferences(c: Compiled): { slot: number; wanted: number; powerOn: number; }[] {
  return [...c.start].map(([slot, wanted]) => ({ slot, wanted, powerOn: POWER_ON.get(slot) ?? 0 })).filter((x) => x.wanted !== x.powerOn);
}

/**
 * The coefficient writes of a note, for a program whose note slots are not the firmware's.
 * @param event  legato: a note is already held
 * @returns in the order to write them
 */
export function noteWrites(c: Compiled, { on, note, velocity = 0, legato = false }: { on: boolean; note: number; velocity?: number; legato?: boolean; }): { slot: number; word: number; }[] {
  const out: { slot: number; word: number; }[] = [];
  const put = (role: NoteRole, word: number) => { for (const slot of c.midi[role] ?? []) out.push({ slot, word }); };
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
