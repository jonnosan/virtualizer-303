/**
 * A unit with firmware 3.03 behind a Port: one monitor request at a time, notes and controls that never wait for it, and the
 * unit's sound, display, keys and setups on top.
 *
 *     const unit = new Unit(port);
 *     await unit.connect();
 *     unit.set('cutoff', 80);
 *     unit.addEventListener('display', (e) => draw(e.detail));
 *     unit.startPolling();
 *
 * What the traffic has to respect (fw303.asm): the unit answers a request before it looks at the next MIDI byte, and keeps 63
 * bytes meanwhile; a program change takes it 20 ms, to the stored program 5 up to 0.19 s; in build 2 a peek or poke spoils some drum pans, which that build keeps in the
 * monitor's work bytes. Build 3 has them elsewhere. ping() tells which build it is, and what that build can do (`features`).
 * @module unit
 */
import * as wire from './wire.js';
import { DUO_PROGRAM, LFO_TARGETS, NO_FEATURES, PARAMS, PROGRAMS, TUNED_PANS, USER_PROGRAM, defaultOf, PICKS, featuresOf, kitOf, kitPlays, paramByCC, paramById, valuesFromRam } from './params.js';
import { SETUP_LENGTH, SLOTS, SLOT_SIZE, parseSetup, tooNew } from './setup.js';
import * as stored from './stored.js';

export const { SPACE } = wire;
const { IRAM, EEPROM, DSP } = SPACE;

/** @typedef {import('./webmidi.js').Port} Port */
/** @typedef {'303' | 'drum'} Part which of the unit's two MIDI channels */

/** The panel's keys: the code the firmware's key scan reports for each. */
export const KEYS = Object.freeze({
  EFFECT: 0x28, VARIATION: 0x24, 'EDIT A': 0x18, 'EDIT B': 0x14, 'EQ LO': 0x12, 'EQ HI': 0x11, 'ENGINE L': 0x42, 'ENGINE R': 0x41,
  'IN/OUT': 0x22, STORE: 0x21,
});

/** The keys' lights: [display bank, bit]; a 0 bit is lit. */
const LEDS = Object.freeze({
  'EQ HI': [4, 0], 'EQ LO': [4, 1], 'EDIT B': [4, 2], 'EDIT A': [4, 3], STORE: [5, 0], 'IN/OUT': [5, 1], VARIATION: [5, 2],
  EFFECT: [5, 3], 'ENGINE R': [5, 4], 'ENGINE L': [5, 5],
});
const LADDER_RIGHT = 6;
const LADDER_LEFT = 7;

/** RAM addresses. */
const R = Object.freeze({
  SEQSP: 0x0A, SEQF: 0x0B, CLKAGE: 0x0D, UPTIME: 0x18, ACCT: 0x1E, FLAGS: 0x20, KEYNEW: 0x22, UFLAGS: 0x23, RXOVF: 0x35, CHAN: 0x39, DCH: 0x3A, PCMODE: 0x3B, CCMODE: 0x3C,
  CURNOTE: 0x3D, UIMODE: 0x3F, DISP: 0x44, PAGE: 0x4C, JOB: 0x4D, JREQ: 0x4E, BEATT: 0x51, STEPL: 0x52, LDIX: 0x53, WHEEL: 0x54, EEVAL: 0x56, PROG: 0x79,
  TRANS: 0xC7, GATED: 0xCA, LFO1: 0xD1, LFO2: 0xD8,
});
/** SEQF: the 808 is chosen for programs 1 and 3. UFLAGS: the EEPROM holds a good program 5. (Only in builds with these features.) */
const SF_BOX = 0x80;
const UF_STORED = 0x02;
/** LDIX: the DSP has another program than the one PROG names. */
const LD_FOREIGN = 0xFF;
/** The bytes of an LFO: target << 4 | shape, ..., depth, ..., the value a drum decay is moved around. */
const LFO = Object.freeze({ TARGET: 0, DEPTH: 2, BASE: 6 });
/** EEPROM addresses. */
const EE = Object.freeze({ CHAN: 0x3E8, PCMODE: 0x3EA, CCMODE: 0x3EB, DCH: 0x3F9 });

/** Pages in the order of the unit (EDIT B goes through them). */
export const PAGES = Object.freeze(['CU', 'rE', 'En', 'dE', 'AC', 'dt', 'Fb', 'dL', 'UA', 'SL', 'LE', 'dr', 'SU', 'SE', 'Sd', 'So', 'SF',
  'Pr', 'bP', 'dP', 'bo', 'dS', 'tE', 'rc', 'In', 'Fh', 'Ch', 'dC']);
/** The same without the kit's page, for builds that cannot choose it. */
export const EARLIER_PAGES = Object.freeze(PAGES.filter((p) => p !== 'bo'));
/** @param {import('./params.js').Features} features */
export const pagesOf = (features) => (features.box ? PAGES : EARLIER_PAGES);

/** The RAM the sound lives in: [address, length] of the peeks that fetch it. */
const SOUND_PEEKS = [[0x0A, 15], [0x20, 32], [0x79, 7], [0xC4, 8], [0xD1, 14]];

/** The one firmware whose memory this module knows. */
export const FIRMWARE = Object.freeze({ major: 3, minor: 3 });

/** The last build whose monitor works in the bytes that keep some drum pans and the max 606's snare level. */
const LAST_SPOILING_BUILD = 2;

/** UPTIME counts these up to 255 and stops there. */
const UPTIME_MS = 256;
/** How far the unit's uptime may lag behind the browser's clock, in counts. */
const UPTIME_LAG = 8;

const CLOCK_MS = 250;                   // a MIDI clock younger than this drives the sequencer (EXT_AGE)

const J_SAVE = 0x10;
const J_LOAD = 0x40;
const J_PANEL = 0x08;

const BYTE_MS = 0.32;                   // one byte at 31250 baud
const DRUM_MS = 2.4;                    // what the unit needs at most for a drum hit or control: longer than the wire does
const QUEUE_MS = 12;                    // how far messages may run ahead of the wire
const RING = 40;                        // bytes sent behind a request; the unit keeps 63
const PROGRAM_MS = 25;                  // the unit hears nothing for this long after a program change
const USER_MS = 220;                    // the same for program 5, which comes from the slow EEPROM: 0.19 s at most
const LOAD_TIMEOUT = 600;               // for requests that load a program: 0.22 s for a whole one from the EEPROM, 0.2 s for program 5
const CHECK_TIMEOUT = 500;              // for a poke near program 5: the unit may check all of it first, 0.2 s
/** Writes to this part of the EEPROM make the unit look at program 5 again. */
const CHECKED = [0x100, stored.END];

