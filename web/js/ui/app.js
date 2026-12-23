/**
 * What the page knows and does, without its looks: the connection, the values to show, sending controls at a bearable rate.
 *
 * A value on show is the one last moved here for as long as the unit may not have it yet, and the unit's own from then on.
 * Views register with watch(); they are called at most once a frame, and only while they are on screen.
 * @module ui/app
 */
import { FIRMWARE, Unit } from '../unit.js';
import { createDemoPort } from '../demo/demo.js';
import * as midi from '../webmidi.js';
import { MidiLog, listenIn } from '../midilog.js';
import { DUO_PROGRAM, NO_FEATURES, PICKS, PROGRAMS, USER_PROGRAM, defaultOf, kitOf, kitPlays, paramByCC, paramById } from '../params.js';
import { lookAtStore, pendingStore } from '../dsp/store.js';
import * as upload from '../dsp/upload.js';
import { takeLock } from '../dsp/locks.js';
import { toast } from './dom.js';

/** At most one message of a control in this time, ms: about 60 a second. */
const CONTROL_MS = 17;
/** This long after the last movement of a control the unit is asked what it made of it. */
const SETTLE_MS = 350;
/** The programs whose waveform cannot be changed, with its CC value. @type {Record<number, number>} */
const FIXED_WAVE = { 1: 0, 3: 127 };
/** So long after a restart the unit may still be on its way to the program that starts with it. */
const START_MS = 4000;
const PORTS_KEY = 'virtualizer-303.ports';

/** @typedef {'none' | 'connecting' | 'on'} State */

/** The browser's storage. Even asking for it can fail where the browser blocks site data, so nothing asks before it is used. */
const realStore = {
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
};
/** The same for the demo unit's DSP lab, apart from the real unit's: a backup of one must never go into the other. */
const demoStore = {
  getItem: (k) => localStorage.getItem(`demo:${k}`),
  setItem: (k, v) => localStorage.setItem(`demo:${k}`, v),
  removeItem: (k) => localStorage.removeItem(`demo:${k}`),
};

/** Programs as people read them: '0', '0, 1 and 3', '1 to 4'. @param {ReadonlyArray<number>} list */
export function programList(list) {
  if (list.length > 2 && list[list.length - 1] - list[0] === list.length - 1) return `${list[0]} to ${list[list.length - 1]}`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : String(list[0]);
}

/** A part of the page that is redrawn when something changes, while it is on show. */
export class Scope {
  constructor() {
    /** @type {Set<() => void>} */
    this.jobs = new Set();
    this.visible = false;
  }

  /** @param {() => void} job called now and after every change */
  watch(job) {
    this.jobs.add(job);
    job();
  }

  update() {
    if (this.visible) for (const job of this.jobs) job();
  }

  /** @param {boolean} on */
  show(on) {
    this.visible = on;
    this.update();
  }
}

