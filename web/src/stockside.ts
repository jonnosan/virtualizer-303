/**
 * The unit with its original firmware: its backup before the chip is changed, "is the new chip in?", and the backup back into it. The page's own
 * connection must not be there meanwhile: a stock unit gets the messages of its owner's step and no others, so these steps use ports of their own.
 * For trying them there is a make-believe unit.
 * @module stockside
 */
import { MidiPorts, type MidiAccessLike, requestMidi } from 'jtx-panel-kit/core/midi';
import type { Port } from 'jtx-panel-kit/core/port';
import { sleep } from 'jtx-panel-kit/core/timer';
import { takeLock } from './dsp/locks';
import { type Model, UNIT_LOCK, lockOf } from './model';
import { DUMP, StockDemo, type Who, ask, dumpProblem, isDemoDump, isDump, unpack, whoIsThere } from './stock';

/** As long as a whole dump takes, and more: 1184 bytes are 0.4 s on the wire. */
const DUMP_MS = 4000;
/** After a file was sent: its bytes are on the wire for this long. */
const SENT_MS = 900;
/** Where the MIDI channel lies in the unit's memory. */
const CHANNEL = 0x3E8;

/** Another tab is connected: its messages would go to the unit in the middle of the step. */
export class OtherTab extends Error {
  override message = 'Another tab of this page is connected to a unit.';
}

export type BackupResult =
  /** channel: the unit's, or null when it is off */
  | { is: 'saved'; name: string; bytes: Uint8Array; channel: number | null }
  /** it came, and is no good */
  | { is: 'bad'; problem: string }
  /** none came: who is there? */
  | { is: 'none'; who: Who };

export class StockSide {
  demo: StockDemo | null = null;
  /** the ports for these steps, once the browser allowed MIDI */
  ports: MidiPorts | null = null;
  working = false;

  constructor(private readonly m: Model, private readonly midi: () => Promise<MidiAccessLike> = requestMidi) {}

  /** Ask the browser for MIDI. Call it from a click. */
  async allow(): Promise<boolean> {
    try {
      const access = await this.midi();
      this.ports?.close();
      this.ports = new MidiPorts(access, 'virtualizer-303.ports');
      this.ports.watch(() => this.m.tell('notice'));
      this.ports.watchList(() => this.m.tell('notice'));
    } catch (e) {
      this.m.say(`The browser did not give access to MIDI: ${(e as Error).message}`, true);
      return false;
    } finally {
      this.m.tell('notice');
    }
    return true;
  }

  startDemo() {
    this.demo = new StockDemo();
    this.m.tell('notice');
  }

  stopDemo() {
    this.demo?.close();
    this.demo = null;
    this.m.tell('notice');
  }

  /** Why these steps can't talk to a unit now, or null. */
  get cannot(): string | null {
    if (this.demo) return null;
    if (this.m.link.mode !== 'none') return 'connected';
    if (!this.ports) return 'no-midi';
    return this.ports.link === 'open' ? null : 'no-ports';
  }

  /** The page connects by itself now: its own connection has the ports. */
  letGo() {
    this.ports?.close();
    this.ports = null;
  }

  /** @throws when the port goes meanwhile: what was sent may not have arrived; OtherTab: nothing was sent */
  private async withUnit<T>(why: string, job: (port: Port) => Promise<T>): Promise<T | null> {
    if (this.working || this.cannot) return null;
    const { m } = this, { log } = m;
    const from: Port = this.demo ?? (this.ports as MidiPorts).port;
    const line = this.demo ? null : (this.ports as MidiPorts).stream();
    const stop = from.listen((message) => log.add('in', message));
    // Nobody may connect while this talks to the unit. Not the kit's `powerOn`: only the last step writes, and it takes a second.
    const free = line ? m.link.hold(why) : () => {};
    const locks: (() => Promise<unknown>)[] = [];
    this.working = true;
    m.tell('notice');
    try {
      // The same for the other tabs, by the locks that a connection takes: this page's, and the one of the page before version 6.
      if (line) for (const name of [UNIT_LOCK, lockOf((this.ports as MidiPorts).chosen.output?.name ?? 'MIDI')]) {
        const release = await takeLock(name);
        if (!release) throw new OtherTab();
        locks.push(release);
      }
      const out = await job({
        name: from.name, listen: (fn) => from.listen(fn), close: () => {},
        send: (message) => {
          (line ?? from).send(message);
          log.add('out', message);
        },
      });
      const lost = line?.lost();
      if (lost) throw new Error(lost);
      return out;
    } finally {
      stop();
      free();
      for (const release of locks) void release();
      this.working = false;
      m.tell('notice');
    }
  }

  /** The unit's whole memory, for a file. */
  backup(): Promise<BackupResult | null> {
    const demo = !!this.demo;
    return this.withUnit('reading the presets', async (port): Promise<BackupResult> => {
      const dump = await ask(port, DUMP, isDump, DUMP_MS);
      const problem = dump && dumpProblem(dump);
      if (dump && !problem) {
        const channel = unpack(dump)[CHANNEL];
        const name = `${demo ? 'demo-not-for-a-real-unit' : 'dsp1000p-presets'}-${new Date().toISOString().slice(0, 10)}.syx`;
        return { is: 'saved', name, bytes: dump, channel: channel >= 1 && channel <= 16 ? channel : null };
      }
      return dump ? { is: 'bad', problem: problem as string } : { is: 'none', who: await whoIsThere(port) };
    });
  }

  /** Which firmware is in the unit now? */
  who(): Promise<Who | null> {
    return this.withUnit('asking the unit', (port) => whoIsThere(port));
  }

  /** Send a backup to a unit that waits for it. It gives no answer. The owner agrees first: all of the unit's memory is overwritten. */
  async restore(backup: Uint8Array): Promise<'sent' | 'for-the-demo-only' | null> {
    if (dumpProblem(backup)) return null;
    if (isDemoDump(backup) && !this.demo) return 'for-the-demo-only';
    return this.withUnit('sending the backup', async (port) => {
      port.send(backup);
      await sleep(SENT_MS);
      return 'sent' as const;
    });
  }
}