/** No answer, after every try. */
export class TimeoutError extends Error {
  name = 'TimeoutError';
}
/** The unit refused the request (`7F op`). */
export class RefusedError extends Error {
  name = 'RefusedError';
}
/** Nobody has said yet that firmware 3.03 listens, so nothing but a ping goes out. */
export class UnidentifiedError extends Error {
  name = 'UnidentifiedError';
}
/** A write that did not read back as written. */
export class VerifyError extends Error {
  name = 'VerifyError';
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const now = () => performance.now();

// ---- the display -----------------------------------------------------------------------------------------------------

/** Lit segments (bit 0-6 = a-g) -> the character; the first match, so digits win (0 for O, 5 for S). */
const CHARS = new Map();
for (const [ch, segments] of Object.entries({
  ' ': '', '-': 'g', _: 'd', 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg',
  9: 'abcfg', A: 'abcefg', a: 'abcdeg', b: 'cdefg', C: 'adef', c: 'deg', d: 'bcdeg', E: 'adefg', F: 'aefg', G: 'acdef', H: 'bcefg',
  h: 'cefg', I: 'ef', i: 'c', J: 'bcde', L: 'def', n: 'ceg', o: 'cdeg', P: 'abefg', r: 'eg', t: 'defg', U: 'bcdef', u: 'cde',
})) {
  const m = [...segments].reduce((s, x) => s | 1 << 'abcdefg'.indexOf(x), 0);
  if (!CHARS.has(m)) CHARS.set(m, ch);
}
/** What the unit writes with the letters O and S, which look like 0 and 5. */
const WORDS = new Map(['Go', 'St', 'SA', 'Ld', 'no', ...PAGES].map((w) => [w.replace(/S/g, '5'), w]));

/** The half digit's bytes: blank, 1, -, -1. */
const HALF = new Map([[0xFF, ' '], [0xE0, '1'], [0xA6, '-'], [0xA0, '-1']]);

/**
 * @typedef {object} Digit
 * @property {number} segments the lit ones: bit 0-6 = a-g (a on top, then clockwise, g in the middle)
 * @property {string} char '?' if it is none we know
 * @property {boolean} point its decimal point is lit
 */
/**
 * @typedef {object} Display
 * @property {[Digit, Digit, Digit]} digits the half digit (its char is ' ', '1', '-' or '-1'; what its segments light is not
 *   known), then the two full ones
 * @property {string} text what it says, letters where the firmware means letters: 'SU', '105', '-12', '--'
 * @property {Record<string, boolean>} leds the light of every key, by the key's name
 * @property {{left: boolean[], right: boolean[]}} ladders eight lights each, the bottom one first
 * @property {number | null} step the sequencer's step, 0-15; null: stopped, or no step played yet
 * @property {string} page the current page's label, on show or not
 * @property {'idle' | 'message' | 'page' | 'steps' | null} shows what has the display: nothing in particular (dashes, or in earlier
 *   builds the note that sounds), a short message, a page, or the sequencer's steps going round (text is then ''); null: not known
 * @property {number | null} note the note whose number is on show, else null (only earlier builds show it)
 */

/** How many of a digit's segments a-f are lit. @param {Digit} d */
const ringSegments = (d) => [0, 1, 2, 3, 4, 5].filter((bit) => d.segments >> bit & 1).length;

/** The display from its RAM. @param {ArrayLike<number>} ram bytes 44-52 (the first 8 banks are enough to draw it)
 *  @param {number} [mode] byte 3F: who draws the display
 *  @param {ReadonlyArray<string>} [pages] see pagesOf() @returns {Display} */
export function decodeDisplay(ram, mode, pages = PAGES) {
  const bank = (i) => ram[i] ?? 0xFF;
  const full = (byte, beat) => {
    const segments = ~byte & 0x7F;
    return { segments, char: CHARS.get(segments) ?? '?', point: !(byte & 0x80) || beat };
  };
  const half = { segments: ~bank(0) & 0x7F, char: HALF.get(bank(0)) ?? '?', point: false };
  const beat = (ram[R.BEATT - R.DISP] ?? 0) > 0; // the right digit's point is the beat light
  const digits = /** @type {[Digit, Digit, Digit]} */ ([half, full(bank(1), false), full(bank(2), beat)]);
  const pair = digits[1].char + digits[2].char;
  const lit = (b, bit) => !(bank(b) >> bit & 1);
  const ladder = (b) => Array.from({ length: 8 }, (_, bit) => lit(b, bit));
  const step = ram[R.STEPL - R.DISP] ?? 0xFF;
  // While nobody touches the panel a running sequencer goes round the digits' outer segments, one at a time; any character has more.
  const steps = half.char === ' ' && ringSegments(digits[1]) + ringSegments(digits[2]) === 1;
  const text = steps ? '' : (half.char.trim() + (WORDS.get(pair) ?? pair)).trim();
  const shows = steps ? 'steps' : mode === undefined ? null : mode === 0 ? 'idle' : mode <= 2 ? 'message' : 'page';
  return {
    digits,
    text,
    leds: Object.fromEntries(Object.entries(LEDS).map(([key, [b, bit]]) => [key, lit(b, bit)])),
    ladders: { left: ladder(LADDER_LEFT), right: ladder(LADDER_RIGHT) },
    step: step < 16 ? step : null,
    page: pages[ram[R.PAGE - R.DISP]] ?? '',
    shows,
    // (the version after power-on is "3." on the left digit, then "03")
    note: shows === 'idle' && digits[2].char !== ' ' && /^(0|[1-9]\d*)$/.test(text) ? Number(text) : null,
  };
}

// ---- the unit --------------------------------------------------------------------------------------------------------

/**
 * @typedef {object} RequestOptions
 * @property {boolean} [low] polling: every other request goes first
 * @property {number} [timeout] ms, counted from the moment the request is on the wire
 * @property {boolean} [repeatable] false: sending it twice would do something else than once, so it gets one try
 */

/**
 * @typedef {object} Sound
 * @property {number} program
 * @property {import('./params.js').Kit | null} kit the drum kit it plays
 * @property {boolean} stored the unit holds a good program 5
 * @property {Record<string, number>} values the value of every control of params.js that is known, by id, as CC values. The
 *   drum controls that the unit cannot tell are what was sent from here since the program was loaded, else their defaults
 * @property {boolean} running the sequencer runs
 * @property {'midi' | 'internal'} clock what gives the tempo now
 * @property {number | null} note the note that sounds, else null
 * @property {boolean} gated program 0 with the live input in place of its oscillators (Program Change 10)
 * @property {number} transpose the key that transposes the sequencer, 0: none
 * @property {{ch303: number, drum: number, programChange: boolean, controlChange: boolean}} settings the MIDI channels (ch303 0:
 *   off) and what is received
 * @property {number} overflow MIDI bytes the unit has lost since power-on (255: or more)
 */

/**
 * Events, each with a detail:
 *   'connected'  {version, build, flags}: connect() is done
 *   'link'       {ok}: the unit stopped answering, or answers again
 *   'replaced'   {version, build, flags, ok}: after a silence something else answers; ok: firmware 3.03 too, of another build, and the page
 *                can go on with it
 *   'program'    {program}: another program runs, whoever chose it
 *   'restarted'  {}: the unit was switched off and on, or reset
 *   'control'    {id, channel, cc, value}: a control was sent from here
 *   'sound'      Sound: read, and something in it has changed
 *   'display'    Display: the same
 *   'kit'        {kit}: programs 1 and 3 have the other kit
 *   'stored'     {stored}: the unit has got a good program 5, or has none any more
 *   'foreign'    {foreign}: a program from outside is in the DSP, or no more: somebody has chosen one of the unit's own
 *   'setups'     {slot}: a setup was written, erased or loaded from here
 *   'stray'      {space, addr}: the unit wrote to a place that nobody named: a MIDI byte of a poke was lost on the way and the rest moved up
 *   'message'    {bytes}: something the unit sent that is not an answer
 *   'closed'     {}
 */
export class Unit extends EventTarget {
  /**
   * @param {Port} port the Unit takes over its onmessage
   * @param {{timeout?: number, eepromTimeout?: number, tries?: number, identified?: boolean}} [options] eepromTimeout: for a
   *   poke to the EEPROM. identified: the caller knows that firmware 3.03 is there. Otherwise nothing but a ping goes out until
   *   ping() has found it
   */
  constructor(port, { timeout = 150, eepromTimeout = 200, tries = 3, identified = false } = {}) {
    super();
    this.port = port;
    this.timeout = timeout;
    this.eepromTimeout = eepromTimeout;
    this.tries = tries;
    this.closed = false;
    /** Firmware 3.03 has answered: only then does anything but a ping go out. */
    this.identified = identified;
    /** The last request got its answer. */
    this.linked = false;
    /** Silent since the last answer: whoever answers next may be another unit or have another chip. Until a ping has said who it is
     *  nothing else goes out. */
    this._lost = false;
    /** flags: see featuresOf(). @type {{version: string, build: number, flags: number} | null} */
    this.firmware = null;
    /** What this build can do; nothing beyond the earliest until a ping has said so. */
    this.features = NO_FEATURES;
    /** Its monitor spoils drum values. Until the unit has said its build: what is right for either. */
    this._spoils = true;
    /** The program that runs, as far as known. */
    this.program = 0;
    /** The 808 is chosen for programs 1 and 3. */
    this.box = false;
    /** The unit holds a good program 5. */
    this.stored = false;
    /** The DSP has a program that came over MIDI, not one of the unit's own (only builds with program 5 tell). */
    this.foreign = false;
    /** The settings as last read. */
    this.settings = { ch303: 1, drum: 10, programChange: true, controlChange: true };
    /** The drum controls sent since the program was loaded: CC -> value. @type {Map<number, number>} */
    this.drumSent = new Map();
    /** The same for program 6's 808, whose controls come on the 303's channel. @type {Map<number, number>} */
    this.leftSent = new Map();
    /** The unit's setups. */
    this.setups = new Setups(this);

    /** Called with every message: out, bytes, what the unit is set to (midilog.js). @type {((out: boolean, bytes: ArrayLike<number>, context: import('./midilog.js').Context) => void) | null} */
    this.tap = null;
    this._high = [];
    this._low = [];
    this._job = null;
    this._held = [];
    this._behind = 0;                   // bytes sent since the request that is under way
    this._wireFree = 0;                 // when the bytes sent so far are out, and drum messages dealt with
    this._deafUntil = 0;
    this._changes = 0;                  // of the program, the settings or the whole sound from here: a reading that saw one is old
    this._wakeTimer = 0;
    this._polling = null;
    this._last = { sound: '', display: '' };
    /** The 303's notes that went out and have not been ended: status byte of the note on << 8 | note. @type {Set<number>} */
    this._sounding = new Set();
    /** Where the last pokes were to go, and how often the unit has written elsewhere ('stray'). @type {string[]} */
    this._asked = [];
    this.strays = 0;
    /** The unit's uptime when last read, and when that was. @type {{count: number, at: number} | null} */
    this._uptime = null;
    this._wasLost = false;              // the unit has not answered for a while since then
    port.onmessage = (m) => this._receive(m);
    if ('onclose' in port) port.onclose = () => this.close();
  }

