// @vitest-environment happy-dom
/**
 * The old page's App beside the new Model: a whole visit, from the click on Connect to the last note, on a unit each (the real firmware, emulated), on
 * pretend time. The same messages in the same order and no closer together than before, the same values on show, the same things in the browser; and each
 * page goes on with what the other left there. The demo unit's own storage and a real unit's are both looked at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Lab } from '../../src/lab';
import { Model } from '../../src/model';
import { PARAMS } from '../../src/params';
import { SetupSlots, filled } from '../../src/slots';
import { names, readSetupFile, setupFile, setupsFile } from '../../src/setupfiles';
import { StockSide } from '../../src/stockside';
import * as NP from '../../src/dsp/package';
import { FakeLocks, during, fakeStorage, file, pass, pretendTime } from '../pretend';
import { Cable, type Fault, type Faults, freshEeprom } from '../cable';
import { OLD, old } from './old';

let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => fresh());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function fresh() {
  storage = fakeStorage();
  document.body.innerHTML = '<div id="toast"></div>';
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(navigator, 'locks', { value: new FakeLocks(), configurable: true });
  Object.defineProperty(navigator, 'requestMIDIAccess', { value: () => Promise.reject(new Error('no test may ask the browser for MIDI')), configurable: true });
}

/** What a view does with either page. */
interface Page {
  cable: Cable;
  p: any;
  upload(name: string): Promise<unknown>;
  store(name: string): Promise<unknown>;
  install(name: string): Promise<unknown>;
  uninstall(): Promise<unknown>;
  setups(job: (u: any) => Promise<unknown>): Promise<unknown>;
  leave(): Promise<void>;
}
const text = (name: string) => new TextDecoder().decode(file(`assets/programs/${name}.json`));

async function openOld(cable: Cable): Promise<Page> {
  const [{ App }, U, P, S, { shortName }] = [await old('ui/app.js'), await old('dsp/upload.js'), await old('dsp/package.js'), await old('dsp/store.js'), await old('stored.js')];
  const app = new App();
  await during(app.connectMidi(cable.input, cable.output));
  const compile = (name: string) => P.compilePackage(P.parsePackage(text(name)));
  /** as its view does it (js/ui/views/lab.js, withProgress) */
  const work = async (job: (u: any, o: any) => Promise<any>) => {
    try {
      return await app.alone(async (unit: any) => {
        try {
          return await job(unit, { ...app.labOptions, signal: new AbortController().signal });
        } finally {
          if (app.unit === unit) {
            await app.readKept(unit);
            await unit.readSound().catch(() => {});
            app.findLab();
          }
        }
      });
    } catch { return undefined; }
  };
  return {
    cable, p: app,
    async upload(name) {
      const c = compile(name);
      if (await work((u, o) => U.uploadProgram(u, c, undefined, o))) app.lab = { name: c.name, compiled: c };
    },
    async store(name) {
      const c = compile(name), form = S.storedForm(c, new Map(c.start));
      if (await work((u, o) => S.storeProgram(u, { name: shortName(c.name), words: form.words, start: form.start }, undefined, o))) await app.run(() => app.startUser());
    },
    async install(name) {
      const c = compile(name);
      if (await work((u, o) => U.installAtPowerOn(u, c, undefined, { ...o, confirmed: true, replaceKept: !app.installed && app.hasBackup }))) Object.assign(app, { installed: true, lab: { name: c.name, compiled: c } });
    },
    async uninstall() {
      if (await work((u, o) => U.uninstall(u, undefined, { ...o, confirmed: false }))) app.installed = false;
    },
    setups: (job) => app.run(() => job(app.unit)),
    async leave() { app.disconnect(); },
  };
}

