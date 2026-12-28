// @vitest-environment happy-dom
/**
 * Jobs that meet each other, and what the page says afterwards: letting go while setups are written, a job begun into another one, a program that the unit has
 * left again, a Stop at the last moment, a note whose end got lost, a second tab on the unit with its original firmware. On the real firmware, emulated, on
 * pretend time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LabCode, programOf } from '../src/code';
import { compilePackage } from '../src/dsp/package';
import { Lab } from '../src/lab';
import { Model } from '../src/model';
import { BEFORE_KEY, SetupSlots } from '../src/slots';
import { pack } from '../src/stock';
import { OtherTab, StockSide } from '../src/stockside';
import { Cable } from './cable';
import { EARLY, FakeLocks, during, fakeStorage, file, pass, pretendTime } from './pretend';

let storage: ReturnType<typeof fakeStorage>;
let locks: FakeLocks;
let hidden = false;
const models: { m: Model; cable: Cable }[] = [];
beforeEach(() => {
  pretendTime();
  hidden = false;
  vi.stubGlobal('localStorage', storage = fakeStorage());
  Object.defineProperty(navigator, 'locks', { value: locks = new FakeLocks(), configurable: true });
  Object.defineProperty(navigator, 'requestMIDIAccess', { value: () => Promise.reject(new Error('no test may ask the browser for MIDI')), configurable: true });
  Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible'), configurable: true });
});
afterEach(() => {
  for (const { m, cable } of models.splice(0)) {
    m.stop();
    cable.close();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The page beside a unit; the ports are chosen. `said`: every word to the owner. */
async function page(o: ConstructorParameters<typeof Cable>[0] = {}) {
  const cable = new Cable(o);
  await pass(2000);
  const m = new Model({ midi: async () => cable.access as never }), said: string[] = [];
  models.push({ m, cable });
  await m.connectMidi();
  await m.link.ports!.choose('input', 'in');
  await m.link.ports!.choose('output', 'out');
  if (m.state !== 'on') await during(new Promise<void>((r) => { m.on('state', () => { if (m.state === 'on') r(); }); }), 120_000);
  m.on('toast', () => void said.push(m.toast?.text ?? ''));
  const lab = new Lab(m);
  return { m, cable, lab, said, code: new LabCode(m, lab, { ask: async () => true } as never) };
}
const json = (name: string) => JSON.parse(new TextDecoder().decode(file(`assets/programs/${name}.json`)));
const saw = () => compilePackage(json('saw-synth'));
/** The program number, and whether a program from outside is in the DSP (0xFF): from the unit's own memory. */
const plays = (c: Cable) => [c.ram[0x79], c.ram[0x53]];
/** Wait until a job of the lab is at this place. */
const at = (m: Model, lab: Lab, text: string, share = 0) => during(new Promise<void>((r) => { m.on('notice', () => { if (lab.progress?.text === text && lab.progress.share > share) r(); }); }));

