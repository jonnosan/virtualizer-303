/**
 * Tests of the core modules. vectors.json holds what the firmware itself does (make_vectors.py); FakePort is a unit that can
 * misbehave; the demo unit runs the firmware image. No real MIDI anywhere.
 */
import * as wire from '../../js/wire.js';
import * as P from '../../js/params.js';
import { SETUP_LENGTH, SLOT_MARK, SLOT_SIZE, SOUND, checksum, parseSetup, setupFromRam, tooNew } from '../../js/setup.js';
import * as stored from '../../js/stored.js';
import { Reassembler, listPorts, openPort } from '../../js/webmidi.js';
import { EARLIER_PAGES, KEYS, PAGES, RefusedError, SPACE, TimeoutError, UnidentifiedError, Unit, VerifyError, decodeDisplay } from '../../js/unit.js';
import { createDemoPort } from '../../js/demo/demo.js';
import { MidiLog, describe, listenIn } from '../../js/midilog.js';
import * as stock from '../../js/stock.js';
import { FakePort } from './fake-port.js';

const V = await (await fetch('vectors.json')).json();

// ---- helpers ---------------------------------------------------------------------------------------------------------
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function ok(x, what) {
  if (!x) throw new Error(what);
}
function same(got, want, what) {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) throw new Error(`${what}: got ${g.slice(0, 400)}, want ${w.slice(0, 400)}`);
}
function near(got, want, tolerance, what) {
  if (!(Math.abs(got - want) <= tolerance * Math.max(Math.abs(want), 1e-9))) throw new Error(`${what}: got ${got}, want ${want}`);
}
async function fails(job, type, what) {
  try {
    await job();
  } catch (e) {
    ok(e instanceof type, `${what}: ${e.name} ${e.message}`);
    return e;
  }
  throw new Error(`${what}: did not fail`);
}
const list = (x) => [...x].sort((a, b) => a - b);

/** @type {Record<string, () => any>} */
const tests = {};

// ---- wire.js ---------------------------------------------------------------------------------------------------------
tests['wire: frames are those of the reference'] = () => {
  for (const f of V.frames) same(hex(wire[f.fn](...f.args)), f.hex, `${f.fn}(${f.args})`);
  return `${V.frames.length} frames`;
};

tests['the demo unit runs the image that the vectors come from'] = async () => {
  const image = await (await fetch('../../assets/firmware-3.03-plain.bin')).arrayBuffer();
  same(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', image))), V.image, 'copy ../build/plain.bin there, or write the vectors again');
};

tests['wire: bad arguments are refused'] = async () => {
  for (const bad of [() => wire.peek(4, 0, 1), () => wire.peek(0, 0x10000, 1), () => wire.peek(0, 0, 65), () => wire.poke(0, 0, []),
    () => wire.poke(0, 0, [1, 2, 3, 4, 5]), () => wire.poke(0, 0, [256]), () => wire.peek(0, 1.5, 1), () => wire.eeload(0, -1)]) {
    await fails(async () => bad(), RangeError, String(bad));
  }
};

tests['wire: the replies of the running firmware'] = () => {
  for (const r of V.replies) {
    const p = wire.parse(unhex(r.reply));
    ok(p, `not parsed: ${r.reply}`);
    if (r.refused !== undefined) {
      same(p.op, 'refused', r.request);
    } else if (r.parsed.data) {
      same([p.space, p.addr, Array.from(p.data)], [r.parsed.space, r.parsed.addr, r.parsed.data], r.request);
    } else if (r.parsed.sum7 !== undefined) {
      same([p.op, p.space, p.addr, p.sum], ['poke', r.parsed.space, r.parsed.addr, r.parsed.sum7], r.request);
    }
  }
  const p = wire.parse(unhex(V.replies[0].reply));
  same([p.version, p.build, P.featuresOf(p.flags)], ['3.03', 5, { user: true, clap: true, box: true, duo: true, calm: true }], 'ping');
  same(new TextDecoder().decode(wire.parse(unhex(V.replies[1].reply)).data), `${V.id} `, 'the ID string');
  return `${V.replies.length} replies`;
};

tests['wire: damaged and foreign messages are no replies'] = () => {
  const good = unhex(V.replies[3].reply);
  for (let n = 0; n < good.length; n++) same(wire.parse(good.slice(0, n)), null, `cut to ${n}`);
  for (const m of [[0x90, 1, 2], [0xF0, 0x41, 0x10, 0xF7], [...good.slice(0, 9), 0x80, ...good.slice(10)], [...good.slice(0, -2), 0xF7]]) {
    same(wire.parse(m), null, hex(m));
  }
};

// ---- webmidi.js ------------------------------------------------------------------------------------------------------
tests['webmidi: messages are put together'] = () => {
  const reply = unhex(V.replies[2].reply);
  const cases = [
    [[[...reply]], [hex(reply)]],
    [[reply.slice(0, 5), reply.slice(5, 60), reply.slice(60)], [hex(reply)]],
    [[[0xF0, 1, 0xF8, 2], [0xFE, 0xF7]], ['f8', 'fe', 'f00102f7']],
    [[[0xF0, 1, 2], [0x90, 60, 100]], ['903c64']],
    [[[0x90, 60, 100, 61, 100], [0xC0, 3], [0xF7], [5, 6]], ['903c64', '903d64', 'c003']],
    [[[1, 2, 3], [0xF6], [0xF2, 1, 2, 3]], ['f6', 'f20102']],
  ];
  for (const [input, want] of cases) {
    const got = [];
    const r = new Reassembler((m) => got.push(hex(m)));
    for (const part of input) r.push(part);
    same(got, want, hex(input.flatMap((x) => [...x])));
  }
};

/** Something like a Web MIDI port. */
class MockMidi extends EventTarget {
  constructor(name) {
    super();
    Object.assign(this, { name, id: name + Math.random(), state: 'connected', sent: [], opened: 0 });
  }

  async open() { this.opened++; }

  async close() { this.opened--; }

  send(b) { this.sent.push(hex(b)); }

  hear(data) { this.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(data) })); }
}

tests['webmidi: a pair becomes a port'] = async () => {
  const [i, o, other] = [new MockMidi('A'), new MockMidi('A'), new MockMidi('B')];
  const access = { inputs: new Map([[1, other], [2, i]]), outputs: new Map([[1, o]]) };
  const found = listPorts(access);
  same([found.pairs.length, found.inputs.length], [1, 2], 'pairs');
  ok(found.pairs[0].input === i && found.pairs[0].output === o, 'the pair');
  const port = await openPort(i, o);
  const got = [];
  let gone = 0;
  port.onmessage = (m) => got.push(hex(m));
  port.onclose = () => { gone++; };
  port.send([0x90, 1, 2]);
  i.hear([0xF0, 1]);
  i.hear([2, 0xF7]);
  same([o.sent, got, port.name], [['900102'], ['f00102f7'], 'A'], 'traffic');
  o.state = 'disconnected';
  o.dispatchEvent(new Event('statechange'));
  i.hear([0x90, 1, 2]);
  same([gone, got.length], [1, 1], 'unplugged');
  await fails(async () => port.send([0xF8]), Error, 'send after that');
  const again = await openPort(i, new MockMidi('A'));
  again.close();
  again.close();
  same(i.opened, 1, 'opened twice, closed once');
};

/** What the image of the vectors can do. */
const FULL = P.featuresOf(15);

// ---- params.js against the firmware ----------------------------------------------------------------------------------
const P303 = P.PARAMS.filter((p) => p.channel === '303' && p.cc !== null && !p.kit);
const LEFT = P.PARAMS.filter((p) => p.kit === '808l');          // program 6's 808, on the 303's channel
const PDRUM = P.PARAMS.filter((p) => p.channel === 'drum' && p.cc !== null);

tests['params: every CC the firmware acts on, and no other'] = () => {
  for (const r of V.responds) {
    const kit = P.kitOf(r.program, false, FULL);
    const acts = new Set([...Object.keys(r.ram), ...Object.keys(r.dsp)].map(Number));
    if (r.channel === '303') {
      // the 303's values are kept in every program, so programs are checked by the DSP writes below
      const want = new Set(P303.map((p) => p.cc));
      want.delete(123); // changes nothing while no note is held
      if (r.program % 5) want.delete(88);
      if (r.program === 6) for (const p of LEFT) want.add(p.cc);
      same(list(acts), list(want), `program ${r.program}, 303`);
    } else {
      const want = PDRUM.filter((p) => p.kit === kit).map((p) => p.cc);
      same(new Set(want).size, want.length, `program ${r.program}: a CC twice`);
      // 30, 52-54 are remembered in every kit; only those of its hits (HITCC) are heard
      const heard = V.drums.ccs.filter((c) => c.kit === V.drums.kitOf[r.program]).map((c) => c.cc);
      const got = list(acts).filter((n) => ![30, 52, 53, 54].includes(n) || heard.includes(n));
      same(got, list(want), `program ${r.program}, drums`);
    }
  }
};