async function openNew(cable: Cable): Promise<Page> {
  const m = new Model({ midi: async () => cable.access as never });
  await during(m.connectMidi());
  const { ports } = m.link;
  if (!ports) throw new Error('no ports');
  if (ports.link !== 'open') {
    await ports.choose('input', 'in');
    await ports.choose('output', 'out');
  }
  if (m.state !== 'on') await during(new Promise<void>((r) => { m.on('state', () => { if (m.state === 'on') r(); }); }));
  const lab = new Lab(m), compile = (name: string) => NP.compilePackage(NP.parsePackage(text(name)) as object);
  return {
    cable, p: m,
    upload: (name) => lab.start(compile(name)),
    store: (name) => lab.store(compile(name), compile(name).name),
    install: (name) => lab.install(compile(name), lab.wouldReplaceKept),
    uninstall: () => lab.uninstall(),
    setups: (job) => m.run(() => job(m.unit)),
    leave: async () => { await m.disconnect(); },
  };
}
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
async function until(f: () => boolean, ms = 60_000) {
  const end = performance.now() + ms;
  while (!f()) {
    if (performance.now() > end) throw new Error(`not after ${ms} ms: ${f}`);
    await pause(5);
  }
}
type Side = 'old' | 'new';
const open = (side: Side, cable: Cable) => (side === 'old' ? openOld(cable) : openNew(cable));

/** What a page shows. */
const shown = (p: any) => ({
  values: Object.fromEntries(PARAMS.filter((x) => x.kind !== 'action').map((x) => [x.id, [p.value(x.id), p.reason(x.id)]])),
  at: [p.program, p.pick, p.kit, p.programName(p.pick), p.lab?.name ?? null, p.installed, p.needsRepair, p.pending, p.leftOver, p.hasBackup, p.elsewhere, p.user, p.busy],
  displaced: p.displaced && [p.displaced.kept, p.displaced.belongs, p.displaced.complete, p.displaced.broken],
  lfo: [1, 2].map((n) => [p.lfoTarget(n).label, p.lfoTarget(n).param?.id ?? null]), display: p.display?.text,
});
const relative = (sent: Cable['sent']) => sent.map((s) => ({ hex: s.hex, at: Math.round(1000 * (s.at - (sent[0]?.at ?? 0))) / 1000 }));

async function visit(side: Side, job: (page: Page) => Promise<unknown>, faults: Faults = {}, eeprom = freshEeprom()) {
  pretendTime();
  const cable = new Cable({ eeprom });
  await pass(2000);
  cable.mark();
  const page = await open(side, cable);
  const hello = relative(cable.sent);
  cable.mark(faults);
  const answer = await during(job(page), 3_600_000);
  await pass(1000);
  const out = { hello, sent: cable.sent, shown: shown(page.p), answer: JSON.parse(JSON.stringify(answer ?? null)), kept: [...storage.map].filter(([k]) => k !== 'virtualizer-303.ports').sort() };
  cable.mark();
  await during(page.leave());
  await pass(500);
  const end = { bye: cable.sent.map((s) => s.hex), eeprom: cable.eeprom, ram: [...cable.ram], coefs: cable.coefs };
  cable.close();
  return { ...out, ...end };
}

async function both(name: string, job: (page: Page) => Promise<unknown>, at: number[] = []) {
  let messages = 0;
  for (const faults of [{}, ...at.flatMap((n) => (['lost', 'late', 'unheard'] as Fault[]).map((f) => ({ [n]: f }) as Faults))]) {
    fresh();
    const a = await visit('old', job, faults);
    fresh();
    const b = await visit('new', job, faults), say = `${name} ${JSON.stringify(faults)}`;
    expect(b.hello, say).toEqual(a.hello);
    expect(b.sent, say).toEqual(a.sent);
    expect(b, say).toEqual(a);
    messages += a.sent.length;
  }
  return messages;
}

