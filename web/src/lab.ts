/**
 * The DSP lab's jobs on the unit, without their looks: running a program, storing one as program 5, installing one at power-on, and the ways back.
 * Each asks nothing by itself. Where the owner has to agree first, it says so in its comment; where the unit doesn't seem to be the one that a backup
 * came from, it answers 'other-unit', nothing was changed, and it may be called again with `confirmed`.
 * @module lab
 */
import { type Compiled, type Control, controlWord } from './dsp/package';
import type { ProgramFile } from 'jtx-panel-kit/soundcode/program';
import { discardStore, displacedPackage, putBackStored, readStoredPackage, removeStored, storeJob, storedForm } from './dsp/store';
import * as upload from './dsp/upload';
import type { Model } from './model';
import { USER_PROGRAM } from './params';
import { measure, shortName } from './stored';

/** How far a job is, of all its phases together: [from, share of the time]. */
type Phases = Partial<Record<upload.Phase, [number, number]>>;
const PHASES: Phases = { check: [0, 0.01], backup: [0.01, 0.06], write: [0.07, 0.5], load: [0.57, 0.02], values: [0.59, 0.11], restore: [0.7, 0.29], verify: [0.99, 0.01], done: [1, 0] };
/** The same for storing one as program 5. */
const STORE_PHASES: Phases = { check: [0, 0.01], backup: [0.01, 0.12], write: [0.13, 0.7], verify: [0.83, 0.16], restore: [0.1, 0.89], done: [1, 0] };

export interface Progress {
  title: string;
  text: string;
  /** 0 to 1 */
  share: number;
  canStop: boolean;
}
/** undefined: it failed or was stopped, and the owner was told. */
export type Done<T> = T | 'other-unit' | undefined;

export class Lab {
  /** the job on show, or null */
  progress: Progress | null = null;
  private stopping: AbortController | null = null;
  /** plays the running program from the page */
  private player: { of: Compiled; it: upload.ProgramPlayer; queue: Promise<unknown> } | null = null;
  /** the newest value of each control that waits for the one before it */
  private readonly wanted = new Map<string, number>();
  private readonly sending = new Set<string>();

  constructor(private readonly m: Model) {}

  /** The owner's Stop. */
  stop() {
    if (this.progress?.canStop) this.stopping?.abort();
  }

  /** Whether a job may begin: nothing of an earlier one is left over. */
  get ready(): boolean {
    const { m } = this;
    return !!m.unit && !m.busy && !m.link.holds && !m.needsRepair && !m.elsewhere;
  }

  /** The same for program 5, which lies where some of that is kept. */
  get readyToStore(): boolean {
    const { m } = this;
    return this.ready && !m.installed && !m.leftOver && !m.displaced;
  }

  /** A long job with the unit, with its progress on show, and afterwards a look at how things stand.
   *  @param job gets how to tell its progress, and its options */
  private async work<T>(title: string, canStop: boolean, phases: Phases, job: (progress: upload.OnProgress, o: upload.Options) => Promise<T>): Promise<Done<T>> {
    const { m } = this;
    if (!m.unit || m.notNow()) return undefined;
    const stop = this.stopping = new AbortController();
    this.progress = { title, text: '', share: 0, canStop };
    m.tell('notice');
    try {
      return await job((p) => {
        const [from, size] = phases[p.phase] ?? [0, 0];
        const locked = !this.progress?.canStop || ['load', 'values', 'verify', 'restore', 'done'].includes(p.phase);
        this.progress = { title, text: p.text, share: from + size * (p.total ? p.done / p.total : 0), canStop: !locked };
        m.tell('notice');
      }, { ...m.labOptions, signal: stop.signal });
    } catch (e) {
      const { code, needsRepair, message } = e as Partial<upload.UploadError>;
      if (code === 'other-unit') return 'other-unit';
      if (code !== 'cancelled') m.say(String(message ?? e), true);
      else if (needsRepair) m.say('Cancelled, but the setups are not back in the unit yet: see the notice at the top of the page.', true);
      else if (phases === STORE_PHASES) m.say(String(message), true);
      else m.say('Cancelled. The setups are as before.');
      return undefined;
    } finally {
      this.progress = this.stopping = null;
      m.tell('notice');
      m.tell('setups');
      m.changed();
    }
  }

