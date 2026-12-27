/**
 * The demo unit as a Port: the real firmware image on an emulated unit, for trying the app without the hardware.
 *
 *     const port = createDemoPort();
 *     port.listen((bytes) => ...);             // whole MIDI messages from the unit
 *     port.send([0x90, 45, 100]);
 *     button.onclick = () => port.startSound();   // browsers allow sound only from a click
 */
import { MidiReassembler, type Port, tellAll } from 'jtx-panel-kit/core/port';
import { FIRMWARE_IMAGE, served } from '../served';
import { KEYCODES } from './board';
import { SAMPLE_RATE } from './dsp';
import playerUrl from './player-worklet.ts?worker&url';
import type { ToWorker } from './worker';

export { KEYCODES };

/** Where the emulated EEPROM (settings, saved setups) is kept between visits. */
export const STORAGE_KEY = 'virtualizer-303.demo.eeprom';

function loadEeprom(): Uint8Array | null {
  try {
    const s = atob(localStorage.getItem(STORAGE_KEY) || '');
    return s.length === 1024 ? Uint8Array.from(s, (c) => c.charCodeAt(0)) : null;
  } catch {
    return null;                        // no storage, or not ours
  }
}

function storeEeprom(bytes: Uint8Array) {
  try {
    localStorage.setItem(STORAGE_KEY, btoa(String.fromCharCode(...bytes)));
  } catch {
    // no storage (a private window): the demo unit then forgets at the end of the visit
  }
}

/** @param key a name printed on the panel, or a key code */
function keyCode(key: string | number) {
  const code = typeof key === 'number' ? key : KEYCODES[key as keyof typeof KEYCODES];
  if (!code) throw new Error(`no key ${key}`);
  return code;
}

/** What the worker reports once a second: load is the share of one CPU core used, speed 1 = real time. */
export interface Stats {
  load: number;
  speed: number;
  gaps: number;
  sound: boolean;
  compiled: boolean;
  dspError: string;
}
export interface DemoEvents {
  ready: object;
  /** 8 bytes, a 0 bit is lit: the half digit, two digits, three banks of key LEDs, the right and the left ladder */
  display: { banks: Uint8Array };
  /** peaks 0-1 while sound is on */
  level: { left: number; right: number };
  eeprom: { bytes: Uint8Array };
  stats: Stats;
  error: { message: string };
}
type FromWorker = { t: 'midi'; bytes: Uint8Array } | { [K in keyof DemoEvents]: { t: K } & DemoEvents[K] }[keyof DemoEvents];

export class DemoPort extends EventTarget implements Port {
  readonly name = 'Demo unit';
  closed = false;
  /** The last display state, as in the 'display' event. */
  banks = new Uint8Array(8).fill(0xFF);
  /** while sound is on */
  sound: { context: AudioContext; node: AudioWorkletNode; gain: GainNode } | null = null;
  private _soundJob: Promise<void> = Promise.resolve();
  private _volume = 0.8;
  private readonly _persist: boolean;
  private readonly _held = new Set<number>();
  private readonly _ears = new Set<(m: Uint8Array) => void>();
  private readonly _whole = new MidiReassembler((m) => tellAll(this._ears, m));
  private readonly _worker: Worker;
  /** resolved when the unit has started; rejected if it cannot */
  readonly ready: Promise<void>;

