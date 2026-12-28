/**
 * What the Sound code tab knows: the kit's SoundCode, whose jobs here are the DSP lab's (lab.ts), which run as steps on the page's Loader and put their own words to
 * what became of them. Around it is what only this firmware has: the example programs, the draft in the editor, and what must be agreed to first.
 * @module code
 */
import type { Asking } from 'jtx-panel-kit/core/asking';
import { later } from 'jtx-panel-kit/core/timer';
import type { Control, ProgramFile } from 'jtx-panel-kit/soundcode/program';
import { type CodeDevice, type Entry, type Read, type Said, SoundCode } from 'jtx-panel-kit/soundcode/code';
import type { Progress } from 'jtx-panel-kit/soundcode/loader';
import { CHIP, type Compiled, type Finding, addReads, compilePackage, newPackage, packageToJson, parsePackage } from './dsp/package';
import { STORE_WARNING } from './dsp/store';
import type { LabUnit } from './dsp/upload';
import type { Lab } from './lab';
import type { Model } from './model';
import { shortName } from './stored';

/** A program that can be sent: its file, and what the checks made of it. */
export interface Program extends Entry {
  file: ProgramFile;
  compiled: Compiled;
}
const MOST = 1 << 20;
const CHECK_MS = 250;
/** What the second editor holds; the rest of a file is its name and the program text. */
const DATA_FIELDS = ['author', 'notes', 'coefs', 'controls', 'midi'];
/** What the check says about writes to slots that nobody reads: only a matter for builds that make them. */
const SPOILERS = ['missing', 'missing-at-power-on'];

const aboutOf = (c: Compiled) => [c.author && `By ${c.author}.`, c.notes].filter(Boolean).join(' ');
export function programOf(id: string, file: ProgramFile): Program {
  const compiled = compilePackage(file);
  return { id, name: compiled.name, about: aboutOf(compiled), controls: compiled.controls, file, compiled };
}
const fileName = (t: string) => t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
export const nameInUnit = (c: Compiled) => shortName(c.name).toUpperCase();

/** The examples, each a file of its own that is loaded when they are first wanted; index.json has their order. */
const FILES = import.meta.glob<unknown>('../assets/programs/*.json', { import: 'default' });
const example = (name: string) => (FILES[`../assets/programs/${name}`] as () => Promise<unknown>)();

/** The program in the editor. */
export class Draft {
  /** the file as the last check found it */
  private file: ProgramFile = newPackage('Untitled', '');
  compiled: Compiled = compilePackage(this.file);
  name = '';
  source = '';
  data = '';
  dataError = '';
  /** changed, and not saved to a file */
  changed = false;
  /** the name it gets in the unit */
  short = '';
  private waiting: (() => void) | null = null;

  constructor(private readonly tell: () => void) {
    this.take(newPackage('Untitled', ''));
  }

  /** Put a file into the editor, also one with faults. */
  take(file: unknown) {
    this.file = file && typeof file === 'object' && !Array.isArray(file) ? { ...file } as ProgramFile : {} as ProgramFile;
    const c = this.compiled = compilePackage(this.file), has = this.file as unknown as Record<string, unknown>;
    this.name = c.name;
    this.short = nameInUnit(c);
    this.source = c.source;
    this.data = `${JSON.stringify(Object.fromEntries(DATA_FIELDS.filter((k) => k in has).map((k) => [k, has[k]])), null, 2)}\n`;
    this.dataError = '';
    this.changed = false;
    this.waiting?.();
    this.waiting = null;
    this.tell();
  }

  /** Typed in the editor; it is checked when the hand rests. */
  edit(what: Partial<Pick<Draft, 'name' | 'source' | 'data'>>) {
    Object.assign(this, what);
    this.changed = true;
    this.waiting?.();
    this.waiting = later(() => this.check(), CHECK_MS);
    this.tell();
  }

  /** Work out what the editor holds now. */
  check() {
    this.waiting?.();
    this.waiting = null;
    const file = this.file as unknown as Record<string, unknown>;
    file.name = this.name;
    if (this.source !== this.compiled.source) {
      file.source = this.source;
      delete file.words;                 // they were the old text's
    }
    this.dataError = '';
    try {
      const d: unknown = JSON.parse(this.data || '{}');
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('an object in { } is needed');
      for (const k of Object.keys(d)) if (!DATA_FIELDS.includes(k)) throw new Error(`the field "${k}" does not belong here (${DATA_FIELDS.join(', ')} do)`);
      for (const k of DATA_FIELDS) {
        if (k in d) file[k] = (d as Record<string, unknown>)[k];
        else delete file[k];
      }
    } catch (e) {
      this.dataError = (e as Error).message;
    }
    this.compiled = compilePackage(this.file);
    this.tell();
  }

