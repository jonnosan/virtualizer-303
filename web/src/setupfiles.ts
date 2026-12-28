/**
 * What the page adds to the unit's setups: names, which the unit stores none of, and files. The names are in the browser, the files are the owner's; both
 * look as they did before version 6 of the page, so that either page reads the other's.
 * @module setupfiles
 */
import { type Features, type Kit, DUO_PROGRAM, EMPTY_PATTERN, KITS, PROGRAMS, USER_PROGRAM, curves, fmtHz, kitOf, paramById } from './params';
import { type Setup, SETUP_LENGTH, SLOTS, parseSetup } from './setup';
import type { Slot } from './unit';
import { keep, kept } from 'jtx-panel-kit/core/store';

export const NAMES_KEY = 'virtualizer-303.setup-names';
/** The two kinds of file. */
const ONE = 'virtualizer-303/setup';
const ALL = 'virtualizer-303/setups';
const MAX_NAMES = 400;
export const NAME_LENGTH = 40;

export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (text: unknown) => (typeof text === 'string' && /^([0-9a-f]{2})+$/i.test(text)
  ? Uint8Array.from(text.match(/../g) ?? [], (x) => parseInt(x, 16)) : new Uint8Array());

/**
 * Names go with what is in a slot: so they are right again after a load, a copy or a visit to another unit. Each is kept twice, for
 * the sound in its slot ('3:d5...') and for the sound alone ('d5...'), which names it wherever it has no name of its own yet.
 */
export const names = {
  all(): Record<string, unknown> {
    try {
      const n: unknown = JSON.parse(kept(NAMES_KEY) ?? '{}');
      return n && typeof n === 'object' && !Array.isArray(n) ? n as Record<string, unknown> : {};
    } catch {
      return {};
    }
  },
  get(slot: number, bytes: Uint8Array): string {
    const all = names.all();
    const sound = toHex(bytes);
    return String(all[`${slot}:${sound}`] ?? all[sound] ?? '');
  },
  /** @param twins other slots with the same sound: they keep the name they have, or none */
  set(slot: number, bytes: Uint8Array, name: string, twins: number[] = []) {
    const sound = toHex(bytes);
    const text = name.trim().slice(0, NAME_LENGTH);
    const now: [string, unknown][] = [...twins.map((n): [string, unknown] => [`${n}:${sound}`, names.get(n, bytes)]), [`${slot}:${sound}`, text]];
    if (text) now.push([sound, text]);
    const keys = new Set([sound, ...now.map(([k]) => k)]);
    const entries = [...Object.entries(names.all()).filter(([k]) => !keys.has(k)), ...now];
    keep(NAMES_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_NAMES))));
  },
};

/** What is in a setup, as [heading, text] pairs. @param o how the unit stands: what it can do, and its program 5 by name (null: none is stored) */
export function contents({ program, values: v }: Setup, { features, user }: { features: Features; user: string | null }): [string, string][] {
  const p = PROGRAMS[program];
  const says = (id: string) => paramById(id).format(v[id]);
  const pattern = (random: string, builtIn: string) => (v[random] ? `random #${v[random]}` : v[builtIn] === EMPTY_PATTERN ? 'empty' : `built-in ${v[builtIn]}`);
  const lfos = [1, 2].filter((n) => v[`lfo${n}Depth`]).map((n) => `${n}: ${says(`lfo${n}Target`).toLowerCase()}`);
  return ([
    ['Program', program === USER_PROGRAM ? `5: ${user !== null ? `${user}, as it is stored` : 'none is stored, so program 0 comes instead'}` : `${program}: ${p.bass ? p.name.replace(/ \+ 606$/, '') : p.name}`],
    p.kit === '606' && p.bass && ['Kit', KITS[kitOf(program, v.drumBox > 0, features) as Kit]],
    ['Tempo', says('tempo')],
    p.bass && ['Bass', pattern('bassRandom', 'bassPattern')],
    program === DUO_PROGRAM && ['808 drums', pattern('bassRandom', 'bassPattern')],
    p.kit && [program === DUO_PROGRAM ? '606 drums' : 'Drums', pattern('drumRandom', 'drumPattern')],
    p.bass && ['Filter', `${fmtHz(curves.cutoffHz(v.cutoff))}, res. ${says('resonance')}`],
    lfos.length > 0 && ['LFO', lfos.join(', ')],
  ] as ([string, string] | false | null)[]).filter((x) => !!x);
}

export interface FileSetup {
  /** null: the file does not say */
  slot: number | null;
  name: string;
  bytes: Uint8Array;
}

/** Read a file of one or of several setups. Everything in it is checked, so that a bad file changes nothing in the unit. */
export function readSetupFile(text: string): FileSetup[] {
  let f: any = null;
  try { f = JSON.parse(text); } catch { /* told below */ }
  const list: any[] | null = f?.format === ONE ? [f] : f?.format === ALL && Array.isArray(f.setups) ? f.setups : null;
  if (!list) throw new Error('This is not a file of setups from this page.');
  const out = list.map((x) => ({
    slot: Number.isInteger(x?.slot) && x.slot >= 0 && x.slot < SLOTS ? x.slot as number : null,
    name: typeof x?.name === 'string' ? x.name.slice(0, NAME_LENGTH) as string : '',
    bytes: fromHex(x?.bytes),
  }));
  if (!out.length || out.some((x) => x.bytes.length !== SETUP_LENGTH || !parseSetup(x.bytes).ok)) {
    throw new Error('This file is damaged: nothing was written to the unit.');
  }
  if (f.format === ALL && (out.some((x) => x.slot === null) || new Set(out.map((x) => x.slot)).size !== out.length)) {
    throw new Error('This file does not say which setup belongs in which slot.');
  }
  return out;
}

const entry = (x: Pick<Slot, 'slot' | 'bytes'>) => ({ slot: x.slot, name: names.get(x.slot, x.bytes), bytes: toHex(x.bytes) });
const file = (what: object) => `${JSON.stringify(what, null, 2)}\n`;
/** One setup as a file. */
export const setupFile = (x: Pick<Slot, 'slot' | 'bytes'>) => file({ format: ONE, version: 1, ...entry(x) });
/** Several, for all the slots they are in. */
export const setupsFile = (list: Pick<Slot, 'slot' | 'bytes'>[]) => file({ format: ALL, version: 1, setups: list.map(entry) });