  /** @param options persist: keep the EEPROM in localStorage */
  constructor({ persist = true, eeprom = null }: { persist?: boolean; eeprom?: Uint8Array | null } = {}) {
    super();
    this._persist = persist;
    this._worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'demo unit' });
    this.ready = new Promise((resolve, reject) => {
      this._worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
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
    this._post({ t: 'init', firmware: served(FIRMWARE_IMAGE), eeprom: eeprom || (persist ? loadEeprom() : null) });
  }

  /** Hear of an event. Returns what stops it. */
  on<K extends keyof DemoEvents>(type: K, fn: (detail: DemoEvents[K]) => void): () => void {
    const heard = (e: Event) => fn((e as CustomEvent<DemoEvents[K]>).detail);
    this.addEventListener(type, heard);
    return () => this.removeEventListener(type, heard);
  }

  private _emit<K extends keyof DemoEvents>(type: K, detail: DemoEvents[K]) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private _receive(m: FromWorker) {
    if (this.closed) return;
    if (m.t === 'midi') return this._whole.push(m.bytes);
    if (m.t === 'display') this.banks = Uint8Array.from(m.banks);
    if (m.t === 'eeprom' && this._persist) storeEeprom(m.bytes);
    const { t, ...detail } = m;
    this._emit(t, detail as DemoEvents[typeof t]);
  }

  private _post(m: ToWorker, transfer: Transferable[] = []) {
    if (!this.closed) this._worker.postMessage(m, transfer);
  }

  listen(fn: (m: Uint8Array) => void): () => void {
    this._ears.add(fn);
    return () => void this._ears.delete(fn);
  }

  /** @param bytes any MIDI bytes; they arrive at the unit at MIDI speed */
  send(bytes: ArrayLike<number>) {
    this._post({ t: 'midi', bytes: Uint8Array.from(bytes) });
  }

  /** Press a panel key and let go. */
  pressKey(key: string | number, ms: number = 120) {
    this._post({ t: 'press', code: keyCode(key), ms });
  }

  /** Hold a key down until keyUp; several may be down. */
  keyDown(key: string | number) {
    this._held.add(keyCode(key));
    this._hold();
  }

  keyUp(key: string | number) {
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
   * @param n steps, negative = down @param gapMs between steps
   */
  turnWheel(n: number, gapMs: number = 5) {
    this._post({ t: 'wheel', n: Math.trunc(n), gapMs });
  }

  /** Switch the unit off and on. The EEPROM stays. @param options a key held meanwhile */
  powerCycle({ key }: { key?: string | number; } = {}) {
    this._whole.reset();
    this._post({ t: 'power', key: key ? keyCode(key) : 0 });
  }

  /** Forget the settings and the saved setups: a new EEPROM, and a power cycle. */
  resetEeprom() {
    this._whole.reset();
    this._post({ t: 'power', fresh: true });
  }

  /**
   * Turn the unit's sound on. Call it from a click.
   * @param options how far the emulator runs ahead of the sound card
   */
  startSound({ latencyMs = 40 }: { latencyMs?: number; } = {}) {
    return this._queueSound(async () => {
      if (this.sound || this.closed) return;
      const context = new AudioContext({ latencyHint: 'interactive' });
      try {
        await context.audioWorklet.addModule(playerUrl);
        const ahead = Math.round((latencyMs / 1000) * SAMPLE_RATE);
        const node = new AudioWorkletNode(context, 'demo-unit-player', {
          numberOfInputs: 0, outputChannelCount: [2], processorOptions: { rate: SAMPLE_RATE, prebuffer: ahead / 2 },
        });
        const gain = new GainNode(context, { gain: this._volume });
        node.connect(gain).connect(context.destination);
        const { port1, port2 } = new MessageChannel();
        node.port.postMessage({ port: port1 }, [port1]);
        if (this.closed) throw new Error('closed');
        this._post({ t: 'sound', port: port2, ahead }, [port2]);
        this.sound = { context, node, gain };
        // Not awaited: until a click allows sound this never settles, and the unit meanwhile runs without it.
        context.resume().catch(() => {});
      } catch (e) {
        await context.close();
        throw e;
      }
    });
  }

  stopSound(): Promise<void> {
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
  _queueSound(job: ((value: void) => void | PromiseLike<void>) | null | undefined) {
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

export function createDemoPort(options?: ConstructorParameters<typeof DemoPort>[0]): DemoPort {
  return new DemoPort(options);
}