  get errors(): Finding[] {
    return [...(this.dataError ? [{ code: 'data', message: `Values and controls: ${this.dataError}` }] : []), ...this.compiled.errors];
  }
  /** It as a program that can be sent, or null while something is wrong with it. */
  get program(): Program | null {
    const c = this.compiled;
    return this.errors.length ? null : { id: 'draft', name: c.name, about: aboutOf(c), controls: c.controls, file: { ...this.file }, compiled: c };
  }
  /** Read the slots that the firmware writes and this program doesn't use. */
  addReads(atPowerOn: boolean) {
    this.edit({ source: addReads(this.source, atPowerOn ? this.compiled.missingAtPowerOn : this.compiled.missing) });
    this.check();
  }
  /** As a file, or null: the values are no JSON yet, and what is wrong is in `errors`. */
  save(): { name: string; bytes: string } | null {
    this.check();
    if (this.dataError) return null;
    this.changed = false;
    this.tell();
    return { name: `${fileName(this.compiled.name)}.json`, bytes: packageToJson(this.file) };
  }
}

const own = (): never => { throw new Error('the lab has its own steps'); };

export class LabCode extends SoundCode<Program, LabUnit> {
  readonly draft: Draft;
  /** the last file that was chosen, as it is, for the editor: also one with faults */
  lastFile: unknown = null;
  /** the program that this page sent last, to run or to be installed */
  private sent: Program | null = null;
  private outcome: { said: Said; of: Model['unit']; lab: Model['lab'] } | null = null;
  private wanted = false;
  private readonly changed: () => void;

  constructor(private readonly m: Model, private readonly lab: Lab, private readonly asks: Asking) {
    const programs: Program[] = [], tell = () => m.tell('notice');
    const device: CodeDevice<Program, LabUnit> = {
      programs, stock: 'the unit\'s own program', kinds: CHIP.kinds,
      get lost() {
        return m.installed ? 'The installed program comes back when the unit is switched off and on. Any other one is gone after a program change, or when the unit is switched off.'
          : 'A program is gone after a program change, or when the unit is switched off, unless it is stored in the unit.';
      },
      loader: () => (m.unit ? m.loader : null),
      cannot: (what) => (what === 'back' ? (m.busy || m.lab || m.unknown ? '' : 'The unit runs its own program.') : this.notNow(what === 'store')),
      load: own, back: own,
      set: () => undefined,
      save: (p) => ({ name: `${fileName(p.name)}.json`, bytes: packageToJson(p.file) }),
      store: { label: 'Store in the unit', about: '', done: '', steps: own },
      files: { accept: '.json,application/json', most: MOST, read: (_name, bytes) => this.read(new TextDecoder().decode(bytes)) },
    };
    super(device, tell);
    this.changed = tell;
    this.draft = new Draft(tell);
  }

  /** The tab is on show: the examples are needed. The first one goes into the editor. */
  async examples() {
    if (this.wanted) return;
    this.wanted = true;
    try {
      const names = await example('index.json') as string[];
      for (const name of names) (this.device.programs as Program[]).push(programOf(name.replace(/\.json$/, ''), await example(name) as ProgramFile));
      if (!this.draft.changed && !this.draft.source) this.draft.take(this.device.programs[0].file);
    } catch {
      this.wanted = false;
      this.m.say('The examples could not be loaded.', true);
    }
    this.changed();
  }

  private read(text: string): Read<Program> {
    this.lastFile = null;
    const file = parsePackage(text) as ProgramFile, p = programOf('file', file);
    this.lastFile = file;
    return { program: p, errors: p.compiled.errors, warnings: this.warnings(p.compiled) };
  }
  /** Whether this unit leaves out writes that a program would not take. */
  get safe() { return !!this.m.unit && this.m.features.user; }
  warnings(c: Compiled): Finding[] {
    return c.warnings.filter((x) => !this.safe || !SPOILERS.includes(x.code));
  }