tests['params: the programs a control works in'] = () => {
  for (const page of V.pages) {
    const p = P.PARAMS.filter((x) => x.page === page.label);
    ok(p.length === (page.label === 'rc' ? 2 : 1), `page ${page.label}: ${p.length}`);
    same(p[0].programs, page.programs, `page ${page.label}`);
    // a page's range and the control's, as the number of values
    const span = p[0].options && p[0].kind !== 'range' ? p[0].options.length - 1 : p[0].max - (p[0].id === 'channelDrum' ? 0 : p[0].min);
    ok(p[0].needs === (page.label === 'bo' ? 'box' : undefined), `page ${page.label}: needs`);
    if (page.label !== 'tE') same(span, page.max, `page ${page.label}: range`);
  }
  for (const r of V.responds.filter((x) => x.channel === '303')) {
    for (const p of P303.filter((x) => x.cc <= 95)) {
      same(String(p.cc) in r.dsp, p.programs.includes(r.program), `${p.id} in program ${r.program}`);
    }
  }
  same(PAGES, V.pages.map((p) => p.label), 'the order of the pages');
  same(PAGES.filter((p) => !EARLIER_PAGES.includes(p)), ['bo'], 'the page that earlier builds lack');
};

tests['params: RAM addresses and what the bytes mean'] = () => {
  for (const [cc, bytes] of Object.entries(V.ramSweep)) {
    const p = P.paramByCC('303', Number(cc));
    ok(p, `CC ${cc}`);
    const sweep = bytes[p.addr];
    ok(sweep, `${p.id}: RAM ${p.addr?.toString(16)} does not follow; ${Object.keys(bytes)} do`);
    for (let v = 0; v < 128; v++) {
      if (v === P.EMPTY_PATTERN && /Pattern$/.test(p.id)) { // it stands in the random pattern's byte
        same(P.valuesFromRam((addr) => bytes[addr]?.[v], '606')[p.id], v, `${p.id}: the empty one`);
        continue;
      }
      const back = p.fromRam(sweep[v]);
      same(sweep[back], sweep[v], `${p.id}: value ${v}, byte ${sweep[v]}, read as ${back}`);
      same(p.format(back), p.format(v), `${p.id}: ${v} read back as ${back}`);
      if (p.kind === 'range' && p.id !== 'tempo' && v >= p.min && v <= p.max) same(back, v, `${p.id}`);
    }
  }
  const covered = new Set(Object.keys(V.ramSweep).map(Number));
  same(P303.filter((p) => !covered.has(p.cc)).map((p) => p.cc).sort(), [104, 117, 118, 123], 'the CCs without a sweep');
  for (const [prog, r] of Object.entries(V.drumRam)) {
    for (const p of PDRUM.filter((x) => x.addr !== null && x.kit === P.kitOf(Number(prog), false, FULL))) {
      same(r.after[p.addr], 70, `${p.id} in program ${prog}`);
    }
  }
};

tests['params: defaults are those of the firmware'] = () => {
  const ram = unhex(V.defaults.ram);
  const values = P.valuesFromRam((a) => ram[a], null);
  let n = 0;
  for (const p of P.PARAMS) {
    if (p.default === null || p.addr === null || p.kit) continue;
    same(values[p.id], p.default, p.id);
    n++;
  }
  V.defaults.ui.forEach((v, i) => same(P.paramByCC('303', 70 + i).default, v, `CC ${70 + i}`));
  for (const [cc, v] of Object.entries(V.defaults.osc2)) same(P.paramByCC('303', Number(cc)).default, v, `CC ${cc}`);
  const level = P.paramById('osc2Level');
  same([P.defaultOf(level, FULL), P.defaultOf(level, P.NO_FEATURES)], [26, 0], 'the second oscillator, in earlier builds silent');
  for (const pan of V.drums.pans) {
    for (const [kit, has] of [['808', pan.p808], ['max606', pan.pmax], ['max606c', pan.pmax && pan.voice !== 'clap']]) {
      const p = P.PARAMS.find((x) => x.id === `${kit}.${pan.voice}.pan`);
      same([!!p, p?.default, p?.cc], has ? [true, pan.default, pan.cc] : [false, undefined, undefined], `${kit} ${pan.voice} pan`);
      if (p?.addr && kit === '808') same(V.drumRam[2].start[p.addr], p.default, `${p.id} in RAM`);
    }
  }
  return `${n} from the RAM`;
};

tests['params: the curves are the tables in the image'] = () => {
  const C = P.curves;
  const c = V.curves;
  for (let v = 0; v < 128; v++) {
    near(C.cutoffHz(v), c.cutoffHz[v], 1e-6, `cutoff ${v}`);
    near(C.feedback(v), c.feedback[v], 1e-6, `resonance ${v}`);
    near(C.depth(v), c.depth[v], 1e-6, `depth ${v}`);
    near(C.decayMs(v), c.decayMs[v], 1e-4, `decay ${v}`);
    near(C.glideMs(v), c.glideMs[v], 1e-4, `glide ${v}`);
    near(C.level(v), c.level[v], 1e-6, `level ${v}`);
    near(C.delayMs(v), c.delayMs[v], 3e-3, `delay ${v}`);
    near(C.delayFeedback(v), c.delayFeedback[v], 1e-6, `feedback ${v}`);
    same(C.stepMs(v), c.stepMs[v], `tempo ${v}`);
    same(C.stepMs(P.paramById('tempo').fromRam(c.stepMs[v])), c.stepMs[v], `tempo ${v} read back`);
    const [l, r] = C.pan(v);
    near(l, V.drums.panGain[127 - v], 1e-6, `pan ${v} left`);
    near(r, V.drums.panGain[v], 1e-6, `pan ${v} right`);
  }
  for (let v = 0; v < 96; v++) near(C.lfoHz(v), c.lfoHz[v], 0.02, `LFO speed ${v}`); // the table counts in small whole steps
};

tests['params: drum laws and the values at 64'] = () => {
  const kits = { 1: '606', 2: '808', 3: 'max606', 4: '808s' };
  const full = 2 ** 31;
  const seen = new Set();
  for (const e of V.drums.ccs) {
    const p = PDRUM.find((x) => x.kit === kits[e.kit] && x.cc === e.cc);
    ok(p, `kit ${e.kit} CC ${e.cc}`);
    seen.add(p.id);
    for (let v = 0; v <= p.max; v++) {
      const w = e.table[v >> 1];
      if (e.law === 'decay') {
        near(Math.log(e.mid / full) / Math.log(w / full), P.curves.drumDecay(v), 1e-2, `${p.id} ${v}`);
      } else {
        const factor = e.law === 'tune' ? P.curves.drumTune(v) : P.curves.drumLevel(v);
        near(w / e.mid, Math.min(factor, full / e.mid), 1e-3, `${p.id} ${v}`);
        if (e.law === 'level' && p.format(0).endsWith('dB') && !e.voice) {
          near(parseFloat(p.format(v)) + 100, 20 * Math.log10(w / e.mid) + 100, 6e-4, `${p.id}.format(${v})`);
        }
      }
    }
    if (e.law === 'decay' && p.format(64).endsWith('ms') && !(e.cc === 26 && seen.has(`${p.id}+`))) {
      const ms = -1000 / (Math.log(e.mid / full) * P.RATE);
      near(parseFloat(p.format(64)), ms, 0.02, `${p.id} at 64`);
    }
    seen.add(`${p.id}+`);
  }
  // (the compressor of the earlier max 606 is in no image any more)
  for (const p of PDRUM.filter((x) => !x.id.endsWith('.pan') && x.kit !== 'max606c')) {
    ok(seen.has(p.id), `${p.id}: the firmware has no such control`);
    same([p.default, p.centre], [64, 64], p.id);
  }
};

tests['params: notes of the kits'] = () => {
  const kits = ['606', '808', 'max606'];
  const want = {};
  for (const [note, ...voices] of V.drums.map) {
    voices.forEach((v, i) => { if (v) ((want[kits[i]] ??= {})[v] ??= []).push(note); });
  }
  for (const k of kits) {
    const tidy = (m) => Object.entries(m).map(([v, n]) => [v, list(n)]).sort();
    same(tidy(P.DRUM_NOTES[k]), tidy(want[k]), k);
  }
  same(P.DRUM_NOTES['808s'], P.DRUM_NOTES[606], 'the small 808 has the 606\'s notes');
  same(P.PROGRAMS.map((p) => (p.kit ? kits.indexOf(p.kit) + 1 : 0)), V.drums.kitOf, 'the kit of every program');
  same([0, 1, 2, 3, 4, 5, 6].map((n) => P.kitOf(n, true, FULL)), [null, '808s', '808', '808s', 'max606', null, '606'], 'with the 808 chosen');
  same([0, 1, 2, 3, 4, 5].map((n) => P.kitOf(n, true)), [null, '606', '808', '606', 'max606c', null], 'in earlier builds');
  same(P.ACCENT_VELOCITY.max606, V.drums.accentVelocity, 'accent');
};

