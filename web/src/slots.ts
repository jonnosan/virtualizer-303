/**
 * The unit's eight setups as the page has them: what is in each slot, and what may be done with one. One job at a time. Where something is overwritten the
 * owner has agreed first (`filled` tells); nothing here asks.
 * @module slots
 */
import { type Model, programList } from './model';
import { NO_FEATURES } from './params';
import { SETUP_LENGTH, SLOTS, parseSetup, tooNew } from './setup';
import { type FileSetup, fromHex, names, readSetupFile, setupFile, setupsFile, toHex } from './setupfiles';
import { type Slot, type Unit, StrayError } from './unit';

/** There is a setup, if only for a later build. */
export const filled = (x: Slot | undefined): x is Slot => !!x && (x.ok || !!x.newer);

/** What was in a slot while another setup goes in. It is there again, or replaced for good, once that one was read back: what is still kept after that is
 *  from a job that broke off. In the browser, so that it outlasts the page. */
export interface Before {
  time: string;
  slot: number;
  name: string;
  bytes: Uint8Array;
}
export const BEFORE_KEY = 'virtualizer-303.setups.before';

/** Which slots, in words. */
const slotWords = (list: number[]) => `slot${list.length > 1 ? 's' : ''} ${programList(list)}`;

export class SetupSlots {
  /** null: not read yet */
  list: Slot[] | null = null;
  /** a job of these is under way */
  busy = false;
  /** what jobs have taken out of the unit, oldest first */
  before: Before[] = [];
  /** the one of these whose slot is being written now */
  private displaced: Before | null = null;
  /** a unit is, and what the browser keeps for it was read */
  private there = false;
  private reading = false;
  private stale = true;
  private visible = false;

  constructor(private readonly m: Model) {
    m.on('setups', () => {
      this.stale = true;
      void this.look();
    });
    m.on('state', () => {
      if (m.state === 'on') {
        if (!this.there) this.before = this.readBefore();
        this.there = true;
        return void this.look();
      }
      this.there = false;
      this.before = [];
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

  /** @param why in words for the owner, as a thing that goes on */
  private async work(why: string, job: () => Promise<unknown>) {
    const { m } = this;
    if (this.busy) return;
    const end = m.hold(why);
    if (!end) return;
    this.busy = true;
    m.changed();
    await m.run(job);
    end();
    this.busy = false;
    this.stale = true;
    m.tell('notice');
    m.changed();
    await this.look();
  }

  private readBefore(): Before[] {
    try {
      const list: unknown = JSON.parse(this.m.store.getItem(BEFORE_KEY) ?? '[]');
      return (Array.isArray(list) ? list : []).flatMap((x) => {
        const bytes = fromHex(x?.bytes);
        return Number.isInteger(x?.slot) && x.slot >= 0 && x.slot < SLOTS && bytes.length === SETUP_LENGTH && parseSetup(bytes).ok
          ? [{ time: String(x.time ?? ''), slot: x.slot as number, name: String(x.name ?? ''), bytes }] : [];
      });
    } catch {
      return [];                       // no storage: then it is only here, for as long as the page is open
    }
  }
  private keepBefore(list: Before[]) {
    this.before = list;
    try {
      if (list.length) this.m.store.setItem(BEFORE_KEY, JSON.stringify(list.map((x) => ({ ...x, bytes: toHex(x.bytes) }))));
      else this.m.store.removeItem(BEFORE_KEY);
    } catch { /* as above */ }
  }

  /** What a job that broke off has left out of the unit. */
  get left(): Before[] {
    return this.before.filter((x) => x !== this.displaced);
  }

  /** Read the slots if they may have changed. */
  private async look(): Promise<void> {
    const { m } = this, { unit } = m;
    if (!this.visible || !this.stale || this.busy || this.reading || !unit || m.busy || m.installed) return;
    this.reading = true;
    this.stale = false;
    const list = await this.setups.list({ low: true }).catch((e: Error) => {
      // while the unit is silent the page says so already, and this must not take the place of what a job had to say: read when it answers again
      if (unit.linked) m.say(e.message, true);
      else this.stale = true;
      return null;
    });
    this.reading = false;
    if (m.unit !== unit) return void this.look();
    if (list) {
      this.list = list;
      // the job had broken off before the first byte: nothing is missing
      const missing = this.before.filter((x) => toHex(list[x.slot].bytes) !== toHex(x.bytes));
      if (missing.length < this.before.length) {
        this.keepBefore(missing);
        m.tell('notice');
      }
    }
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
    return this.work('saving a setup', async () => {
      const saved = await this.setups.save(slot);
      if (name && !names.get(slot, saved.bytes)) names.set(slot, saved.bytes, name, this.twins(slot, saved.bytes));
      this.m.say(`Saved to slot ${slot}${slot ? '' : ': the unit now starts with this sound'}`);
    });
  }

  load(slot: number) {
    return this.work('loading a setup', async () => {
      await this.setups.load(slot);
      await this.m.refresh();
      this.m.say(`Loaded setup ${slot}`);
    });
  }

  erase(slot: number) {
    return this.work('erasing a setup', async () => {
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

  /** Write what a file holds into the unit. What it displaces is kept until the new one was read back. Returns whether all of it is in. */
  async write(list: { slot: number; name: string; bytes: Uint8Array }[], done: string): Promise<boolean> {
    const known = !this.stale && !this.reading && this.list;
    let all = false;
    await this.work('writing setups', async () => {
      const were = known || await this.setups.list(), written: number[] = [];
      for (const [i, { slot, name, bytes }] of list.entries()) {
        const was = were[slot], old = filled(was) && toHex(was.bytes) !== toHex(bytes) ? { time: new Date().toISOString(), slot, name: names.get(slot, was.bytes), bytes: was.bytes } : null;
        this.displaced = old;
        if (old) this.keepBefore([...this.before, old]);
        let fault: unknown = null;
        try {
          await this.setups.import(slot, bytes);
        } catch (e) {
          fault = e;
        }
        this.displaced = null;
        const isIn = !fault || fault instanceof StrayError;
        if (old && isIn) this.keepBefore(this.before.filter((x) => x !== old));
        if (name && isIn) names.set(slot, bytes, name, this.twins(slot, bytes));
        if (isIn) written.push(slot);
        if (!fault) continue;
        const rest = list.slice(i + 1).map((x) => x.slot), said = (fault as Error).message.replace(/[.]?$/, '.');
        throw new Error([isIn ? said : `Writing setup ${slot} broke off: ${said} Slot ${slot} may be empty now.`, old && !isIn ? 'What was in it is kept in this browser: see the notice at the top.' : '',
          written.length ? `Written: ${slotWords(written)}.` : '', rest.length ? `Not touched: ${slotWords(rest)}.` : ''].filter(Boolean).join(' '));
      }
      all = true;
      this.m.say(done);
    });
    return all;
  }

  /** Put back what a job that broke off had taken out. The owner agrees first: whatever is in that slot now is replaced. */
  async putBack(x: Before) {
    if (await this.write([x], `Setup ${x.slot} is back`)) this.forget(x);
  }
  forget(x: Before) {
    this.keepBefore(this.before.filter((y) => y !== x));
    this.m.tell('notice');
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