  /** The drum kit that plays. */
  get kit() {
    return kitOf(this.program, this.box, this.features);
  }

  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  // ---- traffic ---------------------------------------------------------------------------------------------------------

  /** Everything goes out here. @param {ArrayLike<number>} bytes */
  _write(bytes) {
    this.port.send(bytes);
    this._tap(true, bytes);
    this._keepNote(bytes);
    const drum = bytes[0] < 0xC0 && (bytes[0] & 15) === this.settings.drum - 1;
    this._wireFree = Math.max(this._wireFree, now()) + (drum ? DRUM_MS : bytes.length * BYTE_MS);
    if (this._job) this._behind += bytes.length;
  }

  /** Show a message to whoever listens in (`tap`). @param {boolean} out @param {ArrayLike<number>} bytes */
  _tap(out, bytes) {
    this.tap?.(out, bytes, { ch303: this.settings.ch303, drum: this.settings.drum, program: this.program, kit: this.kit });
  }

  /** Remember which notes are on, to end them when the page lets go. @param {ArrayLike<number>} bytes */
  _keepNote(bytes) {
    const kind = bytes[0] & 0xF0;
    if ((kind !== 0x90 && kind !== 0x80 && kind !== 0xB0) || (bytes[0] & 15) !== this.settings.ch303 - 1) return;
    const channel = 0x90 | bytes[0] & 15;
    if (kind === 0x90 && bytes[2]) this._sounding.add(channel << 8 | bytes[1]);
    else if (kind !== 0xB0) this._sounding.delete(channel << 8 | bytes[1]);
    else if (bytes[1] === 123) for (const x of [...this._sounding]) if (x >> 8 === channel) this._sounding.delete(x);
  }

  /** End the notes this page has on, past everything that waits: for the moment before the page lets go. Nothing is sent when
   *  there are none, so that another keyboard's notes go on. */
  releaseNotes() {
    if (this._lost) return;             // _backAgain() ends them
    const notes = [...this._sounding];
    this._sounding.clear();
    for (const x of notes) this.sendNow([x >> 8 & 0x8F, x & 0x7F, 0]);
  }

  /** Send past everything that waits and wait for nothing: for the last words before the page lets go. @param {ArrayLike<number>} bytes */
  sendNow(bytes) {
    if (this.closed || !this.identified || this._lost) return;
    try {
      this.port.send(bytes);
      this._tap(true, bytes);
    } catch { /* the port is gone, and the page with it */ }
  }