tests['params: patterns, built-in and random'] = () => {
  const step = ([note, flags]) => (note ? { note, name: P.noteName(note), accent: !!(flags & 1), slide: !!(flags & 2) } : null);
  const drums = (m) => ({ kick: !!(m & 1), snare: !!(m & 2), closed: !!(m & 4), open: !!(m & 8), clap: !!(m & 16) });
  same(P.BASS_PATTERNS.slice(0, 8), V.patterns.bass.map((p) => p.map(step)), 'bass');
  same(P.DRUM_PATTERNS.slice(0, 8), V.patterns.drums.map((p) => p.map(drums)), 'drums');
  for (let n = 1; n < 128; n++) {
    same(P.randomBass(n), V.patterns.randomBass[n - 1].map(step), `random bass ${n}`);
    same(P.randomDrums(n), V.patterns.randomDrums[n - 1].map(drums), `random drums ${n}`);
  }
};

tests['params: the table is sound and readable'] = () => {
  const ids = new Set();
  for (const p of P.PARAMS) {
    ok(!ids.has(p.id), `${p.id} twice`);
    ids.add(p.id);
    ok(p.label && p.help.endsWith('.') && P.GROUPS.includes(p.group), p.id);
    if (p.default !== null) ok(p.default >= p.min && p.default <= p.max, `${p.id}: default`);
    for (let v = p.min; v <= p.max; v++) {
      const t = p.format(v);
      ok(typeof t === 'string' && !/NaN|undefined|Infinity|-0(\.0)? /.test(t), `${p.id}.format(${v}) = ${t}`);
    }
    if (p.options) {
      same([p.options[0].from, p.options.at(-1).to], [0, 127], `${p.id}: options`);
      p.options.forEach((o, i) => i && same(o.from, p.options[i - 1].to + 1, `${p.id}: ${o.label}`));
    }
  }
  const show = (id, v) => P.paramById(id).format(v);
  same([show('cutoff', 50), show('cutoff', 127), show('filterDecay', 0), show('filterDecay', 127), show('drive', 8), show('drive', 0),
    show('osc2Semitones', 52), show('osc2Detune', 64), show('tempo', 46), show('lfo1Speed', 48), show('lfo1Speed', 124),
    show('lfo1Target', 64), show('delaySync', 72), show('808.snare.pan', 52), show('808.kick.pan', 64), show('606.kick.tune', 0),
    show('max606.kick.decay', 64), show('waveform', 1), show('slide', 0)],
  ['322 Hz', '8.00 kHz', '30 ms', '4.00 s', '0.0 dB', 'silent', '-12 st', '0 cents', '125.0 BPM', '1.03 Hz', '1/16', 'Kick decay', '1/8',
    'L 19', 'C', '-12.0 st', '65 ms', 'Square', 'jump'], 'examples');
  return `${P.PARAMS.length} controls`;
};

// ---- setup.js --------------------------------------------------------------------------------------------------------
tests['setup: the slots the firmware wrote'] = () => {
  same(SOUND, V.setups.sound, 'the table');
  same([SLOT_SIZE, SLOT_MARK, checksum([])], [V.setups.size, V.setups.mark, V.setups.sum0], 'constants');
  for (const s of V.setups.slots) {
    const setup = parseSetup(unhex(s.bytes));
    ok(setup.ok, `slot ${s.slot}`);
    const ram = unhex(s.ram);
    same(hex(setupFromRam((a) => ram[a])), s.bytes, `slot ${s.slot} from the RAM`);
    same(setup.program, ram[0x79], 'program');
    const now = P.valuesFromRam((a) => ram[a], null);
    for (const [id, v] of Object.entries(setup.values)) same(v, now[id], id);
    const kept = new Set(SOUND.map(([a]) => a));
    const want = P.PARAMS.filter((p) => kept.has(p.addr) && !p.kit && !['run', 'fxMode'].includes(p.id)).map((p) => p.id);
    same(Object.keys(setup.values), want, 'the controls it sets');
    for (let i = 0; i < SETUP_LENGTH; i++) {
      const bad = unhex(s.bytes);
      bad[i] ^= 1;
      ok(!parseSetup(bad).ok, `byte ${i} changed`);
    }
  }
 // the kit and the stored program; and units that have neither
  const [kits, five] = [3, 4].map((n) => parseSetup(unhex(V.setups.slots[n].bytes)));
  same([kits.program, kits.values.drumBox, five.program], [1, 127, 5], 'the new ones');
  same(V.setups.slots.slice(0, 3).map((s) => parseSetup(unhex(s.bytes)).values.drumBox), [0, 0, 0], 'setups without a choice have the 606');
  same([kits, five].map((s) => [!!tooNew(s), tooNew(s, FULL)]), [[true, null], [true, null]], 'too new for earlier builds');
  same(tooNew(parseSetup(unhex(V.setups.slots[0].bytes))), null, 'an old one goes everywhere');
  ok(!parseSetup([]).ok && !parseSetup(new Uint8Array(48).fill(255)).ok, 'nothing');
};

tests['stored: the bytes and messages of the reference'] = () => {
  const s = V.stored;
  const words = s.words.map((w) => parseInt(w, 16));
  const coefs = Object.entries(s.coefs).map(([k, v]) => [parseInt(k, 16), parseInt(v, 16)]).sort((a, b) => a[0] - b[0]);
  same([stored.BASE, stored.SIZE], [s.base, s.size], 'the place');
  const data = stored.build('MONO101 and more', words, coefs);
  same(hex(stored.build(s.name, words, coefs)), s.data, 'the bytes');
  same([stored.head(data).name, stored.measure(words, coefs)], ['MONO101', { bytes: data.length, problems: [] }], 'the head');
  const back = stored.parse([...unhex(s.data), 255, 255]);
  same([back.name, back.words, [...back.coefs]], [s.name, words, coefs.filter((c) => c[1])], 'read back');
  same(hex(wire.poke(SPACE.EEPROM, stored.BASE, [0])), s.messages[0], 'the first message');
  same(s.remove, s.messages[0], 'taking it away');
  for (const at of [0, 1, 2, 3, 4, 100, data.length - 1]) {
    const bad = data.slice();
    bad[at] ^= 1;
    same(stored.parse(bad), null, `byte ${at} changed`);
  }
  same(stored.parse(data.slice(0, -1)), null, 'cut short');
  const problem = (w, c, what) => ok(stored.measure(w, c).problems.length === 1, what);
  problem([...words.slice(0, 2), ...Array(201).fill(1)], [], '201 instructions');
  problem([...words.slice(0, 2), ...Array(200).fill(1)], [[1, 1]], '605 bytes');
  problem([1, 2, 3], [], 'other set-up words');
  same(stored.build('x', [...words.slice(0, 2), ...Array(200).fill(1)], [[1, 0]]).length, 616, 'the largest');
  same(['Über  1 zwei', '\u{1F600}', ' a '].map(stored.shortName), ['Uber  1', '', 'a'], 'names');
};

// ---- unit.js on the fake port ----------------------------------------------------------------------------------------
const fast = { timeout: 25, eepromTimeout: 30, identified: true };

