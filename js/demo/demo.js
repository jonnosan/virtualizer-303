/**
 * The demo unit as a Port: the real firmware image on an emulated unit, for trying the app without the hardware.
 *
 *     const port = createDemoPort();
 *     port.onmessage = (bytes) => ...;         // whole MIDI messages from the unit
 *     port.send([0x90, 45, 100]);
 *     button.onclick = () => port.startSound();   // browsers allow sound only from a click
 */
import { KEYCODES } from './board.js';
import { SAMPLE_RATE } from './dsp.js';

export { KEYCODES };

/** Where the emulated EEPROM (settings, saved setups) is kept between visits. */
export const STORAGE_KEY = 'virtualizer-303.demo.eeprom';

/** @returns {Uint8Array|null} */
function loadEeprom() {
  try {
    const s = atob(localStorage.getItem(STORAGE_KEY) || '');
    return s.length === 1024 ? Uint8Array.from(s, (c) => c.charCodeAt(0)) : null;
  } catch {
    return null;                        // no storage, or not ours
  }
}

/** @param {Uint8Array} bytes */
function storeEeprom(bytes) {
  try {
    localStorage.setItem(STORAGE_KEY, btoa(String.fromCharCode(...bytes)));
  } catch {
    // no storage (a private window): the demo unit then forgets at the end of the visit
  }
}

/** @param {string|number} key a name printed on the panel, or a key code */
function keyCode(key) {
  const code = typeof key === 'number' ? key : KEYCODES[key];
  if (!code) throw new Error(`no key ${key}`);
  return code;
}

/** Puts a byte stream together into whole MIDI messages: SysEx frames, channel messages, single real-time bytes. */
export class MessageSplitter {
  constructor() {
    /** @type {number[]} */
    this.part = [];
    this.need = 0;
  }

  /** @param {Iterable<number>} bytes @returns {Uint8Array[]} */
  push(bytes) {
    const out = [];
    for (const b of bytes) {
      if (b >= 0xF8) {
        out.push(Uint8Array.of(b));
      } else if (b === 0xF7) {
        if (this.part[0] === 0xF0) out.push(Uint8Array.from([...this.part, b]));
        this.part = [];
      } else if (b >= 0x80) {
        this.part = [b];
        const hi = b & 0xF0;
        this.need = b === 0xF0 ? Infinity : hi === 0xC0 || hi === 0xD0 || b === 0xF1 || b === 0xF3 ? 2 : b > 0xF3 ? 1 : 3;
      } else if (this.part.length) {
        this.part.push(b);
      }
      if (this.part.length >= this.need && this.part.length) {
        out.push(Uint8Array.from(this.part));
        this.part = this.part.length > 1 ? [this.part[0]] : [];         // running status
      }
    }
    return out;
  }
}

/**
 * Events: 'ready'; 'display' (detail: {banks}, 8 bytes, a 0 bit is lit: the half digit, two digits, three banks of key
 * LEDs, the right and the left ladder); 'level' (detail: {left, right}, peaks 0-1 while sound is on); 'eeprom' (detail:
 * {bytes}); 'stats' (detail: {load, speed, gaps, sound, compiled, dspError}: load is the share of one CPU core used, speed
 * 1 = real time); 'error' (detail: {message}).
 */
