/**
 * The old page's device code beside the new, each on a unit of its own (the real firmware, emulated) behind a cable, on pretend time: the same messages, in
 * the same order, at the same moments, and the unit's memory the same afterwards; also when an answer is lost or comes late, or a request is not heard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiPorts } from 'jtx-panel-kit/core/midi';
import { UnitLine } from '../../src/connection';
import { PARAMS, PROGRAMS, paramsFor, kitOf, featuresOf } from '../../src/params';
import { KEYS, type Unit } from '../../src/unit';
import { EARLY, FakeLocks, during, pass, pretendTime } from '../pretend';
import { Cable, type Fault, type Faults, freshEeprom } from '../cable';
import { OLD, old } from './old';

beforeEach(() => vi.stubGlobal('navigator', { locks: new FakeLocks() }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

interface Out {
  end: string;
  sent: Cable['sent'];
  eeprom: string;
  ram: number[];
  answer: unknown;
}
type Image = { image?: Uint8Array };


async function run(side: 'old' | 'new', job: (u: Unit) => unknown, faults: Faults, o: Image, before?: (u: Unit) => unknown): Promise<Out> {
  pretendTime();
  const cable = new Cable({ ...o, eeprom: freshEeprom() });
  await pass(2000);                                           // past the version on the display
  let unit: Unit;
  let close: () => void;
  if (side === 'old') {
    const [{ openPort }, { Unit: Old }] = [await old('webmidi.js'), await old('unit.js')];
    const port = await during(openPort(cable.input, cable.output) as Promise<any>);
    unit = new Old(port);
    close = () => unit.close();
  } else {
    const ports = new MidiPorts(cable.access as never, null);
    await ports.choose('input', 'in');
    await ports.choose('output', 'out');
    const line = new UnitLine(ports.port);
    unit = line.unit;
    close = () => line.session.close();
  }
  await during(unit.connect());
  if (before) await during(Promise.resolve(before(unit)));
  cable.mark(faults);
  let end = 'ok', answer: unknown;
  try {
    answer = await during(Promise.resolve().then(() => job(unit)));
  } catch (e) {
    end = `${(e as Error).name}: ${(e as Error).message}`;
  }
  await pass(1500);                                           // what still waits goes out
  const out = { end, sent: cable.sent, eeprom: cable.eeprom, ram: [...cable.ram], answer: JSON.parse(JSON.stringify(answer ?? null)) };
  close();
  cable.close();
  return out;
}

let messages = 0;
/** The same thing asked of both. @param at the requests and answers that go wrong, each once in every way */
async function both(name: string, job: (u: Unit) => unknown, at: number[] = [], { before, ...o }: Image & { before?: (u: Unit) => unknown } = {}) {
  const ways: Faults[] = [{}, ...at.flatMap((n) => (['lost', 'late', 'unheard'] as Fault[]).map((f) => ({ [n]: f })))];
  for (const faults of ways) {
    const a = await run('old', job, faults, o, before), b = await run('new', job, faults, o, before), say = `${name} ${JSON.stringify(faults)}`;
    expect(b.sent, say).toEqual(a.sent);
    expect([b.end, b.answer, b.eeprom], say).toEqual([a.end, a.answer, a.eeprom]);
    expect(b.ram, say).toEqual(a.ram);
    expect(a.sent.length, say).toBeGreaterThan(0);
    messages += a.sent.length;
  }
}

