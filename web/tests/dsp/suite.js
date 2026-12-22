// @ts-check
/** Browser half of the DSP tests; test_dsp.py runs it. Each test throws when it fails. */
import { AsmError, assemble, disassembleProgram, disassembleWord, encodeWord, fromBytes, toBytes } from '../../js/dsp/asm.js';
import { checkProgram, surelyRead } from '../../js/dsp/check.js';
import { FULL, formatValue, fraction, toWord } from '../../js/dsp/coef.js';
import { LIVE_SLOTS, POWER_ON, POWER_ON_SLOTS, firmwarePitch } from '../../js/dsp/firmware.js';
import { OPS } from '../../js/dsp/optable.js';
import { addReads, compilePackage, controlPosition, controlValue, controlWord, firmwareEffects, newPackage, noteWrites, packageToJson, parsePackage, powerOnDifferences } from '../../js/dsp/package.js';
import { discardStore, displacedPackage, lookAtStore, pendingStore, putBackStored, readStoredPackage, removeStored, storeProgram, storedForm } from '../../js/dsp/store.js';
import * as U from '../../js/dsp/upload.js';
import { createDemoPort } from '../../js/demo/demo.js';
import { DspChip } from '../../js/demo/dsp.js';
import { Machine } from '../../js/demo/machine.js';
import { Unit } from '../../js/unit.js';
import * as wire from '../../js/wire.js';
import { setupFromRam } from '../../js/setup.js';
import * as S from '../../js/stored.js';
import { FakeStore, FakeUnit } from './fake-unit.js';