  /** Through the page's Loader, which then knows what runs. */
  private async steps<T>(why: string, make: () => upload.LabJob<T>): Promise<T> {
    const job = make();
    const out = await this.m.loader.do(why, job.steps);
    if (out.is === 'refused') throw new Error(out.words);
    return job.end(out);
  }

  /** Other long jobs of the lab. */
  private other<T>(why: string, job: (unit: upload.LabUnit) => Promise<T>): Promise<T> {
    return this.m.alone(async (unit) => {
      try {
        return await job(unit);
      } finally {
        await this.m.lookAfter(unit);
      }
    }, why);
  }

  /** Run a program: about half a minute. A new one can be loud: the owner agrees first. Returns whether it runs. */
  async start(c: Compiled): Promise<boolean> {
    const { m } = this;
    const r = await this.work(`Uploading "${c.name}"`, true, PHASES, (progress, o) => this.steps('uploading a program', () => upload.uploadJob(c, progress, o)));
    if (!r || r === 'other-unit') return false;
    const gone = m.entered(c);
    m.say(gone ?? `"${c.name}" runs on the unit`, !!gone);
    m.tell('notice');
    m.changed();
    return !gone;
  }

  /** Back to the firmware's own program. */
  async back() {
    const { m } = this;
    const r = await m.run(() => m.alone((unit) => upload.returnToFirmware(unit, m.labOptions), 'going back to the 303'));
    if (!r) return;
    m.labEnded();
    if (r.prog) m.say(`Program ${r.prog} is back: ${m.programName(r.prog)}`);
    else m.say(r.soundKept ? 'The 303 is back, with its sound' : 'The 303 is back, with the default sound');
  }

  /** The program to go back to from one of the lab. */
  get before(): number {
    try {
      return upload.runningProgram(this.m.labOptions)?.prog ?? 0;
    } catch {
      return 0;
    }
  }

  // ---- program 5
  /** This program runs, and its controls were moved. */
  isMoved(c: Compiled): boolean {
    const { lab } = this.m;
    return !!lab?.values?.size && !!lab.compiled && JSON.stringify([lab.compiled.words, lab.compiled.controls]) === JSON.stringify([c.words, c.controls]);
  }

  /** What would be stored: its starting values, or where its controls stand while it runs. */
  storable(c: Compiled) {
    const start = new Map(c.start), values = this.m.lab?.values;
    if (values && this.isMoved(c)) for (const x of c.controls) if (values.has(x.id)) start.set(x.slot, controlWord(x, values.get(x.id) as number));
    return storedForm(c, start);
  }

  /** Why it can't be stored, or "". */
  unfit(c: Compiled): string {
    const form = this.storable(c), { problems } = measure(form.words, form.start);
    return problems.length ? `This program cannot be stored: ${problems.join('; ')}.` : '';
  }
  /** The bytes it would take in the unit. */
  sizeOf(c: Compiled): number {
    const form = this.storable(c);
    return measure(form.words, form.start).bytes;
  }

  /** Store a program as program 5 and start it: about 10 seconds. What is stored there now is lost: the owner agrees first. */
  async store(c: Compiled, name: string): Promise<boolean> {
    const { m } = this;
    const form = this.storable(c), short = shortName(name) || 'PROGRAM';
    const r = await this.work(`Storing "${c.name}"`, true, STORE_PHASES, (progress, o) =>
      this.steps('storing a program', () => storeJob({ name: short, words: form.words, start: form.start }, progress, o)));
    if (!r || r === 'other-unit') return false;
    const runs = await m.run(() => m.startUser());
    m.say(runs ? `"${r.name}" is stored and runs as program 5` : `"${r.name}" is stored. Choose program 5 to start it.`);
    return true;
  }

