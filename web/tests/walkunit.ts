/** The demo unit for the kit's walk (checklist.json), which puts it behind a pretend MIDI port: the real firmware's image on the emulated board, as in the page's own
 *  demo unit, but without a worker, since the walk takes that away, and without sound. */
import { MidiReassembler, tellAll } from 'jtx-panel-kit/core/port';
import image from '../assets/firmware-3.03-plain.bin?url&inline';
import { Machine } from '../src/demo/machine';

export class WalkUnit {
  readonly name = 'the walk\'s unit';
  private readonly machine = new Machine(Uint8Array.from(atob(image.slice(image.indexOf(',') + 1)), (c) => c.charCodeAt(0)), null, { compile: false });
  private readonly ears = new Set<(m: Uint8Array) => void>();
  private readonly whole = new MidiReassembler((m) => tellAll(this.ears, m));
  private last = performance.now();

  constructor() {
    this.machine.runMs(350);
  }
  start() {
    this.last = performance.now();
    setInterval(() => {
      const now = performance.now();
      this.machine.runMs(Math.min(200, now - this.last));
      this.last = now;
      if (this.machine.board.tx.length) this.whole.push(this.machine.board.takeTx());
    }, 2);
  }
  send(m: Uint8Array) { this.machine.board.midiIn(m); }
  listen(fn: (m: Uint8Array) => void) {
    this.ears.add(fn);
    return () => void this.ears.delete(fn);
  }
}
