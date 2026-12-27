/**
 * The unit's eight setups as the page has them: what is in each slot, and what may be done with one. One job at a time. Where something is overwritten the
 * owner has agreed first (`filled` tells); nothing here asks.
 * @module slots
 */
import type { Model } from './model';
import { NO_FEATURES } from './params';
import { SLOTS, parseSetup, tooNew } from './setup';
import { type FileSetup, names, readSetupFile, setupFile, setupsFile, toHex } from './setupfiles';
import type { Slot, Unit } from './unit';

/** There is a setup, if only for a later build. */
export const filled = (x: Slot | undefined): x is Slot => !!x && (x.ok || !!x.newer);

export class SetupSlots {
  /** null: not read yet */
  list: Slot[] | null = null;
  /** a job of these is under way */
  busy = false;
  private reading = false;
  private stale = true;
  private visible = false;

  constructor(private readonly m: Model) {
    m.on('setups', () => {
      this.stale = true;
      void this.look();
    });
    m.on('state', () => {
      if (m.state === 'on') return void this.look();
      this.list = null;
      this.stale = true;
      this.busy = false;
    });
    m.on('notice', () => void this.look());
  }

  /** The slots are read only while somebody looks at them. */
  show(on: boolean) {
    this.visible = on;
    if (!on) return;
    this.stale = true;
    void this.look();
  }

  private get setups() {
    return (this.m.unit as Unit).setups;
  }

  /** The other slots with the same sound. */
  private twins(slot: number, bytes: Uint8Array) {
    return (this.list ?? []).filter((x) => x.slot !== slot && filled(x) && toHex(x.bytes) === toHex(bytes)).map((x) => x.slot);
  }

  private async work(job: () => Promise<unknown>) {
    const { m } = this;
    if (this.busy || !m.unit || m.busy) return;
    this.busy = true;
    m.changed();
    await m.run(job);
    this.busy = false;
    this.stale = true;
    m.changed();
    await this.look();
  }

  /** Read the slots if they may have changed. */
  private async look(): Promise<void> {
    const { m } = this, { unit } = m;
    if (!this.visible || !this.stale || this.busy || this.reading || !unit || m.busy || m.installed) return;
    this.reading = true;
    this.stale = false;
    const list = await m.run(() => this.setups.list({ low: true }));
    this.reading = false;
    if (m.unit !== unit) return void this.look();
    if (list) this.list = list;
    m.changed();
    if (list && this.stale) return this.look();
  }

  name(slot: number): string {
    const x = this.list?.[slot];
    return filled(x) ? names.get(slot, x.bytes) : '';
  }

  rename(slot: number, name: string) {
    const x = this.list?.[slot];
    if (!filled(x)) return;
    names.set(slot, x.bytes, name, this.twins(slot, x.bytes));
    this.m.changed();
  }

  /** Save the sound that the unit has now. It keeps the slot's name. */
  save(slot: number) {
    const name = this.name(slot);
    return this.work(async () => {
      const saved = await this.setups.save(slot);
      if (name && !names.get(slot, saved.bytes)) names.set(slot, saved.bytes, name, this.twins(slot, saved.bytes));
      this.m.say(`Saved to slot ${slot}${slot ? '' : ': the unit now starts with this sound'}`);
    });
  }

  load(slot: number) {
    return this.work(async () => {
      await this.setups.load(slot);
      await this.m.refresh();
      this.m.say(`Loaded setup ${slot}`);
    });
  }

  erase(slot: number) {
    return this.work(async () => {
      await this.setups.erase(slot);
      this.m.say(`Slot ${slot} is empty`);
    });
  }

  /** What is in a file, checked and fit for this unit; else null, and the owner was told. @param one for one slot; else for all, each in its own */
  open(text: string, one: boolean): FileSetup[] | null {
    try {
      const list = readSetupFile(text);
      if (one && list.length > 1) throw new Error('This file holds several setups. Use "Upload all" for it.');
      if (!one && list.some((x) => x.slot === null)) throw new Error('This file does not name a slot. Use "Upload" on the slot you want.');
      for (const x of list) {
        const why = tooNew(parseSetup(x.bytes), this.m.unit?.features ?? NO_FEATURES);
        if (why) throw new Error(`This unit cannot use ${list.length > 1 ? `setup ${x.slot} of the file` : 'the setup in the file'}. ${why} Nothing was written.`);
      }
      return list;
    } catch (e) {
      this.m.say((e as Error).message, true);
      return null;
    }
  }

  /** Write what a file holds into the unit. */
  write(list: { slot: number; name: string; bytes: Uint8Array }[], done: string) {
    return this.work(async () => {
      for (const { slot, name, bytes } of list) {
        await this.setups.import(slot, bytes);
        if (name) names.set(slot, bytes, name, this.twins(slot, bytes));
      }
      this.m.say(done);
    });
  }

  /** One slot as a file, or all that hold something. */
  file(slot: number): string | null {
    const x = this.list?.[slot];
    return filled(x) ? setupFile(x) : null;
  }

  fileOfAll(): string {
    return setupsFile((this.list ?? []).filter(filled));
  }

  static readonly count = SLOTS;
}
