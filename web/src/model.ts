/**
 * What the page knows and does, without its looks: the connection, the values to show, sending controls at a bearable rate, long jobs.
 *
 * A value on show is the one last moved here for as long as the unit may not have it yet, and the unit's own from then on.
 *
 * The connection is the kit's (Link): the ports, one tab at a time, letting go. The line to the unit is this firmware's own (connection.ts, unit.ts). A
 * unit is only `unit` here once firmware 3.03 has answered and its sound was read; until then nothing but a ping goes out, and `state` says how far it is.
 * @module model
 */
import { holdUnit } from 'jtx-panel-kit/core/guards';
import { Link } from 'jtx-panel-kit/core/link';
import { Log } from 'jtx-panel-kit/core/log';
import type { MidiAccessLike } from 'jtx-panel-kit/core/midi';
import type { Port } from 'jtx-panel-kit/core/port';
import type { Session } from 'jtx-panel-kit/core/session';
import { later } from 'jtx-panel-kit/core/timer';
import { Topics } from 'jtx-panel-kit/core/topics';
import { Loader, UNKNOWN, STOCK } from 'jtx-panel-kit/soundcode/loader';
import { DEMO, REAL, UnitLine } from './connection';
import { DemoPort } from './demo/demo';
import { takeLock } from './dsp/locks';
import type { Compiled } from './dsp/package';
import { type Displaced, lookAtStore, pendingStore } from './dsp/store';
import * as upload from './dsp/upload';
import { LOG_BYTES, meaning } from './midilog';
import { type Channel, type Features, type Kit, type Option, type Param, DUO_PROGRAM, NO_FEATURES, PICKS, PROGRAMS, USER_PROGRAM, defaultOf, kitOf, kitPlays, paramByCC, paramById } from './params';
import type { head } from './stored';
import { type Display, type Sound, type Unit, FIRMWARE, TimeoutError, UnidentifiedError } from './unit';

/** At most one message of a control in this time, ms: about 60 a second. (The kit's Pacer has one gap for all controls together; here each has its own,
 *  so that two hands on two knobs don't slow each other down, and the last value of each always goes out.) */
const CONTROL_MS = 17;
/** This long after the last movement of a control the unit is asked what it made of it. */
const SETTLE_MS = 350;
/** The programs whose waveform cannot be changed, with its CC value. */
const FIXED_WAVE: Record<number, number | undefined> = { 1: 0, 3: 127 };
/** So long after a restart the unit may still be on its way to the program that starts with it. */
const START_MS = 4000;
/** While no unit answers it is asked again this often: it may be switched on later. */
const AGAIN_MS = 2000;
/** The names of the ports chosen last, as every version of this page has kept them. */
const PORTS_KEY = 'virtualizer-303.ports';
/** One tab of this page has a unit at a time. */
export const UNIT_LOCK = 'virtualizer-303-unit';
/** The page before version 6 locks a unit by the name of its port. Both pages may be open side by side, so this one takes that lock too. */
export const lockOf = (port: string) => `virtualizer-303.unit.${port}`;

export type State =
  /** no connection */
  | 'none'
  | 'connecting'
  /** ports or the demo unit are there, but no unit that this page can work with: `failure` says why */
  | 'silent'
  | 'on';
export type Topic = 'state' | 'changed' | 'display' | 'setups' | 'notice' | 'toast';
export interface Failure {
  title: string;
  lines: string[];
}
export interface Toast {
  text: string;
  bad: boolean;
}
/** A DSP program of ours that runs. */
export interface Lab {
  name: string;
  /** null: it was started on an earlier visit, or with the unit */
  compiled: Compiled | null;
  /** where its controls stand, by id, if they were moved */
  values?: Map<string, number>;
}

/** The browser's storage. Even asking for it can fail where the browser blocks site data, so nothing asks before it is used. */
const realStore: upload.Store = {
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
};
/** The same for the demo unit's DSP lab, apart from the real unit's: a backup of one must never go into the other. */
const demoStore: upload.Store = {
  getItem: (k) => localStorage.getItem(`demo:${k}`),
  setItem: (k, v) => localStorage.setItem(`demo:${k}`, v),
  removeItem: (k) => localStorage.removeItem(`demo:${k}`),
};
/** For a second demo unit in another tab: it keeps nothing. */
function ownStore(): upload.Store {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

/** Programs as people read them: '0', '0, 1 and 3', '1 to 4'. */
export function programList(list: ReadonlyArray<number>) {
  if (list.length > 2 && list[list.length - 1] - list[0] === list.length - 1) return `${list[0]} to ${list[list.length - 1]}`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : String(list[0]);
}

const words = (e: unknown) => String(e instanceof Error ? e.message : e);
const now = () => performance.now();
const nobodyLooks = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
/** Once, when the page is drawn next; a hidden page is not drawn. */
const nextFrame = (fn: () => void) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));

export interface ModelOptions {
  /** tests: the browser's MIDI */
  midi?: () => Promise<MidiAccessLike>;
  /** tests: the demo unit */
  demo?: (persist: boolean) => DemoPort;
}

