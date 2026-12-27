/**
 * The DSP lab, old beside new, on the real firmware: programs run, stored as program 5, installed at power-on and taken out again, with answers lost or
 * late, requests not heard, and a line that goes dead for good, at many places along the way. The same messages at the same moments, the same EEPROM, the
 * same coefficients in the DSP, the same things kept in the browser and the same words; and what the one broke off, the other puts right.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiPorts } from 'jtx-panel-kit/core/midi';
import { UnitLine } from '../../src/connection';
import * as N from '../../src/dsp/upload';
import * as NP from '../../src/dsp/package';
import * as NS from '../../src/dsp/store';
import { FakeLocks, during, fakeStorage, file, pass, pretendTime } from '../pretend';
import { Cable, type Fault, type Faults, freshEeprom } from '../cable';
import { OLD, old } from './old';

beforeEach(() => vi.stubGlobal('navigator', { locks: new FakeLocks() }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Code = { U: typeof N; P: typeof NP; S: typeof NS };
const codeOf = async (side: 'old' | 'new'): Promise<Code> => (side === 'new' ? { U: N, P: NP, S: NS } : { U: await old('dsp/upload.js'), P: await old('dsp/package.js'), S: await old('dsp/store.js') });
const example = (name: string) => new TextDecoder().decode(file(`assets/programs/${name}.json`));

interface Bench { unit: any; cable: Cable; code: Code; store: ReturnType<typeof fakeStorage>; o: N.Options; said: unknown[]; tell: N.OnProgress }
type Job = (b: Bench) => Promise<unknown>;

/** @param before to get to where the job begins: nothing goes wrong there @param after when the line is whole again */
async function run(side: 'old' | 'new', faults: Faults, { before, job, after }: { before?: Job; job: Job; after?: Job }, by: 'old' | 'new' = side) {
  pretendTime();
  const cable = new Cable({ eeprom: freshEeprom() });
  await pass(2000);
  const connect = async (who: 'old' | 'new') => {
    if (who === 'old') {
      const [{ openPort }, { Unit }] = [await old('webmidi.js'), await old('unit.js')];
      const unit = new Unit(await during(openPort(cable.input, cable.output) as Promise<any>));
      return { unit, close: () => unit.close() };
    }
    const ports = new MidiPorts(cable.access as never, null);
    await ports.choose('input', 'in');
    await ports.choose('output', 'out');
    const line = new UnitLine(ports.port);
    return { unit: line.unit, close: () => line.session.close() };
  };
  const store = fakeStorage(), said: unknown[] = [];
  let { unit, close } = await connect(side);
  const bench: Bench = { unit, cable, code: await codeOf(side), store, o: { storage: store }, said, tell: (p) => void said.push([p.phase, p.done, p.total, p.text]) };
  await during(unit.connect());
  if (before) await during(before(bench));
  cable.mark(faults);
  const words = async (j: Job) => {
    try {
      return JSON.stringify((await during(j(bench))) ?? null);
    } catch (e) {
      const { code, message, needsRepair, programLoaded } = e as N.UploadError;
      return { code, message, needsRepair, programLoaded };
    }
  };
  const end = await words(job);
  await pass(500);
  const { sent } = cable, asked = cable.asked, kept = [...store.map], broken = cable.eeprom;
  let then: unknown = null, later: Cable['sent'] = [];
  if (after) {
    cable.mark();
    if (by !== side) {
      close();
      ({ unit, close } = await connect(by));
      Object.assign(bench, { unit, code: await codeOf(by) });
    }
    await during(unit.connect());
    then = await words(after);
    later = cable.sent;
  }
  await pass(500);
  const out = { end, said, sent, asked, kept, broken, then, later, left: [...store.map], eeprom: cable.eeprom, coefs: cable.coefs, ram: [...cable.ram] };
  close();
  cable.close();
  return out;
}

/** Places along a job: thick at the start, at the end and where one step gives over to the next, thin between. */
const places = (n: number, count: number) => [...new Set([1, 2, 3, 4, 5, 6, 8, n - 8, n - 5, n - 3, n - 2, n - 1, n, ...Array.from({ length: count }, (_, i) => Math.round((n * (i + 1)) / (count + 1)))])].filter((x) => x > 0 && x <= n).sort((a, b) => a - b);