/** Events: 'state' (connected or not), 'changed' (any value), 'display' (detail: Display), 'setups', 'notice'. */
export class App extends EventTarget {
  constructor() {
    super();
    /** What went over the MIDI line. */
    this.midi = new MidiLog();
    /** @type {State} */
    this.state = 'none';
    /** @type {Unit | null} */
    this.unit = null;
    /** @type {import('../demo/demo.js').DemoPort | null} */
    this.demo = null;
    /** @type {import('../unit.js').Sound | null} */
    this.sound = null;
    /** @type {import('../unit.js').Display | null} */
    this.display = null;
    /** What the unit has stored as program 5. @type {{name: string, instructions: number, coefs: number, bytes: number} | null} */
    this.user = null;
    /** The names of the MIDI ports of the last attempt, whatever came of it. @type {{input: string, output: string} | null} */
    this.tried = null;
    /** Why the last attempt to connect failed. @type {{title: string, lines: string[]} | null} */
    this.failure = null;
    /** A DSP program that was sent to the unit and runs there. values: where its controls stand, by id, if they were moved.
     *  @type {{name: string, compiled: any, values?: Map<string, number>} | null} */
    this.lab = null;
    /** A DSP program starts at power-on: there is no room for setups. */
    this.installed = false;
    /** A job in the DSP lab broke off and the setups are not back. */
    this.needsRepair = false;
    /** What the browser keeps of it; belongs: it goes with what this unit holds; damaged: it cannot be used.
     *  @type {{time: string, program: string, belongs: boolean, damaged: boolean} | null} */
    this.pending = null;
    /** Setups kept for an installed program, while this unit has none installed and seems to miss them.
     *  @type {import('../dsp/upload.js').Backup | null} */
    this.leftOver = null;
    /** A store of program 5 broke off: what was there before is only in this browser, and how the unit stands to it.
     *  @type {{kept: import('../dsp/store.js').Displaced, belongs: boolean, complete: boolean, broken: number[]} | null} */
    this.displaced = null;
    /** When the unit was last seen to restart with an installed program. */
    this.startedAt = -Infinity;
    /** The browser keeps setups for an installed program, of whatever unit. */
    this.hasBackup = false;
    /** Another tab of this page has a job of the DSP lab under way. */
    this.elsewhere = false;
    /** Called when the page lets go of the unit, to end what sounds outside of the Unit's own notes. @type {(() => void) | null} */
    this.lastWords = null;
    /** What the Firmware view shows first: 'back' = going back. @type {string | null} */
    this.installPart = null;
    /** A long job has the unit. */
    this.busy = false;
    /** @type {Set<Scope>} */
    this.scopes = new Set();
    /** @type {Map<string, {value: number, at: number}>} what was moved here, until the unit's own value is known */
    this.touched = new Map();
    /** The last value of every control moved here. @type {Map<string, number>} */
    this.mine = new Map();
    /** @type {Map<string, {last: number, timer: any, value: number}>} */
    this.senders = new Map();
    this.frame = 0;
    this.settleTimer = 0;
    this.lastRefresh = 0;
    this.wheelSteps = 0;
    this.wheelBusy = false;
    // Closing or reloading the tab with a key held must not leave the note on in the unit.
    window.addEventListener('pagehide', () => this._silence());
  }

  _emit(type, detail = undefined) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /** @returns {Scope} */
  scope() {
    const scope = new Scope();
    this.scopes.add(scope);
    return scope;
  }