export class Model {
  readonly log: Log;
  readonly link: Link;
  state: State = 'none';
  /** Why no unit is there. */
  failure: Failure | null = null;
  /** The last word to the owner. */
  toast: Toast | null = null;
  unit: Unit | null = null;
  demo: DemoPort | null = null;
  sound: Sound | null = null;
  display: Display | null = null;
  /** What the unit has stored as program 5. */
  user: ReturnType<typeof head> = null;
  /** A DSP program that was sent to the unit and runs there. */
  lab: Lab | null = null;
  /** The steps of the DSP lab run here, and `loader.runs` is what the DSP plays: ours, the unit's own ("stock"), or not known. */
  loader: Loader<upload.LabUnit>;
  /** A DSP program starts at power-on: there is no room for setups. */
  installed = false;
  /** A job in the DSP lab broke off and the setups are not back. */
  needsRepair = false;
  /** What the browser keeps of it; belongs: it goes with what this unit holds; damaged: it cannot be used. */
  pending: { time: string; program: string; belongs: boolean; damaged: boolean } | null = null;
  /** Setups kept for an installed program, while this unit has none installed and seems to miss them. */
  leftOver: upload.Backup | null = null;
  /** A store of program 5 broke off: what was there before is only in this browser, and how the unit stands to it. */
  displaced: { kept: Displaced; belongs: boolean; complete: boolean; broken: number[] } | null = null;
  /** When the unit was last seen to restart with an installed program. */
  private startedAt = -Infinity;
  /** The browser keeps setups for an installed program, of whatever unit. */
  hasBackup = false;
  /** Another tab of this page has a job of the DSP lab under way. */
  elsewhere = false;
  /** Plays a DSP program of ours outside of the Unit's own notes. stopNow: the page lets go of the unit. hangs: the end of a note got lost, and
   *  end() sends it again, once the unit has said that the program still runs. */
  player: { stopNow(): void; readonly hangs: boolean; end(): void } | null = null;
  /** The program that went in last on this visit, with its controls. */
  private sent: Compiled | null = null;
  /** It has just gone in, and the unit has not yet been seen to play it. */
  private unseen = false;
  /** The unit was switched off and on while a long job had it. */
  private restartedInJob = false;
  /** A long job has the unit. */
  busy = false;

  private readonly topics = new Topics<Topic>();
  private line: UnitLine | null = null;
  /** the demo unit's storage for the lab */
  private demoKeeps: upload.Store = demoStore;
  /** what was moved here, until the unit's own value is known */
  private readonly touched = new Map<string, { value: number; at: number }>();
  /** The last value of every control moved here. */
  private readonly mine = new Map<string, number>();
  private readonly senders = new Map<string, { last: number; timer: (() => void) | null; value: number }>();
  private frame = false;
  private settling: (() => void) | null = null;
  private lastRefresh = 0;
  private wheelSteps = 0;
  private wheelBusy = false;
  /** counts the attempts to find a unit: what an earlier one brings back late says nothing any more */
  private turn = 0;
  /** the port was gone since the unit was read */
  private wasAway = false;
  private offs: (() => void)[] = [];
  /** the wait before a unit that did not answer is asked again */
  private asking: (() => void) | null = null;
  /** lets go of the lock of the page before version 6 */
  private release: (() => void) | null = null;

