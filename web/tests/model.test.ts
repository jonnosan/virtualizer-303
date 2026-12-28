// @vitest-environment happy-dom
/**
 * What the page does since version 6 and did not do before: a MIDI interface that goes and comes back, another port, a unit that is switched on later, a tab
 * that nobody looks at. On the real firmware, emulated, on pretend time. (That everything else is as it was: tests/golden.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compilePackage } from '../src/dsp/package';
import { Lab } from '../src/lab';
import { Model } from '../src/model';
import { Cable, type Faults } from './cable';
import { FakeLocks, during, fakeStorage, file, pass, pretendTime } from './pretend';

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
const look = (on: boolean) => {
  hidden = !on;
  document.dispatchEvent(new Event('visibilitychange'));
};
const PING = 'f00020327f074800f7';
const hexes = (c: Cable) => c.sent.map((s) => s.hex);
const channel = (c: Cable) => hexes(c).filter((h) => !h.startsWith('f0'));

/** The page beside a unit; the ports are chosen. */
async function page(o: ConstructorParameters<typeof Cable>[0] = {}, faults: Faults = {}, wait = true) {
  const cable = new Cable(o);
  await pass(2000);
  cable.mark(faults);
  const m = new Model({ midi: async () => cable.access as never });
  models.push({ m, cable });
  await m.connectMidi();
  await m.link.ports!.choose('input', 'in');
  await m.link.ports!.choose('output', 'out');
  if (wait) await reaches(m, 'on');
  return { m, cable, lab: new Lab(m) };
}
const reaches = (m: Model, state: Model['state']) => during(m.state === state ? Promise.resolve() : new Promise<void>((r) => { m.on('state', () => { if (m.state === state) r(); }); }), 120_000);
const saw = () => compilePackage(JSON.parse(new TextDecoder().decode(file('assets/programs/saw-synth.json'))));

it('the interface is unplugged and comes back: a ping first, the note that hung is ended, and the page goes on', async () => {
  const { m, cable } = await page();
  m.noteOn(45, 100);
  await pass(300);
  cable.mark();
  cable.plug(false);
  await pass(5000);
  expect([m.state, m.unit?.linked, m.link.words, cable.sent.length]).toEqual(['on', false, 'Interface: unplugged', 0]);
  expect([m.noteOn(47, 100), m.toast]).toEqual([false, { text: 'The unit does not answer.', bad: true }]);
  m.set('cutoff', 3);
  cable.plug(true);
  await pass(4000);
  expect(hexes(cable)[0]).toBe(PING);
  expect(channel(cable)).toEqual(['802d00']);               // and nothing of what was tried meanwhile
  expect(m.unit?.linked).toBe(true);
  m.set('cutoff', 100);
  await pass(1000);
  expect(m.sound?.values.cutoff).toBe(100);
});

it('the unit was switched off meanwhile: its drum controls are at their defaults again, and the page knows', async () => {
  const { m, cable } = await page();
  await during(m.setProgram(2));
  m.set('808.kick.level', 100);
  await pass(1000);
  expect(m.value('808.kick.level')).toBe(100);
  cable.plug(false);
  cable.unit.powerCycle();
  await pass(3000);
  cable.plug(true);
  await pass(4000);
  expect([m.program, m.value('808.kick.level')]).toEqual([0, 64]);
});

describe('unplugged in the middle of an upload: the job goes no further, also when the port is back at once; the setups are put right from the browser', () => {
  // one test for each place and gap: together they take most of a minute, on a slower machine several
  it.each([0, 700, 30_000].flatMap((gap) => ['Writing the program', 'Setting the starting values', 'Putting the setups back'].map((at) => [at, gap] as const)))('%s, back after %i ms', async (at, gap) => {
    const { m, cable, lab } = await page();
    await during(m.unit!.setups.save(3));
    const before = cable.eeprom;
    const job = lab.start(saw());
    await during(new Promise<void>((r) => { m.on('notice', () => { if (lab.progress?.text === at && lab.progress.share > 0) r(); }); }));
    await pass(400);
    cable.mark();
    cable.plug(false);
    if (gap) await pass(gap);
    cable.plug(true);
    expect(await during(job), at).toBe(false);
    expect(m.toast?.bad).toBe(true);
    const writes = hexes(cable).filter((h) => h.startsWith('f00020327f074802') || h.startsWith('f00020327f074805'));
    expect(writes, `${at}, ${gap}: written after the break`).toEqual([]);
    await pass(5000);
    expect([m.state, m.busy, m.needsRepair, m.pending?.belongs, m.pending?.program], at).toEqual(['on', false, true, true, 'Saw synth']);
    expect(await during(lab.repair())).toBe(true);
    expect(cable.eeprom, at).toBe(before);
    expect([m.needsRepair, storage.map.has('virtualizer-303.dsp.pending')]).toEqual([false, false]);
    if (m.lab) await during(lab.back());
    expect(m.lab).toBeNull();
    m.stop();
  });
});

it('a long job: no second one, no other port, no disconnecting, and no polling into it', async () => {
  const { m, cable, lab } = await page();
  const job = lab.start(saw());
  await pass(8000);
  expect([m.busy, m.link.holds]).toEqual([true, 'uploading a program']);
  cable.mark();
  expect(await lab.start(saw())).toBe(false);
  await during(m.setProgram(2));
  await during(m.pressKey('STORE'));
  expect(m.toast).toEqual({ text: 'Not now: uploading a program. Wait until that has ended.', bad: true });
  expect(channel(cable)).toEqual([]);
  expect(await m.disconnect()).toBe(false);
  await m.link.ports!.choose('output', null);
  expect(m.link.ports!.chosen.output?.id).toBe('out');
  await pass(3000);
  expect(hexes(cable).filter((h) => h.startsWith('f00020327f074801003f'))).toEqual([]);       // the display
  expect(await during(job)).toBe(true);
  expect([m.lab?.name, m.loader.runs]).toEqual(['Saw synth', { is: 'ours', id: 'Saw synth', name: 'Saw synth' }]);
  await during(lab.back());
  expect(m.loader.runs).toEqual({ is: 'stock' });
});