describe.skipIf(!OLD)('a visit, old page beside new', () => {
  it('connecting, and looking on for ten seconds', async () => {
    expect(await both('look', () => pause(10_000), [1, 5, 60])).toBeGreaterThan(300);
  }, 120_000);

  it('hands on the controls: at a bearable rate, the last value always', () => both('controls', async ({ p }) => {
    for (let v = 0; v < 128; v += 1) {
      p.set('cutoff', v); p.set('tempo', v);
      if (v % 3 === 0) p.set('resonance', v);
      await pause(4);
    }
    await pause(600);
    for (const [id, v] of [['waveform', 127], ['delaySync', 40], ['delayTime', 5], ['lfo1Target', 40], ['lfo1Depth', 33], ['osc2Mix', 90]] as const) { p.set(id, v); await pause(50); }
    p.toggleRun(); await pause(900); p.toggleRun(); await pause(500);
    await p.setProgram(4); p.set('max606.kick.level', 100); p.set('cutoff', 3); await pause(400);
    await p.setProgram(8); p.set('808s.kick.tune', 100); await pause(400);
    p.set('drumBox', 0); await pause(500);
    return p.modulation('606.kick.decay');
  }, [2, 9]), 120_000);

  it('notes, pads, the panel\'s keys and the wheel', () => both('hands', async ({ p }) => {
    p.noteOn(45, 90); await pause(60); p.noteOn(47, 110); p.noteOff(45); await pause(60); p.noteOff(47);
    await p.setProgram(2);
    for (const n of [36, 38, 42, 46, 56]) { p.noteOn(n, 100, 'drum'); await pause(7); }
    await p.setProgram(1);
    for (const key of ['EQ LO', 'EDIT B', 'EFFECT', 'VARIATION', 'ENGINE L']) { await p.pressKey(key); await pause(300); }
    void p.turnWheel(1); void p.turnWheel(2); void p.turnWheel(-1); await pause(500);
    await p.setProgram(5);                       // there is none
    p.allNotesOff();
    p.noteOn(50, 100);                           // still held when the page lets go
  }, [3, 11]), 120_000);

  it('a MIDI clock from another device: the unit follows it, and the page says so', () => both('clock', async ({ p, cable }) => {
    p.toggleRun(); await pause(500);
    const seen = [];
    for (let i = 0; i < 200; i++) { cable.unit.send([0xF8]); await pause(20); if (i % 50 === 40) seen.push([p.sound.clock, p.value('tempo'), p.sound.running]); }
    expect(seen.some((x) => x[0] === 'midi')).toBe(true);
    await pause(1500);
    return [seen, p.sound.clock];
  }).then((n) => expect(n).toBeGreaterThan(20)), 120_000);

  it('setups saved, listed and loaded while it reads along', () => both('setups', async ({ p, setups }) => {
    p.set('cutoff', 90); await pause(100);
    const out = [await setups((u) => u.setups.save(2)), await setups((u) => u.setups.list({ low: true }))];
    await p.setProgram(3); out.push(await setups((u) => u.setups.load(2)));
    await p.refresh();
    out.push(await setups((u) => u.setups.load(5)));     // empty
    await setups((u) => u.setups.erase(2));
    return out;
  }, [2, 14]), 120_000);

  it('the DSP lab: a program in, played, back; stored; installed, the unit off and on, and out', () => both('lab', async (page) => {
    const { p } = page;
    await page.upload('saw-synth');
    p.noteOn(40, 100); p.noteOff(40); await pause(1000);
    const seen = [shown(p)];
    await p.setProgram(7); await pause(800);
    await page.store('template'); await pause(1000);
    seen.push(shown(p));
    await p.setProgram(0);
    await page.install('saw-synth'); await pause(500);
    seen.push(shown(p));
    await page.uninstall(); await pause(500);
    return seen;
  }, [40, 250, 420]), 600_000);

  it('a visit after the other page: ports, names, a job that broke off, a program that still runs', async () => {
    const eepromOf = (hex: string) => Uint8Array.from(hex.match(/../g) as string[], (x) => parseInt(x, 16));
    for (const [what, dead] of [['upload', 70], ['upload', 180], ['store', 60], ['store', 90], ['install', 70], ['install', 290]] as const) {
      /** one page breaks a job off for good (its tab is closed), the other comes next */
      const story = async (first: Side, second: Side) => {
        fresh();
        const a = await visit(first, (page) => page[what]('saw-synth'), { dead });
        const kept = a.kept;
        Object.defineProperty(navigator, 'locks', { value: new FakeLocks(), configurable: true });
        const b = await visit(second, async ({ p }) => { await pause(1500); return shown(p); }, {}, eepromOf(a.eeprom));
        const ports = JSON.parse(storage.map.get('virtualizer-303.ports') ?? 'null');
        expect(b.ram[0x53], 'the unit was off meanwhile, so it plays a program of its own').not.toBe(0xFF);
        return { kept, answer: b.answer, left: b.kept, ports, sent: b.sent };
      };
      const want = await story('old', 'old'), RUNNING = 'virtualizer-303.dsp.running';
      // The one thing that is better now: the old page goes by the note that a program was sent, and says that it runs. The new one looks at what the unit's
      // display bytes say, which it reads anyway, and drops the note.
      const looked = { ...want, answer: { ...want.answer, at: want.answer.at.map((x: unknown, i: number) => (i === 4 ? null : x)) }, left: want.left.filter(([k]) => k !== RUNNING) };
      expect(want.kept.length, what).toBeGreaterThan(0);
      for (const [x, y] of [['old', 'new'], ['new', 'old'], ['new', 'new']] as const) expect(await story(x, y), `${what} ${dead}: ${x}, then ${y}`).toEqual(y === 'new' ? looked : want);
    }
  }, 600_000);
});

