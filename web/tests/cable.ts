/**
 * A browser's MIDI with one interface, and a unit behind it: the real firmware image on pretend time (pretend.ts). Old and new code each get their own and
 * are driven the same way. What they send is noted with its time; answers can be lost or come late, and requests can go unheard.
 */
import { MachinePort, freshEeprom } from './pretend';

/** lost: the unit answers and nobody hears it; late: after the next try has gone out; unheard: the request never arrives */
export type Fault = 'lost' | 'late' | 'unheard';
/** Which answer, or which request, counted from mark(), from 1. dead: from this message on none is heard, until mark() */
export type Faults = Readonly<Record<number, Fault>> & { dead?: number };
export interface Sent {
  at: number;
  hex: string;
}
const hex = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

class Side extends EventTarget {
  state = 'connected';
  connection = 'closed';
  constructor(readonly id: string, readonly name: string) { super(); }
  async open() { this.connection = 'open'; return this; }
  async close() { this.connection = 'closed'; return this; }
}

export class Cable {
  sent: Sent[] = [];
  readonly unit: MachinePort;
  readonly input = new Side('in', 'Interface');
  readonly output = Object.assign(new Side('out', 'Interface'), { send: (b: ArrayLike<number>) => this.send(b) });
  /** what navigator.requestMIDIAccess gives; the old page and the kit use different parts of it */
  readonly access = Object.assign(new EventTarget(), { inputs: new Map([['in', this.input]]), outputs: new Map([['out', this.output]]), sysexEnabled: true });
  private faults: Faults = {};
  private requests = 0;
  private answers = 0;
  private from = performance.now();

  constructor(o: { eeprom?: Uint8Array | null; image?: Uint8Array } = {}) {
    const cable = this;
    this.unit = new (class extends MachinePort {
      protected override said(m: Uint8Array) { cable.said(m); }
    })(o);
  }

  /** Count and note from here on. */
  mark(faults: Faults = {}) {
    this.faults = faults;
    this.requests = this.answers = 0;
    this.sent = [];
    this.from = performance.now();
  }

  get asked() { return this.requests; }

  private send(b: ArrayLike<number>) {
    if (this.output.state !== 'connected') throw new Error('InvalidStateError');
    this.sent.push({ at: Math.round(1000 * (performance.now() - this.from)) / 1000, hex: hex(b) });
    const fault = b[0] === 0xF0 ? this.faults[++this.requests] : undefined;
    if (fault === 'unheard' || this.requests >= (this.faults.dead ?? Infinity)) return;
    this.unit.send(b);
  }

  private said(m: Uint8Array) {
    const fault = m[0] === 0xF0 ? this.faults[++this.answers] : undefined;
    if (fault === 'lost') return;
    const say = () => {
      if (this.input.state === 'connected') this.input.dispatchEvent(Object.assign(new Event('midimessage'), { data: m }));
    };
    if (fault === 'late') setTimeout(say, 170);
    else say();
  }

  /** Pull the interface's USB plug, or put it in again. */
  plug(on: boolean) {
    for (const side of [this.input, this.output]) {
      side.state = on ? 'connected' : 'disconnected';
      if (!on) side.connection = 'closed';
    }
    for (const side of [this.input, this.output]) side.dispatchEvent(Object.assign(new Event('statechange'), { port: side }));
    this.access.dispatchEvent(new Event('statechange'));
  }

  get eeprom() { return hex(this.unit.machine.board.ee.mem); }
  get ram() { return this.unit.machine.board.iram.slice(); }
  /** the DSP's coefficients */
  get coefs() { return hex(new Uint8Array(this.unit.machine.chip.c.slice().buffer)); }
  close() { this.unit.close(); }
}
export { freshEeprom, hex };