tests['unit: the display'] = () => {
  const shots = Object.fromEntries(V.display.map((d) => [d.what, decodeDisplay(unhex(d.ram), d.mode)]));
  const steps = Object.entries(shots).filter(([what]) => what.startsWith('steps'));
  same(Object.entries(shots).filter(([what]) => !what.startsWith('steps')).map(([what, d]) => [what, d.text, d.shows]),
    [['idle', '--', 'idle'], ['note 45', '--', 'idle'], ['CU label', 'CU', 'page'], ['CU 105', '105', 'page'], ['a value stays', shots['a value stays'].text, 'page'],
      ['Pr label', 'Pr', 'page'], ['running, random bass', 'Go', 'message'], ['stopped: the page', 'Pr', 'page'], ['bo label', 'bo', 'page']], 'text');
  same(steps.map(([, d]) => [d.shows, d.text]), steps.map(() => ['steps', '']), 'the steps');
  ok(steps.length > 20 && new Set(steps.map(([, d]) => d.step)).size > 10 && steps.some(([, d]) => d.digits[1].char === '?'), 'they go round');
  same([shots['bo label'].page, decodeDisplay(unhex(V.display.at(-1).ram), 3, EARLIER_PAGES).page], ['bo', 'dS'], 'the page');
  // earlier builds show the number of a note while nothing else is on show
  const note = decodeDisplay([V.half[0], V.font['4'], V.font['5'], ...unhex(V.display[0].ram).slice(3)], 0);
  same([note.text, note.note, note.shows], ['45', 45, 'idle'], 'a note');
  const lit = (d) => Object.keys(d.leds).filter((k) => d.leds[k]);
  same([lit(shots.idle), lit(shots['CU label']), lit(shots['Pr label'])], [[], ['EQ LO'], ['ENGINE L']], 'lights');
  const run = shots['running, random bass'];
  ok(run.leds.EFFECT && run.step !== null && run.ladders.left[run.step], `running: ${JSON.stringify(run)}`);
  same([...run.ladders.left, ...run.ladders.right].filter(Boolean).length, 1, 'one light of the ladders');
  for (let s = 0; s < 16; s++) {
    const ram = new Uint8Array(15).fill(0xFF);
    const [bank, bit] = V.ladder[s];
    ram[bank - 0x44] &= ~(1 << bit);
    const d = decodeDisplay(ram);
    same([...d.ladders.left, ...d.ladders.right].indexOf(true), s, `ladder step ${s}`);
  }
  for (const [key, [bank, bit]] of Object.entries(V.ledBits)) {
    const ram = new Uint8Array(15).fill(0xFF);
    ram[bank - 0x44] &= ~(1 << bit);
    same(lit(decodeDisplay(ram)), [key], key);
  }
  same(KEYS, Object.fromEntries(Object.keys(KEYS).map((k) => [k, V.keycodes[k]])), 'key codes');
  same(Object.keys(KEYS).length, Object.keys(V.keycodes).length, 'every key');
  const write = (half, a, b) => decodeDisplay([half, V.font[a], V.font[b]]).text;
  for (const w of [...PAGES, 'Go', 'St', 'SA', 'Ld', 'no']) same(write(V.half[0], w[0], w[1]), w, w);
  for (let n = 0; n < 100; n++) {
    const t = String(n).padStart(2, ' ');
    same(write(V.half[0], t[0], t[1]), t.trim(), t);
  }
  same([write(V.half[1], '2', '7'), write(V.half[2], '2', '4'), write(V.half[3], '0', '0')], ['127', '-24', '-100'], 'the half digit');
};

tests['unit: one request at a time, long ones in pieces'] = async () => {
  const port = new FakePort({ latency: 3 });
  const unit = new Unit(port, fast);
  port.eeprom.forEach((_, i) => { if (i < 0x300) port.eeprom[i] = i * 7 & 255; });
  const [a, b, who] = await Promise.all([unit.peek(SPACE.EEPROM, 3, 200), unit.peek(SPACE.EEPROM, 0x200, 10), unit.ping()]);
  same([hex(a), hex(b), who.version], [hex(port.eeprom.slice(3, 203)), hex(port.eeprom.slice(0x200, 0x20A)), '3.03'], 'data');
  same(port.maxPending, 1, 'requests at once');
  await unit.poke(SPACE.EEPROM, 0x101, Uint8Array.from({ length: 11 }, (_, i) => 255 - i));
  same(port.eeprom[0x10B], 245, 'the last byte');
  same(port.eeprom[0x10C], 0x10C * 7 & 255, 'and no more');
  await unit.poke(SPACE.DSP, 8, [1, 2, 3, 4, 5, 6, 7, 8]);
  same(hex(await unit.peek(SPACE.DSP, 8, 8)), '0102030405060708', 'DSP');
  await fails(() => unit.poke(SPACE.DSP, 2, [1, 2, 3, 4]), RangeError, 'half a word');
  same(await unit.eeload(258), 774, 'eeload');
};

tests['unit: what a build can do comes from its ping'] = async () => {
  for (const flags of [0, 1, 2, 4, 7, 0x47]) {
    const port = new FakePort({ program: 1, flags });
    port.ram[0x23] = 2;                                             // an earlier build has something else there
    const unit = new Unit(port, fast);
    const sound = await unit.connect();
    const f = P.featuresOf(flags);
    same([unit.features, unit.firmware], [f, { version: '3.03', build: 3, flags }], `flags ${flags}`);
    same([unit.stored, 'drumBox' in sound.values, sound.kit], [f.user, f.box, '606'], `what it has, ${flags}`);
    same([unit.set('drumBox', 127), unit.kit], [f.box, f.box ? '808s' : '606'], `the kit, ${flags}`);
    port.log.length = 0;
    same([await unit.programChange(5), port.shorts().length], [f.user, f.user ? 1 : 0], `program 5, ${flags}`);
    await unit.programChange(4);
    same([unit.kit, unit.set('max606.clap.level', 9), unit.set('max606c.kit.release', 9)], [f.clap ? 'max606' : 'max606c', f.clap, !f.clap], `the max 606, ${flags}`);
    unit.close();
  }
};

tests['unit: another kit for programs 1 and 3 resets its controls'] = async () => {
  const port = new FakePort({ program: 1, flags: 7 });
  const unit = new Unit(port, fast);
  const seen = [];
  unit.addEventListener('kit', (e) => seen.push(e.detail.kit));
  await unit.connect();
  unit.set('606.kick.level', 100);
  same((await unit.readSound()).values['606.kick.level'], 100, 'set');
  unit.set('drumBox', 127);
  const { values } = await unit.readSound();
  same([values.drumBox, values['808s.kick.level'], '606.kick.level' in values], [127, 64, false], 'the 808');
  unit.set('808s.kick.level', 90);
  unit.set('drumBox', 100);
  same((await unit.readSound()).values['808s.kick.level'], 90, 'the same kit again: nothing changes');
  port.ram[0x0B] &= 0x7F;                                           // at the panel
  same((await unit.readSound()).values['606.kick.level'], 64, 'the 606');
  await unit.programChange(2);
  unit.set('808.kick.level', 80);
  unit.set('drumBox', 127);
  same([(await unit.readSound()).values['808.kick.level'], seen], [80, ['808s', '606']], 'in another program it is only remembered');
};

tests['unit: a stored program comes and goes'] = async () => {
  const port = new FakePort({ flags: 7 });
  const unit = new Unit(port, fast);
  const seen = [];
  unit.addEventListener('stored', (e) => seen.push(e.detail.stored));
  await unit.connect();
  same([await unit.readStored(), await unit.programChange(5)], [null, false], 'none');
  port.eeprom.set(unhex(V.stored.data), stored.BASE);
  port.ram[0x23] = 2;
  same((await unit.readStored()).name, 'MONO101', 'its name');
  const t = performance.now();
  const done = unit.programChange(5);
  const ping = unit.ping();
  await done;
  await ping;
  ok(port.log.at(-1).t - port.log.at(-2).t > 200 && performance.now() - t > 200, 'nothing goes out while the unit loads it');
  port.ram[0x23] = 0;
  await unit.readSound();
  same([unit.stored, seen], [false, [true, false]], 'told');
};

tests['unit: lost answers, refusals, wrong read-back'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  const links = [];
  unit.addEventListener('link', (e) => links.push(e.detail.ok));
  port.drop = 2;
  await unit.ping();
  same(port.log.length, 3, 'two tries lost, the third heard');
  port.drop = 9;
  await fails(() => unit.ping(), TimeoutError, 'silence');
  same(port.log.length, 7, 'three tries, and the first ping of the next round');
  await sleep(120);
  same(port.log.length, 9, 'which ends too');
  port.drop = 0;
  await unit.ping();
  same(links, [true, false, true], 'link events');
  await fails(() => unit.poke(SPACE.CODE, 0, [1]), RefusedError, 'a poke to the EPROM');
  port.drop = 1;
  const before = port.log.length;
  await fails(() => unit.pressKey('STORE'), TimeoutError, 'a key press whose answer is lost');
  await sleep(10);
  same(port.log.slice(before).map((x) => x.bytes[7]), [2, 0], 'is not repeated: only a ping asks who is there');
  port.badByte = 0x42;
  await fails(() => unit.poke(SPACE.EEPROM, 0x40, [1, 2, 3, 4]), VerifyError, 'a worn byte');
};

tests['unit: a late answer to an earlier try or request does no harm'] = async () => {
  const port = new FakePort({ latency: 40 });
  const unit = new Unit(port, fast);
  port.ram[0x24] = 77;
  same((await unit.peek(SPACE.IRAM, 0x24, 1))[0], 77, 'the late answer counts');
  port.latency = 1;
  port.ram[0x25] = 5;
  same((await unit.peek(SPACE.IRAM, 0x25, 1))[0], 5, 'and its double is not taken for the next one');
  port.onmessage(Uint8Array.of(0xF0, 1, 2, 0xF7));
};