  _wake(ms) {
    clearTimeout(this._wakeTimer);
    this._wakeTimer = setTimeout(() => this._run(), Math.max(1, ms));
  }

  /** Send what may go now: first the messages, in order, then the next request. */
  _run() {
    if (this.closed) return;
    try {
      while (this._held.length && !this._lost) {
        const wait = Math.max(this._deafUntil, this._wireFree - QUEUE_MS) - now();
        if (wait > 0) return void this._wake(wait);
        const size = this._held[0].messages.reduce((n, m) => n + m.length, 0);
        if (this._job && this._behind + size > RING) return; // goes on at the answer
        const { messages, after } = this._held.shift();
        for (const m of messages) this._write(m);
        after?.();
      }
      if (this._job || !(this._high.length || this._low.length)) return;
      const wait = this._deafUntil - now();
      if (wait > 0) return void this._wake(wait);
      if (this._lost) {
        const ping = this._high.findIndex((job) => job.op === 'ping');
        if (ping < 0) return void this._askAgain();
        this._job = this._high.splice(ping, 1)[0];
      } else this._job = this._high.shift() ?? this._low.shift();
      this._try();
    } catch (e) {
      const job = this._job;
      this._job = null;
      job?.reject(e);
      this.close();
      if (!job) throw e;
    }
  }

  /** Send the current request (again). */
  _try() {
    const job = this._job;
    job.left--;
    this._write(job.frame);
    this._behind = 0;
    if (!this._lost) for (const m of this._mend(job.frame)) this._write(m);
    job.timer = setTimeout(() => this._late(), this._wireFree - now() + job.timeout);
  }

  _late() {
    const job = this._job;
    if (job.left > 0) {
      try {
        this._try();
      } catch (e) {
        this._finish(() => job.reject(e));
        this.close();
      }
      return;
    }
    this._setLink(false);
    const silent = new TimeoutError('The unit does not answer');
    const again = this.identified && !this._lost;
    if (again) this._lost = true;       // one ping before anything is given up: a single answer may have been lost
    else this._drop(silent);
    this._finish(() => job.reject(silent));
    if (again) this._askAgain();
  }

  /** Find out who is there after a silence. What waits goes on if it is the same firmware, else it is dropped (ping(), _late()). */
  _askAgain() {
    if (![this._job, ...this._high].some((job) => job?.op === 'ping')) this.ping().catch(() => {});
  }

  /** Forget all that waits. @param {Error} why */
  _drop(why) {
    const waiting = [...this._high, ...this._low];
    const held = this._held;
    this._high = [];
    this._low = [];
    this._held = [];
    for (const job of waiting) job.reject(why);
    for (const h of held) h.dropped?.(why);
  }

  _finish(settle) {
    clearTimeout(this._job.timer);
    this._job = null;
    settle();
    this._run();
  }

  _setLink(ok) {
    if (ok === this.linked) return;
    this.linked = ok;
    if (!ok) this._wasLost = true;
    this._emit('link', { ok });
  }

  /** @param {Uint8Array} m */
  _receive(m) {
    if (this.closed) return;
    this._tap(false, m);
    const reply = wire.parse(m);
    if (!reply) return void this._emit('message', { bytes: m });
    const job = this._job;
    if (reply.op === 'refused' && job && reply.refused === job.op) {
      this._setLink(true);
      this._finish(() => job.reject(new RefusedError(`The unit refused the request (${job.op})`)));
    } else if (job && reply.op === job.op && job.match(reply)) {
      this._setLink(true);
      this._finish(() => job.resolve(reply));
    } else if (reply.op === 'poke' && !this._asked.includes(`${reply.space} ${reply.addr}`)) {
      this.strays++;
      this._emit('stray', { space: reply.space, addr: reply.addr });
    } // else: a late second answer, or one to a frame of _drumLevel
  }

  /**
   * One request to the monitor. They go out one at a time, those with `low` last.
   * @param {string} op the name of the reply to wait for @param {Uint8Array} frame
   * @param {(reply: any) => boolean} [match] whether a reply of that name is the answer to this one
   * @param {RequestOptions} [options] @returns {Promise<any>} the wire.js Reply
   */
  request(op, frame, match = () => true, { low = false, timeout = this.timeout, repeatable = true } = {}) {
    if (this.closed) return Promise.reject(new Error('The connection is closed'));
    if (!this.identified && op !== 'ping') return Promise.reject(new UnidentifiedError('The unit has not said yet that it runs firmware 3.03'));
    return new Promise((resolve, reject) => {
      (low ? this._low : this._high).push({ op, frame, match, timeout, left: repeatable ? this.tries : 1, resolve, reject });
      this._run();
    });
  }

  /**
   * Messages that are no requests: straight out, unless the unit is busy or the wire is full; the order is kept.
   * @param {ArrayLike<number>[]} messages @param {string} [key] a waiting message with the same key is dropped for this one
   * @param {() => void} [after] called once it is out @param {(why: Error) => void} [dropped] called if it never goes out
   */
  _send(messages, key, after, dropped) {
    if (this.closed) throw new Error('The connection is closed');
    if (!this.identified) throw new UnidentifiedError('The unit has not said yet that it runs firmware 3.03');
    if (key) this._held = this._held.filter((h) => h.key !== key);
    this._held.push({ messages, key, after, dropped });
    this._run();
  }

  // ---- the monitor -------------------------------------------------------------------------------------------------------

  /** Who is there? Firmware 3.03 opens the way for everything else. @returns {Promise<{version: string, build: number, flags: number, major: number, minor: number}>} */
  async ping(options = {}) {
    const { op, ...who } = await this.request('ping', wire.ping(), undefined, options);
    this.identified = who.major === FIRMWARE.major && who.minor === FIRMWARE.minor;
    if (!this.identified) this._drop(new UnidentifiedError('The unit runs another firmware'));
    this._spoils = who.build <= LAST_SPOILING_BUILD;
    this.features = this.identified ? featuresOf(who.flags) : NO_FEATURES;
    if (!this.features.box) this.box = false;
    if (!this.features.user) this._setStored(false);
    if (this._lost) this._backAgain(who);
    return who;
  }

  /** The first ping after a silence has been answered. @param {{version: string, build: number, flags: number}} who */
  _backAgain({ version, build, flags }) {
    this._lost = false;
    const was = this.firmware;
    const same = !was || (was.version === version && was.build === build && was.flags === flags);
    if (this.identified && same) this.releaseNotes();       // their note offs may not have gone out
    else {
      this._sounding.clear();
      if (this.identified) {
        this._drop(new UnidentifiedError('Another unit or another chip answers now'));
        this.restarted();
      }
      this.firmware = { version, build, flags };
      this._emit('replaced', { version, build, flags, ok: this.identified });
    }
    this._run();
  }

