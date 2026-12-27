/**
 * Pretend time, and a unit on it: the real firmware image on the demo unit's emulated board, behind a Port. A minute of the unit's life takes well under a
 * second here, and every run is the same to the byte and to the millisecond.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { MidiReassembler, type Port, tellAll } from 'jtx-panel-kit/core/port';
import { resetTimers } from 'jtx-panel-kit/core/timer';
import { KEYCODES } from '../src/demo/board';
import { Machine, freshEeprom } from '../src/demo/machine';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
export const file = (path: string) => new Uint8Array(readFileSync(join(WEB, path)));
export const IMAGE = file('assets/firmware-3.03-plain.bin');
/** An early build 3, whose answer to a ping ends in 0: none of the later features. */
export const EARLY = file('tests/data/firmware-3.03-b3-early.bin');

/** From here on time stands still until somebody waits (`during`). It begins at the same moment every time. */
export function pretendTime() {
  vi.useRealTimers();
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 28), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  // Pretend timers cut a fraction of a millisecond off, so that a wait for the last 0.3 ms would end without any time gone, for ever. Real ones take longer
  const whole = globalThis.setTimeout as (fn: () => void, ms?: number) => ReturnType<typeof setTimeout>;
  globalThis.setTimeout = ((fn: () => void, ms = 0) => whole(fn, Math.ceil(ms))) as typeof setTimeout;
  resetTimers(() => null);
}

/** Let time pass until `job` has ended; its answer, or its error. */
export async function during<T>(job: Promise<T>, limit = 600_000): Promise<T> {
  let ended = false;
  const end = () => { ended = true; };
  job.then(end, end);
  const begun = performance.now();
  let idle = 0;
  await vi.advanceTimersByTimeAsync(0);
  while (!ended) {
    if (performance.now() - begun > limit) throw new Error(`not done after ${limit} ms`);
    if (vi.getTimerCount()) {
      idle = 0;
      await vi.advanceTimersToNextTimerAsync();
    } else if (++idle > 100_000) throw new Error('it waits for something that will never come');
    else await new Promise((r) => { setImmediate(r); });
  }
  return job;
}
export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The unit is moved on in steps of so many ms: what it says comes at most that late. */
const TICK_MS = 2;

export class MachinePort implements Port {
  readonly name: string = 'Machine';
  readonly machine: Machine;
  readonly ready = Promise.resolve();
  closed = false;
  private readonly ears = new Set<(m: Uint8Array) => void>();
  private readonly whole = new MidiReassembler((m) => this.said(m));
  private readonly timer: ReturnType<typeof setInterval>;
  private last = performance.now();
  /** the unit plays: its DSP runs */
  sound = false;

  constructor({ eeprom = null, image = IMAGE }: { eeprom?: Uint8Array | null; image?: Uint8Array } = {}) {
    this.machine = new Machine(image, eeprom, { compile: false });
    this.machine.runMs(350);
    this.timer = setInterval(() => this.run(), TICK_MS);
  }

  private run() {
    const ms = performance.now() - this.last;
    this.last = performance.now();
    if (this.sound) this.machine.render(Math.round(46.875 * ms), new Int32Array(2 * Math.round(46.875 * ms)));
    else this.machine.runMs(ms);
    if (this.machine.board.tx.length) this.whole.push(this.machine.board.takeTx());
  }

  protected said(m: Uint8Array) {
    tellAll(this.ears, m);
  }

  send(bytes: ArrayLike<number>) {
    if (!this.closed) this.machine.board.midiIn(Uint8Array.from(bytes));
  }

  listen(fn: (m: Uint8Array) => void) {
    this.ears.add(fn);
    return () => void this.ears.delete(fn);
  }

  pressKey(name: keyof typeof KEYCODES) {
    this.machine.pressKey(KEYCODES[name]);
  }

  turnWheel(n: number) {
    this.machine.turnWheel(n);
  }

  powerCycle() {
    this.whole.reset();
    this.machine.powerCycle();
  }

  async startSound() {
    this.sound = true;
    this.machine.startSound();
  }

  async stopSound() {
    this.sound = false;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
  }
}
export { freshEeprom };

/** The browser's storage in memory. */
export function fakeStorage(): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map, get length() { return map.size; }, clear: () => map.clear(), key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k),
  };
}

/** The browser's Web Locks in memory: `ifAvailable` and waiting in line. */
export class FakeLocks {
  private readonly held = new Map<string, Promise<unknown>>();
  request(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const fn = (b ?? a) as (lock: unknown) => unknown, o = (b ? a : {}) as { ifAvailable?: boolean; signal?: AbortSignal };
    const before = this.held.get(name);
    if (before && o.ifAvailable) return Promise.resolve(fn(null));
    const take = async () => {
      if (o.signal?.aborted) throw o.signal.reason;
      return fn({ name });
    };
    const run = before ? before.then(take, take) : take();
    const end = run.catch(() => {}).then(() => { if (this.held.get(name) === end) this.held.delete(name); });
    this.held.set(name, end);
    return run;
  }
}