export class DemoPort extends EventTarget {
  /** @param {{persist?: boolean, eeprom?: Uint8Array|null}} [options] persist: keep the EEPROM in localStorage */
  constructor({ persist = true, eeprom = null } = {}) {
    super();
    this.name = 'Demo unit';
    this.isDemo = true;
    /** @type {(bytes: Uint8Array) => void} */
    this.onmessage = () => {};
    this.closed = false;
    /** The last display state, as in the 'display' event. */
    this.banks = new Uint8Array(8).fill(0xFF);
    /** @type {{context: AudioContext, node: AudioWorkletNode, gain: GainNode}|null} while sound is on */
    this.sound = null;
    this._soundJob = Promise.resolve();
    this._volume = 0.8;
    this._persist = persist;
    this._held = new Set();
    this._splitter = new MessageSplitter();
    this._worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'demo unit' });
    /** @type {Promise<void>} resolved when the unit has started; rejected if it cannot */
    this.ready = new Promise((resolve, reject) => {
      this._worker.onmessage = ({ data }) => {
        if (data.t === 'ready') resolve();
        if (data.t === 'error') reject(new Error(data.message));
        this._receive(data);
      };
      this._worker.onerror = (e) => {
        const message = e.message || 'the demo unit stopped';
        reject(new Error(message));
        this._emit('error', { message });
      };
    });
    this.ready.catch(() => {});
    this._worker.postMessage({ t: 'init', eeprom: eeprom || (persist ? loadEeprom() : null) });
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _receive(m) {
    if (this.closed) return;
    if (m.t === 'midi') {
      for (const msg of this._splitter.push(m.bytes)) if (this.onmessage) this.onmessage(msg);
      return;
    }
    if (m.t === 'display') this.banks = m.banks;
    if (m.t === 'eeprom' && this._persist) storeEeprom(m.bytes);
    const { t, ...detail } = m;
    this._emit(t, detail);
  }

  _post(m) {
    if (!this.closed) this._worker.postMessage(m);
  }

  /** @param {Uint8Array|number[]} bytes any MIDI bytes; they arrive at the unit at MIDI speed */
  send(bytes) {
    this._post({ t: 'midi', bytes: Uint8Array.from(bytes) });
  }

  /** Press a panel key and let go. @param {string|number} key @param {number} ms */
  pressKey(key, ms = 120) {
    this._post({ t: 'press', code: keyCode(key), ms });
  }

  /** Hold a key down until keyUp; several may be down. @param {string|number} key */
  keyDown(key) {
    this._held.add(keyCode(key));
    this._hold();
  }

  /** @param {string|number} key */
  keyUp(key) {
    this._held.delete(keyCode(key));
    this._hold();
  }

  _hold() {
    let code = 0;
    for (const k of this._held) code |= k;
    this._post({ t: 'hold', code });
  }

  /**
   * Turn the data wheel. Steps less than about 120 ms apart count four times, as on the unit.
   * @param {number} n steps, negative = down @param {number} gapMs between steps
   */
  turnWheel(n, gapMs = 5) {
    this._post({ t: 'wheel', n: Math.trunc(n), gapMs });
  }

  /** Switch the unit off and on. The EEPROM stays. @param {{key?: string|number}} [options] a key held meanwhile */
  powerCycle({ key } = {}) {
    this._splitter = new MessageSplitter();
    this._post({ t: 'power', key: key ? keyCode(key) : 0 });
  }

  /** Forget the settings and the saved setups: a new EEPROM, and a power cycle. */
  resetEeprom() {
    this._splitter = new MessageSplitter();
    this._post({ t: 'power', fresh: true });
  }

  /**
   * Turn the unit's sound on. Call it from a click.
   * @param {{latencyMs?: number}} [options] how far the emulator runs ahead of the sound card
   */
  startSound({ latencyMs = 40 } = {}) {
    return this._queueSound(async () => {
      if (this.sound || this.closed) return;
      const context = new AudioContext({ latencyHint: 'interactive' });
      try {
        await context.audioWorklet.addModule(new URL('./player-worklet.js', import.meta.url));
        const ahead = Math.round((latencyMs / 1000) * SAMPLE_RATE);
        const node = new AudioWorkletNode(context, 'demo-unit-player', {
          numberOfInputs: 0, outputChannelCount: [2], processorOptions: { rate: SAMPLE_RATE, prebuffer: ahead / 2 },
        });
        const gain = new GainNode(context, { gain: this._volume });
        node.connect(gain).connect(context.destination);
        const { port1, port2 } = new MessageChannel();
        node.port.postMessage({ port: port1 }, [port1]);
        if (this.closed) throw new Error('closed');
        this._worker.postMessage({ t: 'sound', port: port2, ahead }, [port2]);
        this.sound = { context, node, gain };
        // Not awaited: until a click allows sound this never settles, and the unit meanwhile runs without it.
        context.resume().catch(() => {});
      } catch (e) {
        await context.close();
        throw e;
      }
    });
  }

  /** @returns {Promise<void>} */
  stopSound() {
    return this._queueSound(async () => {
      if (!this.sound) return;
      const { context, node } = this.sound;
      this.sound = null;
      this._post({ t: 'silence' });
      node.port.postMessage({ stop: true });
      await context.close();
    });
  }

  /** One at a time: a stop during a start waits for it. */
  _queueSound(job) {
    const run = this._soundJob.then(job);
    this._soundJob = run.catch(() => {});
    return run;
  }

  /** 0-1. */
  get volume() {
    return this._volume;
  }

  set volume(v) {
    this._volume = Math.max(0, Math.min(1, v));
    if (this.sound) this.sound.gain.gain.setTargetAtTime(this._volume, this.sound.context.currentTime, 0.01);
  }

  close() {
    if (this.closed) return;
    this.stopSound();
    this.closed = true;
    this._worker.terminate();
  }
}

/** @param {ConstructorParameters<typeof DemoPort>[0]} [options] @returns {DemoPort} */
export function createDemoPort(options) {
  return new DemoPort(options);
}