tests['unit: polling waits for everything else, notes for nothing'] = async () => {
  const port = new FakePort({ latency: 30 });
  const unit = new Unit(port, { identified: true });
  const order = [];
  const low = [1, 2, 3].map((n) => unit.peek(SPACE.IRAM, n, 1, { low: true }).then(() => order.push(`low ${n}`)));
  const high = unit.ping().then(() => order.push('ping'));
  const t = performance.now();
  unit.noteOn(45, 100);
  unit.noteOff(45);
  same(port.shorts(), ['90 2d 64', '80 2d 00'], 'notes');
  ok(performance.now() - t < 5, 'at once');
  await Promise.all([...low, high]);
  same(order, ['low 1', 'ping', 'low 2', 'low 3'], 'order');
};

tests['unit: a flood of controls keeps to the wire and loses no last value'] = async () => {
  const port = new FakePort({ latency: 60 });
  const unit = new Unit(port, { identified: true });
  const ping = unit.ping();
  for (let v = 0; v < 128; v++) {
    unit.cc(70, v);
    unit.cc(71, 127 - v);
  }
  unit.noteOn(40);
  const behind = port.log.slice(1).reduce((n, x) => n + x.bytes.length, 0);
  ok(behind <= 40, `${behind} bytes while the unit is busy`);
  await ping;
  await sleep(100);
  const s = port.shorts();
  same(s.slice(-3), ['b0 46 7f', 'b0 47 00', '90 28 5a'], 'the end');
  const start = port.log[0].t;
  const bytes = port.log.reduce((n, x) => n + x.bytes.length, 0);
  ok(bytes * 0.32 < port.log.at(-1).t - start + 20, 'speed');
  return `256 controls became ${s.length - 1}`;
};

tests['unit: controls, channels and what blocks them'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  await unit.connect();
  await sleep(40);                                                  // until the wire is free
  same([unit.set('cutoff', 80.4), unit.set('606.kick.level', 90), unit.noteOn(36, 100, 'drum')], [true, false, false], 'program 0');
  same(port.shorts(), ['b0 46 50'], 'sent');
  ok(await unit.programChange(1), 'program change');
  same([unit.set('606.kick.level', 90), unit.noteOn(36, 100, 'drum'), unit.program], [true, true, 1], 'program 1');
  same(port.shorts().slice(1), ['c0 01', 'b9 14 5a', '99 24 64'], 'on the drum channel');
  await unit.setChannel('drum', 1);
  same([unit.settings.drum, port.eeprom[0x3F9]], [1, 1], 'stored');
  ok(unit.blocked('303', 'cc') && !unit.noteOn(40) && !unit.blocked('303', 'program'), 'the same channel');
  await unit.setChannel('drum', 10);
  await unit.set('channel303', 0);
  ok(!unit.cc(70, 1) && !(await unit.programChange(2)), 'the 303 is off');
  await unit.setChannel('303', 5);
  unit.cc(70, 1);
  same(port.shorts().at(-1), 'b4 46 01', 'channel 5');
  await unit.poke(SPACE.EEPROM, 0x3EA, [2, 2]);
  ok(unit.blocked('303', 'cc') && unit.blocked('303', 'program'), 'receive switches off');
  await unit.receiveAll();
  same([port.eeprom[0x3EA], port.eeprom[0x3EB], unit.blocked('303', 'cc')], [3, 3, null], 'and on');
};

tests['unit: the unit hears nothing for a while after a program change'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, { identified: true });
  const done = unit.programChange(1);
  unit.cc(70, 10);
  const ping = unit.ping();
  await Promise.all([done, ping]);
  const t = port.log.map((x) => x.t);
  same(port.log.map((x) => x.bytes[0]), [0xC0, 0xB0, 0xF0], 'order');
  ok(t[1] - t[0] > 20, `${t[1] - t[0]} ms`);
};

for (const build of [2, 3]) tests[`unit: drum pans survive the monitor of build ${build}`] = async () => {
  const port = new FakePort({ program: 2, build });
  const unit = new Unit(port, { identified: true });
  await unit.connect();
  await sleep(20);
  const pans = () => Array.from(port.ram.slice(0x5D, 0x62));
  same(pans(), [104, 80, 40, 36, 48], '808 after connecting');
  unit.set('808.lt.pan', 10);
  unit.set('808.ht.pan', 20);
  await unit.peek(SPACE.IRAM, 0x24, 9);
  same(pans(), [10, 80, 20, 36, 48], '808 after a peek');
  await unit.poke(SPACE.IRAM, 0x24, [1, 200]);
  same(pans(), [10, 80, 20, 36, 48], '808 after a poke');
  // build 2 needs the pans sent again behind every request, build 3 nothing
  same(port.shorts().filter((m) => m === 'b9 48 0a').length > 1, build === 2, 'put back');
  await unit.programChange(4);
  await unit.peek(SPACE.EEPROM, 0x123, 9);
  unit.set('max606c.snare.level', 100);
  same(port.snare, [100, 52], 'snare level with its pan');
  await unit.readSound();
  unit.set('max606c.snare.pan', 90);
  same(port.snare, [100, 90], 'snare pan with its level');
  same((await unit.readSound()).values['max606c.snare.level'], 100, 'known here');
  const asked = port.log.length;
  unit.set('max606c.snare.level', 101);
  same(port.log.length - asked, build === 2 ? 2 : 1, 'messages for the snare level');
  await unit.programChange(1);
  await unit.programChange(4);
  same((await unit.readSound()).values['max606c.snare.level'], 64, 'a program change resets it');
};

tests['unit: polling reports changes once, and a return'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  const seen = [];
  for (const type of ['sound', 'display', 'link', 'program']) unit.addEventListener(type, (e) => seen.push([type, e.detail]));
  await unit.connect();
  unit.startPolling({ display: 10, sound: 20 });
  await sleep(250);
  same(seen.map((x) => x[0]), ['link', 'sound', 'display'], 'at rest');
  port.ram[0x24] = 99;
  port.ram[0x79] = 3;
  await sleep(200);
  same(seen.slice(3).map((x) => x[0]), ['program', 'sound'], 'a change at the panel');
  same(seen.at(-1)[1].values.cutoff, 99, 'its value');
  port.drop = 1e9;
  await sleep(400);
  port.drop = 0;
  await sleep(1500);
  same(seen.slice(5).map((x) => [x[0], x[1].ok]), [['link', false], ['link', true]], 'unplugged and back');
  unit.stopPolling();
  await sleep(100);
  const n = port.log.length;
  await sleep(100);
  same(port.log.length, n, 'stopped');
};

tests['unit: closing'] = async () => {
  const port = new FakePort({ latency: 50 });
  const unit = new Unit(port, { identified: true });
  const waiting = [unit.ping(), unit.peek(SPACE.IRAM, 0, 1)];
  let closed = 0;
  unit.addEventListener('closed', () => closed++);
  port.onclose();
  for (const w of waiting) await fails(() => w, Error, 'under way');
  await fails(() => unit.ping(), Error, 'afterwards');
  same([closed, port.closed], [1, true], 'closed');
};

tests['unit: nothing but a ping before firmware 3.03 has answered'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, { timeout: 25, eepromTimeout: 30 });
  const tryAll = async (what) => {
    await fails(() => unit.turnWheel(1), UnidentifiedError, `${what}: the wheel`);
    await fails(() => unit.peek(SPACE.IRAM, 0, 1), UnidentifiedError, `${what}: a peek`);
    same([unit.noteOn(40), unit.cc(70, 1), unit.set('cutoff', 1), await unit.programChange(1)], [false, false, false, false], what);
  };
  port.deaf = 1e9;
  const ping = fails(() => unit.ping(), TimeoutError, 'silence');
  await tryAll('while it waits');
  await ping;
  await sleep(60);
  await tryAll('after silence');
  port.deaf = 0;
  port.tamper = (m) => { const b = m.slice(); if (b[7] === 0x40) b[8] = 2; return b; };
  same((await unit.ping()).major, 2, 'another firmware');
  await tryAll('after another firmware');
  same(new Set(port.log.map((x) => x.bytes[7])), new Set([0]), 'only pings');
  same(port.log.length, 4, 'and no more than needed');
  port.tamper = null;
  await unit.connect();
  await unit.turnWheel(1);
};

