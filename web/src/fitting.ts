/**
 * The way from a unit with its original firmware to 3.03 and back: a new chip, by hand. Which step is open, what its owner has ticked, and what the unit said in
 * the steps that ask it something (stockside.ts). For trying all of it there is a make-believe unit.
 * @module fitting
 */
import { Walk, type WalkStep, keepWalk, readKept, tabStore } from 'jtx-panel-kit/install/walk';
import { saveFile } from 'jtx-panel-kit/files/save';
import type { Model } from './model';
import { IMAGES, IMAGE_BUILD, dumpProblem, imageFile } from './stock';
import { OtherTab, type StockSide } from './stockside';

export type Way = 'on' | 'off';
const RISK: WalkStep = { id: 'risk', ticks: [{ id: 'risk', text: 'read what can go wrong' }] };
const STEPS: Record<Way, readonly WalkStep[]> = {
  on: [{ id: 'choose' }, RISK, { id: 'own', ticks: [{ id: 'own', text: 'look after your presets' }] }, { id: 'file', ticks: [{ id: 'burned', text: 'burn the chip' }] },
    { id: 'chip', ticks: [{ id: 'fitted', text: 'change the chip' }] }, { id: 'check' }, { id: 'sound' }],
  off: [{ id: 'choose' }, RISK, { id: 'own', ticks: [{ id: 'own', text: 'look after your setups' }] }, { id: 'chip', ticks: [{ id: 'fitted', text: 'change the chip' }] }, { id: 'presets' }],
};
/** The steps that an owner had got to outlast a reload, for this tab only. */
const KEY = 'virtualizer-303:fitting';
const FITS = '6';

/** What a step has to say: the first line in bold. */
export interface Result {
  is: 'good' | 'bad' | 'busy';
  lines: string[];
}

export class Fitting {
  way: Way = 'on';
  practice = false;
  walk: Walk;
  results = new Map<string, Result>();
  /** the backup file that was chosen for going back */
  backup: Uint8Array | null = null;
  private unkeep = () => {};

  constructor(private readonly m: Model, readonly stock: StockSide) {
    const k = readKept(tabStore(), KEY, FITS, (way) => STEPS[way as Way] ?? null);
    this.walk = this.begin(k ? k.way as Way : 'on', false);
    if (k) this.walk.restore(k, false);
  }
  private tell() { this.m.tell('notice'); }

  /** From the first step, for a real unit or the make-believe one. */
  begin(way: Way, practice = this.practice): Walk {
    if (this.stock.working) return this.walk;
    this.unkeep();
    this.way = way;
    this.practice = practice;
    this.results.clear();
    this.backup = null;
    if (this.stock.demo) this.stock.stopDemo();
    if (practice) {
      this.stock.startDemo();
      if (this.stock.demo && way === 'off') this.stock.demo.chip = '3.03';
    }
    this.walk = new Walk(way, STEPS[way], { until: STEPS[way].at(-1)!.id, lacks: () => [], running: () => this.stock.working });
    const offs = [this.walk.subscribe(() => this.tell()), practice ? () => {} : keepWalk(this.walk, tabStore(), KEY, FITS)];
    this.unkeep = () => offs.forEach((off) => off());
    this.tell();
    return this.walk;
  }
  /** Show the way there or back, on a real unit. Whoever is on it already stays at the step where they are. */
  show(way: Way) {
    if (this.way !== way || this.practice) this.begin(way, false);
  }
  tick(id: string, on: boolean) {
    // the make-believe unit gets its make-believe chip
    if (id === 'fitted' && this.stock.demo) this.stock.demo.chip = on === (this.way === 'on') ? '3.03' : 'original';
    this.walk.tick(id, on);
  }
  result(step: string) { return this.results.get(step) ?? null; }
  private say(step: string, is: Result['is'], lines: string[]) {
    this.results.set(step, { is, lines });
    this.tell();
  }
  /** One of the jobs that talk to the unit. */
  private async does(step: string, busy: string, job: () => Promise<void>) {
    this.say(step, 'busy', [busy]);
    try {
      await job();
    } catch (e) {
      if (e instanceof OtherTab) this.say(step, 'bad', [e.message, 'Nothing was sent. Disconnect it there, or close that tab, and press the button again.']);
      else this.say(step, 'bad', [`It did not work: ${(e as Error).message}`, 'Another program may have the MIDI interface: on Windows many serve only one at a time.']);
    }
    if (this.result(step)?.is === 'busy') this.results.delete(step);
    this.tell();
  }