  /**
   * Read n bytes, any number. More than 64 come in several requests, so the unit may change them in between.
   * @param {number} space a SPACE @param {number} addr @param {number} n @param {RequestOptions} [options]
   * @returns {Promise<Uint8Array>}
   */
  async peek(space, addr, n, options = {}) {
    const out = new Uint8Array(n);
    for (let at = 0; at < n;) {
      const size = Math.min(wire.MAX_PEEK, n - at);
      const a = addr + at;
      const reply = await this.request('peek', wire.peek(space, a, size),
        (r) => r.space === space && r.addr === a && r.data.length === size, options);
      out.set(reply.data, at);
      at += size;
    }
    return out;
  }

  /**
   * Write bytes, any number (to the DSP whole words). An EEPROM write is checked by the sum of what the unit read back.
   * @param {number} space a SPACE @param {number} addr @param {ArrayLike<number>} bytes
   * @param {RequestOptions & {verify?: boolean}} [options] verify: check other spaces too; a RAM byte the firmware works with
   *   may have changed before it is read back
   */
  async poke(space, addr, bytes, { verify = space === EEPROM, ...options } = {}) {
    const all = Array.from(bytes);
    const checked = this.features.user && space === EEPROM && addr < CHECKED[1] && addr + all.length > CHECKED[0];
    if (space === DSP && (all.length % 4 || addr % 4)) throw new RangeError('The DSP takes whole words of four bytes');
    for (let at = 0; at < all.length; at += wire.MAX_POKE) {
      const part = all.slice(at, at + wire.MAX_POKE);
      const a = addr + at;
      this._asked = [...this._asked.slice(-15), `${space} ${a}`];
      const reply = await this.request('poke', wire.poke(space, a, part), (r) => r.space === space && r.addr === a,
        { timeout: checked ? Math.max(this.eepromTimeout, CHECK_TIMEOUT) : space === EEPROM ? this.eepromTimeout : this.timeout, ...options });
      if (verify && reply.sum !== wire.sum7(part)) throw new VerifyError(`Address ${a.toString(16)} did not take what was written`);
    }
    if (space === EEPROM && addr + all.length > EE.CHAN) await this.readSettings();
  }

  /** The unit has been switched off and on: its drum controls are at their defaults. Found by the uptime when the sound is read;
   *  who does it (the demo unit's button) may say so at once. */
  restarted() {
    this._changes++;
    this._uptime = null;
    this._wasLost = false;
    this.drumSent.clear();
    this.leftSent.clear();
    this._sounding.clear();
    this._emit('restarted');
  }

  /** Whether the unit was reset since the last reading. The uptime stops after 65 seconds, so a longer silence proves nothing and
   *  counts as a restart. @param {number} count RAM 18 @param {number} at when it was read */
  _hasRestarted(count, at) {
    const before = this._uptime;
    if (before && at <= before.at) return false; // a faster reading has overtaken this one
    const wasLost = this._wasLost;
    this._uptime = { count, at };
    this._wasLost = false;
    if (!before) return false;
    if (count < before.count) return true;
    const passed = at - before.at;
    return wasLost && (passed > 255 * UPTIME_MS || count < Math.min(255, before.count + passed / UPTIME_MS) - UPTIME_LAG);
  }

  /** Load the running program again, with the default 303 sound, drum controls and pans. Build 3 also puts the LFOs, the delay sync,
   *  the tempo and the patterns back to their defaults; build 2 leaves those. */
  async romload() {
    await this.request('romload', wire.romload(), undefined, { timeout: Math.max(this.timeout, LOAD_TIMEOUT) });
    this._changes++;
    this._setBox(false);
    this.drumSent.clear();
    this.leftSent.clear();
  }

  /**
   * Load a DSP program from the EEPROM.
   * @param {number} words three bytes each @param {RequestOptions & {addr?: number}} [options] addr: where it starts
   * @returns {Promise<number>} the EEPROM address after it
   */
  async eeload(words, { addr = 0, timeout = LOAD_TIMEOUT, ...options } = {}) {
    const reply = await this.request('eeload', wire.eeload(addr, words), (r) => r.addr === ((addr + 3 * words) & 0xFFFF),
      { timeout, ...options });
    return reply.addr;
  }

  // ---- the drum values that build 2's monitor spoils ----------------------------------------------------------------------------------

  /** The value of a drum CC, as far as known here: sent, or the default. @param {number} number */
  _drumValue(number) {
    return this.drumSent.get(number) ?? paramByCC('drum', number, this.kit)?.default ?? 64;
  }

  /**
   * In build 2 the 808 keeps the pans of its toms, claves and rim shot for their next hits in RAM bytes 5D-61, where a peek counts its bytes,
   * a poke also its high bits and an eeload its words. The pan CCs right behind the request put them back before the unit plays
   * another note; they make no sound.
   * @param {Uint8Array} frame @returns {number[][]}
   */
  _mend(frame) {
    const { drum, controlChange } = this.settings;
    if (!this._spoils || PROGRAMS[this.program].kit !== '808' || !controlChange) return [];
    const spoiled = { 1: 2, 2: 3, 3: 3, 5: 5 }[frame[7]] ?? 0;
    return TUNED_PANS.slice(0, spoiled).map((number) => [0xB0 | drum - 1, number, this._drumValue(number)]);
  }

  /** In build 2 the max 606 keeps the snare's level and pan (CC 24, 71) in 5A and 5B, where the monitor keeps its address; each of the two CCs
   *  uses both. A peek of no bytes at the address made of the two values puts them back first. */
  _drumLevel() {
    return wire.peek(IRAM, this._drumValue(24) | this._drumValue(71) << 8, 0);
  }

  // ---- notes and controls ----------------------------------------------------------------------------------------------------

  /**
   * Why the unit would not act on a message, or null if it would.
   * @param {Part} part @param {'note' | 'cc' | 'program'} kind @returns {string | null}
   */
  blocked(part, kind) {
    const s = this.settings;
    if (!this.identified) return 'The unit has not answered yet.';
    if (this._lost) return 'The unit does not answer.';
    if (part === 'drum' && !PROGRAMS[this.program].kit) return 'This program has no drums.';
    if (part === '303' && !s.ch303) return 'The 303\'s MIDI channel is off.';
    if (part === '303' && kind !== 'program' && s.ch303 === s.drum && PROGRAMS[this.program].kit) {
      return 'The drums have the same MIDI channel and take the message.';
    }
    if (kind === 'cc' && !s.controlChange) return 'The unit is set to ignore control changes.';
    if (kind === 'program' && !s.programChange) return 'The unit is set to ignore program changes.';
    return null;
  }