async function both(name: string, flow: { before?: Job; job: Job; after?: Job }, count: number, crossed = false) {
  const whole = await run('old', {}, flow);
  expect(await run('new', {}, flow), name).toEqual(whole);
  const ways: Faults[] = places(whole.asked, count).flatMap((n) => [...(['lost', 'late', 'unheard'] as Fault[]).map((f) => ({ [n]: f }) as Faults), { dead: n }]);
  let failed = 0;
  for (const faults of ways) {
    const a = await run('old', faults, flow), b = await run('new', faults, flow), say = `${name} ${JSON.stringify(faults)} of ${whole.asked}`;
    expect(b, say).toEqual(a);
    if (a.end && typeof a.end === 'object') failed++;
    if (crossed && faults.dead) {
      // what the old page broke off, the new one puts right, and the other way round
      const c = await run('old', faults, flow, 'new'), d = await run('new', faults, flow, 'old');
      expect([c.then, c.eeprom, c.left], `${say}, begun by the old page`).toEqual([a.then, a.eeprom, a.left]);
      expect([d.then, d.eeprom, d.left], `${say}, begun by the new page`).toEqual([a.then, a.eeprom, a.left]);
    }
  }
  return { failed, asked: whole.asked };
}

/** Setups in slots 1 and 6, and a sound of its owner's own. */
const lived: Job = async ({ unit }) => {
  await unit.programChange(3);
  unit.set('cutoff', 77);
  await unit.setups.save(1);
  await unit.programChange(1);
  unit.set('drumBox', 127);
  await unit.setups.save(6);
};
const compiled = (b: Bench, name = 'saw-synth') => b.code.P.compilePackage(b.code.P.parsePackage(example(name)));
const storable = (b: Bench, name = 'saw-synth') => {
  const { words, start } = b.code.S.storedForm(compiled(b, name));
  return { name: 'SAW', words, start };
};