describe.skipIf(!OLD)('names and files of setups', () => {
  it('either page reads and writes the other\'s', async () => {
    // the old page keeps this inside its view: only its reader is given out, and the view is used as it is, on a unit of its own
    const { readSetupFile: oldRead } = await old('ui/views/setups.js');
    pretendTime();
    const cable = new Cable();
    await pass(2000);
    const page = await openNew(cable), m = page.p as Model, slots = new SetupSlots(m);
    slots.show(true);
    for (const n of [0, 3, 5]) {
      m.set('cutoff', 20 * n);
      await during(pause(100));
      await during(slots.save(n));
    }
    await during(until(() => filled(slots.list?.[5])));
    slots.rename(3, 'Bässe <b>3</b>');
    slots.rename(5, ' five ');
    const one = slots.file(3) as string, all = slots.fileOfAll();
    for (const t of [one, all]) expect(JSON.stringify(oldRead(t))).toBe(JSON.stringify(readSetupFile(t)));
    expect(readSetupFile(all).map((x) => [x.slot, x.name])).toEqual([[0, ''], [3, 'Bässe <b>3</b>'], [5, 'five']]);
    for (const bad of ['', '{}', '{"format":"virtualizer-303/setup","bytes":"d5"}', all.replace('"slot": 3', '"slot": 5'), one.replace('d5', 'd6')]) {
      const said = (read: (t: string) => unknown) => { try { read(bad); return 'read'; } catch (e) { return (e as Error).message; } };
      expect(said(readSetupFile)).toBe(said(oldRead));
    }
    // the old view, with what the new one named
    const app: any = { ...m, unit: m.unit, state: 'on', busy: false, installed: false, demo: null, features: m.features, addEventListener: () => {}, run: (j: () => unknown) => j(), programName: () => '' };
    const { build } = await old('ui/views/setups.js');
    const view = build(app);
    view.show(true);
    await during(until(() => view.el.querySelectorAll('input.slot-name').length === 3));
    const fields = [...view.el.querySelectorAll('input.slot-name')] as HTMLInputElement[];
    expect(fields.map((x) => x.value)).toEqual(['', 'Bässe <b>3</b>', 'five']);
    fields[0].value = 'zero, by the old page';
    fields[0].dispatchEvent(new Event('change'));
    expect(slots.name(0)).toBe('zero, by the old page');
    expect([setupFile(slots.list![3]), setupsFile(slots.list!.filter(filled)).includes('zero')]).toEqual([one, true]);
    expect(names.get(6, slots.list![5].bytes)).toBe('five');
    await during(page.leave());
    cable.close();
  });
});

