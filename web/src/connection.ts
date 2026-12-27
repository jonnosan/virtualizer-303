/**
 * The unit on one connection, for the kit's Link: the Unit (unit.ts), which has the line, and the kit's Session on top of it.
 *
 * The Session is what the rest of the kit works with: it says whether the unit answers, holds back a second long job, keeps the computer awake during one,
 * and lets no other tab have the unit meanwhile. But it sends nothing itself. Whenever it would ping, the Unit is asked: that one knows whether the unit
 * answers, or is asking already, or asks now. So not one message goes out more than without a Session, and none goes out between those of the Unit.
 */
import { type Port, tellAll } from 'jtx-panel-kit/core/port';
import { Session } from 'jtx-panel-kit/core/session';
import { type Firmware, Unit } from './unit';
import * as wire from './wire';

/** The time-outs of the Unit, ms. The demo unit is an emulation in a worker: it may take longer when the computer is busy. */
export const REAL = { timeout: 150, eepromTimeout: 200, tries: 3 };
export const DEMO = { timeout: 600, eepromTimeout: 800, tries: 3 };

export class UnitLine {
  unit: Unit;
  readonly session: Session<Firmware>;
  private readonly ears = new Set<(m: Uint8Array) => void>();
  private who: Firmware | null = null;

  constructor(private readonly port: Port, private readonly times: typeof REAL = REAL) {
    this.unit = this.fresh();
    const line = this;
    const asked: Port = {
      get name() { return port.name; },
      send: () => this.ask(),
      listen: (fn) => {
        this.ears.add(fn);
        return () => void this.ears.delete(fn);
      },
      close: () => {
        this.unit.close();
        port.close();
      },
    };
    // The Unit asks up to three times; the answer may have to wait for the end of a program change.
    const patience = times.tries * (times.timeout + 5) + 450;
    this.session = new Session<Firmware>(asked, { message: wire.ping(), match: () => line.who ?? undefined }, patience);
  }

  private fresh(): Unit {
    const unit = new Unit(this.port, this.times);
    unit.on('answered', (who) => this.told(who));
    unit.on('link', () => this.check());
    return unit;
  }

  private told(who: Firmware) {
    this.who = who;
    tellAll(this.ears, new Uint8Array());
    this.who = null;
  }

  /** The Session wants to know who is there. */
  private ask() {
    const { known } = this.unit;
    if (known) queueMicrotask(() => this.told(known));
    else this.unit.ask();
  }

  /** The Session looks how things stand now. */
  check() {
    void this.session.run((x) => x(wire.ping(), () => this.who ?? undefined)).catch(() => {});
  }

  /** Another unit, or the same one from the beginning: nothing of what was known counts any more. */
  renew(): Unit {
    this.unit.close();
    return (this.unit = this.fresh());
  }
}