  /** @param {number} status @param {Part} part */
  _status(status, part) {
    return status | ((part === 'drum' ? this.settings.drum : this.settings.ch303 || 1) - 1);
  }

  /** @param {number} note 0-127 @param {number} [velocity] 1-127; see ACCENT_VELOCITY @param {Part} [part]
   *  @returns {boolean} false: not sent, see blocked() */
  noteOn(note, velocity = 90, part = '303') {
    if (this.blocked(part, 'note')) return false;
    this._send([[this._status(0x90, part), note & 0x7F, Math.max(1, Math.min(127, Math.round(velocity)))]]);
    return true;
  }

  /** @param {number} note @param {Part} [part] the drums ignore it @returns {boolean} */
  noteOff(note, part = '303') {
    if (this.blocked(part, 'note')) return false;
    this._send([[this._status(0x80, part), note & 0x7F, 0]]);
    return true;
  }

  /**
   * A control change. Of values that have to wait only the last one of a control is sent.
   * @param {number} number @param {number} value 0-127 @param {Part} [part] @returns {boolean} false: not sent, see blocked()
   */
  cc(number, value, part = '303') {
    if (this.blocked(part, 'cc')) return false;
    const v = Math.max(0, Math.min(127, Math.round(value)));
    const left = part === '303' && this.program === DUO_PROGRAM && number >= 20 && number < 60;    // its other kit
    const p = paramByCC(part, number, left ? '808l' : this.kit);
    const messages = [Uint8Array.of(this._status(0xB0, part), number & 0x7F, v)];
    if (this._spoils && part === 'drum' && this.program === 4 && (number === 24 || number === 71)) messages.unshift(this._drumLevel());
    if (part === 'drum') this.drumSent.set(number, v);
    else if (left) this.leftSent.set(number, v);
    else if (p?.id === 'drumBox') this._setBox(v >= 64);
    const once = !p || p.kind === 'action' || p.id === 'run';
    this._send(messages, once ? undefined : `${part} ${number}`);
    this._emit('control', { id: p?.id ?? null, channel: part, cc: number, value: v });
    return true;
  }

  /**
   * Run another program, 0-6, or one of PICKS, 7-10. The drum controls go back to their defaults, the live input and FX mode off.
   * @param {number} program @returns {Promise<boolean>} once the unit listens again; false: not sent, see blocked(), or there is no
   *   program 5 in the unit
   */
  async programChange(program) {
    const pick = PICKS.find((x) => x.number === program);
    const base = pick?.program ?? program;
    if (!PROGRAMS[base]) throw new RangeError(`program ${program}: 0-10`);
    if (pick && !this.features.duo) return false;
    if (this.blocked('303', 'program') || (program === USER_PROGRAM && !this.stored) || (program === DUO_PROGRAM && !this.features.duo)) return false;
    await new Promise((resolve, reject) => {
      this._send([[this._status(0xC0, '303'), program]], undefined, () => {
        if (pick || base !== this.program) this._deafUntil = this._wireFree + (program === USER_PROGRAM ? USER_MS : PROGRAM_MS);
        this._changes++;
        this._setProgram(base);
        if (this.features.duo && (base === 1 || base === 3)) this._setBox(!!pick);          // 1 and 3 mean the 606
        resolve(undefined);
      }, reject);
    });
    while (now() < this._deafUntil) await sleep(this._deafUntil - now()); // a timer may be a little early
    return true;
  }

  /** @param {number} program */
  _setProgram(program) {
    if (program === this.program || !PROGRAMS[program]) return;
    this.program = program;
    this.drumSent.clear();
    this.leftSent.clear();
    this._emit('program', { program });
  }

  /** Another kit for programs 1 and 3. Where it plays its controls start from the middle. @param {boolean} box */
  _setBox(box) {
    if (!this.features.box || box === this.box) return;
    const before = this.kit;
    this.box = box;
    this._changes++;
    if (this.kit === before) return;
    this.drumSent.clear();
    this.leftSent.clear();
    this._emit('kit', { kit: this.kit });
  }

  /** @param {boolean} stored */
  _setStored(stored) {
    if (stored === this.stored) return;
    this.stored = stored;
    this._emit('stored', { stored });
  }

  /**
   * The unit runs this program. If that is news, the requests so far were mended for another one: put right what they left.
   * @param {number} program
   */
  _foundProgram(program) {
    const was = this.program;
    if (program === was || !PROGRAMS[program]) return;
    this._setProgram(program);
    if (!this._spoils || this.blocked('drum', 'cc')) return;
    const spoiled = PROGRAMS[program].kit === '808' ? [72, 73] : PROGRAMS[was].kit === '808' && program === 4 ? [72] : [];
    for (const number of spoiled) this._send([[this._status(0xB0, 'drum'), number, this._drumValue(number)]]);
  }

  /**
   * Set a control of params.js. @param {string} id @param {number} value a CC value; for a 'program' or 'setting' its number
   * @returns {boolean | Promise<boolean>} false: not sent, see blocked()
   */
  set(id, value) {
    const p = paramById(id);
    if (p.kind === 'program') return this.programChange(value);
    if (p.kind === 'setting') return this.setChannel(p.channel, value).then(() => true);
    if ((p.kit && !kitPlays(p.kit, this.kit, this.program)) || (p.needs && !this.features[p.needs])) return false;
    return this.cc(/** @type {number} */ (p.cc), value, p.channel);
  }

  /** Every note off that can sound: the held one, and the key that transposes the sequencer. */
  allNotesOff() {
    return this.cc(123, 0);
  }

  // ---- settings ----------------------------------------------------------------------------------------------------------------

  /** Read the MIDI channels and what is received. @param {RequestOptions} [options] */
  async readSettings(options) {
    this._takeSettings(await this.peek(IRAM, R.CHAN, 4, options));
    this._changes++;
    return this.settings;
  }

  /** @param {ArrayLike<number>} b RAM 39-3C */
  _takeSettings(b) {
    this.settings = { ch303: Math.min(b[0], 16), drum: b[1] || 10, programChange: !!(b[2] & 1), controlChange: !!(b[3] & 1) };
  }

  /** Store a MIDI channel in the unit. @param {Part} part @param {number} channel 1-16; for the 303 also 0: off */
  async setChannel(part, channel) {
    if (!Number.isInteger(channel) || channel > 16 || channel < (part === 'drum' ? 1 : 0)) throw new RangeError(`channel ${channel}`);
    if (part === '303') this.releaseNotes();  // their note offs would go to the new channel
    await this.poke(EEPROM, part === 'drum' ? EE.DCH : EE.CHAN, [channel]);
  }