it('another port is chosen: the note on the unit that is left is ended there, and the other is asked from the beginning', async () => {
  const { m, cable } = await page();
  const second: string[] = [];
  const other = Object.assign(new EventTarget(), { id: 'out2', name: 'Other', state: 'connected', connection: 'closed', open: async () => {}, send: (b: Uint8Array) => second.push([...b].map((x) => x.toString(16).padStart(2, '0')).join('')) });
  (cable.access.outputs as Map<string, unknown>).set('out2', other);
  m.noteOn(45, 100);
  await pass(300);
  cable.mark();
  await m.link.ports!.choose('output', 'out2');
  expect(channel(cable)).toEqual(['802d00']);
  await pass(3000);
  expect(cable.sent.filter((s) => s.at > 50)).toEqual([]);
  expect([m.state, m.unit, m.failure?.title]).toEqual(['silent', null, 'No answer from the unit']);
  expect(new Set(second)).toEqual(new Set([PING]));
  await m.link.ports!.choose('output', 'out');
  await reaches(m, 'on');
  expect(m.failure).toBeNull();
});

it('a unit that is switched on later is found by itself; until then nothing but a ping goes out', async () => {
  const { m, cable } = await page({}, { dead: 1 }, false);
  await pass(20_000);
  expect([m.state, m.failure?.title]).toEqual(['silent', 'No answer from the unit']);
  expect(new Set(hexes(cable))).toEqual(new Set([PING]));
  const n = cable.sent.length;
  look(false);
  await pass(20_000);
  expect(cable.sent.length - n).toBeLessThan(4);            // nobody looks
  look(true);
  cable.mark();
  await reaches(m, 'on');
  expect(m.sound?.program).toBe(0);
});

it('another firmware: it is asked who it is, and hears nothing else', async () => {
  const cable = new Cable();
  await pass(2000);
  const send = cable.unit.send.bind(cable.unit), said = cable.unit as unknown as { said(m: Uint8Array): void };
  cable.unit.send = (b) => {
    if (b[0] === 0xf0 && b[7] === 0) setTimeout(() => said.said(Uint8Array.of(0xf0, 0, 0x20, 0x32, 0, 7, 8, 0x40, 3, 2, 1, 0, 0xf7)), 5);
    else send(b);
  };
  const m = new Model({ midi: async () => cable.access as never });
  models.push({ m, cable });
  await m.connectMidi();
  await m.link.ports!.choose('input', 'in');
  await m.link.ports!.choose('output', 'out');
  await pass(10_000);
  expect([m.state, m.failure?.title, m.unit]).toEqual(['silent', 'This unit has another firmware', null]);
  expect(hexes(cable)).toEqual([PING]);
});

it('a tab that nobody looks at: no display is read, the sound twice a minute, and a unit that was off and on is noticed', async () => {
  const { m, cable } = await page();
  await during(m.setProgram(2));
  m.set('808.kick.level', 100);
  await pass(70_000);
  look(false);
  await pass(2000);
  cable.mark();
  await pass(120_000);
  const reads = hexes(cable);
  expect(reads.filter((h) => h.startsWith('f00020327f074801003f'))).toEqual([]);
  expect(reads.length).toBeLessThanOrEqual(25);
  expect(reads.length).toBeGreaterThanOrEqual(15);
  cable.unit.powerCycle();
  await pass(45_000);
  expect(m.value('808.kick.level')).toBe(64);
  look(true);
  cable.mark();
  await pass(100);
  expect(hexes(cable).some((h) => h.startsWith('f00020327f074801003f'))).toBe(true);
});

it('a tab with the page as it was before version 6 has the unit: this one waits, says so, and goes on when it lets go', async () => {
  let letGo = () => {};
  void locks.request('virtualizer-303.unit.Interface', () => new Promise<void>((r) => { letGo = r; }));
  const { m, cable } = await page({}, {}, false);
  await pass(5000);
  expect([m.state, m.failure?.title, cable.sent.length]).toEqual(['silent', 'Another tab is using this unit', 0]);
  letGo();
  await reaches(m, 'on');
  // and the other way round: the old page asks for the same lock, and gets it only once this one has let go
  const free = () => locks.request('virtualizer-303.unit.Interface', { ifAvailable: true }, (l: unknown) => !!l);
  expect(await free()).toBe(false);
  await during(m.disconnect());
  await pass(10);
  expect(await free()).toBe(true);
});

it('letting go: notes are ended when the page disconnects and when its tab closes', async () => {
  for (const leave of [(m: Model) => m.disconnect(), async (m: Model) => m.stop()]) {
    const { m, cable } = await page();
    m.noteOn(45, 100);
    m.noteOn(50, 100);
    await pass(200);
    cable.mark();
    await during<unknown>(leave(m));
    await pass(200);
    expect(channel(cable)).toEqual(['802d00', '803200']);
    expect([m.state, m.unit, m.link.mode]).toEqual(['none', null, 'none']);
    cable.mark();
    await pass(5000);
    expect(cable.sent).toEqual([]);
  }
});