describe('writing setups is a job of its own', () => {
  const marks = (c: Cable) => Array.from({ length: 8 }, (_, i) => (c.unit.machine.board.ee.mem[48 * i] === 0xD5 ? 'x' : '-')).join('');
  /** Eight setups of one sound in the unit, and a file with eight of another. */
  async function full() {
    const p = await page(), { m } = p, slots = new SetupSlots(m);
    for (let i = 0; i < 8; i++) await during(m.unit!.setups.save(i));
    m.set('cutoff', 111);
    await pass(500);
    await during(m.unit!.setups.save(7));
    const bytes = await during(m.unit!.setups.export(7)), first = await during(m.unit!.setups.export(0));
    await during(m.unit!.setups.import(7, first));
    slots.show(true);
    await pass(4000);
    expect([marks(p.cable), slots.list?.length]).toEqual(['xxxxxxxx', 8]);
    p.said.length = 0;
    return { ...p, slots, first, bytes, write: () => slots.write(Array.from({ length: 8 }, (_, slot) => ({ slot, name: `new ${slot}`, bytes })), 'written') };
  }

  it('no disconnecting, no other port, no other tab and no closing without a question until it has ended', async () => {
    const { m, cable, slots, write, said, bytes } = await full();
    const job = write();
    await pass(900);
    expect([m.link.holds, m.link.session?.busy.holds('job')]).toEqual(['writing setups', 'writing setups']);     // the kit asks before the tab is closed
    expect(await m.disconnect()).toBe(false);
    expect(said.at(-1)).toMatch(/^Not now: writing setups\./);
    await m.link.ports!.choose('output', null);
    expect(m.link.ports!.chosen.output?.id).toBe('out');
    const asks = Object.assign(new Event('storage'), { key: 'virtualizer-303-unit:wanted', newValue: 'another 1 2' });
    globalThis.dispatchEvent(asks);
    await pass(50);
    expect(m.state).toBe('on');
    await during(job);
    expect(said.at(-1)).toBe('written');
    for (let i = 0; i < 8; i++) expect([...await during(m.unit!.setups.export(i))]).toEqual([...bytes]);
    expect([marks(cable), slots.before, storage.map.has(BEFORE_KEY), m.link.holds]).toEqual(['xxxxxxxx', [], false, null]);
    expect(await during(m.disconnect())).toBe(true);
  });

  it('no DSP run, no second job and no key of the panel into it', async () => {
    for (const ms of [0, 100, 300, 1500]) {
      const { m, cable, lab, code, write, said } = await full();
      const job = write();
      if (ms) await pass(ms);
      expect(code.why('load')).toBe('Wait: writing setups.');
      expect(lab.ready).toBe(false);
      expect(await during(lab.start(saw()))).toBe(false);
      expect(said).toEqual(['Not now: writing setups. Wait until that has ended.']);
      await during(m.pressKey('STORE'));
      expect(said.length).toBe(2);
      await during(job);
      expect([marks(cable), said.at(-1), m.needsRepair]).toEqual(['xxxxxxxx', 'written', false]);
      m.stop();
    }
  });

  it('and none of these jobs into a DSP run', async () => {
    const { lab, slots, said, write } = await full();
    const job = lab.start(saw());
    await write();
    await slots.erase(2);
    expect(said).toEqual(Array(2).fill('Not now: uploading a program. Wait until that has ended.'));
    expect(await during(job)).toBe(true);
  });

  it('unplugged in the middle: it says what is written and what is not, and what was in the broken slot is kept and can be put back, also on the next visit', async () => {
    for (const gap of [0, 500]) {
      const { m, cable, slots, write, said, first } = await full();
      const job = write();
      while (marks(cable) === 'xxxxxxxx' || marks(cable)[0] === '-') await pass(2);      // the first is in, another one has begun
      const n = marks(cable).indexOf('-');
      cable.plug(false);
      if (gap) await pass(gap);
      cable.plug(true);
      await during(job);
      expect(said.at(-1)).toMatch(new RegExp(`^Writing setup ${n} broke off: .* Slot ${n} may be empty now\\. What was in it is kept in this browser: see the notice at the top\\. Written: slots? .*0.*\\. Not touched: slots .*7\\.$`));
      await pass(4000);
      expect(marks(cable)[n]).toBe('-');
      expect(slots.before.map((x) => [x.slot, [...x.bytes]])).toEqual([[n, [...first]]]);
      expect(await during(m.disconnect())).toBe(true);
      expect(slots.before).toEqual([]);
      // the next visit
      const next = new Model({ midi: async () => cable.access as never }), again = new SetupSlots(next);
      models.push({ m: next, cable });
      await next.connectMidi();
      await during(new Promise<void>((r) => { next.on('state', () => { if (next.state === 'on') r(); }); }), 120_000);
      expect(again.before.map((x) => x.slot)).toEqual([n]);
      await during(again.putBack(again.before[0]));
      expect([marks(cable), again.before, storage.map.has(BEFORE_KEY), next.toast?.text]).toEqual(['xxxxxxxx', [], false, `Setup ${n} is back`]);
      expect([...await during(next.unit!.setups.export(n))]).toEqual([...first]);
      next.stop();
    }
  });

  it('what is kept goes by itself when the slot still has it: the job had broken off before its first byte', async () => {
    const { m, slots, first, bytes } = await full();
    slots.before = [{ time: '', slot: 2, name: '', bytes: first }, { time: '', slot: 3, name: '', bytes }];
    m.tell('setups');
    await pass(3000);
    expect(slots.before.map((x) => x.slot)).toEqual([3]);
    expect(JSON.parse(storage.map.get(BEFORE_KEY) ?? '[]')).toHaveLength(1);
  });

  it('a damaged record in the browser is no setup', async () => {
    storage.setItem(BEFORE_KEY, '[{"slot":3,"bytes":"d5"},{"slot":99},null,7]');
    const { m } = await page(), slots = new SetupSlots(m);
    m.tell('state');
    expect(slots.before).toEqual([]);
    storage.setItem(BEFORE_KEY, '{');
    expect(new SetupSlots(m).before).toEqual([]);
  });
});