  /** Read the unit's whole memory, and give it to its owner as a file. */
  read() {
    return this.does('own', 'Reading…', async () => {
      const r = await this.stock.backup();
      if (r?.is === 'saved') {
        saveFile(r.name, r.bytes);
        return this.say('own', 'good', [`The unit's whole memory was read and checked: ${r.name}.`, `Look for it in your downloads and keep it somewhere safe.${r.channel ? ` The unit's MIDI channel is ${r.channel}; firmware 3.03 takes it over.` : ''}`]);
      }
      if (r?.is === 'bad') return this.say('own', 'bad', [`${r.problem} Nothing was saved.`, 'Press the button again. If it happens each time, try another cable or interface: some lose parts of long messages.']);
      if (r?.who.kind === 'ours') return this.say('own', 'bad', [`This unit already has firmware ${r.who.version}.`, 'It does not give the original dump. Presets that were not overwritten are still in the unit: put the original chip back to save them.']);
      if (r?.who.kind === 'stock') return this.say('own', 'bad', ['The unit answers, but its dump did not arrive.', 'Press the button again. If it happens each time, try another cable or interface: some do not pass long messages.']);
      if (r) this.say('own', 'bad', ['Nothing answered.', 'MIDI must go both ways: the unit\'s MIDI OUT to the interface\'s input, its MIDI IN to the output.',
        'The unit does not answer while its MIDI channel is off. Hold IN/OUT and press STORE for its MIDI menu, and set channel c to a number.', 'Are these the right ports? Does another program have the interface?']);
    });
  }

  /** A file for the chip, checked. */
  async save(image: (typeof IMAGES)[number]) {
    try {
      saveFile(image.name, await imageFile(image));
      this.m.say('The file was checked. Look for it in your downloads.');
    } catch (e) {
      this.m.say((e as Error).message, true);
    }
  }

  /** Which firmware is in it? */
  ask() {
    return this.does('check', 'Asking…', async () => {
      const who = await this.stock.who();
      if (who?.kind === 'ours') {
        const right = who.build === IMAGE_BUILD;
        this.say('check', right ? 'good' : 'bad', [`Firmware ${who.version} answers.`, right ? 'It is the one this page offers. The display must also have shown 3. and then 03 when you switched on.' : 'But it is not the one this page offers, so the chip that is in is another one.']);
      } else if (who?.kind === 'stock') this.say('check', 'bad', ['The original firmware answers.', 'The original chip is still in the unit, or in it again.']);
      else if (who) this.say('check', 'bad', ['Nothing answered.', 'If the display showed 3., then 03, then two dashes, the chip works and only MIDI is missing: look at the two cables and the ports. If not, see "Nothing happens?" below.']);
    });
  }

  /** The backup file, for going back. */
  choose(name: string, bytes: Uint8Array) {
    const problem = dumpProblem(bytes);
    this.backup = problem ? null : bytes;
    if (problem) this.say('presets', 'bad', [problem, 'It must be the .syx file that this page saved before the chip was changed.']);
    else this.say('presets', 'good', [`${name} is a whole dump.`, 'Let the unit wait for it as described above, then send.']);
  }
  /** Send it. The owner has agreed: all of the unit's memory is overwritten. */
  send() {
    return this.does('presets', 'Sending…', async () => {
      const r = this.backup && await this.stock.restore(this.backup);
      if (r === 'for-the-demo-only') return this.say('presets', 'bad', ['This file is from the make-believe unit. It is not for a real one.']);
      if (r === 'sent') this.say('presets', 'good', ['The file is sent.', 'The unit now stores it and restarts by itself. It gives no answer, so look at the display. If it goes on waiting, send again. A key on the unit ends the waiting and changes nothing.']);
    });
  }
}