describe.skipIf(!OLD)('the unit with its original firmware', () => {
  it('backup, who is there and restore: the same messages, whole, cut off and silent', async () => {
    const O = await old('stock.js');
    for (const trouble of ['none', 'cut', 'silent'] as const) for (const chip of ['original', '3.03'] as const) {
      pretendTime();
      const say = `${trouble} ${chip}`, heard = { old: [] as string[], new: [] as string[] };
      const spy = (unit: any, to: string[]) => {
        const send = unit.send.bind(unit);
        unit.send = (b: Uint8Array) => { to.push(`${performance.now()} ${[...b].slice(0, 12)} ${b.length}`); send(b); };
      };
      // the old way, as its view does it (js/ui/views/install.js)
      const a = Object.assign(new O.StockDemo(), { trouble, chip });
      spy(a, heard.old);
      const dump = await during(O.ask(a, O.DUMP, O.isDump, 4000) as Promise<Uint8Array | null>);
      const problem = dump && O.dumpProblem(dump);
      const was = dump && !problem ? { is: 'saved', bytes: [...dump] } : dump ? { is: 'bad', problem } : { is: 'none', who: await during(O.whoIsThere(a)) };
      const who = await during(O.whoIsThere(a));

      pretendTime();
      const side = new StockSide(new Model());
      side.startDemo();
      Object.assign(side.demo!, { trouble, chip });
      spy(side.demo, heard.new);
      const r = await during(side.backup());
      expect(r?.is === 'saved' ? { is: 'saved', bytes: [...r.bytes] } : r, say).toEqual(was);
      expect(await during(side.who()), say).toEqual(who);
      expect(heard.new, say).toEqual(heard.old);
      if (r?.is === 'saved') {
        expect([r.name, r.channel]).toEqual(['demo-not-for-a-real-unit-2026-12-28.syx', 1]);
        expect(await during(side.restore(r.bytes))).toBe('sent');
        expect([...side.demo!.restored!]).toEqual([...O.unpack(dump).slice(0, 1024)]);
        side.stopDemo();
        expect(await during(side.restore(r.bytes))).toBe('for-the-demo-only');
      }
    }
  });

  it('a real one, over ports of its own: only the owner\'s step, no ping before it', async () => {
    const O = await old('stock.js');
    pretendTime();
    const cable = new Cable();                    // (its chip is ours: it gives no dump)
    await pass(2000);
    cable.mark();
    const port = await during((await old('webmidi.js')).openPort(cable.input, cable.output) as Promise<any>);
    expect(await during(O.ask(port, O.DUMP, O.isDump, 4000))).toBeNull();
    const who = await during(O.whoIsThere(port)), want = relative(cable.sent);
    port.close();
    cable.mark();
    const m = new Model({ midi: async () => cable.access as never }), side = new StockSide(m, async () => cable.access as never);
    expect(side.cannot).toBe('no-midi');
    await during(side.allow());
    expect(side.cannot).toBe('no-ports');
    await side.ports!.choose('input', 'in');
    await side.ports!.choose('output', 'out');
    await pass(3000);
    expect(cable.sent).toEqual([]);
    const job = side.backup();
    expect(await during(m.connectMidi())).toBe(false);      // not while it talks to the unit
    expect(await during(job)).toEqual({ is: 'none', who });
    expect(relative(cable.sent)).toEqual(want);
    cable.close();
  });
});