  /** The stored program, for the editor. */
  async openStored(): Promise<ProgramFile | null> {
    const { m } = this;
    const p = await m.run(() => m.alone((unit) => readStoredPackage(unit), 'reading program 5'));
    if (!p && m.unit) m.say('There is no good program in the unit.', true);
    return p ?? null;
  }

  /** Take program 5 away. The owner agrees first. */
  async removeStored() {
    const { m } = this;
    const done = await m.run(() => m.alone(async (unit) => {
      await removeStored(unit, m.labOptions);
      await m.readUser(unit);
      return true;
    }, 'removing program 5'));
    if (done) m.say('The unit has no program 5 any more');
  }

  selectStored() {
    return this.m.setProgram(USER_PROGRAM);
  }

  // ---- at power-on
  /** This browser keeps the setups of an earlier installation, and there is room for one backup only: the owner must agree to lose them. */
  get wouldReplaceKept(): boolean {
    return !this.m.installed && this.m.hasBackup;
  }

  /** Install a program at power-on. The owner has read INSTALL_WARNING and agreed. Returns the backup of the setups, for a file that the owner keeps. */
  async install(c: Compiled, replaceKept = false): Promise<string | null> {
    const { m } = this;
    const r = await this.work(`Installing "${c.name}"`, true, PHASES, (progress, o) =>
      this.steps('installing a program', () => upload.installJob(c, progress, { ...o, confirmed: true, replaceKept })));
    if (!r || r === 'other-unit') return null;
    m.installed = true;
    const gone = m.entered(c);
    m.say(`Installed. The backup of the setups is in your downloads: keep it.${gone ? ` ${gone} It starts with the unit when you switch it on.` : ''}`, !!gone);
    m.tell('notice');
    m.changed();
    return upload.backupToText(r.backup);
  }

  /** The kept backup as a file, or null. */
  keptBackup(): string | null {
    try {
      const b = upload.installedBackup(this.m.labOptions);
      if (b) return upload.backupToText(b);
      this.m.say('This browser has no backup of the setups.', true);
    } catch (e) {
      this.m.say((e as Error).message, true);
    }
    return null;
  }

  /** Remove the installed program, and put the setups back; or put those of a backup file into a unit that has none installed (then the owner has
   *  agreed that all eight are overwritten: `confirmed`). */
  async uninstall(backup?: upload.Backup, confirmed = false): Promise<Done<true>> {
    const { m } = this;
    const was = m.installed;
    const r = await this.work(was ? 'Removing the program' : 'Putting the setups back', false, PHASES, (progress, o) =>
      this.other(was ? 'removing the program' : 'putting the setups back', (unit) => upload.uninstall(unit, progress, { ...o, confirmed, ...(backup && { backup }) })));
    if (!r || r === 'other-unit') return r;
    m.installed = false;
    m.say(!was ? `The setups of the file are in the unit.${r.programKept ? ' Program 5 is as before.' : ''}` : r.setupsRestored ? 'Removed. The setups are back.' : 'Removed. The setup slots are empty.');
    m.tell('notice');
    m.changed();
    return true;
  }

  // ---- what an earlier job left over (Model: pending, leftOver, displaced)
  /** Put back the setups of a job that broke off, from this browser or from a file. */
  repair(confirmed = false, backup?: upload.Backup): Promise<Done<true>> {
    return this.putBack('Putting the setups back', 'The setups are back', 'This browser has no setups to put back: nothing was written. Use a backup file.', (unit, progress, o) =>
      upload.repair(unit, progress, { ...o, confirmed, ...(backup && { backup }) }));
  }

  /** Put back the setups that were set aside for a program which is no longer installed. */
  putLeftOverBack(confirmed = false): Promise<Done<true>> {
    return this.putBack('Putting the setups back', 'The setups are back', '', async (unit, progress, o) => !!await upload.uninstall(unit, progress, { ...o, confirmed }));
  }