  /** Something may look different now. */
  changed() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      for (const scope of this.scopes) scope.update();
      this._emit('changed');
    });
  }

  // ---- connecting --------------------------------------------------------------------------------------------------------

  /** Where the DSP lab keeps its backups for this unit. */
  get store() {
    return this.demo ? demoStore : realStore;
  }

  /** The options every job of the DSP lab gets. */
  get labOptions() {
    return { storage: this.store, lock: this.demo ? 'demo' : 'midi' };
  }

  /** The MIDI ports used last. @returns {{input: string, output: string} | null} their names */
  static remembered() {
    try {
      const p = JSON.parse(localStorage.getItem(PORTS_KEY) ?? 'null');
      return typeof p?.input === 'string' && typeof p?.output === 'string' ? p : null;
    } catch {
      return null;
    }
  }

  /** The demo unit, with sound. Call it from a click. */
  async connectDemo() {
    if (this.state !== 'none') return;
    this._connecting();
    const port = createDemoPort();
    port.startSound().catch(() => toast('The browser gave no sound output. The demo unit runs without it.', 'error'));
    try {
      await port.ready;
    } catch (e) {
      port.close();
      return this._failed('The demo unit did not start', [String(/** @type {Error} */ (e).message)]);
    }
    this.demo = port;
    await this._begin(port, { timeout: 600, eepromTimeout: 800 });
  }

  /** @param {MIDIInput} input @param {MIDIOutput} output */
  async connectMidi(input, output) {
    if (this.state !== 'none') return;
    this.tried = { input: input.name ?? '', output: output.name ?? '' };
    this._connecting();
    let port;
    try {
      port = await midi.openPort(input, output);
    } catch {
      return this._failed('The MIDI port could not be opened', [
        'Another program may be using it: on Windows many interfaces serve only one program at a time. Close the others and try again.']);
    }
    this.demo = null;
    if (await this._begin(port)) {
      try {
        localStorage.setItem(PORTS_KEY, JSON.stringify(this.tried));
      } catch { /* not remembered, then */ }
    }
  }

  /** The same port, with everything through it going into the MIDI log. @param {import('../webmidi.js').Port} port @returns {import('../webmidi.js').Port} */
  listenIn(port) {
    return listenIn(port, this.midi, () => {
      const { unit } = this;
      return { ch303: unit?.settings.ch303 ?? 1, drum: unit?.settings.drum ?? 10, program: this.program, kit: this.kit };
    });
  }

  _connecting() {
    this.state = 'connecting';
    this.failure = null;
    this._emit('state');
  }

  /** @param {string} title @param {string[]} lines */
  _failed(title, lines) {
    this.failure = { title, lines };
    this.state = 'none';
    this._emit('state');
    return false;
  }

  /**
   * Find out who is at the port, and take over if it is firmware 3.03. Until then the rest of the page does not know the unit, and
   * the Unit itself lets nothing but a ping out.
   * @param {import('../webmidi.js').Port} port @param {any} [options]
   */
  async _begin(port, options) {
    port = this.listenIn(port);
    // One tab for one unit: two would take each other's answers, and one could write where the other is at work.
    const name = `virtualizer-303.unit.${port.name}`;
    let release = await takeLock(name);
    if (!release) {
      await new Promise((resolve) => { setTimeout(resolve, 250); }); // it may just be letting go: this tab, before a reload
      release = await takeLock(name);
    }
    if (!release) {
      port.close();
      this.demo = null;
      return this._failed('Another tab is using this unit', ['This page is open in another tab or window and connected to the same unit. Disconnect it there, or close it, and try again.']);
    }
    if (this.demo) {
      try {
        demoStore.removeItem(upload.KEYS.running);      // it has just been switched on
      } catch { /* nothing kept */ }
    }
    const unit = new Unit(port, options);
    let closed = false;
    unit.addEventListener('closed', () => {
      closed = true;
      release();
      if (this.unit === unit && this.state === 'on') this._gone('The connection has ended', ['The MIDI interface was unplugged or switched off.']);
    });
    const give = (title, lines) => {
      this.unit = null;
      this.demo = null;
      unit.close();
      return this._failed(title, lines);
    };
    try {
      const who = await unit.ping();
      if (who.major !== FIRMWARE.major || who.minor !== FIRMWARE.minor) {
        return give('This unit has another firmware', [
          `It says that it is version ${who.version}. This page works with firmware 3.03 only, because it reads and writes the unit's memory.`]);
      }
      this.sound = await unit.connect();
      this.display = await unit.readDisplay();
      await this.readKept(unit);
    } catch (e) {
      this._forget();
      if (closed) return this._failed('The connection has ended', ['The MIDI interface was unplugged or switched off.']);
      return give(/** @type {Error} */ (e).name === 'TimeoutError' ? 'No answer from the unit' : 'Connecting failed',
        /** @type {Error} */ (e).name === 'TimeoutError' ? [
          'Is the unit switched on, and does it run firmware 3.03? The original firmware does not answer this page.',
          'Both cables are needed: the unit\'s MIDI OUT to the interface\'s input, the unit\'s MIDI IN to the interface\'s output. MIDI THRU does not answer.',
          'Did you choose the input and the output that the unit is connected to?',
        ] : [String(/** @type {Error} */ (e).message)]);
    }
    if (closed) return this._failed('The connection has ended', ['The MIDI interface was unplugged or switched off.']);
    this.unit = unit;
    this._listen(unit);
    this.touched.clear();
    this.lab = null;
    this.findLab();
    if (!this.lab && this.installed && unit.program === 0) this.startedInstalled();
    this.state = 'on';
    this._emit('state');
    this.changed();
    unit.startPolling();
    return true;
  }

  /**
   * Whether a program is installed in the unit, and what the browser keeps of the DSP lab's jobs, held against the unit. After a connection and after every job.
   * @param {Unit} unit
   */
  async readKept(unit) {
    await this.readUser(unit);
    const o = this.labOptions;
    const other = await upload.busyElsewhere(o);
    if (other) {
      // Its backup is no sign of a job that broke off: look again when it is done.
      other.done.then(async () => {
        if (this.unit !== unit) return;
        await this.readKept(unit);
        this._emit('notice');
        this.changed();
      });
    }
    /** Without an answer it counts as belonging here: the job that puts it back looks again. */
    const belongs = (backup) => upload.belongs(unit, backup).catch(() => true);
    /** @type {App['pending']} */
    let pending = null;
    /** @type {App['leftOver']} */
    let leftOver = null;
    /** @type {App['displaced']} */
    let displaced = null;
    let hasBackup = false;
    const installed = await upload.isInstalled(unit).catch(() => this.installed);
    if (!other) {
      try {
        const b = upload.pendingRepair(o);
        if (b) pending = { time: b.time, program: b.program, belongs: await belongs(b), damaged: false };
      } catch (e) {
        // Any other error means no storage: then there is no backup, and nothing has broken off.
        if (/** @type {any} */ (e).code === 'bad-backup') pending = { time: '', program: '', belongs: false, damaged: true };
      }
      try {
        const kept = upload.installedBackup(o);
        hasBackup = !!kept;
        if (kept && !pending && !installed && await belongs(kept)) leftOver = kept;
      } catch { /* no storage, or damaged: of no use */ }
      const before = pendingStore(o);
      if (before) {
        const now = await lookAtStore(unit, before).catch(() => ({ belongs: true, unchanged: false, complete: false, broken: [] }));
        if (now.unchanged) this.store.removeItem(upload.KEYS.storing);    // it broke off before the first write
        else displaced = { kept: before, belongs: now.belongs, complete: now.complete, broken: now.broken };
      }
    }
    Object.assign(this, { displaced, installed, elsewhere: !!other, needsRepair: !!pending, pending, leftOver, hasBackup });
  }

  /** What is stored as program 5 now. @param {Unit} unit */
  async readUser(unit) {
    const user = await unit.readStored().catch(() => this.user);
    if (this.unit && this.unit !== unit) return;
    this.user = user;
    this.changed();
  }

  /** Whether a DSP program of this page still runs, by the note it left when it was sent. */
  findLab() {
    let running = null;
    try {
      running = upload.runningProgram(this.labOptions);
    } catch { /* no storage: no note */ }
    if (!running) this.lab = null;
    else if (this.lab?.name !== String(running.name)) this.lab = { name: String(running.name), compiled: null };
    if (this.unit && this.unit.program !== 0) this.lab = null;
  }

  /** The installed program runs since the unit was switched on. (Somebody may have gone back to the 303 since, on an earlier visit:
   *  that cannot be told.) */
  startedInstalled() {
    let name = 'Installed program';
    try {
      name = upload.installedBackup(this.labOptions)?.program || name;
      this.store.setItem(upload.KEYS.running, JSON.stringify({ name, prog: 0 }));
    } catch { /* installed from another browser, or nothing is kept */ }
    this.lab = { name, compiled: this.lab?.name === name ? this.lab.compiled : null };
    this._emit('notice');
    this.changed();
  }

  /** @param {Unit} unit */
  _listen(unit) {
    const on = (type, job) => unit.addEventListener(type, (e) => { if (this.unit === unit) job(/** @type {CustomEvent} */ (e).detail); });
    on('sound', (sound) => { this._take(sound); });
    on('display', (display) => {
      const before = this.display;
      this.display = display;
      this._emit('display', display);
      // Somebody turns the unit's own wheel: do not wait for the next round.
      const pause = this.sound?.running ? 600 : 250; // a running sequencer changes the display all the time
      if (before && before.text !== display.text && !this.busy && performance.now() - this.lastRefresh > pause) this.refresh();
      if (before && before.text !== display.text && ['SA', 'Ld'].includes(display.text)) this._emit('setups');
    });
    on('program', ({ program }) => {
      this.touched.clear();
      if (program !== 0 && this.lab && !this.busy) this.labEnded();
      this.changed();
    });
    on('kit', () => {
      for (const id of [...this.touched.keys()]) if (paramById(id).kit) this.touched.delete(id);
      this.changed();
    });
    on('foreign', ({ foreign }) => {
      if (foreign || !this.lab || this.busy) return;
      // A unit that has just been switched on says so too, until the installed program is loaded: look again later.
      const wait = this.startedAt + START_MS - performance.now();
      if (wait <= 0) this.labEnded();
      else setTimeout(() => { if (this.unit === unit && !unit.foreign && this.lab && !this.busy) this.labEnded(); }, wait);
    });
    on('stray', ({ space, addr }) => {
      this._emit('setups');
      if (!this.busy) toast(`A MIDI byte was lost, and the unit wrote to a wrong place${space === 2 ? ` in its memory (${addr.toString(16)})` : ''}. Look at the setups, and check the MIDI cables.`, 'error');
    });
    on('stored', () => { if (!this.busy) this.readUser(unit); });
    on('restarted', () => {
      this.touched.clear();
      if (this.busy) return;
      if (this.installed) {
        this.startedAt = performance.now();
        this.startedInstalled();
      } else if (this.lab) this.labEnded();       // the unit has started with its own program
    });
    on('replaced', async ({ version, ok }) => {
      if (!ok) {
        this._gone('Another firmware answers now', [`After a silence something else answers: it says that it is version ${version}. This page works with firmware 3.03 only.`]);
        return void unit.close();
      }
      toast(`Firmware ${version} answers now`);
      if (!this.busy) await this.readKept(unit).catch(() => {});
      this._emit('notice');
      this._emit('setups');
      this.changed();
    });
    on('link', () => this._emit('notice'));
    on('setups', () => this._emit('setups'));
  }

  /** @param {string} title @param {string[]} lines */
  _gone(title, lines) {
    this._forget();
    this._failed(title, lines);
  }

  _forget() {
    for (const s of this.senders.values()) clearTimeout(s.timer);
    this.senders.clear();
    this.touched.clear();
    this.mine.clear();
    clearTimeout(this.settleTimer);
    this.unit = null;
    this.demo = null;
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
    this.lastWords = null;
    this.busy = false;
    this.wheelSteps = 0;
  }

  /** End what this page has sounding in the unit, at once. */
  _silence() {
    this.lastWords?.();
    this.unit?.releaseNotes();
  }

  disconnect() {
    this._silence();
    const unit = this.unit;
    this._forget();
    this.failure = null;
    this.state = 'none';
    unit?.close();
    this._emit('state');
  }

  // ---- values --------------------------------------------------------------------------------------------------------------

  /** The running program. */
  get program() {
    return this.unit?.program ?? 0;
  }

  /** The number the unit shows for what it plays: the program, or 7 to 10 for one with a setting. */
  get pick() {
    const { program } = this;
    if (!this.features.duo) return program;
    if (program === 0) return this.value('fxMode') ? 9 : this.sound?.gated ? 10 : 0;
    return this.kit === '808s' ? (program === 1 ? 7 : 8) : program;
  }

  /** What the unit's build of the firmware can do. */
  get features() {
    return this.unit?.features ?? NO_FEATURES;
  }

  /** The drum kit that plays, or null. */
  get kit() {
    return this.unit?.kit ?? null;
  }

  /** The kit a program would play now. @param {number} program */
  kitOf(program) {
    return kitOf(program, !!this.unit?.box, this.features);
  }

  /** A program's name as it is now: with the kit that is chosen, or the stored program's own. @param {number} program */
  programName(program) {
    if (program === USER_PROGRAM) return this.user?.name || PROGRAMS[program].name;
    if (program > DUO_PROGRAM || this.features.duo) return (PICKS.find((x) => x.number === program) ?? PROGRAMS[program])?.name ?? '';
    return this.kitOf(program) === '808s' ? PROGRAMS[program].name.replace('606', '808') : PROGRAMS[program].name;
  }

  /** Programs as people read them. Program 5 takes what program 0 takes; it is named only where there is one. @param {ReadonlyArray<number>} list */
  programWords(list) {
    return programList(list.filter((n) => (n !== USER_PROGRAM || this.unit?.stored) && (n !== DUO_PROGRAM || this.features.duo)));
  }

  /** @param {import('../unit.js').Sound} sound */
  _take(sound) {
    this.sound = sound;
    this.changed();
  }

  /** Read the unit's values soon, without waiting for the next round. */
  async refresh() {
    const unit = this.unit;
    if (!unit || this.busy) return;
    const started = performance.now();
    this.lastRefresh = started;
    try {
      const sound = await unit.readSound({ low: true });
      if (this.unit !== unit) return;
      for (const [id, t] of this.touched) if (t.at < started - 60) this.touched.delete(id);
      this._take(sound);
    } catch { /* the polling tells when the unit is gone */ }
  }

  /** The value to show for a control. @param {string} id @returns {number} a CC value */
  value(id) {
    if (id === 'waveform' && FIXED_WAVE[this.program] !== undefined) return FIXED_WAVE[this.program];
    const p = paramById(id);
    const here = this.touched.get(id);
    const there = this.sound?.values[id];
    if (here) return here.value;
    // The unit keeps the tempo and the named values more coarsely than a CC does: where both mean the same, stay where we were.
    const mine = this.mine.get(id);
    if (mine !== undefined && there !== undefined && (p.options || id === 'tempo') && p.format(mine) === p.format(there)) return mine;
    return there ?? defaultOf(p, this.features) ?? 0;
  }

  /** Why a control does nothing now, or null. @param {string} id @returns {string | null} */
  reason(id) {
    const p = paramById(id);
    if (!this.unit) return 'Not connected.';
    if (id === 'waveform' && FIXED_WAVE[this.program] !== undefined) return `Always ${p.format(FIXED_WAVE[this.program]).toLowerCase()} here.`;
    if (p.needs && !this.features[p.needs]) return 'The firmware in this unit does not have it.';
    if (!p.programs.includes(this.program)) {
      const words = this.programWords(p.programs);
      return `Only in program${/\D/.test(words) ? 's' : ''} ${words}.`;
    }
    if (p.kit && !kitPlays(p.kit, this.kit, this.program)) return 'Another kit plays now.';
    if (id === 'delayTime' && this.value('delaySync') > 14) return 'Tied to the tempo.';
    return this.unit.blocked(p.channel, p.kind === 'program' ? 'program' : 'cc');
  }

  /**
   * Move a control. The page shows it at once; the unit gets at most about 60 values a second, and always the last one.
   * @param {string} id @param {number} value
   */
  set(id, value) {
    if (!this.unit || this.reason(id)) return;
    const now = performance.now();
    this.touched.set(id, { value, at: now });
    this.mine.set(id, value);
    const s = this.senders.get(id) ?? { last: 0, timer: 0, value };
    this.senders.set(id, s);
    s.value = value;
    if (!s.timer) {
      const wait = s.last + CONTROL_MS - now;
      if (wait <= 0) this._sendControl(id, s);
      else s.timer = setTimeout(() => this._sendControl(id, s), wait);
    }
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.refresh(), SETTLE_MS);
    this.changed();
  }

  _sendControl(id, s) {
    s.timer = 0;
    s.last = performance.now();
    try {
      this.unit?.set(id, s.value);
    } catch (e) {
      toast(String(/** @type {Error} */ (e).message), 'error');
    }
  }

  /** The depth of the LFOs that move a control, 0: none does. @param {string} id */
  modulation(id) {
    if (!this.sound) return 0;
    let depth = 0;
    for (const n of [1, 2]) {
      const target = this.lfoTarget(n);
      if (target?.param?.id === id) depth += this.value(`lfo${n}Depth`);
    }
    return Math.min(127, depth);
  }

  /** What LFO n moves. @param {number} n @returns {{label: string, param: import('../params.js').Param | null}} param null: nothing in
   *  this program */
  lfoTarget(n) {
    const options = /** @type {any} */ (paramById(`lfo${n}Target`).options);
    const v = this.value(`lfo${n}Target`);
    const o = options.find((x) => v >= x.from && v <= x.to);
    const works = o.programs.includes(this.program);
    return { label: o.label, param: works ? paramByCC(o.channel, o.cc, this.kit) ?? null : null };
  }

  // ---- doing things ----------------------------------------------------------------------------------------------------------

  /** Run something that talks to the unit; what goes wrong is shown. @template T @param {() => Promise<T> | T} job @returns {Promise<T | undefined>} */
  async run(job) {
    try {
      return await job();
    } catch (e) {
      if (this.unit) toast(String(/** @type {Error} */ (e).message ?? e), 'error');
      return undefined;
    }
  }

  /** A long job that has the unit to itself: no polling, nothing else from the page. @template T @param {(unit: Unit) => Promise<T>} job
   *  @returns {Promise<T>} */
  async alone(job) {
    const unit = this.unit;
    if (!unit) throw new Error('Not connected');
    this.busy = true;
    unit.stopPolling();
    this._emit('notice');
    try {
      return await job(unit);
    } finally {
      if (this.unit === unit) {
        this.busy = false;
        unit.startPolling();
        this.refresh();
        this._emit('notice');
        this.changed();
      }
    }
  }

  /** @param {number} program */
  setProgram(program) {
    return this.run(async () => {
      if (!this.unit) return;
      if (program === USER_PROGRAM && !this.unit.stored) return void toast('The unit has no program of your own yet: store one in the DSP lab.', 'error');
      if (this.lab) {
        await this.alone((unit) => upload.returnToFirmware(unit, { ...this.labOptions, prog: PICKS.find((x) => x.number === program)?.program ?? program }));
        if (program > DUO_PROGRAM) await this.unit.programChange(program);
        this.labEnded();
        toast(`Program ${program}: ${this.programName(program)}`);
        return;
      }
      const why = this.reason('program');
      if (why) return void toast(why, 'error');
      await this.unit.programChange(program);
      await this.refresh();
    });
  }

  /** Start the stored program 5, also over an older one that runs under this number. @returns {Promise<boolean>} */
  async startUser() {
    const { unit } = this;
    if (!unit) return false;
    if (this.lab) await this.setProgram(USER_PROGRAM);
    else {
      if (unit.program === USER_PROGRAM) await unit.programChange(0);     // a clean start: it may still have the older one in the DSP
      if (!await unit.programChange(USER_PROGRAM)) return false;
      await this.refresh();
    }
    return unit.program === USER_PROGRAM && !this.lab;
  }

  labEnded() {
    this.lab = null;
    try {
      this.store.removeItem(upload.KEYS.running);
    } catch { /* nothing kept */ }
    this._emit('notice');
    this.changed();
  }

  /** @param {string} name */
  pressKey(name) {
    if (this.state !== 'on') return Promise.resolve(undefined);
    return this.run(async () => {
      await this.unit?.pressKey(name);
      setTimeout(() => this.refresh(), 80);
    });
  }

  /** Turn the wheel; steps that come while the unit is still busy with the ones before are added up. @param {number} steps */
  async turnWheel(steps) {
    if (this.state !== 'on') return;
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
    setTimeout(() => this.refresh(), 80);
  }

  /** Start or stop the sequencer: with its control change, or with the panel's key where the unit would not take that. */
  toggleRun() {
    if (this.reason('run')) return this.pressKey('IN/OUT');
    this.set('run', this.value('run') ? 0 : 127);
  }

  /** End every note that sounds, or say why that cannot be done. */
  allNotesOff() {
    const why = this.unit?.blocked('303', 'cc');
    if (why) toast(`Nothing was sent. ${why}`, 'error');
    else this.unit?.allNotesOff();
  }

  /** @param {number} note @param {number} velocity @param {'303' | 'drum'} [part] @returns {boolean} */
  noteOn(note, velocity, part = '303') {
    if (!this.unit) return false;
    const why = this.unit.blocked(part, 'note');
    if (why) {
      toast(why, 'error');
      return false;
    }
    return this.unit.noteOn(note, velocity, part);
  }

  /** @param {number} note @param {'303' | 'drum'} [part] */
  noteOff(note, part = '303') {
    if (this.unit && !this.unit.closed) this.unit.noteOff(note, part);
  }
}