  constructor(private readonly o: ModelOptions = {}) {
    this.log = new Log((_dir, m) => {
      const { unit } = this;
      return meaning(m, { ch303: unit?.settings.ch303 ?? 1, drum: unit?.settings.drum ?? 10, program: this.program, kit: this.kit });
    }, LOG_BYTES);
    this.loader = this.newLoader();
    this.link = new Link({
      name: UNIT_LOCK, remember: PORTS_KEY, log: this.log,
      session: (port) => this.sessionOver(port),
      begin: (s) => this.begin(s),
      end: () => this.silence(),
      last: () => this.silence(),
      leave: () => this.silence(),
    }, o.midi);
    this.link.on(() => this.tell('state'));
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (!nobodyLooks()) this.unit?.lookNow(); });
    }
  }

  on(t: Topic, fn: () => void) {
    return this.topics.on(t, fn);
  }

  tell(t: Topic) {
    this.topics.tell(t);
  }

  say(text: string, bad = false) {
    this.toast = { text, bad };
    this.tell('toast');
  }

  /** Something may look different now. */
  changed() {
    if (this.frame) return;
    this.frame = true;
    nextFrame(() => {
      this.frame = false;
      this.tell('changed');
    });
  }

  // ---- connecting --------------------------------------------------------------------------------------------------------

  /** Where the DSP lab keeps its backups for this unit. */
  get store(): upload.Store {
    return this.demo ? this.demoKeeps : realStore;
  }

  /** This is a second demo unit beside another tab's: nothing of it is kept. */
  get demoForgets(): boolean {
    return !!this.demo && this.demoKeeps !== demoStore;
  }

  /** The options every job of the DSP lab gets. */
  get labOptions(): upload.Options {
    return { storage: this.store, lock: this.demo ? (this.demoKeeps === demoStore ? 'demo' : '') : 'midi' };
  }

  /** The demo unit, with sound. Call it from a click. */
  async connectDemo() {
    if (this.link.mode !== 'none' || this.state === 'connecting') return;
    this.state = 'connecting';
    this.failure = null;
    this.tell('state');
    // One tab has the kept demo unit; in another one it is a new unit that keeps nothing.
    const release = await takeLock(lockOf('Demo unit'));
    this.demoKeeps = release ? demoStore : ownStore();
    const port = this.o.demo?.(!!release) ?? new DemoPort({ persist: !!release });
    port.startSound().catch(() => this.say('The browser gave no sound output. The demo unit runs without it.', true));
    this.demo = port;
    this.release = () => void release?.();
    if (!this.link.startDemo(port)) {
      port.close();
      this.release();
      this.release = this.demo = null;
      this.state = 'none';
      this.tell('state');
    }
  }

  /** Ask the browser for MIDI, and take the ports chosen last where they are there. Call it from a click. */
  async connectMidi(): Promise<boolean> {
    this.failure = null;
    return this.link.connect();
  }

  private sessionOver(port: Port): Session {
    this.line = new UnitLine(port, this.demo ? DEMO : REAL);
    return this.line.session as Session;
  }

  /** The unit is this tab's (Link has seen to the tabs of this version). Returns what ends it. */
  private begin(session: Session): () => void {
    const { ports } = this.link;
    if (ports) {
      this.offs.push(ports.watch((link, back, another) => {
        const { line } = this;
        if (!line) return;
        if (link !== 'open') {
          line.unit.portGone();
          this.wasAway = true;
          if (this.state !== 'on') this.lookFor(session, false);
        } else if (another || this.state !== 'on') this.lookFor(session, true);
        else if (back) {
          line.unit.portBack();
          line.check();
        }
        this.tell('notice');
      }));
      this.lookFor(session, ports.link === 'open');
    } else this.lookFor(session, true);
    return () => {
      for (const off of this.offs.splice(0)) off();
      this.asking?.();
      this.turn++;
      this.release?.();
      this.release = null;
      this.line = null;
      this.demo = null;
      this.forget();
      this.state = 'none';
      this.tell('state');
      this.changed();
    };
  }

  /** Who is at the port? @param there a port is */
  private lookFor(session: Session, there: boolean) {
    const line = this.line as UnitLine, turn = ++this.turn, { ports } = this.link;
    this.forget();
    if (line.unit.closed || line.unit.identified || line.unit.away) line.renew();
    this.state = there ? 'connecting' : 'silent';
    this.tell('state');
    if (!there) return;
    if (!ports) return void this.find(line, turn);
    // Two pages would take each other's answers, and one could write where the other is at work.
    this.release?.();
    let mine = false;
    const name = ports.chosen.output?.name ?? 'MIDI';
    const letGo = holdUnit(lockOf(name), session.busy, { why: 'Another tab is using this unit.', onHeld: () => {
      mine = true;
      if (turn === this.turn) void this.find(line, turn);
    } });
    const wait = later(() => {
      if (!mine && turn === this.turn) this.fail('Another tab is using this unit', ['This page is open in another tab or window and connected to the same unit. Disconnect it there, or close it: this tab then goes on by itself.']);
    }, 600);
    this.release = () => {
      wait();
      letGo();
    };
  }

  /**
   * Find out who is at the port, and take over if it is firmware 3.03. Until then the rest of the page does not know the unit, and
   * the Unit itself lets nothing but a ping out.
   */
  private async find(line: UnitLine, turn: number) {
    const { unit } = line;
    const old = () => turn !== this.turn || line.unit !== unit;
    if (this.demo) {
      try {
        await this.demo.ready;
      } catch (e) {
        if (!old()) this.fail('The demo unit did not start', [words(e)]);
        return;
      }
      try {
        this.store.removeItem(upload.KEYS.running);      // it has just been switched on
      } catch { /* nothing kept */ }
      if (old()) return;
    }
    let sound: Sound, display: Display;
    try {
      const who = await unit.ping();
      if (old()) return;
      if (who.major !== FIRMWARE.major || who.minor !== FIRMWARE.minor) return this.otherFirmware(who.version);
      sound = await unit.connect();
      display = await unit.readDisplay();
      await this.readKept(unit);
    } catch (e) {
      if (old() || unit.away) return;                    // the port went: the way it comes back begins anew
      if (e instanceof TimeoutError) {
        this.fail('No answer from the unit', ['Is the unit switched on, and does it run firmware 3.03? The original firmware does not answer this page.',
          'Both cables are needed: the unit\'s MIDI OUT to the interface\'s input, the unit\'s MIDI IN to the interface\'s output. MIDI THRU does not answer.',
          'Did you choose the input and the output that the unit is connected to?']);
      } else if (!(e instanceof UnidentifiedError)) this.fail('Connecting failed', [words(e)]);
      this.waitAndAsk(line, turn);
      return;
    }
    if (old() || unit.away) return;
    this.unit = unit;
    this.sound = sound;
    this.display = display;
    this.failure = null;
    this.listen(unit);
    this.touched.clear();
    this.lab = null;
    this.findLab();
    if (!this.lab && this.installed && unit.program === 0) {
      this.startedAt = now();                            // it may just have been switched on: then the program is on its way
      this.startedInstalled();
    }
    this.state = 'on';
    this.wasAway = false;
    this.tell('state');
    this.changed();
    this.poll(unit);
  }

  /** Nobody answered: once more in a while, but not while nobody looks. */
  private waitAndAsk(line: UnitLine, turn: number) {
    this.asking?.();
    this.asking = later(() => {
      if (turn !== this.turn) return;
      if (nobodyLooks()) this.waitAndAsk(line, turn);
      else void this.find(line, turn);
    }, AGAIN_MS);
  }

  private fail(title: string, lines: string[]) {
    this.failure = { title, lines };
    this.state = 'silent';
    this.tell('state');
  }

  private otherFirmware(version: string) {
    this.fail('This unit has another firmware', [`It says that it is version ${version}. This page works with firmware 3.03 only, because it reads and writes the unit's memory.`]);
  }

  private poll(unit: Unit) {
    unit.startPolling({ quiet: nobodyLooks });
  }

  /**
   * Whether a program is installed in the unit, and what the browser keeps of the DSP lab's jobs, held against the unit. After a connection and after every job.
   */
  async readKept(unit: Unit) {
    await this.readUser(unit);
    const o = this.labOptions;
    const other = await upload.busyElsewhere(o);
    if (other) {
      // Its backup is no sign of a job that broke off: look again when it is done.
      void other.done.then(async () => {
        if (this.unit !== unit) return;
        await this.readKept(unit);
        this.tell('notice');
        this.changed();
      });
    }
    /** Without an answer it counts as belonging here: the job that puts it back looks again. */
    const belongs = (backup: upload.Backup) => upload.belongs(unit, backup).catch(() => true);
    let pending: Model['pending'] = null;
    let leftOver: Model['leftOver'] = null;
    let displaced: Model['displaced'] = null;
    let hasBackup = false;
    const installed = await upload.isInstalled(unit).catch(() => this.installed);
    if (!other) {
      try {
        const b = upload.pendingRepair(o);
        if (b) pending = { time: b.time, program: b.program, belongs: await belongs(b), damaged: false };
      } catch (e) {
        // Any other error means no storage: then there is no backup, and nothing has broken off.
        if (e instanceof upload.UploadError && e.code === 'bad-backup') pending = { time: '', program: '', belongs: false, damaged: true };
      }
      try {
        const kept = upload.installedBackup(o);
        hasBackup = !!kept;
        if (kept && !pending && !installed && await belongs(kept)) leftOver = kept;
      } catch { /* no storage, or damaged: of no use */ }
      const before = pendingStore(o);
      if (before) {
        const at = await lookAtStore(unit, before).catch(() => ({ belongs: true, unchanged: false, complete: false, broken: [] }));
        if (at.unchanged) o.storage?.removeItem(upload.KEYS.storing);    // it broke off before the first write
        else displaced = { kept: before, belongs: at.belongs, complete: at.complete, broken: at.broken };
      }
    }
    if (this.line?.unit !== unit) return;
    Object.assign(this, { displaced, installed, elsewhere: !!other, needsRepair: !!pending, pending, leftOver, hasBackup });
  }

  /** What is stored as program 5 now. */
  async readUser(unit: Unit) {
    const user = await unit.readStored().catch(() => this.user);
    if (this.line?.unit !== unit) return;
    this.user = user;
    this.changed();
  }

  /** How things stand after a job of the lab, while it still has the unit. */
  async lookAfter(unit: Unit) {
    if (this.unit !== unit) return;
    await this.readKept(unit).catch(() => {});
    await unit.readSound().catch(() => {}); // the program's number, which findLab() looks at
    this.findLab();                         // a program that failed may run all the same: then there has to be a way back
  }

  /** Take the program that a job left a note of, as the one that runs. */
  private byNote() {
    let running: ReturnType<typeof upload.runningProgram> = null;
    try {
      running = upload.runningProgram(this.labOptions);
    } catch { /* no storage: no note */ }
    if (!running) this.lab = null;
    else if (this.lab?.name !== String(running.name)) this.lab = { name: String(running.name), compiled: this.sent?.name === running.name ? this.sent : null };
  }

  /** Whether a DSP program of this page still runs, by the note it left when it was sent. (The next reading of the display says so for certain: look().) */
  findLab() {
    this.byNote();
    if (this.unit && this.unit.program !== 0 && !this.unit.foreign) this.lab = null;
    this.knowRuns();
  }

  /** The Loader hears what the page has found out by itself. */
  private knowRuns() {
    if (this.loader.now) return;
    if (this.lab) this.loader.know({ is: 'ours', id: this.lab.name, name: this.lab.name });
    else if (!this.unit) this.loader.know(UNKNOWN);
    // an early build doesn't tell whether a program from outside is in: after a break it stays unknown until somebody chooses a program
    else if (this.state !== 'on' || this.features.user || !this.unknown) this.loader.know(STOCK);
  }

  /** The page can't tell what the DSP plays: going back to the unit's own program is right in any case. */
  get unknown(): boolean {
    return this.loader.runs.is === 'unknown';
  }

  /** A job has put this program in. What there is to say if it doesn't run all the same, else null. */
  entered(c: Compiled): string | null {
    const { unit } = this;
    if (!unit) return null;
    const words = `"${c.name}" went into the unit, but it does not run any more`;
    if (unit.program !== 0) {
      const { program } = unit;
      this.labEnded();
      return `${words}: program ${program} was chosen on the unit meanwhile.`;
    }
    this.sent = c;
    this.lab = { name: c.name, compiled: c };
    this.unseen = this.features.user;
    if (this.features.user || !this.restartedInJob) return null;
    this.loader.know(UNKNOWN);
    return `"${c.name}" went into the unit, but the unit was switched off and on meanwhile: it is not known whether it runs.`;
  }

  /** The unit has just said whether a program from outside is in its DSP. */
  private look(foreign: boolean) {
    if (this.busy || this.loader.now || !this.features.user) return;
    if (!foreign) {
      if (!this.lab && !this.unknown) return;
      // a unit that has just been switched on says so too, until the installed program is loaded
      if (now() - this.startedAt < START_MS) return;
      const { lab, unseen } = this;
      this.labEnded();
      if (lab && unseen) this.say(`"${lab.name}" went into the unit, but it does not run any more: another program was chosen on the unit, or it was switched off and on.`, true);
      return;
    }
    this.unseen = false;
    if (!this.lab) {
      this.byNote();
      if (this.lab) {
        this.knowRuns();
        this.tell('notice');
        this.changed();
      } else if (this.installed) this.startedInstalled();
      else if (!this.unknown) this.loader.know(UNKNOWN);          // sent by somebody else
    } else if (this.unknown) this.knowRuns();
    if (this.lab && this.player?.hangs) this.player.end();
  }

  /** The installed program runs since the unit was switched on. (Somebody may have gone back to the 303 since, on an earlier visit: look() finds that
   *  out a little later, where the build tells.) */
  private startedInstalled() {
    let name = 'Installed program';
    try {
      name = upload.installedBackup(this.labOptions)?.program || name;
      this.store.setItem(upload.KEYS.running, JSON.stringify({ name, prog: 0 }));
    } catch { /* installed from another browser, or nothing is kept */ }
    this.lab = { name, compiled: this.lab?.name === name ? this.lab.compiled : null };
    this.knowRuns();
    this.tell('notice');
    this.changed();
  }

  private listen(unit: Unit) {
    const on: Unit['on'] = (type, job) => {
      const off = unit.on(type, (detail) => { if (this.unit === unit) job(detail); });
      this.offs.push(off);
      return off;
    };
    on('sound', (sound) => this.take(sound));
    on('display', (display) => {
      const before = this.display;
      this.display = display;
      this.tell('display');
      // Somebody turns the unit's own wheel: do not wait for the next round.
      const pause = this.sound?.running ? 600 : 250; // a running sequencer changes the display all the time
      if (before && before.text !== display.text && !this.busy && now() - this.lastRefresh > pause) void this.refresh();
      if (before && before.text !== display.text && ['SA', 'Ld'].includes(display.text)) this.tell('setups');
    });
    on('program', ({ program }) => {
      this.touched.clear();
      if (program !== 0 && (this.lab || this.unknown) && !this.busy) this.labEnded();
      this.changed();
    });
    on('kit', () => {
      for (const id of [...this.touched.keys()]) if (paramById(id).kit) this.touched.delete(id);
      this.changed();
    });
    on('looked', ({ foreign }) => this.look(foreign));
    on('stray', ({ space, addr }) => {
      this.tell('setups');
      if (!this.busy) this.say(`A MIDI byte was lost, and the unit wrote to a wrong place${space === 2 ? ` in its memory (${addr.toString(16)})` : ''}. Look at the setups, and check the MIDI cables.`, true);
    });
    on('stored', () => { if (!this.busy) void this.readUser(unit); });
    on('restarted', () => {
      this.touched.clear();
      if (this.busy) return void (this.restartedInJob = true);
      if (this.installed) {
        this.startedAt = now();
        this.startedInstalled();
      } else if (this.lab || this.unknown) this.labEnded();       // the unit has started with its own program
    });
    on('replaced', async ({ version, ok }) => {
      if (!ok) {
        this.forget();
        return this.fail('Another firmware answers now', [`After a silence something else answers: it says that it is version ${version}. This page works with firmware 3.03 only.`]);
      }
      this.say(`Firmware ${version} answers now`);
      if (!this.busy) await this.readKept(unit).catch(() => {});
      this.tell('notice');
      this.tell('setups');
      this.changed();
    });
    on('link', () => this.tell('notice'));
    on('answered', () => {
      void this.isBack(unit);
      if (!this.player?.hangs || this.busy) return;
      if (this.features.user) void unit.readDisplay().catch(() => {});       // look() goes on; a hidden page reads no display by itself
      else if (this.lab) this.player.end();
    });
    on('setups', () => this.tell('setups'));
  }

  /** The port was gone, and the unit answers again. Whatever was under way broke off, and the unit may have been changed meanwhile: look at it anew. */
  private async isBack(unit: Unit) {
    if (!this.wasAway || this.busy) return;
    this.wasAway = false;
    await this.readKept(unit).catch(() => {});
    if (this.unit !== unit) return;
    this.findLab();
    this.tell('notice');
    this.tell('setups');
    this.changed();
  }

  private newLoader() {
    return new Loader<upload.LabUnit>({
      job: (why, fn) => this.alone(async (unit) => {
        try {
          return await upload.exclusive(this.labOptions, () => fn(unit));
        } finally {
          await this.lookAfter(unit);
        }
      }, why),
      tell: () => this.tell('notice'),
    });
  }

  private forget() {
    for (const s of this.senders.values()) s.timer?.();
    this.senders.clear();
    this.touched.clear();
    this.mine.clear();
    this.settling?.();
    this.settling = null;
    this.unit?.stopPolling();
    this.unit = null;
    this.sound = null;
    this.display = null;
    this.lab = null;
    this.user = null;
    this.installed = false;
    this.needsRepair = false;
    this.pending = null;
    this.leftOver = null;
    this.displaced = null;
    this.startedAt = -Infinity;
    this.hasBackup = false;
    this.elsewhere = false;
    this.player = null;
    this.sent = null;
    this.unseen = false;
    this.busy = false;
    this.wheelSteps = 0;
    this.failure = null;
    this.loader = this.newLoader();
  }

  /** End what this page has sounding in the unit, at once. */
  silence() {
    this.player?.stopNow();
    this.unit?.releaseNotes();
  }

  /** Returns whether it did: not while a long job has the unit, which would be cut off half-way. */
  async disconnect(): Promise<boolean> {
    const job = this.link.holds;
    if (job) return this.say(this.link.notNow(job), true), false;
    return this.link.disconnect();
  }

  /** The page is going. */
  stop() {
    this.link.stop();
  }

  // ---- values --------------------------------------------------------------------------------------------------------------

  /** The running program. */
  get program(): number {
    return this.unit?.program ?? 0;
  }

  /** The number the unit shows for what it plays: the program, or 7 to 10 for one with a setting. */
  get pick(): number {
    const { program } = this;
    if (!this.features.duo) return program;
    if (program === 0) return this.value('fxMode') ? 9 : this.sound?.gated ? 10 : 0;
    return this.kit === '808s' ? (program === 1 ? 7 : 8) : program;
  }

  /** What the unit's build of the firmware can do. */
  get features(): Features {
    return this.unit?.features ?? NO_FEATURES;
  }

  /** The drum kit that plays, or null. */
  get kit(): Kit | null {
    return this.unit?.kit ?? null;
  }

  /** The kit a program would play now. */
  kitOf(program: number) {
    return kitOf(program, !!this.unit?.box, this.features);
  }

  /** A program's name as it is now: with the kit that is chosen, or the stored program's own. */
  programName(program: number): string {
    if (program === USER_PROGRAM) return this.user?.name || PROGRAMS[program].name;
    if (program > DUO_PROGRAM || this.features.duo) return (PICKS.find((x) => x.number === program) ?? PROGRAMS[program])?.name ?? '';
    return this.kitOf(program) === '808s' ? PROGRAMS[program].name.replace('606', '808') : PROGRAMS[program].name;
  }

  /** Programs as people read them. Program 5 takes what program 0 takes; it is named only where there is one. */
  programWords(list: ReadonlyArray<number>) {
    return programList(list.filter((n) => (n !== USER_PROGRAM || this.unit?.stored) && (n !== DUO_PROGRAM || this.features.duo)));
  }

  private take(sound: Sound) {
    this.sound = sound;
    this.changed();
  }

  /** Read the unit's values soon, without waiting for the next round. */
  async refresh() {
    const { unit } = this;
    if (!unit || this.busy) return;
    const started = now();
    this.lastRefresh = started;
    try {
      const sound = await unit.readSound({ low: true });
      if (this.unit !== unit) return;
      for (const [id, t] of this.touched) if (t.at < started - 60) this.touched.delete(id);
      this.take(sound);
    } catch { /* the polling tells when the unit is gone */ }
  }

  /** The value to show for a control. @returns a CC value */
  value(id: string): number {
    const fixed = FIXED_WAVE[this.program];
    if (id === 'waveform' && fixed !== undefined) return fixed;
    const p = paramById(id);
    const here = this.touched.get(id);
    const there = this.sound?.values[id];
    if (here) return here.value;
    // The unit keeps the tempo and the named values more coarsely than a CC does: where both mean the same, stay where we were.
    const mine = this.mine.get(id);
    if (mine !== undefined && there !== undefined && (p.options || id === 'tempo') && p.format(mine) === p.format(there)) return mine;
    return there ?? defaultOf(p, this.features) ?? 0;
  }

  /** Why a control does nothing now, or null. */
  reason(id: string): string | null {
    const p = paramById(id);
    if (!this.unit) return 'Not connected.';
    const fixed = FIXED_WAVE[this.program];
    if (id === 'waveform' && fixed !== undefined) return `Always ${p.format(fixed).toLowerCase()} here.`;
    if (p.needs && !this.features[p.needs]) return 'The firmware in this unit does not have it.';
    if (!p.programs.includes(this.program)) {
      const list = this.programWords(p.programs);
      return `Only in program${/\D/.test(list) ? 's' : ''} ${list}.`;
    }
    if (p.kit && !kitPlays(p.kit, this.kit, this.program)) return 'Another kit plays now.';
    if (id === 'delayTime' && this.value('delaySync') > 14) return 'Tied to the tempo.';
    return this.unit.blocked(p.channel, p.kind === 'program' ? 'program' : 'cc');
  }

  /**
   * Move a control. The page shows it at once; the unit gets at most about 60 values a second, and always the last one.
   */
  set(id: string, value: number) {
    if (!this.unit || this.reason(id)) return;
    const at = now();
    this.touched.set(id, { value, at });
    this.mine.set(id, value);
    const s = this.senders.get(id) ?? { last: 0, timer: null, value };
    this.senders.set(id, s);
    s.value = value;
    if (!s.timer) {
      const wait = s.last + CONTROL_MS - at;
      if (wait <= 0) this.sendControl(id, s);
      else s.timer = later(() => this.sendControl(id, s), wait);
    }
    this.settling?.();
    this.settling = later(() => void this.refresh(), SETTLE_MS);
    this.changed();
  }

  /** Show this value until the unit says its own: something that was just sent has this effect too. */
  assume(id: string, value: number) {
    this.touched.set(id, { value, at: now() });
  }

  private sendControl(id: string, s: { last: number; timer: (() => void) | null; value: number }) {
    s.timer = null;
    s.last = now();
    try {
      void this.unit?.set(id, s.value);
    } catch (e) {
      this.say(words(e), true);
    }
  }

  /** The depth of the LFOs that move a control, 0: none does. */
  modulation(id: string) {
    if (!this.sound) return 0;
    let depth = 0;
    for (const n of [1, 2]) {
      const target = this.lfoTarget(n);
      if (target.param?.id === id) depth += this.value(`lfo${n}Depth`);
    }
    return Math.min(127, depth);
  }

  /** What LFO n moves. @returns param null: nothing in this program */
  lfoTarget(n: number): { label: string; param: Param | null } {
    const options = paramById(`lfo${n}Target`).options as ReadonlyArray<Option & { programs: number[]; channel: Channel; cc: number }>;
    const v = this.value(`lfo${n}Target`);
    const o = options.find((x) => v >= x.from && v <= x.to) ?? options[0];
    return { label: o.label, param: o.programs.includes(this.program) ? paramByCC(o.channel, o.cc, this.kit) ?? null : null };
  }

  // ---- doing things ----------------------------------------------------------------------------------------------------------

  /** Run something that talks to the unit; what goes wrong is shown. */
  async run<T>(job: () => Promise<T> | T): Promise<T | undefined> {
    try {
      return await job();
    } catch (e) {
      if (this.unit) this.say(words(e), true);
      return undefined;
    }
  }

  /** A long job that has the unit to itself: no polling, nothing else from the page. Refused while another one runs. If the port goes meanwhile, the job
   *  goes no further, also when the port is back. @param why in words for the owner, as a thing that goes on */
  async alone<T>(job: (unit: Unit) => Promise<T>, why = 'working with the unit'): Promise<T> {
    const { unit, line } = this;
    if (!unit || !line) throw new Error('Not connected');
    const other = line.session.busy.why;
    if (other) throw new Error(`Not now: ${other}. Wait until that has ended.`);
    return line.session.job(why, async () => {
      this.busy = true;
      this.restartedInJob = false;
      unit.stopPolling();
      this.tell('notice');
      const end = unit.takeForJob();
      try {
        return await job(unit);
      } finally {
        end();
        if (this.unit === unit) {
          this.busy = false;
          this.poll(unit);
          void this.refresh();
          this.tell('notice');
          this.changed();
          if (unit.known) void this.isBack(unit);        // it came back while the job was still ending
        }
      }
    }, { goesOn: true });
  }

  /**
   * A job that works beside the polling, as reading and writing setups does: until the returned function is called there is no other job, no other port,
   * no disconnecting and no other tab, and closing this one asks first. If the port goes meanwhile it goes no further. Null: another one runs, and
   * the owner was told.
   */
  hold(why: string): (() => void) | null {
    const { unit, line } = this;
    if (!unit || !line || this.notNow()) return null;
    const free = unit.takeForJob(), end = line.session.busy.begin(why, { job: true, controls: false, polls: false });
    return () => {
      free();
      end();
    };
  }

  /** A job has the unit: a key, the wheel or another program would get in its way (a setup stored now would overwrite what is being written). */
  notNow(): boolean {
    const job = this.link.holds ?? (this.busy ? 'the unit is busy' : null);
    if (job) this.say(`Not now: ${job}. Wait until that has ended.`, true);
    return !!job;
  }

  setProgram(program: number) {
    return this.run(async () => {
      if (!this.unit || this.notNow()) return;
      if (program === USER_PROGRAM && !this.unit.stored) return void this.say('The unit has no program of your own yet: store one on the Sound code tab.', true);
      if (this.lab || this.unknown) {
        await this.alone((unit) => upload.returnToFirmware(unit, { ...this.labOptions, prog: PICKS.find((x) => x.number === program)?.program ?? program }), 'going back to the 303');
        if (program > DUO_PROGRAM) await this.unit.programChange(program);
        this.labEnded();
        this.say(`Program ${program}: ${this.programName(program)}`);
        return;
      }
      const why = this.reason('program');
      if (why) return void this.say(why, true);
      await this.unit.programChange(program);
      await this.refresh();
    });
  }

  /** Start the stored program 5, also over an older one that runs under this number. */
  async startUser(): Promise<boolean> {
    const { unit } = this;
    if (!unit) return false;
    if (this.lab || this.unknown) await this.setProgram(USER_PROGRAM);
    else {
      if (unit.program === USER_PROGRAM) await unit.programChange(0);     // a clean start: it may still have the older one in the DSP
      if (!await unit.programChange(USER_PROGRAM)) return false;
      await this.refresh();
    }
    return unit.program === USER_PROGRAM && !this.lab;
  }

  /** The unit plays a program of its own. */
  labEnded() {
    this.lab = null;
    this.unseen = false;
    try {
      this.store.removeItem(upload.KEYS.running);
    } catch { /* nothing kept */ }
    if (!this.loader.now) this.loader.know(STOCK);
    this.tell('notice');
    this.changed();
  }

  /** @param name a name printed on the panel */
  pressKey(name: string): Promise<void> {
    if (this.state !== 'on' || this.notNow()) return Promise.resolve();
    if (this.installed && name === 'STORE') {
      this.say('A DSP program is installed where the setups are kept. Remove it on the Sound code tab before you store a setup.', true);
      return Promise.resolve();
    }
    return this.run(async () => {
      await this.unit?.pressKey(name);
      later(() => void this.refresh(), 80);
    });
  }

  /** Turn the wheel; steps that come while the unit is still busy with the ones before are added up. */
  async turnWheel(steps: number) {
    if (this.state !== 'on' || this.notNow()) return;
    this.wheelSteps += steps;
    if (this.wheelBusy) return;
    this.wheelBusy = true;
    await this.run(async () => {
      while (this.wheelSteps && this.unit) {
        const n = this.wheelSteps;
        this.wheelSteps = 0;
        await this.unit.turnWheel(n);
      }
    });
    this.wheelSteps = 0;
    this.wheelBusy = false;
    later(() => void this.refresh(), 80);
  }

  /** Start or stop the sequencer: with its control change, or with the panel's key where the unit would not take that. */
  toggleRun() {
    if (this.reason('run')) return this.pressKey('IN/OUT');
    this.set('run', this.value('run') ? 0 : 127);
  }

  /** End every note that sounds, or say why that cannot be done. */
  allNotesOff() {
    const why = this.unit?.blocked('303', 'cc');
    if (why) this.say(`Nothing was sent. ${why}`, true);
    else this.unit?.allNotesOff();
  }

  noteOn(note: number, velocity: number, part: Channel = '303'): boolean {
    if (!this.unit) return false;
    const why = this.unit.blocked(part, 'note');
    if (why) {
      this.say(why, true);
      return false;
    }
    return this.unit.noteOn(note, velocity, part);
  }

  noteOff(note: number, part: Channel = '303') {
    if (this.unit && !this.unit.closed) this.unit.noteOff(note, part);
  }

  /** Store a MIDI channel in the unit; 0: off (the 303 only). */
  setChannel(part: Channel, channel: number) {
    return this.run(async () => {
      await this.unit?.setChannel(part, channel);
      await this.refresh();
      this.say(`${part === '303' ? '303 ch.' : 'Drum ch.'}: ${channel ? `channel ${channel}` : 'off'}, stored in the unit`);
    });
  }

  /** Switch on in the unit that it receives program and control changes. */
  receiveAll() {
    return this.run(async () => {
      await this.unit?.receiveAll();
      await this.refresh();
    });
  }

  /** The demo unit off and on again. */
  powerCycleDemo() {
    this.demo?.powerCycle();
    this.unit?.restarted();
    later(() => void this.refresh(), 1200);
    this.say('The demo unit has been switched off and on');
  }
}