  /** Put back what a store that broke off has displaced. */
  putDisplacedBack(confirmed = false): Promise<Done<true>> {
    const { displaced } = this.m;
    const old = displaced && displacedPackage(displaced.kept);
    return this.putBack('Putting back what was there', old ? `"${String(old.name)}" is back as program 5` : 'What was there before is back', 'This browser has nothing to put back.', (unit, progress, o) =>
      putBackStored(unit, progress, { ...o, confirmed }));
  }

  private async putBack(title: string, done: string, nothing: string, job: (unit: upload.LabUnit, progress: upload.OnProgress, o: upload.Options) => Promise<boolean>): Promise<Done<true>> {
    const r = await this.work(title, false, { restore: [0, 1], done: [1, 0] }, (progress, o) => this.m.alone(async (unit) => {
      try {
        if (!await job(unit, progress, o)) throw new Error(nothing);
        return true as const;
      } finally {
        if (this.m.unit === unit) await this.m.readKept(unit).catch(() => {});
      }
    }, title.replace(/^P/, 'p')));
    if (r === true) this.m.say(done);
    return r;
  }

  /** Forget a copy that is only in this browser. The owner agrees first. */
  async forget(what: 'pending' | 'leftOver' | 'displaced') {
    const { m } = this;
    await m.run(async () => {
      await { pending: upload.discardPending, leftOver: upload.discardInstalled, displaced: discardStore }[what](m.labOptions);
      if (m.unit) await m.readKept(m.unit);
    });
    m.tell('notice');
    m.changed();
  }

  // ---- the running program's keys and controls
  private playerOf(c: Compiled) {
    const { m } = this;
    if (this.player?.of === c && this.player.it.unit === m.unit) return this.player;
    const it = new upload.ProgramPlayer(m.unit as upload.LabUnit, c);
    m.player = { stopNow: () => it.stopNow(), get hangs() { return it.hangs; }, end: () => this.next(c, (x) => x.endHanging()) };
    return (this.player = { of: c, it, queue: Promise.resolve() });
  }

  /** Notes one after the other: a slot written late must not undo the next note. */
  private next(c: Compiled, job: (it: upload.ProgramPlayer) => Promise<unknown>) {
    const { unit } = this.m, p = this.playerOf(c);
    p.queue = p.queue.then(() => job(p.it)).catch((e: unknown) => { if (this.m.unit === unit) this.m.say(e instanceof Error ? e.message : String(e), true); });
  }

  /** False: not played, and the owner was told why. */
  noteOn(note: number, velocity: number): boolean {
    const c = this.m.lab?.compiled;
    if (!c || !this.m.unit) return false;
    if (c.firmwareNotes) return this.m.noteOn(note, velocity);
    this.next(c, (it) => it.noteOn(note, velocity));
    return true;
  }

  noteOff(note: number) {
    const c = this.m.lab?.compiled;
    if (!c || !this.m.unit) return;
    if (c.firmwareNotes) this.m.noteOff(note);
    else this.next(c, (it) => it.noteOff(note));
  }

  /** Where a control of the running program stands. */
  value(x: Control): number {
    return this.m.lab?.values?.get(x.id) ?? x.default;
  }

  /** Move a control of the running program; writes follow each other, only the last value waits. */
  async set(x: Control, value: number) {
    const { m } = this, { unit, lab } = m;
    if (!unit || !lab?.compiled) return;
    (lab.values ??= new Map()).set(x.id, value);
    this.wanted.set(x.id, value);
    m.changed();
    if (this.sending.has(x.id)) return;
    this.sending.add(x.id);
    try {
      while (this.wanted.has(x.id) && m.unit === unit) {
        const v = this.wanted.get(x.id) as number;
        this.wanted.delete(x.id);
        await upload.setControl(unit, x, v);
      }
    } catch (e) {
      if (m.unit === unit) m.say((e as Error).message, true);
    } finally {
      this.wanted.delete(x.id);
      this.sending.delete(x.id);
    }
  }
}