  /** Store that the unit receives program and control changes (switches the original firmware may have left off). */
  async receiveAll() {
    const [pc, cc] = await this.peek(EEPROM, EE.PCMODE, 2);
    if (!(pc & 1)) await this.poke(EEPROM, EE.PCMODE, [pc | 1]);
    if (!(cc & 1)) await this.poke(EEPROM, EE.CCMODE, [cc | 1]);
  }

  // ---- the panel ----------------------------------------------------------------------------------------------------------------

  /** Press a panel key, as if held for a moment. The unit acts on it at once. @param {string} name one of KEYS */
  async pressKey(name) {
    const code = KEYS[name];
    if (!code) throw new RangeError(`no such key: ${name}`);
    await this.poke(IRAM, R.KEYNEW, [code], { repeatable: false });
  }

  /**
   * Turn the wheel. With no page on show (dashes, the steps) the first movement only brings it. The program page wants half a second's rest
   * first.
   * @param {number} steps up to 127 either way, clockwise positive
   * @param {{fast?: boolean}} [options] fast: like a real quick turn, a movement within 0.12 s of the one before counts four
   *   times; otherwise every step is one
   */
  async turnWheel(steps, { fast = false } = {}) {
    const n = Math.max(-127, Math.min(127, Math.trunc(steps)));
    if (!n) return;
    if (!fast) await this.poke(IRAM, R.ACCT, [0]);
    await this.poke(IRAM, R.WHEEL, [n & 0xFF], { repeatable: false });
  }

  /** @param {RequestOptions} [options] @returns {Promise<Display>} */
  async readDisplay(options) {
    const ram = await this.peek(IRAM, R.UIMODE, R.LDIX - R.UIMODE + 1, options);
    const foreign = this.features.user && ram[R.LDIX - R.UIMODE] === LD_FOREIGN;
    if (foreign !== this.foreign) {
      this.foreign = foreign;
      this._emit('foreign', { foreign });
    }
    const display = decodeDisplay(ram.subarray(R.DISP - R.UIMODE), ram[0], pagesOf(this.features));
    this._changed('display', display);
    return display;
  }

  // ---- the sound ----------------------------------------------------------------------------------------------------------------

  /** Read every control the unit can tell, and its settings. @param {RequestOptions} [options] @returns {Promise<Sound>} */
  async readSound(options) {
    const changes = this._changes;
    const ram = new Map();
    let when = 0;                       // the uptime was read
    for (const [addr, n] of SOUND_PEEKS) {
      (await this.peek(IRAM, addr, n, options)).forEach((b, i) => ram.set(addr + i, b));
      if (addr <= R.UPTIME && R.UPTIME < addr + n) when = now();
    }
    if (changes !== this._changes) return this.readSound(options); // part of it is from before
    const at = (a) => ram.get(a);
    this._takeSettings([R.CHAN, R.DCH, R.PCMODE, R.CCMODE].map(at));
    if (this._hasRestarted(at(R.UPTIME), when)) this.restarted();
    if (this.features.user) this._setStored(!!(at(R.UFLAGS) & UF_STORED));
    this._foundProgram(at(R.PROG));
    this._setBox(!!(at(R.SEQF) & SF_BOX));
    const { kit } = this;
    const values = valuesFromRam(at, kit, this.program);
    if (!this.features.box) delete values.drumBox;
    // An LFO leaves a decay at its base when it stops: remember it for then.
    for (const [id, base] of this._lfoBases(at)) {
      this.drumSent.set(/** @type {number} */ (paramById(id).cc), base);
      values[id] = base;
    }
    for (const p of PARAMS) {
      if (!p.kit || p.id in values || !kitPlays(p.kit, kit, this.program)) continue;
      const number = /** @type {number} */ (p.cc);
      values[p.id] = p.kit === '808l' ? this.leftSent.get(number) ?? 64 : this._drumValue(number);
    }
    /** @type {Sound} */
    const sound = {
      program: this.program, kit, stored: this.stored, values, running: !!(at(R.SEQF) & 1), clock: at(R.CLKAGE) < CLOCK_MS ? 'midi' : 'internal',
      note: at(R.FLAGS) & 2 ? at(R.CURNOTE) : null,
      gated: this.features.duo && this.program === 0 && at(R.GATED) === 0,
      transpose: at(R.TRANS), settings: this.settings, overflow: at(R.RXOVF),
    };
    this._changed('sound', sound);
    return sound;
  }

  /**
   * The drum decays that an LFO moves now, with the value it moves them around: it keeps that itself, sets it to 64 when the target
   * is chosen, and takes it out of a setup. A program change leaves it in build 2 and sets it to 64 in build 3. With the depth at 0 it leaves the decay alone.
   * @param {(addr: number) => number} at @returns {[string, number][]} id and value; the second LFO writes last, so it counts
   */
  _lfoBases(at) {
    /** @type {[string, number][]} */
    const out = [];
    for (const lfo of [R.LFO1, R.LFO2]) {
      const target = LFO_TARGETS[at(lfo + LFO.TARGET) >> 4];
      const p = target?.channel === 'drum' && at(lfo + LFO.DEPTH) ? paramByCC('drum', target.cc, this.kit) : undefined;
      if (p) out.push([p.id, at(lfo + LFO.BASE)]);
    }
    return out;
  }

  _changed(type, detail) {
    const text = JSON.stringify(detail);
    if (text === this._last[type]) return;
    this._last[type] = text;
    this._emit(type, detail);
  }

  /** What is stored as program 5, by its head: a good one's name and size. @param {RequestOptions} [options]
   *  @returns {Promise<{name: string, instructions: number, coefs: number, bytes: number} | null>} null: none */
  async readStored(options) {
    if (!this.features.user) return null;
    const flags = await this.peek(IRAM, R.UFLAGS, 1, options);
    this._setStored(!!(flags[0] & UF_STORED));
    return this.stored ? stored.head(await this.peek(EEPROM, stored.BASE, stored.HEAD, options)) : null;
  }

  // ---- the connection ------------------------------------------------------------------------------------------------------------

  /** Say hello, and read the settings and the sound. @returns {Promise<Sound>} rejects with a TimeoutError if nobody answers */
  async connect() {
    const { version, build, flags } = await this.ping();
    if (!this.identified) throw new UnidentifiedError(`Version ${version} is not firmware 3.03`);
    this.firmware = { version, build, flags };
    const sound = await this.readSound();
    this._emit('connected', this.firmware);
    return sound;
  }

  /**
   * Keep reading the display and the sound, behind everything else, until stopPolling(). The events tell what changed. While the
   * unit does not answer it is asked once in a while.
   * @param {{display?: number, sound?: number}} [options] ms between two readings; 0: never
   */
  startPolling({ display = 60, sound = 700 } = {}) {
    this.stopPolling();
    const me = { on: true };
    this._polling = me;
    const low = { low: true };
    const loop = async (ms, read) => {
      while (me.on && !this.closed) {
        try {
          await read();
          await sleep(ms);
        } catch {
          await sleep(1000);
        }
      }
    };
    if (display) loop(display, () => this.readDisplay(low));
    if (sound) loop(sound, () => this.readSound(low));
  }