describe.skipIf(!OLD)('the unit, old beside new', () => {
  it('the tables are the same', async () => {
    const [p, s, w, st] = [await old('params.js'), await old('setup.js'), await old('wire.js'), await old('stock.js')];
    const [np, ns, nw, nst] = [await import('../../src/params'), await import('../../src/setup'), await import('../../src/wire'), await import('../../src/stock')];
    const plain = (x: any) => JSON.parse(JSON.stringify(x));
    for (const name of Object.keys(p).filter((k) => typeof p[k] !== 'function')) expect(plain((np as any)[name]), name).toEqual(plain(p[name]));
    expect(PARAMS.length).toBe(p.PARAMS.length);
    PARAMS.forEach((x, i) => {
      const y = p.PARAMS[i];
      for (let v = 0; v < 128; v++) expect([x.format(v), x.fromRam(v)], x.id).toEqual([y.format(v), y.fromRam(v)]);
    });
    for (let n = 1; n < 128; n++) expect([np.randomBass(n), np.randomDrums(n)]).toEqual([p.randomBass(n), p.randomDrums(n)]);
    for (let v = 0; v < 128; v++) for (const c of Object.keys(p.curves)) expect((np.curves as any)[c](v), c).toEqual(p.curves[c](v));
    expect(plain(ns.SOUND)).toEqual(plain(s.SOUND));
    expect(nw.poke(2, 0x3E8, [255, 1])).toEqual(w.poke(2, 0x3E8, [255, 1]));
    expect(nst.pack(new Uint8Array(1024).map((_, i) => i))).toEqual(st.pack(new Uint8Array(1024).map((_, i) => i)));
  });

  it('connecting, the settings and the display', () => both('connect', async (u) => {
    await u.connect();
    await u.readSettings();
    return u.readDisplay();
  }, [1, 2, 3, 5, 7, 8]), 60_000);

  for (const { number: program, name } of PROGRAMS.filter((x) => x.number !== 5)) {
    it(`every control of program ${program}, ${name}, with each of its kits`, async () => {
      for (const box of program === 1 || program === 3 ? [false, true] : [false]) {
        const list = paramsFor(program, kitOf(program, box, featuresOf(15))).filter((p) => p.cc !== null && p.kind !== 'action' && p.id !== 'run' && p.id !== 'drumBox');
        await both(`program ${program} ${box}`, async (u) => {
          await u.programChange(program);
          if (box) await u.set('drumBox', 127);
          for (const [i, p] of list.entries()) {
            for (const v of [p.min, Math.round((p.min + p.max) / 2), p.max]) {
              u.set(p.id, v);
              if (i % 3) await pause(5);
            }
          }
          await pause(200);
          return u.readSound();
        });
      }
    }, 60_000);
  }

  it('a flood of values, notes between them and readings meanwhile: nothing waits that did not', () => both('flood', async (u) => {
    const reads = [u.readSound(), u.readDisplay({ low: true })];
    for (let v = 0; v < 128; v++) {
      u.set('cutoff', v);
      u.set('resonance', 127 - v);
      if (v % 16 === 0) u.noteOn(36 + v / 16, 100);
      if (v % 16 === 8) u.noteOff(36 + (v - 8) / 16);
      if (v % 4 === 0) await pause(3);
    }
    return Promise.all(reads);
  }, [1, 3, 6]), 60_000);

  it('notes, slides and accents, and letting go', () => both('notes', async (u) => {
    u.noteOn(33, 90); await pause(120);
    u.noteOn(45, 120); await pause(20);          // it slides
    u.noteOff(33); await pause(100);
    u.noteOff(45);
    u.noteOn(36, 127); u.noteOn(38, 1);
    await u.readSound();
    u.noteOn(40, 64);
    u.releaseNotes();
    await u.programChange(1);
    for (const n of [36, 38, 42, 46, 39]) { u.noteOn(n, 115, 'drum'); await pause(10); }
    u.allNotesOff();
  }, [1, 4]), 60_000);

  it('the sequencer and the patterns, built-in, empty and random', () => both('sequencer', async (u) => {
    await u.programChange(1);
    for (let n = 0; n <= 8; n++) { u.set('bassPattern', n); u.set('drumPattern', 8 - n); await pause(20); }
    u.set('run', 127); u.set('tempo', 100);
    await pause(1500);
    for (const n of [1, 77, 127, 0]) { u.set('bassRandom', n); u.set('drumRandom', n); await pause(30); }
    for (const [id, v] of [['lfo1Target', 0], ['lfo1Shape', 60], ['lfo1Speed', 100], ['lfo1Depth', 40], ['lfo2Target', 80], ['lfo2Depth', 127]] as const) u.set(id, v);
    await pause(500);
    const mid = await u.readSound();
    u.set('run', 0);
    return [mid, await u.readSound(), await u.readDisplay()];
  }, [1, 2, 6]), 60_000);

  it('every key of the panel, and the wheel', () => both('keys', async (u) => {
    const seen = [];
    for (const key of Object.keys(KEYS).filter((k) => k !== 'STORE')) {
      await u.pressKey(key); await pause(150);
      seen.push((await u.readDisplay()).text);
    }
    await u.pressKey('EQ LO'); await pause(100);
    for (const n of [1, -3, 20, -127]) { await u.turnWheel(n); await pause(30); }
    await u.turnWheel(2, { fast: true });
    seen.push((await u.readDisplay()).text);
    await u.pressKey('STORE'); await pause(100); await u.pressKey('STORE'); await pause(400);
    return [seen, await u.readSound()];
  }, [1, 2, 3, 12]), 60_000);

  it('program changes, 0 to 10, and what comes right behind', () => both('programs', async (u) => {
    for (const n of [1, 2, 3, 4, 6, 7, 8, 9, 10, 0]) {
      const done = u.programChange(n);
      u.set('cutoff', 90);
      u.noteOn(40, 90); u.noteOff(40);
      const read = u.readSound();
      await done;
      await read;
    }
    expect(await u.programChange(5)).toBe(false);
    await u.romload();
    return u.readSound();
  }, [1, 5, 9]), 60_000);

  it('the MIDI channels', () => both('channels', async (u) => {
    await u.setChannel('303', 5); await u.setChannel('drum', 11);
    u.noteOn(40, 90); await u.setChannel('303', 0);
    u.set('cutoff', 20);
    await u.setChannel('drum', 1); await u.setChannel('303', 1);
    await u.programChange(2);
    u.noteOn(36, 90);
    await u.receiveAll();
    return u.settings;
  }, [1, 2, 4]), 60_000);

  it('setups: saved, listed, loaded, taken out, put in, erased', () => both('setups', async (u) => {
    const out: unknown[] = [];
    u.set('cutoff', 99); u.set('lfo1Depth', 5);
    out.push(await u.setups.save(0));
    await u.programChange(3); u.set('drumBox', 127); await pause(50);
    out.push(await u.setups.save(7, { show: false }));
    out.push(await u.setups.load(0));
    const bytes = await u.setups.export(7);
    await u.setups.import(3, bytes);
    await u.setups.erase(7);
    out.push(await u.setups.list());
    await u.setups.load(7).catch((e: Error) => out.push(e.message));
    return out;
  }, [1, 2, 3, 6, 10, 20, 25, 40, 55]), 120_000);

  it('polling, half a minute of it, and a hand in the middle', () => both('polling', async (u) => {
    u.startPolling();
    await pause(10_000);
    u.set('cutoff', 7); u.noteOn(50, 100);
    await pause(5000);
    u.noteOff(50);
    await u.programChange(4);
    await pause(5000);
    u.stopPolling();
  }, [1, 40, 41, 100]), 120_000);

  it('a unit that stops answering, and is there again', () => both('silence', async (u) => {
    u.startPolling();
    u.noteOn(45, 90);
    await pause(20_000);
    u.stopPolling();
    return [u.linked, u.strays];
  }, []).then(() => bothSilent()), 120_000);

  it('an early build: what it lacks is not asked for, and what its monitor spoils is put back', async () => {
    for (const program of [2, 4, 1]) {
      await both(`early ${program}`, async (u) => {
        await u.programChange(program);
        for (const p of paramsFor(program, kitOf(program)).filter((x) => x.kit)) { u.set(p.id, 100); u.set(p.id, 30); await pause(3); }
        await u.poke(2, 0x3F0, [1, 2, 3, 4]);
        return [u.features, await u.readSound(), await u.readDisplay(), await u.setups.list()];
      }, [1, 2, 4], { image: EARLY });
    }
  }, 60_000);

  it('enough was compared', () => expect(messages).toBeGreaterThan(12_000));
});

const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/** Many answers in a row are lost: the unit counts as silent, is asked again, and comes back. */
async function bothSilent() {
  for (const n of [2, 4, 7, 12, 40]) {
    const gone: Record<number, Fault> = {};
    for (let i = 0; i < n; i++) gone[60 + i] = 'lost';
    const job = async (u: Unit) => {
      u.startPolling();
      u.noteOn(45, 90);
      await pause(4000);
      u.set('cutoff', 11); u.noteOff(45);
      await pause(20_000);
      u.stopPolling();
      return [u.linked, u.strays];
    };
    const a = await run('old', job, gone, {}), b = await run('new', job, gone, {});
    expect(b.sent, `silent ${n}`).toEqual(a.sent);
    expect([b.ram, b.answer]).toEqual([a.ram, a.answer]);
  }
}