  /** Why nothing can be sent now, or "". */
  notNow(store = false): string {
    const { m } = this;
    if (m.busy || m.link.holds) return `Wait: ${m.link.holds ?? 'the unit is busy'}.`;
    if (m.needsRepair) return 'An earlier job broke off, and the setups are not back in the unit: see the notice at the top.';
    if (m.elsewhere) return 'Another tab of this page is working with the setups of a unit.';
    if (!store) return '';
    if (!m.features.user) return 'The firmware in this unit keeps no program of your own.';
    if (m.installed) return 'Remove the program that starts at power-on first: it lies in the same place.';
    return m.leftOver || m.displaced ? 'Something of an earlier job is still only in this browser: see the notice at the top.' : '';
  }

  /** Ask, then look again: time has passed. */
  private async agree(lines: string[], yes: string) {
    const { unit } = this.m;
    return await this.asks.ask({ lines, yes, no: 'Cancel' }) && !!unit && this.m.unit === unit;
  }
  /** Do something of the lab's, and keep what it said for the tab. */
  async does<T>(job: () => Promise<T>): Promise<T> {
    const { toast } = this.m;
    this.outcome = null;
    const out = await job();
    if (this.m.toast && this.m.toast !== toast) this.outcome = { said: this.m.toast, of: this.m.unit, lab: this.m.lab };
    this.changed();
    return out;
  }

  // ---- what the kit's tab asks for
  override get now(): Progress | null {
    const p = this.lab.progress, l = super.now;
    return p ? { why: p.title, words: p.text || p.title, done: 0, of: 0, share: p.share, canStop: p.canStop, back: l?.back ?? false } : l;
  }
  /** Good news goes when another program runs than when it was said. */
  override get said(): Said | null {
    const o = this.outcome;
    return o && o.of === this.m.unit && (o.said.bad || o.lab === this.m.lab) ? o.said : null;
  }
  override get running(): Program | null { return this.sent && this.m.lab?.compiled === this.sent.compiled ? this.sent : null; }
  override value(p: Program, c: Control) { return this.running === p ? this.lab.value(c) : c.default; }
  override set(p: Program, c: Control, value: number) { if (this.running === p && !this.now) void this.lab.set(c, Math.min(c.max, Math.max(c.min, value))); }
  override stop() {
    const can = !!this.lab.progress?.canStop;
    this.lab.stop();
    return can;
  }

  /** Run a program: about half a minute. */
  override async load(p: Program) {
    const c = p.compiled;
    if (this.why('load') || !await this.agree([`Run "${c.name}" on the unit?`, 'Turn your monitors down first: a new program can be loud, and for a moment it runs with the values the last one left.',
      'It takes about half a minute. The setups are moved out of the way and put back; the program runs until you go back to the unit\'s own or switch the unit off.'], 'Upload and run')) return null;
    const no = this.why('load');
    if (no) return this.m.say(no, true), null;
    await this.does(() => this.lab.start(c));
    this.isIn(p);
    return null;
  }
  /** The controls of a program are shown while it is the one that runs. */
  private isIn(p: Program) {
    if (this.m.lab?.compiled === p.compiled) this.sent = p;
    this.changed();
  }
  /** Install a program at power-on; it runs at once. The owner has agreed. Returns the backup of the setups. */
  async install(p: Program, replaceKept: boolean) {
    const backup = await this.does(() => this.lab.install(p.compiled, replaceKept));
    this.isIn(p);
    return backup;
  }
  override async back() {
    if (!this.why('back')) await this.does(() => this.lab.back());
    return null;
  }
  /** Keep a program in the unit as program 5, and start it. */
  override async store(p: Program, name = nameInUnit(p.compiled)) {
    const c = p.compiled, { m } = this, old = m.user, no = this.why('store') || this.lab.unfit(c);
    if (no) return m.say(no, true), null;
    if (!await this.agree([`Store "${c.name}" in the unit?`, STORE_WARNING, ...(old ? [`"${old.name || 'A program without a name'}" is stored there now and will be lost. "Open the stored one" below keeps it in the editor, where you can save it as a file.`] : []),
      ...(this.lab.isMoved(c) ? ['Its controls are stored as they stand now.'] : []),
      'It takes about 10 seconds. The program starts afterwards: turn your monitors down, a new one can be loud. Its own knobs stay on this page only; in the unit it answers to notes and to the controllers it reads.'], 'Store and start')) return null;
    const later = this.why('store');
    if (later) return m.say(later, true), null;
    await this.does(() => this.lab.store(c, name));
    return null;
  }
}