/** @type {{name: string, fn: (g: any) => any}[]} */
const TESTS = [];
const test = (/** @type {string} */ name, /** @type {(g: any) => any} */ fn) => TESTS.push({ name, fn });
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const eq = (/** @type {any} */ a, /** @type {any} */ b, what = '') => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${what} got ${x?.slice(0, 300)}, expected ${y?.slice(0, 300)}`);
};
const ok = (/** @type {any} */ v, /** @type {string} */ what) => { if (!v) throw new Error(what); };
const same = (/** @type {Uint8Array} */ a, /** @type {Uint8Array} */ b, /** @type {string} */ what) => eq(Array.from(a), Array.from(b), what);
/** @param {() => any} fn @param {RegExp} rx */
const throws = (fn, rx) => {
  try { fn(); } catch (e) { ok(rx.test(/** @type {Error} */ (e).message), `message was: ${/** @type {Error} */ (e).message}`); return e; }
  throw new Error(`nothing thrown, expected ${rx}`);
};
/** @param {Promise<any>} p @param {string} code */
const fails = async (p, code) => {
  let e;
  try { await p; } catch (x) { e = /** @type {any} */ (x); }
  ok(e, `nothing thrown, expected ${code}`);
  eq(e.code, code, e.message);
  return e;
};
const codes = (/** @type {any[]} */ list) => [...new Set(list.map((x) => x.code))];
const SETUP = 'st0 diri plri diro plro sel m=2\nst1 movm\n';
const END = '\nbioz @end\nlacc c(ff)\nlcaa\nlpc c*\nend: idle\n';
const prog = (/** @type {string} */ body) => SETUP + body + END;
const check = (/** @type {string} */ src) => { const a = assemble(src); return checkProgram(a.words, a.lines); };

// ---- assembler
test('golden programs: words, disassembly and back', (g) => {
  ok(g.programs.length >= 7, 'no golden programs');
  for (const p of g.programs) {
    const words = p.words.map((/** @type {string} */ w) => parseInt(w, 16));
    eq(disassembleProgram(words).trimEnd().split('\n').map((x) => x.trimEnd()), p.text, p.name);
    eq(assemble(p.text.join('\n')).words, words, p.name);
    if (p.source) eq(assemble(p.source).words, words, `${p.name} source`);
  }
});
test('random words disassemble like the Python version, and assemble back', (g) => {
  for (const [w, text] of g.random) {
    const n = parseInt(w, 16);
    eq(disassembleWord(n), text);
    eq(encodeWord(text), n, text);
  }
});
test('every instruction of the table assembles', () => {
  eq(OPS.length, 130);
  for (const o of OPS) {
    const text = o.text.replace(/%d/g, 'd(12)').replace(/%c/g, o.text.includes('%d') ? 'c*+' : 'c(34)').replace('%i', '5a');
    eq(disassembleWord(encodeWord(text)), text);
  }
});
test('labels, case, spacing, comments', () => {
  eq(assemble('top: lacc c(10)\n b @end # x\n# only a comment\nend:\nidle').words, assemble('lacc c(10)\nb 02\nidle').words);
  eq(encodeWord('MAC  D( 0C ) , C*+ ;SFMO 4'), encodeWord('mac d(0c),c*+ ; sfmo 4'));
});
test('errors name the line and the reason', () => {
  const e = /** @type {AsmError} */ (throws(() => assemble('nop\nfrobnicate c(10)\nlacc c(1)\nb @x\nlacc c(10) ; add c(11),a\nadd d(01),c(02)\nst0 foo'), /line 2: unknown instruction/));
  eq(e.problems.map((p) => p.line), [2, 3, 4, 5, 6, 7]);
  ok(/lacc is written lacc c\(xx\)/.test(e.message), e.message);
  ok(/no label "x"/.test(e.message), e.message);
  ok(/two arithmetic/.test(e.message), e.message);
  ok(/only one operand can have an address/.test(e.message), e.message);
  throws(() => assemble('lacc c(10) ; sacc c(11)'), /share one c operand/);
  throws(() => assemble('a: nop\na: nop'), /line 2: label "a" is already used/);
  throws(() => assemble('nop ; idle'), /takes the whole word|unknown/);
});
test('bytes', () => {
  const b = toBytes([0x0288A2, 0x20], 3);
  eq(Array.from(b), [2, 0x88, 0xA2, 0, 0, 0x20, 0, 0, 0]);
  eq(fromBytes(b), [0x0288A2, 0x20, 0]);
});

// ---- the check
test('the firmware\'s own programs pass the check, with the slots the firmware build finds', (g) => {
  for (const p of g.programs.filter((/** @type {any} */ x) => x.reads)) {
    const r = checkProgram(p.words.map((/** @type {string} */ w) => parseInt(w, 16)));
    eq(r.errors, [], p.name);
    eq(r.warnings, [], p.name);
    eq(r.reads, p.reads, p.name);
    eq(r.sure, p.reads.filter((/** @type {number} */ s) => r.sure.includes(s)), `${p.name}: surely read`);
    if (!p.name.startsWith('boot')) ok(r.sure.length > 0.9 * p.reads.length, `${p.name}: ${r.sure.length} of ${p.reads.length}`);
  }
});
test('the check finds what stops a unit from answering', () => {
  eq(codes(check(prog('lacc c(10)')).errors), []);
  eq(codes(check(SETUP + 'lacc c(10)\nidle').errors), ['ending']);
  eq(codes(check(prog('lacc c(10)').replace('@end', '03')).errors), ['bioz']);
  eq(codes(check(prog('lacc c(10)').replace('lcaa\n', '')).errors), ['ending']);
  eq(codes(check(prog('x: lacc c(10)\nb @x')).errors), ['loop']);
  eq(codes(check(prog('b @end')).errors), ['branch']);
  eq(codes(check(prog('b 01\nlacc c(10)')).errors), []);
  eq(codes(check(prog('lacc c(ff)')).errors), ['host-slot']);
  eq(codes(check(prog('lcak ff\nmac d(00),c*')).errors), ['host-slot']);
  eq(codes(check(prog('lpc c(10)')).errors), ['host']);
  eq(codes(check(prog('nop\n'.repeat(251))).errors), []);
  throws(() => check(prog('nop\n'.repeat(252))), /^line 260: the program has 257 instructions/);
  eq(codes(checkProgram([...assemble(SETUP + 'nop\n'.repeat(256)).words, encodeWord('idle')]).errors).includes('too-long'), true);
  eq(codes(check(prog('rptk ff\nnop')).errors), ['too-long']);
  const bad = check(prog('lacc c(10)\nidle')).errors[0];
  eq([bad.code, bad.index, bad.line], ['idle', 1, 4]);
});
test('what the firmware counts as read, by its own rules', () => {
  const sure = (/** @type {string} */ src) => [...surelyRead(assemble(SETUP + src + '\nidle').words.slice(2))];
  eq(sure('lacc c(10)\nsacc c(11)\nmpy c(12),a\nlcak 20\nmac d*+,c*+\nmac d*+,c*'), [0x10, 0x12, 0x20, 0x21]);
  eq(sure('lacc c(10)\nbnz 03\nlacc c(11)\nlacc c(12)'), [0x10], 'nothing behind a branch');
  eq(sure('lcak 20\nrptk 03\nmac d*+,c*+\nlacc c*\nlacc c(11)\nlcak 13\nlacc c*'), [0x11, 0x13], 'no c* after an rptk until the next lcak');
  eq(sure('lcak 20\nlacc c(10)\nlcaa\nlacc c*\nlcak 22\nlacc c*'), [0x10, 0x22], 'nor after an lcaa');
  eq(sure('lacc c*\nlacc c(14)'), [0x14], 'a pointer nobody has set');
  const c = compilePackage(newPackage('T', prog('lacc c(20)\nbnz 04\nlacc c(10)\nnop\nlacc c(11)')));
  ok(c.warnings.some((w) => w.code === 'late' && /c\(10\) c\(11\) only/.test(w.message)), JSON.stringify(c.warnings));
});
test('the check warns about timing and pointers', () => {
  eq(codes(check(prog('lacc c(10)\nmpy c(11),a\nadd c(16),m')).warnings), ['early']);
  eq(codes(check(prog('lacc c(10)\nrde c(20)\nsrbd d(00)')).warnings), ['delay']);
  eq(codes(check(prog('lacc c(10)\nwre d(00),c*\nrptk 0d\nnop\nrde c(20)\nrptk 0d\nnop\nsrbd d(00)')).warnings), []);
  eq(codes(check(prog('lacc c(10)\nlcaa\nmac d(00),c*')).warnings), ['pointer']);
  eq(check(prog('lcak 40\nmac d*+,c*+\nmac d*+,c*+\nlacc c*\nsacc c(50)')).reads, [0x40, 0x41, 0x42]);
  eq(check(prog('lacc c(10)\nsacc c(10)\nsacc c(50)')).states, [0x10]);
  eq(codes(check(prog('lacc c(10)').replace('m=2', 'm=1')).warnings), ['st0']);
});

// ---- values
test('coefficients match the firmware\'s maths', (g) => {
  for (const [kind, value, scale, word] of g.values) eq(toWord(kind, value, scale), word, `${kind} ${value}`);
  eq(toWord('linear', 1), FULL);
  eq(toWord('linear', -1), 0x80000000);
  eq(fraction(0xC0000000), -0.5);
  throws(() => toWord('linear', -1.1), /below -1/);
  throws(() => toWord('constructor', 1), /unknown kind/);
  throws(() => toWord('hz', 0), /above 0/);
  eq([formatValue('hz', 1500), formatValue('decayMs', 30), formatValue('note', 60), formatValue('semitones', -12)], ['1.50 kHz', '30.0 ms', 'C4', '-12.0 semitones']);
});

// ---- packages
const base = () => ({ ...newPackage('Test', prog('lacc c(10)\nadd c(20),a\nadd c(21),a\nsacc c(30)\nlacc c(30)')), coefs: { '0x10': 0.5, 'c(20)': { hz: 800 } },
  controls: [{ id: 'x', slot: '0x21', curve: 'riseMs', min: 0, max: 1000, default: 0 }] });
test('a package compiles', () => {
  const c = compilePackage(base());
  eq(c.errors, []);
  eq([...c.start], [[0x10, 0x40000000], [0x20, toWord('hz', 800)], [0x21, FULL], [0x30, 0]]);
  eq(c.check.states, [0x30]);
  const again = compilePackage(parsePackage(packageToJson(base())));
  eq(again.words, c.words);
  eq(compilePackage({ ...base(), source: undefined, words: c.words.map((w) => w.toString(16).padStart(6, '0')) }).words, c.words);
});
test('package mistakes are explained, never thrown', () => {
  const bad = (/** @type {any} */ change) => codes(compilePackage({ ...base(), ...change }).errors);
  eq(codes(compilePackage(null).errors), ['format', 'name', 'source']);
  for (const x of [[], 5, 'x', { format: 1 }]) ok(compilePackage(x).errors.length, 'accepted junk');
  eq(bad({ version: 2 }), ['version']);
  eq(bad({ name: '' }), ['name']);
  eq(bad({ source: 'nop' }), ['setup', 'empty', 'ending']);
  eq(bad({ source: SETUP + 'lacc c(10)\nidle' }), ['ending']);
  eq(bad({ source: prog('foo') }), ['syntax']);
  eq(bad({ words: ['0288a2', '000020', 'fc4000'] }), ['mismatch']);
  eq(bad({ words: ['zz'] }), ['words']);
  eq(bad({ coefs: { '14': 1 } }), ['coefs']);
  eq(bad({ coefs: { '0x10': { hz: 5, ms: 3 } } }), ['coefs']);
  eq(bad({ controls: [{ id: 'a', slot: '0x20', curve: 'hz', min: 0, max: 5 }] }), ['controls']);
  eq(bad({ controls: [{ id: 'a', slot: '0x20', curve: 'nope' }] }), ['controls']);
  eq(bad({ controls: [{ id: 'a', slot: '0x20' }, { id: 'b', slot: '0x20' }] }), ['controls']);
  eq(bad({ midi: { pich: '0x10' } }), ['midi']);
  eq(codes(compilePackage({ ...base(), coefs: { '0x77': 1 }, extra: 1 }).warnings), ['field', 'unread', 'missing', 'missing-at-power-on']);
});
test('slots the firmware writes and the program does not read are named, and can be added', () => {
  const src = prog('lacc c(10)\nsacd d(00)\nlacc c(12)\nadd c(11),a\nsacc c(12)');
  const c = compilePackage(newPackage('T', src));
  eq(c.missing, LIVE_SLOTS.filter((x) => x !== 0x10 && x !== 0x11));
  ok(/c\(1f\)/.test(c.warnings[0].message), c.warnings[0].message);
  for (const s of [src, src.replace('@end', '09')]) {
    const more = compilePackage(newPackage('T', addReads(addReads(s, c.missing), c.missingAtPowerOn)));
    eq([more.errors, more.warnings, more.missing, more.check.dummies], [[], [], [], [...c.missing, ...c.missingAtPowerOn].sort((a, b) => a - b)]);
    eq([...more.start.keys()], [0x10, 0x11, 0x12], 'no starting values for them');
  }
  eq(addReads('nop', [1]), 'nop');
});
test('control travel', () => {
  const src = prog('lacc c(20)\nadd c(21),a\nadd c(22),a\nadd c(23),a');
  const c = compilePackage({ ...newPackage('T', src), controls: [
    { id: 'hz', slot: '0x20', curve: 'hz', min: 100, max: 10000, default: 1000 }, { id: 'lin', slot: '0x21', min: -1, max: 1, default: 0 },
    { id: 'sw', slot: '0x22', curve: 'switch', off: { hz: 100 }, on: 0.5, default: true }, { id: 'rise', slot: '0x23', curve: 'riseMs', min: 0, max: 1000 }] });
  eq(c.errors, []);
  const [hz, lin, sw, rise] = c.controls;
  eq([controlPosition(hz, 1000), Math.round(controlValue(hz, 0.5))], [0.5, 1000]);
  eq([controlValue(lin, 0), controlValue(lin, 0.75), controlPosition(lin, 0)], [-1, 0.5, 0.5]);
  eq([controlWord(sw, 0), controlWord(sw, 1), c.start.get(0x22)], [toWord('hz', 100), 0x40000000, 0x40000000]);
  eq([controlValue(rise, 0), controlValue(rise, 1), controlWord(rise, 0)], [0, 1000, FULL]);
  for (const k of c.controls) for (const p of [0, 0.3, 0.6, 1]) if (!k.ends) ok(Math.abs(controlPosition(k, controlValue(k, p)) - p) < 1e-9, `${k.id} ${p}`);
});
test('the example packages are clean', async (g) => {
  for (const [name, text] of Object.entries(g.packages)) {
    const c = compilePackage(parsePackage(/** @type {string} */ (text)));
    eq(c.errors, [], name);
    eq(c.warnings, [], name);
    eq(c.firmwareNotes, name !== 'stereo-tremolo.json', name);
    ok(firmwareEffects(c).length > 0, name);
    ok(powerOnDifferences(c).length > 0, name);
    ok(c.controls.every((k) => k.help), name);
  }
});
test('notes for slots of one\'s own', (g) => {
  eq(g.pitch, g.pitch.map((/** @type {number} */ _, /** @type {number} */ n) => firmwarePitch(n)));
  const c = compilePackage({ ...newPackage('T', prog('lacc c(60)\nadd c(61),a\nadd c(62),a\nadd c(63),a')), midi: { pitch: '0x60', gate: '0x61', velocity: '0x62', trigger: ['0x63'] } });
  eq([c.errors, c.firmwareNotes], [[], false]);
  eq(noteWrites(c, { on: true, note: 69, velocity: 100 }).map((w) => [w.slot, w.word]), [[0x60, firmwarePitch(69)], [0x63, FULL], [0x62, 0x64FFFFFF], [0x61, FULL]]);
  eq(noteWrites(c, { on: true, note: 69, velocity: 100, legato: true }).map((w) => w.slot), [0x60, 0x62, 0x61]);
  eq(noteWrites(c, { on: false, note: 69 }), [{ slot: 0x61, word: 0 }]);
});

// ---- upload
const setup = (build = 3) => { const unit = new FakeUnit(build), storage = new FakeStore(); return { unit, storage, o: { storage }, before: unit.ee.slice() }; };
/** @param {any} g */
const saw = (g) => compilePackage(parsePackage(g.packages['saw-synth.json']));

for (const build of [2, 3]) test(`an upload to build ${build} runs the program and leaves the EEPROM as it was`, async (g) => {
  const { unit, storage, o, before } = setup(build);
  const c = saw(g);
  /** @type {string[]} */
  const phases = [];
  let kept = false;
  const r = await U.uploadProgram(unit, c, (p) => {
    if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
    ok(p.done <= p.total, 'progress past its end');
    if (p.phase === 'write' && p.done === 0) kept = U.pendingRepair(o) !== null && unit.eeWritten === 0;
  }, o);
  ok(kept, 'the backup was not stored before the first write');
  eq(r.changed, []);
  same(unit.ee, before, 'EEPROM');
  eq(phases, ['check', 'backup', 'write', 'load', 'values', 'restore', 'done']);
  eq(unit.dsp.words.slice(0, c.words.length), c.words);
  for (const [slot, word] of c.start) if (!c.check.states.includes(slot)) eq(unit.coef[slot], word, slot.toString(16));
  eq(unit.ram[0x79], 0, 'program number');
  eq(U.pendingRepair(o), null);
  eq(U.runningProgram(o), { name: 'Saw synth', prog: 3 });
  ok(storage.map.size === 1, 'left something in the storage');
});
test('a broken connection at any moment never loses the setups', async (g) => {
  const c = saw(g);
  const whole = setup();
  await U.uploadProgram(whole.unit, c, undefined, whole.o);
  const total = whole.unit.calls;
  let repairs = 0;
  for (let at = 1; at < total; at += Math.max(1, Math.floor(total / 60))) {
    const { unit, o, before } = setup();
    unit.dieAt = at;
    const e = await fails(U.uploadProgram(unit, c, undefined, o), 'link');
    unit.dieAt = Infinity;
    eq(e.needsRepair, U.pendingRepair(o) !== null, `at ${at}`);
    if (e.needsRepair) {
      await fails(U.uploadProgram(unit, c, undefined, o), 'pending-backup');
      eq(await U.repair(unit, undefined, o), true);
      repairs++;
    }
    same(unit.ee, before, `EEPROM after a break at ${at}`);
    eq(U.pendingRepair(o), null);
  }
  ok(repairs > 10, `only ${repairs} repairs`);
  const { unit, o } = setup();
  eq(await U.repair(unit, undefined, o), false);
});
test('one lost answer is put right at once', async (g) => {
  const { unit, o, before } = setup();
  const old = unit.poke.bind(unit);
  let n = 0;
  unit.poke = async (s, a, b) => { if (s === 2 && n++ === 7) throw new Error('no answer'); return old(s, a, b); };
  const e = await fails(U.uploadProgram(unit, saw(g), undefined, o), 'link');
  eq(e.needsRepair, false);
  same(unit.ee, before, 'EEPROM');
  eq(U.pendingRepair(o), null);
});
test('a wrong byte is found and written again', async (g) => {
  const { unit, o, before } = setup();
  unit.garbleAt = 3;
  await U.uploadProgram(unit, saw(g), undefined, o);
  eq(unit.dsp.words.slice(0, 3), saw(g).words.slice(0, 3));
  same(unit.ee, before, 'EEPROM');
});
test('cancel puts the setups back and starts nothing', async (g) => {
  const { unit, o, before } = setup();
  const stop = new AbortController();
  await fails(U.uploadProgram(unit, saw(g), (p) => { if (p.phase === 'write' && p.done > 40) stop.abort(); }, { ...o, signal: stop.signal }), 'cancelled');
  same(unit.ee, before, 'EEPROM');
  ok(!unit.log.includes('eeload'), 'loaded');
});
test('refusals change nothing', async (g) => {
  for (const [code, change] of /** @type {[string, (x: any) => any][]} */ ([
    ['wrong-firmware', (x) => { x.unit.id = 'DSP1000P fw 2.00 b0'; }],
    ['no-storage', (x) => { x.storage.full = true; }],
    ['bad-program', (x) => { x.pkg = { ...parsePackage(g.packages['template.json']), source: 'nop' }; }]])) {
    const x = { ...setup(), pkg: /** @type {any} */ (saw(g)) };
    change(x);
    const e = await fails(U.uploadProgram(x.unit, x.pkg, undefined, x.o), code);
    eq([e.needsRepair, x.unit.eeWritten], [false, 0], code);
  }
});
test('a program that takes no values is reported, the setups are back', async (g) => {
  const { unit, o, before } = setup();
  unit.deaf = true;
  const e = await fails(U.uploadProgram(unit, saw(g), undefined, o), 'no-answer');
  same(unit.ee, before, 'EEPROM');
  eq([e.needsRepair, e.programLoaded, unit.ram[0x79], unit.dsp.words.length, U.runningProgram(o)], [false, false, 3, 0, null], 'the firmware\'s program runs again');
  ok(/The 303 is back/.test(e.message), e.message);
  // the same in an installation, and with the way back broken too
  await fails(U.installAtPowerOn(unit, saw(g), undefined, { ...o, confirmed: true }), 'no-answer');
  same(unit.ee, before, 'EEPROM after the installation');
  eq([unit.dsp.words.length, U.installedBackup(o), U.pendingRepair(o)], [0, null, null]);
  unit.programChange = async () => { throw new Error('no answer'); };
  const f = await fails(U.uploadProgram(unit, saw(g), undefined, o), 'no-answer');
  eq([f.programLoaded, U.runningProgram(o)?.name], [true, 'Saw synth'], 'still loaded, and known');
  ok(/still loaded/.test(f.message), f.message);
});
test('a break while removing an installed program loses no setups', async (g) => {
  const c = saw(g);
  const whole = setup();
  await U.installAtPowerOn(whole.unit, c, undefined, { ...whole.o, confirmed: true });
  const from = whole.unit.calls;
  await U.uninstall(whole.unit, undefined, whole.o);
  const total = whole.unit.calls - from;
  let repairs = 0;
  for (let at = 1; at < total; at += 7) {
    const { unit, o, before } = setup();
    await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
    unit.dieAt = unit.calls + at;
    const e = await fails(U.uninstall(unit, undefined, o), 'link');
    unit.dieAt = Infinity;
    eq(e.needsRepair, U.pendingRepair(o) !== null, `at ${at}`);
    if (e.needsRepair) {
      ok(await U.belongs(unit, /** @type {any} */ (U.pendingRepair(o))), `the half-way state is not known at ${at}`);
      eq(await U.repair(unit, undefined, o), true);
      repairs++;
    } else await U.uninstall(unit, undefined, o);
    same(unit.ee, before, `EEPROM after a break at ${at}`);
    eq([U.pendingRepair(o), U.installedBackup(o)], [null, null], `left over at ${at}`);
  }
  ok(repairs > 10, `only ${repairs} repairs`);
});
test('setups do not go into another unit unasked, nor is their only copy dropped', async (g) => {
  const c = saw(g);
  const { unit, o, before } = setup();
  unit.dieAt = 200;
  eq((await fails(U.uploadProgram(unit, c, undefined, o), 'link')).needsRepair, true);
  unit.dieAt = Infinity;
  const other = new FakeUnit();
  other.ee = other.ee.map((x) => x ^ 0x55);
  other.ee[0x3F8] = 0xFF;
  const mine = other.ee.slice();
  await fails(U.repair(other, undefined, o), 'other-unit');
  same(other.ee, mine, 'the other unit');
  eq(await U.repair(unit, undefined, o), true);
  same(unit.ee, before, 'the right one');
  // installed in one unit; the other one asks before it takes these setups, and an installation there before it drops them
  const { backup } = await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  await fails(U.uninstall(other, undefined, o), 'other-unit');
  await fails(U.installAtPowerOn(other, c, undefined, { ...o, confirmed: true }), 'kept-backup');
  same(other.ee, mine, 'the other unit, still');
  eq(U.installedBackup(o), backup, 'the kept one');
  other.dieAt = other.calls + 150;
  await fails(U.installAtPowerOn(other, c, undefined, { ...o, confirmed: true, replaceKept: true }), 'link');
  other.dieAt = Infinity;
  await U.repair(other, undefined, o);
  same(other.ee, mine, 'repaired');
  eq(U.installedBackup(o), backup, 'kept through a failed one');
  await U.uninstall(other, undefined, { ...o, confirmed: true });
  same(other.ee.slice(0, 774), before.slice(0, 774), 'after a yes');
});
test('one tab at a time', async (g) => {
  const { unit, o, before } = setup();
  const c = saw(g);
  let go = () => {};
  const eeload = unit.eeload.bind(unit);
  unit.eeload = async (n) => { await new Promise((resolve) => { go = () => resolve(undefined); }); return eeload(n); };
  const [, late] = await Promise.all([U.uploadProgram(unit, c, undefined, o), (async () => {
    await sleep(100);
    const other = await U.busyElsewhere(o);
    ok(other, 'not seen');
    await fails(U.repair(unit, undefined, o), 'other-tab');
    await fails(/** @type {any} */ (U.discardPending(o)), 'other-tab');
    eq(await U.busyElsewhere({ ...o, lock: 'demo' }), null, 'the demo unit has its own');
    go();
    return other;
  })()]);
  await /** @type {any} */ (late).done;
  eq(await U.busyElsewhere(o), null);
  same(unit.ee, before, 'EEPROM');
});
test('a browser without storage', async (g) => {
  const deny = () => { throw new DOMException('denied', 'SecurityError'); };
  const o = { storage: { getItem: deny, setItem: deny, removeItem: deny } };
  const { unit, o: good, before } = setup();
  try { U.pendingRepair(o); ok(false, 'no error'); } catch (e) { eq(/** @type {any} */ (e).code, 'no-storage'); }
  await fails(U.uploadProgram(unit, saw(g), undefined, o), 'no-storage');
  eq(unit.eeWritten, 0);
  const { backup } = await U.installAtPowerOn(unit, saw(g), undefined, { ...good, confirmed: true });
  eq(await U.uninstall(unit, undefined, { ...o, backup }), { setupsRestored: true }, 'from a file');
  same(unit.ee, before, 'EEPROM');
});
test('back to the firmware\'s program', async (g) => {
  const { unit, o } = setup();
  unit.ram[0x3B] = 2;                                           // Program Change receive off
  await U.uploadProgram(unit, saw(g), undefined, o);
  eq(await U.returnToFirmware(unit, o), { prog: 3, soundKept: true });
  eq([unit.ram[0x79], unit.ram[0x3B], unit.log.includes('romload')], [3, 2, false]);
  unit.ram[0x79] = 0; unit.ram[0x7F] = 90;                      // from program 0, with the live input up
  await U.uploadProgram(unit, saw(g), undefined, o);
  eq(await U.returnToFirmware(unit, o), { prog: 0, soundKept: true });
  eq([unit.ram[0x7F], unit.coef[0x4B]], [90, 90 * 2 ** 24]);
  unit.ram[0x39] = 0;                                           // MIDI off
  await U.uploadProgram(unit, saw(g), undefined, o);
  eq(await U.returnToFirmware(unit, { ...o, prog: 2 }), { prog: 2, soundKept: false });
  eq([unit.ram[0x79], unit.log[unit.log.length - 1]], [2, 'romload']);
  eq(U.runningProgram(o), null);
});
test('FX mode is switched off for a foreign program', async (g) => {
  const { unit, o } = setup();
  unit.ram[0x0A] = 0x93;
  await U.uploadProgram(unit, saw(g), undefined, o);
  eq(unit.ram[0x0A], 0x13);
});
test('install at power-on and remove', async (g) => {
  const { unit, o, before } = setup();
  const c = saw(g);
  await fails(U.installAtPowerOn(unit, c, undefined, o), 'needs-confirm');
  eq(unit.calls, 0);
  const { backup } = await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  eq([unit.ee[0x3F8], await U.isInstalled(unit)], [0xA3, true]);
  same(unit.ee.slice(0, 774), toBytes(c.words, 258), 'program');
  eq(await U.readInstalled(unit), c.words);
  eq(U.pendingRepair(o), null);
  await U.uploadProgram(unit, parsePackage(g.packages['template.json']), undefined, o);      // over it, for a moment
  eq(await U.readInstalled(unit), c.words);
  await U.installAtPowerOn(unit, parsePackage(g.packages['template.json']), undefined, { ...o, confirmed: true });
  eq(U.backupFromText(U.backupToText(backup)), backup);
  eq(await U.uninstall(unit, undefined, o), { setupsRestored: true });
  same(unit.ee, before, 'EEPROM');
  eq(U.installedBackup(o), null);
  // another browser: from a file, or without the setups
  await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  eq(await U.uninstall(unit, undefined, { storage: new FakeStore() }), { setupsRestored: false });
  eq(unit.ee[0x3F8], 0xFF);
  eq(await U.uninstall(unit, undefined, { storage: new FakeStore(), backup }), { setupsRestored: true });
  same(unit.ee, before, 'EEPROM from the file');
  await throws(() => U.backupFromText(U.backupToText(backup).replace(/"bytes": "../, '"bytes": "ab')), /damaged/);
});
test('a break during an installation can be repaired', async (g) => {
  const c = saw(g);
  const whole = setup();
  await U.installAtPowerOn(whole.unit, c, undefined, { ...whole.o, confirmed: true });
  for (let at = 1; at < whole.unit.calls; at += 5) {
    const { unit, o, before } = setup();
    unit.dieAt = at;
    const e = await fails(U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true }), 'link');
    unit.dieAt = Infinity;
    if (e.needsRepair) await U.repair(unit, undefined, o);
    same(unit.ee, before, `EEPROM after a break at ${at}`);
  }
});
test('a write that the chip holds does not spoil what the page sends', async (g) => {
  const { unit } = setup();
  const [reads, bad] = [new Set([0x60, 0x61]), 0x7FFFFFFF];
  const c = compilePackage({ ...newPackage('T', prog('lacc c(60)\nadd c(61),a')), controls: [{ id: 'x', slot: '0x60' }], midi: { pitch: '0x60', gate: '0x61' } });
  ok(c.missing.includes(0x1F), 'a program that does not read all');
  unit.dsp.reads = reads;
  unit.fw(0x1F, bad);
  await U.setControl(unit, c.controls[0], 0.25);
  eq(unit.coef[0x60], 0x20000000, 'a control');
  const p = new U.ProgramPlayer(unit, c);
  unit.fw(0x1F, bad);
  await p.noteOn(57);
  eq([unit.coef[0x60], unit.coef[0x61]], [firmwarePitch(57), FULL], 'a note');
  unit.fw(0x1F, bad);
  await p.noteOff(57);
  eq(unit.coef[0x61], 0, 'its end');
  // the examples leave nothing held, whatever the firmware writes
  for (const [name, text] of Object.entries(g.packages)) {
    const x = compilePackage(parsePackage(/** @type {string} */ (text)));
    eq([x.missing, x.missingAtPowerOn], [[], []], name);
    unit.dsp.reads = new Set(x.check.reads);
    for (const slot of LIVE_SLOTS) { unit.fw(slot, slot); eq(unit.held, null, name); }
  }
});
test('the demo unit holds a write that nobody reads, as the chip does', () => {
  const chip = new DspChip();
  chip.poke(0x20, 5);
  eq(chip.c[0x20], 5, 'without a program');
  chip.load(assemble(prog('lacc c(10)\nlcak 11\nmac d(00),c*')).words);
  eq([...chip.reads], [0x10, 0x11, 0xFF]);
  chip.poke(0x1F, 7);
  chip.poke(0x10, 1);
  chip.poke(0x10, 2);
  eq([chip.c[0x10], chip.c[0x1F]], [2, 0]);
  chip.poke(0x1F, 7);
  chip.poke(0x11, 1);
  eq(chip.c[0x11], 7, 'the held data');
  chip.poke(0x1F, 9);
  eq(chip.hostRead(0x1F), 9, 'read back');
  chip.poke(0x11, 3);
  eq(chip.c[0x11], 3, 'and clear again');
});
test('the list of slots the firmware writes is what the firmware image does', async () => {
  const image = new Uint8Array(await (await fetch(new URL('../../assets/firmware-3.03-plain.bin', import.meta.url))).arrayBuffer());
  const m = new Machine(image);
  m.runMs(600);
  /** @type {Set<number>} */
  const seen = new Set();
  m.board.dsp.onwrite = (slot) => seen.add(slot);
  const send = (/** @type {number[]} */ ...b) => { m.board.midiIn(b); m.runMs(12); };
  for (const [n, v] of [[40, 90], [45, 120], [50, 127]]) send(0x90, n, v);
  for (const n of [45, 50, 40]) send(0x80, n, 0);
  send(0x99, 36, 100); send(0x99, 38, 127);
  for (let cc = 0; cc < 128; cc++) for (const v of [0, 1, 64, 127]) send(0xB0, cc, v);
  for (let target = 0; target < 128; target += 4) {             // both LFOs on every target
    for (const [cc, v] of [[105, target], [109, target], [108, 100], [112, 100], [106, 127], [110, 127]]) send(0xB0, cc, v);
    m.runMs(100);
  }
  for (let slot = 0; slot < 2; slot++) { send(0xB0, 117, slot); m.runMs(500); send(0xB0, 118, slot); m.runMs(300); }
  send(0xB0, 104, 127);                                          // the sequencer
  m.runMs(1500);
  for (const code of [0x28, 0x24, 0x18, 0x14, 0x12, 0x11]) { m.pressKey(code); m.runMs(250); m.turnWheel(3); m.runMs(150); m.turnWheel(-3); m.runMs(150); }
  eq(m.board.iram?.[0x79] ?? 0, 0, 'still program 0');
  seen.delete(0xFF);
  eq([...seen].sort((a, b) => a - b).filter((s) => !LIVE_SLOTS.includes(s)).map((s) => s.toString(16)), [], 'written, not in the list');
  eq(LIVE_SLOTS.filter((s) => !seen.has(s)).map((s) => s.toString(16)), [], 'in the list, never written');
});
test('a break while another program goes over an installed one leaves a unit that starts with its own', async (g) => {
  const [first, second] = [saw(g), compilePackage(parsePackage(g.packages['template.json']))];
  for (const job of [U.uploadProgram, U.installAtPowerOn]) {
    const { unit, o } = setup();
    await U.installAtPowerOn(unit, first, undefined, { ...o, confirmed: true });
    const whole = unit.ee.slice();
    let mixtures = 0;
    for (let at = 5; at < 460; at += 13) {
      const from = unit.calls;
      unit.dieAt = from + at;
      let broke = false;
      try { await job(unit, second, undefined, { ...o, confirmed: true }); } catch { broke = true; }
      unit.dieAt = Infinity;
      const now = unit.ee.slice(0, 774).join();
      const complete = [whole.slice(0, 774).join(), toBytes(second.words, 258).join()].includes(now);
      if (!complete) { mixtures++; eq(unit.ee[0x3F8], 0xFF, `the marker at ${at}`); }
      if (broke && U.pendingRepair(o)) {
        await U.repair(unit, undefined, o);
        same(unit.ee, whole, `repaired at ${at}`);
      }
      if (!broke) break;
    }
    ok(mixtures > 5, `only ${mixtures} mixtures`);
  }
});
test('a backup file does not cost another unit its kept setups', async (g) => {
  const c = saw(g);
  const { unit: a, o } = setup();
  a.dieAt = 200;
  await fails(U.uploadProgram(a, c, undefined, o), 'link');
  a.dieAt = Infinity;
  const kept = /** @type {any} */ (U.pendingRepair(o));
  const b = new FakeUnit();
  b.ee = b.ee.map((x, i) => (i < 774 ? x ^ 0x55 : x));
  const own = { storage: new FakeStore() };
  const { backup } = await U.installAtPowerOn(b, c, undefined, { ...own, confirmed: true });
  await U.repair(b, undefined, { ...o, backup, confirmed: true });
  eq(U.pendingRepair(o), kept, 'the other unit\'s');
  await U.repair(a, undefined, { ...o, backup: kept });
  eq(U.pendingRepair(o), null, 'its own goes');
});
// ---- program 5
const owner = () => { const unit = new FakeUnit(3, 7), storage = new FakeStore(); return { unit, o: { storage }, before: unit.ee.slice() }; };
/** @param {any} c */
const asStored = (c) => { const { words, start } = storedForm(c); return { name: 'SAW', words, start }; };
test('a program is stored as number 5, read back and taken away', async (g) => {
  const { unit, o, before } = owner();
  const c = saw(g);
  /** @type {string[]} */
  const phases = [];
  const r = await storeProgram(unit, asStored(c), (p) => { if (phases.at(-1) !== p.phase) phases.push(p.phase); ok(p.done <= p.total, 'progress past its end'); }, o);
  eq([r.name, phases], ['SAW', ['check', 'backup', 'write', 'verify', 'done']]);
  same(unit.ee.slice(S.BASE, S.BASE + r.bytes), S.build('SAW', asStored(c).words, asStored(c).start), 'the bytes');
  same(unit.ee.slice(0, S.BASE), before.slice(0, S.BASE), 'the setups');
  same(unit.ee.slice(S.BASE + r.bytes), before.slice(S.BASE + r.bytes), 'what follows');
  ok(unit.checks <= 1, `${unit.checks} checks of the whole`);
  eq(o.storage.map.size, 0, 'nothing left in the storage');
  const back = compilePackage(await readStoredPackage(unit));
  eq([back.midi, back.firmwareNotes], [{ pitch: [0x10], pitchJump: [0x1D], gateVelocity: [0x11], trigger: [0x1B, 0x1C] }, true], 'notes play it');
  eq([back.errors, back.words, back.name], [[], asStored(c).words, 'SAW']);
  eq([...back.start].sort((a, b) => a[0] - b[0]).filter((x) => x[1]), [...asStored(c).start].sort((a, b) => a[0] - b[0]).filter((x) => x[1]), 'its values');
  // over it, for a moment, an upload; and a program that starts at power-on, which has to go first
  const kept = unit.ee.slice();
  await U.uploadProgram(unit, c, undefined, o);
  same(unit.ee, kept, 'after an upload');
  ok(unit.stored && unit.checks <= 4, `${unit.checks} checks`);
  await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  await fails(storeProgram(unit, asStored(c), undefined, o), 'installed');
  await U.uninstall(unit, undefined, o);
  same(unit.ee, kept, 'after an installation');
  await removeStored(unit, o);
  eq([unit.stored, await readStoredPackage(unit)], [false, null]);
  same(unit.ee.slice(0, S.BASE), before.slice(0, S.BASE), 'the setups at the end');
});
test('what a program that is read back does with notes', async () => {
  const { unit } = owner();
  const read = async (/** @type {string} */ body) => {
    const c = compilePackage(newPackage('T', prog(body)));
    unit.ee.set(S.build('T', c.words, []), S.BASE);
    return (await readStoredPackage(unit)).midi;
  };
  eq(await read('lacc c(10)\nadd c(11),a\nsacd d(00)'), { pitch: ['0x10'], gateVelocity: ['0x11'] });
  eq(await read('lacc c(20)\nadd c(21),a\nsacd d(00)\nlacc c(10)'), {}, 'a slot read for nothing is no note slot');
});
/** Setups that count as such in the first two slots. @param {FakeUnit} unit */
const goodSetups = (unit) => { for (const i of [0, 1]) unit.ee.set(setupFromRam((a) => (a === 0x79 ? i : a === 0x12 ? 100 : 0)), 48 * i); };
test('setups from a file leave a program 5 that was stored since', async (g) => {
  const c = saw(g);
  for (const how of ['uninstall', 'repair', 'broken']) {
    const { unit, o, before } = owner();
    const { backup } = await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
    eq(await U.uninstall(unit, undefined, o), { setupsRestored: true });
    await storeProgram(unit, asStored(c), undefined, o);
    unit.ee.fill(0x11, 0, S.BASE);
    const place = unit.ee.slice(S.BASE);
    if (how === 'repair') eq(await U.repair(unit, undefined, { ...o, backup, confirmed: true }), true);
    else {
      if (how === 'broken') {
        unit.dieAt = unit.calls + 40;
        eq((await fails(U.uninstall(unit, undefined, { ...o, backup, confirmed: true }), 'link')).needsRepair, true);
        unit.dieAt = Infinity;
        eq(await U.repair(unit, undefined, { ...o, confirmed: true }), true);
      } else eq(await U.uninstall(unit, undefined, { ...o, backup, confirmed: true }), { setupsRestored: true, programKept: true });
    }
    ok(unit.stored, `${how}: program 5 is gone`);
    same(unit.ee.slice(S.BASE), place, `${how}: program 5`);
    same(unit.ee.slice(0, S.BASE), before.slice(0, S.BASE), `${how}: the setups`);
    ok(await U.belongs(unit, backup), 'the setups are this unit\'s, whatever program 5 is');
  }
  // the same program 5 as in the backup, or none: all of it goes back, as ever
  const { unit, o } = owner();
  await storeProgram(unit, asStored(c), undefined, o);
  const before = unit.ee.slice();
  const { backup } = await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  eq(await U.uninstall(unit, undefined, { ...o, backup }), { setupsRestored: true });
  same(unit.ee, before, 'all');
});
test('a backup with an installed program does not go over a program 5', async (g) => {
  const c = saw(g);
  const { unit: a, o } = owner();
  await U.installAtPowerOn(a, c, undefined, { ...o, confirmed: true });
  a.dieAt = a.calls + 100;
  await fails(U.uploadProgram(a, parsePackage(g.packages['template.json']), undefined, o), 'link');
  const { unit: b, o: own } = owner();
  await storeProgram(b, asStored(c), undefined, own);
  const before = b.ee.slice();
  await fails(U.repair(b, undefined, { ...o, confirmed: true }), 'stored-program');
  same(b.ee, before, 'unchanged');
  ok(U.pendingRepair(o), 'still kept');
});
test('a write that goes astray in a store does not cost a setup', async (g) => {
  const c = saw(g);
  for (const [when, at, bytes] of /** @type {[number, number, number[]][]} */ ([[1, 3, [5, 0x68, 0]], [30, 0x50, [1, 2]], [55, 0x30, [0]]])) {
    for (const breaks of [false, true]) {
      const { unit, o } = owner();
      goodSetups(unit);
      const before = unit.ee.slice(0, S.BASE);
      const poke = unit.poke.bind(unit);
      let n = 0;
      unit.poke = async (s, a, b) => {
        if (n++ === when) { unit.ee.set(bytes, at); if (breaks) throw new Error('no answer'); }
        return poke(s, a, b);
      };
      if (breaks) await fails(storeProgram(unit, asStored(c), undefined, o), 'link');
      else await storeProgram(unit, asStored(c), undefined, o);
      ok(n > when, 'no stray write');
      same(unit.ee.slice(0, S.BASE), before, `the setups, ${at} ${breaks}`);
      eq([unit.stored, o.storage.map.size], [!breaks, 0]);
    }
  }
});
test('what a store displaced is kept until it is back', async (g) => {
  const c = saw(g);
  const older = storedForm(compilePackage(parsePackage(g.packages['template.json'])));
  const old = S.build('OLD', older.words, older.start);
  const broken = async (/** @type {number} */ at) => {
    const x = owner();
    goodSetups(x.unit);
    x.unit.ee.set(old, S.BASE);
    const before = x.unit.ee.slice();
    x.unit.dieAt = at;
    const e = await fails(storeProgram(x.unit, asStored(c), undefined, x.o), 'link');
    x.unit.dieAt = Infinity;
    return { ...x, before, e };
  };
  const { unit, o, before, e } = await broken(40);
  ok(/not known/.test(e.message) && /kept in this browser/.test(e.message), e.message);
  eq(unit.stored, false);
  const kept = /** @type {any} */ (pendingStore(o));
  eq([kept.program, displacedPackage(kept).name], ['SAW', 'OLD']);
  await fails(storeProgram(unit, asStored(c), undefined, o), 'pending-program');
  await fails(/** @type {any} */ (removeStored(unit, o)), 'pending-program');
  // a stray write has hit setup 0; setup 1 was saved anew since, which is right
  unit.ee.set([5, 0x68, 0], 3);
  unit.ee.set(setupFromRam((a) => (a === 0x12 ? 120 : 0)), 48);
  const now = unit.ee.slice(48, 96);
  const state = await lookAtStore(unit, kept);
  eq([state.belongs, state.unchanged, state.complete, state.broken], [true, false, false, [0]]);
  // another unit is asked for, and keeps its setups
  const other = owner().unit;
  other.ee = other.ee.map((x, i) => (i < S.END ? x ^ 0x55 : x));
  const mine = other.ee.slice();
  await fails(putBackStored(other, undefined, o), 'other-unit');
  same(other.ee, mine, 'the other unit');
  await putBackStored(other, undefined, { storage: Object.assign(new FakeStore(), { map: new Map(o.storage.map) }), confirmed: true });
  same(other.ee.slice(0, S.BASE), mine.slice(0, S.BASE), 'its setups');
  ok(other.stored, 'after a yes');
  // a break on the way back keeps it too
  unit.dieAt = unit.calls + 16;
  await fails(putBackStored(unit, undefined, o), 'link');
  unit.dieAt = Infinity;
  ok(pendingStore(o), 'still kept');
  eq(await putBackStored(unit, undefined, o), true);
  same(unit.ee.slice(S.BASE), before.slice(S.BASE), 'the old program');
  same(unit.ee.slice(0, 48), before.slice(0, 48), 'the setup that was hit');
  same(unit.ee.slice(48, 96), now, 'the one saved since');
  eq([pendingStore(o), await putBackStored(unit, undefined, o)], [null, false]);
  // dead in the last phase: the page does not claim to know, and the new program is seen to be whole
  const whole = owner();
  whole.unit.ee.set(old, S.BASE);
  let verify = 0;
  await storeProgram(whole.unit, asStored(c), (p) => { if (p.phase === 'verify') verify = whole.unit.calls; }, whole.o);
  const late = await broken(verify + 1);
  ok(/not known/.test(late.e.message) && !/no program 5 now/.test(late.e.message), late.e.message);
  ok(late.unit.stored, 'the new one is in');
  eq((await lookAtStore(late.unit, /** @type {any} */ (pendingStore(late.o)))).complete, true);
  await discardStore(late.o);
  eq(pendingStore(late.o), null);
  // no storage, no store; a damaged record is none
  const x = owner();
  x.o.storage.full = true;
  await fails(storeProgram(x.unit, asStored(c), undefined, x.o), 'no-storage');
  eq(x.unit.eeWritten, 0);
  x.o.storage.map.set(U.KEYS.storing, '{"v":1}');
  eq(pendingStore(x.o), null);
});
test('a store that breaks off leaves the program before it, or none', async (g) => {
  const c = saw(g);
  const old = S.build('OLD', c.words, [[0x45, 5]]);
  const whole = owner();
  whole.unit.ee.set(old, S.BASE);
  await storeProgram(whole.unit, asStored(c), undefined, whole.o);
  const total = whole.unit.calls;
  for (let at = 3; at < total; at += 9) {
    const { unit, o } = owner();
    unit.ee.set(old, S.BASE);
    const before = unit.ee.slice();
    unit.dieAt = at;
    const e = await fails(storeProgram(unit, asStored(c), undefined, o), 'link');
    unit.dieAt = Infinity;
    ok(!/no program 5 now/.test(e.message), `at ${at}: ${e.message}`);
    eq(/Nothing was changed/.test(e.message), pendingStore(o) === null, `at ${at}: ${e.message}`);
    same(unit.ee.slice(0, S.BASE), before.slice(0, S.BASE), `the setups at ${at}`);
    same(unit.ee.slice(S.END), before.slice(S.END), `the settings at ${at}`);
  }
  // one lost answer, a cancelled one: the old one is back
  for (const how of ['lost', 'cancelled']) {
    const { unit, o } = owner();
    unit.ee.set(old, S.BASE);
    const before = unit.ee.slice();
    const stop = new AbortController();
    const poke = unit.poke.bind(unit);
    let n = 0;
    unit.poke = async (s, a, b) => {
      if (n++ === 20) { if (how === 'lost') throw new Error('no answer'); stop.abort(); }
      return poke(s, a, b);
    };
    const e = await fails(storeProgram(unit, asStored(c), undefined, { ...o, signal: stop.signal }), how === 'lost' ? 'link' : 'cancelled');
    same(unit.ee, before, how);
    ok(/before is back/.test(e.message), e.message);
  }
  // a worn byte is written again
  const { unit, o } = owner();
  unit.garbleAt = 7;
  await storeProgram(unit, asStored(c), undefined, o);
  ok(unit.stored, 'stored in spite of it');
});
test('what cannot be stored is refused before anything is written', async (g) => {
  const c = saw(g);
  const long = compilePackage({ ...newPackage('T', prog('nop\n'.repeat(210) + 'lacc c(10)')) });
  for (const [code, change] of /** @type {[string, (x: any) => any][]} */ ([
    ['old-build', (x) => { x.unit = new FakeUnit(3); }], ['bad-program', (x) => { x.p = asStored(long); }],
    ['wrong-firmware', (x) => { x.unit.id = 'DSP1000P fw 2.00 b0'; }], ['pending-backup', (x) => { x.o.storage.setItem(U.KEYS.pending, '{}'); }]])) {
    const x = { ...owner(), p: asStored(c) };
    change(x);
    await fails(storeProgram(x.unit, x.p, undefined, x.o), code);
    eq(x.unit.eeWritten, 0, code);
  }
  // back to program 5 only while there is one
  const { unit, o } = owner();
  await storeProgram(unit, asStored(c), undefined, o);
  unit.ram[0x79] = 5;
  await U.uploadProgram(unit, c, undefined, o);
  eq(await U.returnToFirmware(unit, o), { prog: 5, soundKept: true });
  await U.uploadProgram(unit, c, undefined, o);
  await removeStored(unit, o);
  eq((await U.returnToFirmware(unit, o)).prog, 0);
});
test('the stored form leaves out the reads for earlier builds, and nothing else', (g) => {
  const src = prog('lacc c(10)\nbgz @x\nnop\nx: sacd d(00)\nbnz @out\nmpy c(11),a').replace('bioz', 'out: bioz');
  const plain = compilePackage(newPackage('T', src));
  const padded = compilePackage(newPackage('T', addReads(src, plain.missing)));
  eq([plain.errors, padded.errors], [[], []]);
  eq(storedForm(padded), { words: plain.words, start: storedForm(padded).start, dropped: plain.missing.length });
  eq(storedForm(plain).words, plain.words, 'nothing to drop');
  // with number targets, and values for a slot that is only read
  const c = compilePackage({ ...newPackage('T', prog('lacc c(10)\nbnz 04\nsacc c(12)\nlacc c(20)\nlacc c(21)').replace('04', '05')), coefs: { '0x20': 0.5, '0x10': 0.25 } });
  eq(c.errors, []);
  const f = storedForm(c);
  eq([disassembleProgram(f.words).split('\n').slice(2, 6), [...f.start.keys()], f.dropped], [['lacc c(10)', 'bnz 03', 'sacc c(12)', 'bioz 07'], [0x10], 2]);
  // a read that an rptk repeats stays, or the rptk would repeat the ending
  const r = compilePackage(newPackage('T', prog('lacc c(10)\nsacd d(00)\nrptk 03\nlacc c(20)\nlacc c(21)')));
  eq(r.errors, []);
  eq([disassembleProgram(storedForm(r).words).split('\n').slice(2, 7), storedForm(r).dropped], [['lacc c(10)', 'sacd d(00)', 'rptk 03', 'lacc c(20)', 'bioz 08'], 1]);
  // where the reads give the delay memory its time they stay too
  const d = compilePackage(newPackage('T', prog(`lacc c(10)\nwre d(00),c*\n${'nop\n'.repeat(14)}rde c(12)\n${'lacc c(20)\n'.repeat(14)}`)));
  eq([d.errors, d.check.warnings, storedForm(d).dropped, storedForm(d).words], [[], [], 0, d.words]);
  for (const text of Object.values(g.packages)) eq(checkProgram(storedForm(compilePackage(parsePackage(/** @type {string} */ (text)))).words).errors, []);
});
test('the examples fit into the unit, and what they read is found', (g) => {
  const out = [];
  for (const [name, text] of Object.entries(g.packages)) {
    const c = compilePackage(parsePackage(/** @type {string} */ (text)));
    const f = storedForm(c);
    const { bytes, problems } = S.measure(f.words, f.start);
    eq(problems, [], name);
    out.push(`${name.replace('.json', '')} ${bytes}`);
    eq(LIVE_SLOTS.filter((s) => !c.check.sure.includes(s)), [], name);
  }
  return out.join(', ');
});
test('what the firmware writes at a start with its autoload is the table POWER_ON', async () => {
  const image = new Uint8Array(await (await fetch(new URL('../../assets/firmware-3.03-plain.bin', import.meta.url))).arrayBuffer());
  const c = compilePackage(newPackage('T', addReads(prog('nop'), POWER_ON_SLOTS)));
  eq(c.errors, []);
  const ee = new Uint8Array(1024).fill(0xFF);
  ee.set([1, 0, 3, 3], 0x3E8);
  ee.set(toBytes(c.words, 258));
  ee[0x3F8] = 0xA3;
  const m = new Machine(image, ee);
  m.runMs(1500);
  eq(m.board.iram[0x79], 0);
  eq(POWER_ON_SLOTS.map((s) => [s.toString(16), (m.chip.c[s] >>> 0).toString(16)]), POWER_ON_SLOTS.map((s) => [s.toString(16), (POWER_ON.get(s) ?? 0).toString(16)]));
});
test('playing from the page', async (g) => {
  const { unit } = setup();
  const own = new U.ProgramPlayer(unit, saw(g));
  await own.noteOn(40, 100); await own.noteOff(40);
  eq(unit.log, ['on 40 100', 'off 40']);
  const c = compilePackage({ ...newPackage('T', prog('lacc c(60)\nadd c(61),a')), midi: { pitchJump: '0x60', gate: '0x61' } });
  unit.dsp.reads = new Set([0x60, 0x61]);
  const p = new U.ProgramPlayer(unit, c);
  await p.noteOn(57); await p.noteOn(69);
  const first = unit.coef[0x60];
  await p.noteOff(57);
  eq(unit.coef[0x61], FULL, 'an older note ended the sound');
  await p.noteOff(69); await p.noteOn(69);
  eq([unit.coef[0x60] === 2 * first || unit.coef[0x60] === 2 * first + 1, unit.coef[0x61]], [true, FULL]);
  /** @type {any[]} */
  const now = [];
  /** @type {any} */ (unit).sendNow = (/** @type {Uint8Array} */ b) => now.push(Array.from(b));
  p.stopNow(); p.stopNow();
  const shut = Array.from(wire.poke(3, 0x61 * 4, [0, 0, 0, 0]));
  eq(now, [shut, shut], 'the gate is closed at once; twice, as the program does not read all slots');
});

// ---- the real firmware image on the demo unit, through the app's own Unit
test('demo unit: upload, play, back, install, power-on, remove (about a minute)', async (g) => {
  const port = createDemoPort({ persist: false });
  const started = async () => { await port.ready; await sleep(1200); };
  await started();
  const unit = new Unit(port);
  await unit.connect();
  const o = { storage: new FakeStore() };
  const c = saw(g);
  const all = () => unit.peek(2, 0, 1024);
  await unit.setups.save(2);
  await unit.programChange(4);                                  // drums only: here the firmware sends no notes to the DSP
  await unit.poke(2, 0x3EA, [0]);                               // and Program Change is off
  await unit.readSettings();
  const before = await all();
  unit.startPolling();

  const t = performance.now();
  const r = await U.uploadProgram(unit, c, undefined, o);
  const seconds = (performance.now() - t) / 1000;
  same(await all(), before, 'EEPROM');
  eq(r.changed, []);
  for (const [slot, word] of c.start) if (!c.check.states.includes(slot)) eq(await U.readSlot(unit, slot), word, slot.toString(16));
  eq(unit.program, 0);
  ok(unit.noteOn(57, 100), 'note not sent');
  unit.cc(70, 127);
  await sleep(100);
  eq([await U.readSlot(unit, 0x10), await U.readSlot(unit, 0x11), await U.readSlot(unit, 0x14)], [firmwarePitch(57), 0x64FFFFFF, toWord('hz', 8000)]);
  await port.startSound();                                      // the demo unit runs the DSP only while it can be heard
  await sleep(1500);
  const env = await U.readSlot(unit, 0x1C);
  await port.stopSound();
  ok(env > 0 && env < 0x7F000000, `the envelope does not run: ${env}`);
  unit.noteOff(57);                                             // an accent's end, the next note, a controller: all right
  unit.noteOn(33, 90);
  unit.cc(70, 64);
  await sleep(100);
  eq([await U.readSlot(unit, 0x10), await U.readSlot(unit, 0x11), await U.readSlot(unit, 0x20)], [firmwarePitch(33), 0x5AFFFFFF, 0x40000000]);
  unit.noteOff(33);
  await U.setControl(unit, c.controls[0], 40);
  eq(await U.readSlot(unit, 0x14), toWord('hz', 40));

  await unit.poke(0, 0x24, [33]);                               // the panel's cutoff: kept on the way back
  eq(await U.returnToFirmware(unit, o), { prog: 4, soundKept: true });
  eq([unit.program, (await unit.peek(0, 0x3B, 1))[0], (await unit.peek(0, 0x24, 1))[0]], [4, 0, 33]);

  await U.installAtPowerOn(unit, c, undefined, { ...o, confirmed: true });
  port.powerCycle();
  await started();
  for (const slot of c.check.reads.filter((s) => !c.check.states.includes(s))) eq(await U.readSlot(unit, slot), POWER_ON.get(slot) ?? 0, `power-on ${slot.toString(16)}`);
  ok(await U.isInstalled(unit), 'not installed');
  eq(await U.uninstall(unit, undefined, o), { setupsRestored: true });
  same(await all(), before, 'EEPROM after removal');
  unit.close();
  return `an upload takes ${seconds.toFixed(0)} s`;
});

test('demo unit: a store in which bytes of an address get lost', async (g) => {
  const port = createDemoPort({ persist: false });
  await port.ready;
  await sleep(1200);
  const unit = new Unit(port, { timeout: 600, eepromTimeout: 800 });
  await unit.connect();
  const o = { storage: new FakeStore() };
  for (const slot of [0, 1]) await unit.setups.save(slot);
  const before = await unit.peek(2, 0, S.BASE);
  /** @type {string[]} */
  const strays = [];
  unit.addEventListener('stray', (e) => { const { space, addr } = /** @type {CustomEvent} */ (e).detail; strays.push(`${space} ${addr}`); });
  const send = port.send.bind(port);
  let lose = 9;                                                 // a0 first, then a1
  port.send = (b) => {
    if (lose < 11 && b[0] === 0xF0 && b[7] === 2 && b[8] === 2 && (b[9] | b[10] << 7) === 0x1D0) {
      const at = lose++;
      return send(Array.from(b).filter((_, i) => i !== at));
    }
    return send(b);
  };
  await storeProgram(unit, asStored(saw(g)), undefined, o);
  eq([lose, strays.length], [11, 2], strays.join());
  same(await unit.peek(2, 0, S.BASE), before, 'the setups');
  ok(await unit.readStored(), 'not stored');
  unit.close();
  return `they went to ${strays.join(' and ')}`;
});

/** @param {any} golden @param {string} [only] */
export async function run(golden, only) {
  const out = [];
  for (const { name, fn } of TESTS) {
    if (only && !name.includes(only)) continue;
    const t = performance.now();
    try { const note = await fn(golden); out.push({ name, ok: true, note, ms: performance.now() - t }); } catch (e) {
      out.push({ name, ok: false, ms: performance.now() - t, error: /** @type {Error} */ (e).stack ?? String(e) });
    }
  }
  return out;
}

/** The words and starting values of the example packages, for the simulator tests. @param {any} golden */
export function compiled(golden) {
  return Object.fromEntries(Object.entries(golden.packages).map(([k, t]) => {
    const c = compilePackage(parsePackage(/** @type {string} */ (t)));
    return [k, { words: c.words, start: [...c.start], controls: c.controls }];
  }));
}
export { toWord };