describe('what runs, after a job', () => {
  it('another program chosen on the unit during the job, or the unit off and on: the page says that ours does not run', async () => {
    for (const [where, what] of [['Setting the starting values', 2], ['Putting the setups back', 2], ['Putting the setups back', 0], ['Putting the setups back', 'power']] as const) {
      const say = `${where}, ${what}`, { m, cable, lab, code, said } = await page(), job = code.load(programOf('saw', json('saw-synth')));
      await at(m, lab, where);
      await pass(400);
      if (what === 'power') cable.unit.powerCycle();
      else cable.unit.send([0xC0, what]);
      await during(job);
      await pass(6000);
      if (what === 'power' && m.needsRepair) continue;       // it was off for too long: the job failed, and said so
      expect(plays(cable)[1], say).not.toBe(0xFF);
      expect([m.lab, m.loader.runs, m.program], say).toEqual([null, { is: 'stock' }, plays(cable)[0]]);
      expect(said.at(-1), say).toMatch(/^"Saw synth" went into the unit, but it does not run any more: /);
      expect([code.said?.bad ?? true, code.running, code.why('back')], say).toEqual([true, null, 'The unit runs its own program.']);
      m.stop();
    }
  });

  it('the unit off and on after the program had been started, and the job goes on: it does not claim that ours runs', async () => {
    const { m, cable, lab, said } = await page();
    const job = lab.start(saw());
    await at(m, lab, 'Putting the setups back', 0.8);
    cable.unit.powerCycle();
    await during(job);
    await pass(6000);
    expect(plays(cable)[1]).not.toBe(0xFF);
    expect([m.lab, m.loader.runs]).toEqual([null, { is: 'stock' }]);
    expect(said.at(-1)).toMatch(/does not run any more/);
  });

  it('all went well: it runs, and it is said once', async () => {
    const { m, cable, lab, said } = await page();
    expect(await during(lab.start(saw()))).toBe(true);
    await pass(3000);
    expect([plays(cable), said, m.lab?.name, m.loader.runs.is]).toEqual([[0, 0xFF], ['"Saw synth" runs on the unit'], 'Saw synth', 'ours']);
  });

  it('the line goes dead on the request that starts the program, and comes back: the way back is there, at once and later', async () => {
    for (const wait of [300, 5000]) for (const image of [undefined, EARLY]) {
      const { m, cable, lab, code } = await page(image ? { image } : {});
      await during(m.setProgram(2));
      await pass(1000);
      const send = cable.unit.send.bind(cable.unit);
      let dead = false;
      cable.unit.send = (b) => {
        if (dead) return;
        send(b);
        if (b[0] === 0xF0 && b[7] === 5) dead = true;
      };
      expect(await during(lab.start(saw()))).toBe(false);
      expect(m.toast?.text).toMatch(/still loaded and may sound: go back to the 303/);
      expect([m.loader.runs.is, code.why('back')]).toEqual(['unknown', '']);
      await pass(wait);
      dead = false;
      await pass(8000);
      if (!image) expect([plays(cable)[1], m.lab?.name, m.loader.runs.is]).toEqual([0xFF, 'Saw synth', 'ours']);
      expect(code.why('back')).toBe('');
      expect(await during(lab.repair())).toBe(true);
      await pass(1000);
      expect(code.why('back')).toBe('');
      await during(code.back());
      await pass(1000);
      if (!image) expect(plays(cable)[1]).not.toBe(0xFF);
      expect([m.lab, m.loader.runs.is, m.program]).toEqual([null, 'stock', 2]);
      m.stop();
    }
  }, 300_000);

  it('Stop while the last bytes are read back: the program is not started', async () => {
    const { m, cable, lab, said } = await page(), before = cable.eeprom;
    const job = lab.start(saw());
    await during(new Promise<void>((r) => { m.on('notice', () => { if (lab.progress && lab.progress.share >= 0.57 && lab.progress.text === 'Writing the program') { expect(lab.progress.canStop).toBe(true); lab.stop(); r(); } }); }));
    expect(await during(job)).toBe(false);
    expect([cable.eeprom === before, plays(cable), said, m.needsRepair]).toEqual([true, [0, 0], ['Cancelled. The setups are as before.'], false]);
  });

  it('Stop is not offered from the moment when the program starts', async () => {
    const { m, lab } = await page(), seen = new Set<string>();
    m.on('notice', () => { if (lab.progress?.canStop) seen.add(lab.progress.text); });
    expect(await during(lab.start(saw()))).toBe(true);
    expect([...seen].filter(Boolean)).toEqual(['Checking the unit', 'Reading the setups', 'Writing the program']);
  });

  it('Stop while the last bytes of program 5 go out: what was there before is back', async () => {
    const { m, cable, lab } = await page(), before = cable.eeprom, send = cable.unit.send.bind(cable.unit);
    cable.unit.send = (b) => {
      // the first four bytes of its place, which go out last, and make it count
      if (b[0] === 0xF0 && b[7] === 2 && lab.progress && lab.progress.share > 0.829) lab.stop();
      send(b);
    };
    expect(await during(lab.store(saw(), 'SAW'))).toBe(false);
    expect([cable.eeprom === before, m.unit?.stored, m.toast?.text]).toEqual([true, false, 'Cancelled. The unit\'s memory is as before.']);
  });
});

