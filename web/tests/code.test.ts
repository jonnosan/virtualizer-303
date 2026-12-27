/** What the Sound code tab and the Firmware tab hold outside of their views. The views themselves are tried in Chrome (app.py). */
import { Asking } from 'jtx-panel-kit/core/asking';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Draft, LabCode, nameInUnit, programOf } from '../src/code';
import { mindOldAddresses, TABS } from '../src/addresses';
import { Fitting } from '../src/fitting';
import { Lab } from '../src/lab';
import { Model } from '../src/model';
import { StockSide } from '../src/stockside';
import { during, fakeStorage, pass, pretendTime } from './pretend';

beforeEach(() => {
  pretendTime();
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
});
afterEach(() => void vi.unstubAllGlobals());

it('the examples are there, in their order, and all of them can be sent and stored', async () => {
  const m = new Model(), lab = new Lab(m), code = new LabCode(m, lab, new Asking(() => {}));
  vi.useRealTimers();
  await code.examples();
  const { programs } = code.device;
  expect(programs.map((p) => p.name)).toEqual(['mono101 bass', 'mono101 lead', 'mono101 squelch', 'Saw synth', 'Stereo tremolo', 'Template']);
  for (const p of programs) expect([p.name, p.compiled.errors, code.warnings(p.compiled), lab.unfit(p.compiled)]).toEqual([p.name, [], [], '']);
  expect(code.draft.name).toBe('mono101 bass');
  expect([code.why('load'), code.why('back'), code.running]).toEqual(['Connect a unit, or the demo unit, first.', 'Connect a unit, or the demo unit, first.', null]);
});

it('the editor checks when the hand rests, says what is wrong and where, and keeps a file that has faults', async () => {
  const d = new Draft(() => {});
  d.take({ format: 'virtualizer-303/dsp-program', version: 1, name: 'Mine', source: 'sack c(1d)', author: 7 });
  expect(d.program).toBeNull();
  expect(d.errors.some((e) => e.line === 1)).toBe(true);
  expect([d.name, d.source, JSON.parse(d.data)]).toEqual(['Mine', 'sack c(1d)', { author: 7 }]);
  d.edit({ data: '{' });
  expect([d.changed, d.dataError]).toEqual([true, '']);
  await pass(300);
  expect(d.errors[0].message).toMatch(/^Values and controls: /);
  expect(d.save()).toBeNull();
  d.edit({ data: '{ "words": [] }' });
  d.check();
  expect(d.errors[0].message).toContain('the field "words" does not belong here');
  d.edit({ data: '{}', name: 'Été 1998 long' });
  expect(JSON.parse(d.save()?.bytes ?? '')).toMatchObject({ name: 'Été 1998 long', source: 'sack c(1d)' });
  expect([d.changed, nameInUnit(d.compiled)]).toEqual([false, 'ETE 1998']);
  expect(programOf('x', { ...({} as Parameters<typeof programOf>[1]) }).compiled.errors.length).toBeGreaterThan(0);
});

it('the steps to 3.03 wait for their owner, and a reload keeps them, but not those of the make-believe unit', async () => {
  const m = new Model(), stock = new StockSide(m), f = new Fitting(m, stock);
  expect(f.walk.next()).toBe(true);
  expect(f.walk.next()).toBe(false);
  f.tick('risk', true);
  expect(f.walk.next()).toBe(true);
  const after = new Fitting(m, new StockSide(m));
  expect([after.way, after.practice, after.walk.at]).toEqual(['on', false, 'own']);
  after.show('on');
  expect(after.walk.at).toBe('own');
  after.show('off');
  expect([after.way, after.walk.at]).toEqual(['off', 'choose']);

  f.begin('on', true);
  for (const id of ['risk', 'own', 'burned', 'fitted']) f.tick(id, true);
  await during(f.ask());
  expect(f.result('check')?.lines[0]).toBe('Firmware 3.03 answers.');
  f.tick('fitted', false);
  await during(f.ask());
  expect(f.result('check')?.lines[0]).toBe('The original firmware answers.');
  f.choose('x.syx', new Uint8Array(3));
  expect([f.backup, f.result('presets')?.is]).toEqual([null, 'bad']);
});

it('an address of the page before version 6 leads to its tab', () => {
  const heard: (() => void)[] = [], location = { hash: '#INSTALL' };
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', { replaceState: (_a: unknown, _b: unknown, to: string) => { location.hash = to; } });
  vi.stubGlobal('addEventListener', (_: string, fn: () => void) => heard.push(fn));
  mindOldAddresses();
  expect(location.hash).toBe('#firmware');
  location.hash = '#midi';
  heard[0]();
  expect(location.hash).toBe('#log');
  for (const tab of ['play', 'drums', 'sequencer', 'modulation', 'setups', 'lab', 'help']) expect(TABS.some((t) => t.id === tab)).toBe(true);
});