  stopPolling() {
    if (this._polling) this._polling.on = false;
    this._polling = null;
  }

  /** Let go of the port. The notes this page has on are ended; requests under way are rejected. */
  close() {
    if (this.closed) return;
    this.releaseNotes();
    this.closed = true;
    this.linked = false;
    this.stopPolling();
    clearTimeout(this._wakeTimer);
    if (this._job) clearTimeout(this._job.timer);
    const gone = new Error('The connection is closed');
    this._job?.reject(gone);
    this._job = null;
    this._drop(gone);
    this.port.onmessage = null;
    this.port.close();
    this._emit('closed');
  }
}

/** newer: a good setup that this unit's build cannot use, and why; for the unit the slot is empty, so ok is false.
 *  @typedef {import('./setup.js').Setup & {slot: number, newer?: string}} Slot */

/** The eight setups in the unit's EEPROM. Slot 0 is the power-on sound. One operation at a time; they work whatever the MIDI
 *  channels are. */
export class Setups {
  /** @param {Unit} unit */
  constructor(unit) {
    this.unit = unit;
    this._busy = Promise.resolve();
  }

  /** @template T @param {() => Promise<T>} job @returns {Promise<T>} */
  _alone(job) {
    const run = this._busy.then(job);
    this._busy = run.then(() => {}, () => {});
    return run;
  }

  /** @param {number} slot */
  static check(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new RangeError(`setup ${slot}: 0-7`);
    return slot * SLOT_SIZE;
  }

  /** @param {number} slot @param {RequestOptions} [options] @returns {Promise<Slot>} */
  async _read(slot, options) {
    const setup = parseSetup(await this.unit.peek(EEPROM, slot * SLOT_SIZE, SETUP_LENGTH, options));
    const newer = setup.ok ? tooNew(setup, this.unit.features) : null;
    return { slot, ...setup, ...(newer && { ok: false, newer }) };
  }

  /** What is in every slot (ok false: empty, or see Slot). About half a second. @param {RequestOptions} [options] @returns {Promise<Slot[]>} */
  list(options) {
    return this._alone(async () => {
      const out = [];
      for (let slot = 0; slot < SLOTS; slot++) out.push(await this._read(slot, options));
      return out;
    });
  }

  /** Wait until the unit has no save or load to do. */
  async _idle() {
    const end = now() + 4000;
    while ((await this.unit.peek(IRAM, R.JOB, 2)).some((b) => b)) {
      if (now() > end) throw new TimeoutError('The unit does not finish with a setup');
      await sleep(25);
    }
  }

  /** Give the firmware a save or load to do, as CC 117 and 118 do. */
  async _do(what, slot, show) {
    await this._idle();
    await this.unit.poke(IRAM, R.JREQ, [what | slot | (show ? J_PANEL : 0)]);
    await this._idle();
  }

  /**
   * Save the sound the unit has now. @param {number} slot @param {{show?: boolean}} [options] show: SA on the unit's display
   * @returns {Promise<Slot>} what the slot holds now
   */
  save(slot, { show = true } = {}) {
    Setups.check(slot);
    return this._alone(async () => {
      await this._do(J_SAVE, slot, show);
      const saved = await this._read(slot);
      if (!saved.ok) throw new VerifyError(`Setup ${slot} was not stored`);
      this.unit._emit('setups', { slot });
      return saved;
    });
  }

  /** Load a setup. @param {number} slot @param {{show?: boolean}} [options] show: Ld on the unit's display
   *  @returns {Promise<Sound>} the sound after it; rejects if the slot is empty */
  load(slot, { show = true } = {}) {
    Setups.check(slot);
    return this._alone(async () => {
      const { ok, newer } = await this._read(slot);
      if (!ok) throw new Error(newer ? `This unit cannot use setup ${slot}. ${newer}` : `Setup ${slot} is empty`);
      await this._do(J_LOAD, slot, show);
      this.unit._changes++;
      const sound = await this.unit.readSound();
      this.unit._emit('setups', { slot });
      return sound;
    });
  }

  /** Empty a slot. @param {number} slot */
  erase(slot) {
    const at = Setups.check(slot);
    return this._alone(async () => {
      await this._idle();
      await this.unit.poke(EEPROM, at, [0]);
      await this._look(slot);
    });
  }

  /** The setup's bytes, for a file: marker, values, checksum. Also of one that only a later build can use. @param {number} slot @returns {Promise<Uint8Array>} */
  export(slot) {
    Setups.check(slot);
    return this._alone(async () => {
      const s = await this._read(slot);
      if (!s.ok && !s.newer) throw new Error(`Setup ${slot} is empty`);
      return s.bytes;
    });
  }

  /** Put exported bytes into a slot. They are checked first; the slot counts as empty until all of them are in.
   *  @param {number} slot @param {ArrayLike<number>} bytes @returns {Promise<Slot>} */
  async import(slot, bytes) {
    const at = Setups.check(slot);
    const setup = parseSetup(bytes);
    if (bytes.length !== SETUP_LENGTH || !setup.ok) throw new Error('This is not a setup of this firmware, or it is damaged');
    const why = tooNew(setup, this.unit.features);
    if (why) throw new Error(`This unit cannot use the setup. ${why}`);
    return this._alone(async () => {
      await this._idle();
      const { strays } = this.unit;
      await this.unit.poke(EEPROM, at, [0]);
      await this.unit.poke(EEPROM, at + 1, setup.bytes.slice(1));
      await this.unit.poke(EEPROM, at, setup.bytes.slice(0, 1));
      const stored = await this._read(slot);
      if (!stored.ok || stored.bytes.some((b, i) => b !== setup.bytes[i])) throw new VerifyError(`Setup ${slot} was not stored`);
      await this._look(slot);
      if (this.unit.strays !== strays) throw new VerifyError(`Setup ${slot} is stored, but a MIDI byte was lost on the way and the unit wrote to a wrong place too: look at the other setups`);
      return stored;
    });
  }

  /** The unit remembers whether the slot on its setups page is empty: make it look again. */
  async _look(slot) {
    const page = (await this.unit.peek(IRAM, R.PAGE, 1))[0];
    const value = (await this.unit.peek(IRAM, R.EEVAL, 1))[0];
    if (pagesOf(this.unit.features)[page] === 'rc' && (value & 7) === slot) await this.unit.poke(IRAM, R.EEVAL, [value & 7]);
    this.unit._emit('setups', { slot });
  }
}