tests['unit: after a silence nothing but a ping goes out until it is the same unit again'] = async () => {
  const port = new FakePort({ program: 2 });
  const unit = new Unit(port, fast);
  const seen = [];
  unit.addEventListener('replaced', (e) => seen.push(e.detail));
  await unit.connect();
  unit.startPolling({ display: 10, sound: 20 });
  unit.noteOn(40);
  port.deaf = 1e9;
  await sleep(300);
  ok(!unit.linked, 'not lost');
  await sleep(150);
  let from = port.log.length;
  same([unit.noteOn(50), unit.noteOff(40), unit.cc(70, 9)], [false, false, false], 'notes and controls');
  await fails(() => unit.setChannel('303', 5), TimeoutError, 'a poke');
  await fails(() => unit.peek(SPACE.IRAM, 0, 1), TimeoutError, 'a peek');
  unit.sendNow([0x80, 40, 0]);
  await sleep(1200);
  same([...new Set(port.log.slice(from).map((x) => (x.bytes[0] === 0xF0 ? x.bytes[7] : 'short')))], [0], 'only pings');
  same(port.eeprom[0x3E8], 1, 'the channel');
  from = port.log.length;
  port.deaf = 0;
  await sleep(1300);
  ok(unit.linked && port.log.slice(from).some((x) => x.bytes.join() === '128,40,0'), 'the note is ended');
  same(seen, [], 'the same unit');
  // now with build 2 in it, whose monitor spoils the drum pans
  port.deaf = 1e9;
  await sleep(300);
  const two = new FakePort({ program: 2, build: 2 });
  Object.assign(port, { build: 2, at: two.at, ram: two.ram, deaf: 0 });
  from = port.log.length;
  await sleep(1300);
  same(seen, [{ version: '3.03', build: 2, flags: 0, ok: true }], 'noticed');
  same([port.log[from].bytes[7], unit.firmware.build], [0, 2], 'a ping first');
  same(Array.from(port.ram.slice(0x5D, 0x62)).slice(2), [40, 36, 48], 'untouched pans');
  ok(port.ram[0x5D] && port.ram[0x5E], `the pans the monitor works in: ${port.ram[0x5D]} ${port.ram[0x5E]}`);
  // and with another firmware
  port.deaf = 1e9;
  await sleep(300);
  port.tamper = (m) => { const b = m.slice(); if (b[7] === 0x40) b[8] = 2; return b; };
  from = port.log.length;
  port.deaf = 0;
  await sleep(1300);
  same([seen.length, seen[1]?.ok, unit.identified], [2, false, false], 'another firmware');
  same([...new Set(port.log.slice(from).map((x) => x.bytes[7]))], [0], 'gets only pings');
  unit.close();
};

tests['unit: what waits when one answer is lost goes on'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  await unit.connect();
  port.drop = 1;
  const press = fails(() => unit.pressKey('STORE'), TimeoutError, 'the lost one');
  const next = unit.peek(SPACE.IRAM, 0x39, 1);
  await press;
  same((await next)[0], 1, 'the one behind it');
  port.deaf = 1e9;
  const change = unit.peek(SPACE.IRAM, 0, 1).catch(() => {});
  unit._deafUntil = performance.now() + 1e4;
  const program = fails(() => unit.programChange(3), Error, 'a program change that never goes out');
  unit.close();
  await Promise.all([change, program]);
};

tests['unit: a restart is found, a lost line is not taken for one'] = async () => {
  const port = new FakePort({ program: 2 });
  port.ram[0x18] = 200;
  const unit = new Unit(port, fast);
  let restarts = 0;
  unit.addEventListener('restarted', () => restarts++);
  await unit.connect();
  unit.set('808.kick.level', 110);
  const level = async () => (await unit.readSound()).values['808.kick.level'];
  same([await level(), restarts], [110, 0], 'at rest');
  port.drop = 3;
  await fails(() => unit.ping(), TimeoutError, 'the cable is out');
  same([await level(), restarts], [110, 0], 'and in again: the unit still has it');
  port.drop = 3;
  await fails(() => unit.ping(), TimeoutError, 'switched off');
  port.ram[0x18] = 3;
  same([await level(), restarts], [64, 1], 'and on, in the same program');
  // two readings at once: the one that comes in late is no step back
  port.ram[0x18] = 50;
  await unit.readSound();
  const slow = unit.readSound({ low: true });
  await sleep(4);
  port.ram[0x18] = 51;
  await Promise.all([unit.readSound(), slow]);
  same(restarts, 1, 'overtaken');
};

tests['unit: a drum decay that an LFO moves is shown where the LFO has it'] = async () => {
  const port = new FakePort({ program: 1 });
  const unit = new Unit(port, fast);
  await unit.connect();
  unit.set('606.kick.decay', 100);
  port.ram.set([0x70, 0, 0, 0, 0, 0, 64], 0xD1);          // LFO 1 on the kick's decay, depth 0
  const decay = async () => (await unit.readSound()).values['606.kick.decay'];
  same(await decay(), 100, 'depth 0: the decay is left alone');
  port.ram[0xD3] = 20;
  same(await decay(), 64, 'its base');
  port.ram[0xD7] = 90;
  port.ram[0x79] = 3;
  same(await decay(), 90, 'as build 2 keeps it through a program change');
  port.ram.set([0x70, 0, 5, 0, 0, 0, 30], 0xD8);
  same(await decay(), 30, 'the second LFO writes last');
  port.ram[0xDA] = 0;
  port.ram[0xD3] = 0;
  same(await decay(), 30, 'and leaves it there');
};

tests['unit: letting go ends the notes that are on, and only those'] = async () => {
  const quiet = new FakePort();
  const a = new Unit(quiet, fast);
  await a.connect();
  a.noteOn(40);
  a.noteOff(40);
  await sleep(60);
  quiet.log.length = 0;
  a.close();
  same(quiet.log.length, 0, 'no note, no message');
  const port = new FakePort({ latency: 50 });
  const unit = new Unit(port, fast);
  unit.noteOn(41);
  unit.noteOn(45);
  unit.peek(SPACE.IRAM, 0, 64).catch(() => {});
  for (let i = 0; i < 30; i++) unit.cc(70 + i % 16, i);      // more than may wait on the line
  unit.noteOff(45);
  port.log.length = 0;
  unit.releaseNotes();
  same(port.shorts(), ['80 29 00', '80 2d 00'], 'at once');
  unit.close();
};

tests['unit: setups on the fake port'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  port.ram[0x24] = 42;
  same((await unit.setups.list()).map((s) => s.ok), Array(8).fill(false), 'all empty');
  const [saved, bytes] = await Promise.all([unit.setups.save(3), unit.setups.export(3)]);
  same([saved.values.cutoff, bytes.length], [42, SETUP_LENGTH], 'saved');
  await fails(() => unit.setups.load(2), Error, 'an empty one');
  const bad = bytes.slice();
  bad[7]++;
  await fails(() => unit.setups.import(1, bad), Error, 'a damaged file');
  await fails(async () => unit.setups.save(8), RangeError, 'slot 8');
  port.ram[0x4C] = 22;
  port.ram[0x56] = 0x41;
  await unit.setups.import(1, bytes);
  same([hex(port.eeprom.slice(48, 88)), port.ram[0x56]], [hex(bytes), 1], 'imported, and the page looks again');
  await unit.setups.erase(3);
  same((await unit.setups.list()).map((s) => s.ok), [false, true, false, false, false, false, false, false], 'erased');
};

tests['unit: a setup for a later build is told apart, and not loaded'] = async () => {
  for (const [n, why] of [[3, '808 kit'], [4, 'program 5']]) {
    const port = new FakePort();
    const unit = new Unit(port, fast);
    port.eeprom.set(unhex(V.setups.slots[n].bytes), SLOT_SIZE);
    await unit.ping();
    const x = (await unit.setups.list())[1];
    ok(!x.ok && x.newer?.includes(why), `${x.ok} ${x.newer}`);
    const e = await fails(() => unit.setups.load(1), Error, why);
    ok(e.message.includes(why), e.message);
    same(port.log.filter((m) => m.bytes[7] === 2).length, 0, 'nothing written');
    same(hex(await unit.setups.export(1)), V.setups.slots[n].bytes, 'it can be saved as a file');
    unit.close();
    const able = new FakePort({ flags: 15 });
    able.eeprom.set(unhex(V.setups.slots[n].bytes), SLOT_SIZE);
    const later = new Unit(able, fast);
    await later.ping();
    ok((await later.setups.list())[1].ok, 'good for the build that can');
    later.close();
  }
};

tests['unit: a write that goes astray is told'] = async () => {
  const port = new FakePort();
  const unit = new Unit(port, fast);
  const strays = [];
  unit.addEventListener('stray', (e) => strays.push(e.detail));
  const send = port.send.bind(port);
  let lose = 9;                                           // the place of a0 in the frame
  port.send = (b) => {
    if (lose && b[7] === 2 && b[9] === 0x31) {
      const at = lose;
      lose = 0;
      return send(Array.from(b).filter((_, i) => i !== at));
    }
    return send(b);
  };
  const bytes = unhex(V.setups.slots[0].bytes);
  await fails(() => unit.setups.import(1, bytes), VerifyError, 'told');
  same([strays.length, hex(port.eeprom.slice(48, 88))], [1, hex(bytes)], 'and it is stored');
  // a late second answer is none
  port.latency = 35;
  await unit.poke(SPACE.EEPROM, 0x60, [1]);
  await unit.poke(SPACE.EEPROM, 0x64, [1]);
  await sleep(100);
  same(strays.length, 1, 'no more');
  unit.close();
};