describe.skipIf(!OLD)('the DSP lab, old beside new', () => {
  it('the example programs and damaged ones compile the same', async () => {
    const P = await old('dsp/package.js'), S = await old('dsp/store.js');
    const plain = (c: any) => JSON.stringify([c.name, c.author, c.notes, c.source, c.words, c.lines, c.check, [...c.start], c.missing, c.missingAtPowerOn, c.controls, c.midi, c.firmwareNotes, c.errors, c.warnings]);
    let seed = 1;
    const dice = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (const name of ['saw-synth', 'stereo-tremolo', 'template', 'mono101-bass', 'mono101-lead', 'mono101-squelch']) {
      const text = example(name), a = P.compilePackage(P.parsePackage(text)), b = NP.compilePackage(NP.parsePackage(text) as object);
      expect(plain(b), name).toBe(plain(a));
      expect(NP.packageToJson(JSON.parse(text))).toBe(P.packageToJson(JSON.parse(text)));
      expect(JSON.stringify(NS.storedForm(b).words)).toBe(JSON.stringify(S.storedForm(a).words));
      for (const c of b.controls.filter((x) => x.curve !== 'switch')) for (let k = 0; k <= 50; k++) expect(NP.formatValue(c.curve, NP.controlValue(c, k / 50))).toBe((await old('dsp/coef.js')).formatValue(c.curve, P.controlValue(c, k / 50)));
      for (let i = 0; i < 150; i++) {
        const bad = JSON.parse(text), key = ['name', 'notes', 'source', 'coefs', 'controls', 'midi', 'version'][dice(7)];
        const odd = [null, 3, 'x', [], {}, [1, 'x'], { '0x14': { hz: -1 } }, { pitch: 300 }][dice(8)];
        if (Array.isArray(bad[key]) && dice(2)) bad[key][dice(bad[key].length || 1)] = odd;
        else if (bad[key] && typeof bad[key] === 'object' && dice(2)) bad[key][Object.keys(bad[key])[0] ?? 'x'] = odd;
        else bad[key] = odd;
        // (the kit says "not an object" to a control that is a list, where the old page went on to miss its id)
        const words = (x: string) => x.replace(/(control \d+ \(\?\): )(not an object|id must be a text)/g, '$1no control');
        expect(words(plain(NP.compilePackage(bad))), `${name} ${key} ${JSON.stringify(odd)}`).toBe(words(plain(P.compilePackage(bad))));
      }
    }
  });

  it('a program runs and the setups are back; what broke off is put right', async () => {
    const { failed, asked } = await both('upload', {
      before: lived,
      job: (b) => b.code.U.uploadProgram(b.unit, compiled(b), b.tell, b.o),
      after: (b) => b.code.U.repair(b.unit, b.tell, b.o),
    }, 14, true);
    expect([failed > 5, asked > 200]).toEqual([true, true]);
  }, 1_200_000);

  it('stopped by its owner while it goes in', () => both('stop', {
    before: lived,
    job: (b) => {
      const stop = new AbortController();
      return b.code.U.uploadProgram(b.unit, compiled(b), (p: N.Progress) => {
        b.tell(p);
        if (p.phase === 'write' && p.done === 30) stop.abort();
      }, { ...b.o, signal: stop.signal });
    },
  }, 3), 600_000);

  it('back to the 303 after it, also to another program', () => both('back', {
    before: async (b) => {
      await lived(b);
      await b.code.U.uploadProgram(b.unit, compiled(b), undefined, b.o);
    },
    job: async (b) => [await b.code.U.returnToFirmware(b.unit, b.o), await b.code.U.returnToFirmware(b.unit, { ...b.o, prog: 2 })],
  }, 6), 600_000);

  it('stored as program 5, over an older one, and played; what broke off is put back', async () => {
    const { failed } = await both('store', {
      before: async (b) => {
        await lived(b);
        await b.code.S.storeProgram(b.unit, { ...storable(b, 'template'), name: 'OLDER' }, undefined, b.o);
      },
      job: async (b) => {
        const r = await b.code.S.storeProgram(b.unit, storable(b), b.tell, b.o);
        await b.unit.programChange(5);
        b.unit.noteOn(45, 100); b.unit.noteOff(45);
        return [r, await b.unit.readStored(), await b.code.S.readStoredPackage(b.unit)];
      },
      after: async (b) => [await b.code.S.putBackStored(b.unit, b.tell, b.o), await b.unit.readStored()],
    }, 10, true);
    expect(failed).toBeGreaterThan(5);
  }, 1_200_000);

  it('program 5 taken away', () => both('remove', {
    before: async (b) => { await b.code.S.storeProgram(b.unit, storable(b), undefined, b.o); },
    job: async (b) => { await b.code.S.removeStored(b.unit, b.o); return b.unit.readStored(); },
  }, 4), 600_000);

  it('installed at power-on, another one over it, and out again', () => both('install', {
    before: lived,
    job: async (b) => [
      await b.code.U.installAtPowerOn(b.unit, compiled(b), b.tell, { ...b.o, confirmed: true }),
      await b.code.U.installAtPowerOn(b.unit, compiled(b, 'template'), b.tell, { ...b.o, confirmed: true }),
      await b.code.U.readInstalled(b.unit),
      await b.code.U.uninstall(b.unit, b.tell, b.o),
    ],
    after: (b) => b.code.U.repair(b.unit, b.tell, b.o),
  }, 8, true), 1_200_000);

  it('notes and controls of a running program, slot by slot', () => both('playing', {
    before: async (b) => { await b.code.U.uploadProgram(b.unit, compiled(b), undefined, b.o); },
    job: async (b) => {
      const c = compiled(b), own = { ...c, firmwareNotes: false, midi: { pitch: [0x10], gateVelocity: [0x11], trigger: [0x1B] } } as typeof c;
      const p = new b.code.U.ProgramPlayer(b.unit, own);
      await p.noteOn(45, 100); await p.noteOn(57, 90); await p.noteOff(45); await p.noteOff(57);
      for (const x of c.controls) await b.code.U.setControl(b.unit, x, (x.min + x.max) / 2);
      await p.noteOn(33); p.stopNow();
    },
  }, 5), 600_000);
});