describe('the running program\'s controls', () => {
  it('are there after an installation too, and stay when the next program is stopped', async () => {
    const { m, lab, code } = await page(), p = programOf('saw', json('saw-synth')), other = programOf('mono', json('mono101-bass'));
    expect(await during(code.install(p, false))).toContain('setups-backup');
    expect([m.installed, code.running?.name, code.running?.controls?.length]).toEqual([true, 'Saw synth', p.controls?.length]);
    expect(code.said?.text).toBe('Installed. The backup of the setups is in your downloads: keep it.');
    expect(code.device.lost).toMatch(/^The installed program comes back when the unit is switched off and on\./);
    await during(lab.uninstall());
    expect(code.device.lost).toMatch(/^A program is gone after a program change/);
    const job = code.load(other);
    await at(m, lab, 'Writing the program', 0.2);
    lab.stop();
    await during(job);
    expect([m.toast?.text, code.running?.name]).toEqual(['Cancelled. The setups are as before.', 'Saw synth']);
  });
});

describe('a note that a program plays through slots of its own', () => {
  /** its gate is the package's own slot, so the firmware's notes don't play it */
  const own = () => {
    const p = json('saw-synth');
    delete p.midi.gateVelocity;
    delete p.midi.velocity;
    p.midi.gate = ['0x11'];
    return compilePackage(p);
  };
  const gate = (c: Cable) => c.unit.machine.chip.c[0x11] >>> 0;
  it('is ended once the unit answers again: after an unplug, also behind a hidden tab, and after a line that was dead', async () => {
    for (const how of ['unplug', 'hidden', 'dead']) {
      const { m, cable, lab } = await page(), c = own();
      expect([c.errors, c.firmwareNotes]).toEqual([[], false]);
      expect(await during(lab.start(c))).toBe(true);
      lab.noteOn(45, 100);
      await pass(500);
      expect(gate(cable), how).toBe(0x7FFFFFFF);
      if (how === 'dead') cable.mark({ dead: 1 });
      else cable.plug(false);
      await pass(500);
      lab.noteOff(45);
      hidden = how === 'hidden';
      await pass(5000);
      expect(gate(cable), how).toBe(0x7FFFFFFF);
      if (how === 'dead') cable.mark();
      else cable.plug(true);
      await pass(5000);
      expect(gate(cable), how).toBe(0);
      expect(m.lab?.name).toBe('Saw synth');
      hidden = false;
      lab.noteOn(40, 100);
      await pass(300);
      lab.noteOff(40);
      await pass(300);
      expect(gate(cable), how).toBe(0);
      m.stop();
    }
  });
  it('is not written into the unit\'s own program, when ours is gone meanwhile', async () => {
    const { m, cable, lab } = await page();
    expect(await during(lab.start(own()))).toBe(true);
    lab.noteOn(45, 100);
    await pass(500);
    cable.plug(false);
    await pass(500);
    lab.noteOff(45);
    cable.unit.powerCycle();
    await pass(3000);
    cable.mark();
    cable.plug(true);
    await pass(5000);
    expect(m.lab).toBeNull();
    expect(cable.sent.filter((s) => s.hex.startsWith('f00020327f07480203'))).toEqual([]);        // a poke to the DSP
  });
});

describe('a unit with its original firmware', () => {
  it('hears only the step: another tab that is connected, of this version or the one before, is found first', async () => {
    const cable = new Cable();
    await pass(2000);
    const m = new Model({ midi: async () => cable.access as never }), side = new StockSide(m, async () => cable.access as never);
    models.push({ m, cable });
    await side.allow();
    await side.ports!.choose('input', 'in');
    await side.ports!.choose('output', 'out');
    const dump = pack(Uint8Array.from({ length: 1024 }, () => 1));
    for (const name of ['virtualizer-303-unit', 'virtualizer-303.unit.Interface']) {
      let letGo = () => {};
      void locks.request(name, () => new Promise<void>((r) => { letGo = r; }));
      cable.mark();
      await expect(during(side.restore(dump)), name).rejects.toBeInstanceOf(OtherTab);
      await expect(during(side.who()), name).rejects.toBeInstanceOf(OtherTab);
      expect([cable.sent, side.working, m.link.holds]).toEqual([[], false, null]);
      letGo();
      await pass(10);
    }
    // for the length of the step no other tab can connect, and then it can again
    const job = side.restore(dump), free = () => locks.request('virtualizer-303-unit', { ifAvailable: true }, (l: unknown) => !!l);
    await pass(100);
    expect(await free()).toBe(false);
    expect(await during(job)).toBe('sent');
    await pass(10);
    expect(await free()).toBe(true);
  });
});