// ---- unit.js on the firmware ------------------------------------------------------------------------------------------
async function demo() {
  const port = createDemoPort({ persist: false });
  await port.ready;
  await sleep(2200);                                                // past the version on the display
  // the browser may run the emulator late, so a longer time-out than on a real line
  const unit = new Unit(port, { timeout: 600, eepromTimeout: 800 });
  await unit.connect();
  return unit;
}

tests['firmware: sound, keys, wheel and display'] = async () => {
  const unit = await demo();
  const sound = await unit.readSound();
  same([unit.firmware.version, unit.firmware.build, unit.features, sound.program, sound.running], ['3.03', 5, FULL, 0, false], 'hello');
  for (const p of P.paramsFor(0)) if (p.default !== null && p.addr) same(sound.values[p.id], p.default, p.id);
  same((await unit.readDisplay()).text, '--', 'idle');
  for (const [id, v] of [['cutoff', 100], ['osc2Semitones', 71], ['lfo1Speed', 99], ['delaySync', 72], ['fxMode', 127], ['bassRandom', 5]]) unit.set(id, v);
  unit.noteOn(45, 120);
  const { values, note } = await unit.readSound();
  same([values.cutoff, values.osc2Semitones, values.lfo1Speed, values.delaySync, values.fxMode, values.bassRandom, note], [100, 71, 99, 72, 127, 5, 45], 'set');
  let d = await unit.readDisplay();
  same([d.text, d.shows, d.note], ['--', 'idle', null], 'notes do not show');
  unit.noteOff(45);
  await unit.pressKey('EQ LO');
  await sleep(60);
  d = await unit.readDisplay();
  same([d.text, d.page, d.leds['EQ LO']], ['CU', 'CU', true], 'the cutoff page');
  await unit.turnWheel(-3);
  await unit.turnWheel(-2);
  await sleep(40);
  d = await unit.readDisplay();
  same([d.text, d.shows, d.note, (await unit.readSound()).values.cutoff], ['95', 'page', null, 95], 'five steps down');
  await unit.pressKey('IN/OUT');
  await sleep(400);
  ok((await unit.readSound()).running && (await unit.readDisplay()).step !== null, 'running');
  await unit.pressKey('IN/OUT');
  await sleep(60);
  ok(!(await unit.readSound()).running, 'stopped');
  same((await unit.readSound()).overflow, 0, 'bytes lost');
  unit.close();
};

tests['firmware: program 6 and its two kits'] = async () => {
  const unit = await demo();
  ok(await unit.programChange(6), 'chosen');
  same([(await unit.readSound()).program, unit.kit], [6, '606'], 'it runs');
  const [left, right] = ['808l', '606'].map((kit) => P.paramsFor(6, unit.kit).filter((p) => p.kit === kit));
  same([left.length, right.length], [11, 11], 'the controls');
  left.forEach((p, i) => unit.set(p.id, 30 + i));
  right.forEach((p, i) => unit.set(p.id, 80 + i));
  const { values } = await unit.readSound();
  left.forEach((p, i) => same(values[p.id], 30 + i, p.id));
  right.forEach((p, i) => same(values[p.id], 80 + i, p.id));
  const word = async (slot) => new DataView((await unit.peek(SPACE.DSP, 4 * slot, 4)).buffer).getUint32(0);
  const level = (kit) => V.drums.ccs.find((c) => c.kit === kit && c.cc === 20).table;
  same([await word(0x99), await word(0x59)], [level(4)[30 >> 1], level(1)[80 >> 1]], 'the kicks\' levels in the DSP');
  same(await word(0x9B), 0, 'no hit yet');
  unit.noteOn(36, 100);
  ok(await word(0x9B) > 0 && await word(0x5B) === 0, 'a kick on the 808 only');
  await unit.programChange(1);
  await unit.programChange(6);
  same((await unit.readSound()).values['808l.kick.level'], 64, 'reset by a program change');
  same((await unit.readSound()).overflow, 0, 'bytes lost');
  unit.close();
};

tests['firmware: Program Changes 7 to 10'] = async () => {
  const unit = await demo();
  const state = async () => {
    const s = await unit.readSound();
    return [s.program, s.kit, s.values.fxMode > 0, s.gated, s.values.inputLevel];
  };
  for (const [n, want] of [[7, [1, '808s', false, false, 0]], [1, [1, '606', false, false, 0]], [8, [3, '808s', false, false, 0]], [9, [0, null, true, false, 127]],
    [10, [0, null, false, true, 127]], [0, [0, null, false, false, 0]], [10, [0, null, false, true, 127]], [3, [3, '606', false, false, 0]]]) {
    ok(await unit.programChange(n), `sent ${n}`);
    const at = [unit.program, unit.kit];
    same(await state(), want, `after ${n}`);
    same(at, want.slice(0, 2), `known at once, ${n}`);
  }
  await fails(() => unit.programChange(11), RangeError, 'there is no 11');
  unit.close();
};

tests['midilog: words, size and what is left out'] = async () => {
  const at = { ch303: 1, drum: 10, program: 1, kit: '606' };
  for (const [bytes, text] of [[[0x90, 33, 110], 'Ch 1 (303): note on A1, velocity 110'], [[0x90, 33, 0], 'Ch 1 (303): note off A1'], [[0x80, 33, 0], 'Ch 1 (303): note off A1'],
    [[0x99, 36, 100], 'Ch 10 (drums): note on C2, kick, velocity 100'], [[0xB0, 71, 101], 'Ch 1 (303): CC 71 = 101  Filter, resonance: 80 %'],
    [[0xB9, 22, 64], 'Ch 10 (drums): CC 22 = 64  Kick, decay: 65 ms'], [[0xB4, 71, 1], 'Ch 5: CC 71 = 1'], [[0xC0, 7], 'Ch 1 (303): program 7  303 saw + 808'], [[0xF8], 'Clock'],
    [[0xE0, 0, 64], 'Ch 1 (303): pitch bend 0'], [[0xF0, 1, 2, 0xF7], 'Unknown SysEx'], [stock.DUMP, 'Original firmware: send the memory'], [wire.ping(), 'Monitor: ping'], [wire.peek(2, 0x3E8, 4), 'Monitor: read 4 from EEPROM 3E8'],
    [wire.poke(3, 4 * 0x4C, [0x80, 0, 0, 1]), 'Monitor: write 80 00 00 01 to DSP c(4c)'], [wire.poke(0, 0x54, [0xFD]), 'Monitor: turn the wheel by -3']]) {
    same(describe(bytes, at), text, text);
  }
  same(describe([0x90, 42, 9], { ...at, program: 6 }), 'Ch 1 (303): note on F#2, closed hat, velocity 9', 'program 6\'s other kit');
  const log = new MidiLog(100);
  for (let i = 0; i < 50; i++) log.add(true, [0x90, i, 1], at);
  same([log.size, log.entries.length, log.entries.at(-1).bytes[1]], [99, 33, 49], 'the newest');
  log.add(true, wire.peek(0, 0, 4), at);
  log.add(true, wire.poke(2, 0x180, [1, 2, 3, 4]), at);
  same([log.entries.length, log.hidden], [33, 2], 'reads and blocks are left out, and counted');
  log.bulk = true;
  log.add(true, wire.peek(0, 0, 4), at);
  ok(log.size <= 100 && log.entries.at(-1).text.includes('read 4'), 'or kept');
  log.paused = true;
  log.add(true, [0xF8], at);
  ok(log.entries.at(-1).bytes.length > 1, 'paused');
  log.clear();
  same([log.size, log.entries.length, log.hidden], [0, 0, 0], 'cleared');
  log.paused = false;
  log.add(false, stock.pack(new Uint8Array(1024)), at);
  same([log.size, log.entries[0].length], [80, 1184], 'a long one by its size');
  log.clear();
  const inner = createDemoPort();
  await inner.ready;
  const unit = new Unit(listenIn(inner, log, () => at), { timeout: 600, eepromTimeout: 800 });
  await unit.connect();
  log.clear();
  unit.cc(70, 5);
  await unit.ping();
  const seen = log.entries.map((e) => [e.out, hex(e.bytes)]);
  same(seen.slice(0, 2), [[true, 'b04605'], [true, hex(wire.ping())]], 'out');
  ok(seen.at(-1)[0] === false && seen.at(-1)[1].startsWith('f000203200070840'), 'in');
  unit.close();
};

