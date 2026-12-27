/**
 * The demo unit: the board, its DSP and a pair of hands on the panel, all on one emulated clock.
 */
import { Board } from './board';
import { DspChip, CYCLES_NUM, CYCLES_DEN } from './dsp';

const MS = 1000;                        // machine cycles
/** A key goes up for this long between two queued presses: longer than the firmware's 48-56 ms settle window. */
const KEY_GAP_MS = 80;
/** Machine cycles the 24C08 takes to store what it was sent (the firmware allows 5 ms). */
export const EEPROM_WRITE_CYCLES = 4000;

/** An erased EEPROM with the MIDI settings a unit is set up with: channel 1, program changes and controllers on. */
export function freshEeprom() {
  const e = new Uint8Array(1024).fill(0xFF);
  e.set([1, 0, 3, 3], 0x3E8);
  return e;
}

export class Machine {
  firmware: Uint8Array<ArrayBufferLike>;
  options: { compile: boolean; eepromWriteCycles: number; };
  chip!: DspChip;
  board!: Board;
  /** what the hands do next, in order of time */
  todo!: {at: number, run: () => void}[];
  keyFree = 0;
  wheelFree = 0;
  sample = 0;
  origin = 0;

  /**
   * @param firmware the plain 32 KB image
   * @param eeprom 1024 bytes; null: freshEeprom()
   */
  constructor(firmware: Uint8Array, eeprom: Uint8Array | null = null, { compile = true, eepromWriteCycles = EEPROM_WRITE_CYCLES }: { compile?: boolean; eepromWriteCycles?: number; } = {}) {
    this.firmware = firmware;
    this.options = { compile, eepromWriteCycles };
    this._start(eeprom || freshEeprom());
  }

  _start(eeprom: Uint8Array) {
    this.chip = new DspChip({ compile: this.options.compile });
    this.board = new Board(this.firmware, eeprom,
      { chip: this.chip, eepromWriteCycles: this.options.eepromWriteCycles });
    this.todo = [];
    this.keyFree = this.wheelFree = 0;
    this.sample = 0;                    // samples run since `origin`, the cycle count the sample clock started at
    this.origin = 0;
  }

  /**
   * Mains off and on: RAM, DSP memory and display are lost, the EEPROM stays.
   * @param options key: a key code held for the first second; eeprom: another
   *   content for the EEPROM
   */
  powerCycle({ key = 0, eeprom = null }: { key?: number; eeprom?: Uint8Array | null; } = {}) {
    this._start(eeprom || this.board.ee.mem);
    if (key) {
      this.board.key = key;
      this.keyFree = 1000 * MS;
      this._at(this.keyFree, () => { this.board.key = 0; });
    }
  }

  _at(cycle: number, run: () => void) {
    let i = this.todo.length;
    while (i > 0 && this.todo[i - 1].at > cycle) i--;
    this.todo.splice(i, 0, { at: cycle, run });
  }

  _due() {
    while (this.todo.length && this.todo[0].at <= this.board.cycles) this.todo.shift()!.run();
  }

  /** Press a key and let go; presses queue up. */
  pressKey(code: number, ms: number = 120) {
    const down = Math.max(this.board.cycles, this.keyFree);
    this._at(down, () => { this.board.key = code; });
    this._at(down + ms * MS, () => { this.board.key = 0; });
    this.keyFree = down + (ms + KEY_GAP_MS) * MS;
  }

  /** Hold a key code (0: let go), at once. */
  holdKey(code: number) {
    this.board.key = code;
  }

  /** Turn the wheel n steps (negative: down), one every gapMs. */
  turnWheel(n: number, gapMs: number = 5) {
    for (let i = 0; i < Math.abs(n); i++) {
      const at = Math.max(this.board.cycles, this.wheelFree);
      this._at(at, () => this.board.wheelBegin(n > 0));
      this._at(at + MS, () => this.board.wheelEnd());
      this.wheelFree = at + Math.max(2, gapMs) * MS;
    }
  }

  /** Run the CPU alone to a cycle count; the DSP gets its writes but plays nothing. */
  runTo(end: number) {
    const { board } = this;
    while (board.cycles < end) {
      this._due();
      board.runTo(this.todo.length ? Math.min(end, this.todo[0].at) : end);
    }
  }

  runMs(ms: number) {
    this.runTo(this.board.cycles + ms * MS);
  }

  /** The next render() starts at the CPU's present time (after a stretch of runTo). */
  startSound() {
    this.origin = this.board.cycles;
    this.sample = 0;
  }

  /**
   * Run CPU and DSP together for n samples: each sample sees the coefficients written before its time.
   * @param out 2n signed 24-bit integers, left and right in turn
   */
  render(n: number, out: Int32Array) {
    const { board, chip } = this;
    for (let i = 0; i < n; i++) {
      const end = this.origin + (++this.sample * CYCLES_NUM) / CYCLES_DEN;
      if (this.todo.length) this.runTo(end);
      else board.runTo(end);
      chip.run(1, out, 2 * i);
    }
  }
}