tests['stock: the dump, the chip files, who is there'] = async () => {
  const memory = Uint8Array.from({ length: 1024 }, (_, i) => (i * 73 + (i >> 3)) & 0xFF);
  const dump = stock.pack(memory);
  same([dump.length, stock.dumpProblem(dump), hex(stock.unpack(dump).slice(0, 1024))], [stock.DUMP_LENGTH, null, hex(memory)], 'there and back');
  ok(stock.dumpProblem(dump.slice(0, 900)) && stock.dumpProblem([...dump.slice(0, 900), 0xF7]).includes('not whole') && stock.dumpProblem([1, 2]), 'cut');
  const bad = dump.slice();
  bad[1180] ^= 8;
  ok(stock.dumpProblem(bad).includes('end mark') && !stock.isDemoDump(dump), 'damaged');
  for (const image of stock.IMAGES) {
    const file = await stock.imageFile(image);                      // (it checks the SHA-256)
    same([file.length, file.reduce((a, b) => a + b, 0).toString(16).toUpperCase().padStart(8, '0')], [32768 * image.copies, image.sum], image.name);
  }
  same(Object.fromEntries(stock.IMAGES.map((x) => [x.name, x.sha256])), V.files, 'as in firmware/SHA256SUMS');
  const unit = new stock.StockDemo();
  same(await stock.whoIsThere(unit, 60), { kind: 'stock' }, 'the original');
  const own = await stock.ask(unit, stock.DUMP, stock.isDump, 2000);
  same([stock.dumpProblem(own), stock.isDemoDump(own)], [null, true], 'its dump');
  unit.trouble = 'cut';
  ok(stock.dumpProblem(await stock.ask(unit, stock.DUMP, stock.isDump, 2000)), 'breaks off');
  unit.trouble = 'none';
  unit.send(dump);
  same(hex(unit.restored), hex(memory), 'given back');
  unit.chip = '3.03';
  same(await stock.whoIsThere(unit, 60), { kind: 'ours', version: '3.03', build: stock.IMAGE_BUILD }, 'the new one');
  same(await stock.ask(unit, stock.DUMP, stock.isDump, 60), null, 'which gives no dump');
  unit.trouble = 'silent';
  same(await stock.whoIsThere(unit, 60), { kind: 'silent' }, 'nobody');
};

tests['firmware: every drum control and pan, with the monitor busy'] = async () => {
  const unit = await demo();
  for (const program of [2, 4, 1, 3]) {
    ok(await unit.programChange(program), `program ${program}`);
    if (program === 3) {
      unit.set('drumBox', 127);
      await sleep(60);
    }
    const mine = P.paramsFor(program, unit.kit).filter((p) => p.kit);
    ok(mine.length > 10, `kit ${unit.kit}`);
    mine.forEach((p, i) => unit.set(p.id, 30 + i));
    const { values } = await unit.readSound();
    mine.forEach((p, i) => same(values[p.id], 30 + i, p.id));
    const word = async (slot) => (await unit.peek(SPACE.DSP, 4 * slot, 4))[0];
    const at = (id) => 30 + mine.findIndex((p) => p.id === id);
    if (program === 2) {
      unit.noteOn(41, 100, 'drum');                                 // the low tom takes its pan at the hit
      const pan = at('808.lt.pan');
      const slot = tomPanSlot();
      near((await word(slot + 6)) * 2, 4 * Math.min(pan, 63), 0.02, 'the low tom\'s right side');
    }
    if (program === 4) {
      const [level, pan] = [at('max606.snare.level'), at('max606.snare.pan')];
      const mid = V.drums.ccs.find((c) => c.kit === 3 && c.cc === 24);
      const left = await unit.peek(SPACE.DSP, 4 * 0x71, 4);
      const right = await unit.peek(SPACE.DSP, 4 * 0xB2, 4);
      const [gl, gr] = P.curves.pan(pan);
      const want = mid.table[level >> 1];
      near(new DataView(left.buffer).getUint32(0), want * gl, 1e-3, 'snare left');
      near(new DataView(right.buffer).getUint32(0), want * gr, 1e-3, 'snare right');
    }
  }
  same((await unit.readSound()).overflow, 0, 'bytes lost');
  unit.close();
};

tests['firmware: drum decays under an LFO, and a restart'] = async () => {
  const unit = await demo();
  const has = async (what, want) => {
    const { values } = await unit.readSound();
    const program = unit.program;
    const [base] = await unit.peek(SPACE.IRAM, 0xD7, 1);
    same([values['606.kick.decay'], base, program], want, what);
  };
  const target = P.LFO_TARGETS.find((o) => o.label === 'Kick decay').from;
  await unit.programChange(1);
  unit.set('606.kick.decay', 100);
  unit.set('lfo1Depth', 20);
  unit.set('lfo1Target', target);
  await sleep(30);
  await has('chosen: from the middle', [64, 64, 1]);
  unit.set('606.kick.decay', 90);
  await sleep(30);
  await has('set', [90, 90, 1]);
  await unit.programChange(3);
  await has('a program change sets it back (build 2 kept it)', [64, 64, 3]);
  unit.set('606.kick.decay', 90);
  await sleep(30);
  await unit.setups.save(1);
  unit.set('606.kick.decay', 10);
  await sleep(30);
  await has('moved', [10, 10, 3]);
  await unit.setups.load(1);
  await has('from a setup', [90, 90, 3]);
  unit.set('lfo1Depth', 0);
  await sleep(30);
  await has('the LFO off: it stays there', [90, 90, 3]);
  // switched off and on in the same program
  await unit.setups.save(0);
  await unit.programChange(3);
  unit.set('606.kick.level', 110);
  await unit.readSound();
  let restarts = 0;
  unit.addEventListener('restarted', () => restarts++);
  unit.port.powerCycle();
  await sleep(1500);
  same([(await unit.readSound()).values['606.kick.level'], unit.program, restarts], [64, 3, 1], 'after a power cycle');
  unit.close();
};

/** The DSP slot of the left pan gain of the 808's toms: the one of 86-8B that no pan CC writes. The right one is 6 further on. */
function tomPanSlot() {
  const pans = V.responds.find((r) => r.program === 2 && r.channel === 'drum').dsp;
  const used = new Set([70, 71, 75, 77, 78].map((cc) => pans[cc][0]));
  return Array.from({ length: 6 }, (_, i) => 0x86 + i).find((s) => !used.has(s));
}

tests['firmware: setups'] = async () => {
  const unit = await demo();
  unit.set('cutoff', 33);
  await unit.programChange(3);
  const saved = await unit.setups.save(5);
  same([saved.program, saved.values.cutoff], [3, 33], 'saved');
  const file = await unit.setups.export(5);
  unit.set('cutoff', 90);
  await unit.programChange(0);
  const sound = await unit.setups.load(5);
  same([sound.program, sound.values.cutoff, unit.program], [3, 33, 3], 'loaded');
  await unit.setups.import(6, file);
  await unit.setups.erase(5);
  same((await unit.setups.list()).map((s) => s.ok), [false, false, false, false, false, false, true, false], 'the list');
  unit.set('cutoff', 90);
  same((await unit.setups.load(6)).values.cutoff, 33, 'the imported one');
  // the kit is kept in it
  unit.set('drumBox', 127);
  same((await unit.setups.save(2)).values.drumBox, 127, 'saved with the 808');
  unit.set('drumBox', 0);
  same((await unit.setups.load(6)).kit, '606', 'the older one has the 606');
  same((await unit.setups.load(2)).kit, '808s', 'and that one the 808');
  unit.close();
};

tests['firmware: a program stored by the reference messages, and program 5'] = async () => {
  const unit = await demo();
  same([unit.stored, await unit.readStored()], [false, null], 'none at first');
  for (let at = 0; at < V.stored.messages.length; at++) {
    const f = unhex(V.stored.messages[at]);
    await unit.request('poke', f, undefined, { timeout: 900 });
  }
  same((await unit.readStored()).name, 'MONO101', 'stored');
  same(hex(await unit.peek(SPACE.EEPROM, stored.BASE, V.stored.data.length / 2)), V.stored.data, 'its bytes');
  same([await unit.programChange(5), (await unit.readSound()).program], [true, 5], 'it runs');
  const word = async (slot) => hex(await unit.peek(SPACE.DSP, 4 * slot, 4));
  same([await word(0x14), await word(0x5C)], [V.stored.coefs['14'], V.stored.coefs['5c']], 'with its own values');
  unit.set('cutoff', 127);
  ok(await word(0x14) !== V.stored.coefs['14'], 'its cutoff follows');
  same([unit.noteOn(36, 100, 'drum'), unit.kit], [false, null], 'no drums');
  await unit.setups.save(4);
  await unit.programChange(0);
  const sound = await unit.setups.load(4);
  same([sound.program, sound.values.cutoff, await word(0x14)], [5, 127, V.stored.coefs['14']], 'from a setup it comes as it is stored');
  same((await unit.readSound()).overflow, 0, 'bytes lost');
  unit.close();
};

window.coreTests = tests;
