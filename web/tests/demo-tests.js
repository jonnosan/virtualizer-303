/**
 * The demo unit's tests, run in the browser by test_demo.py. Each returns a short note on what it saw, or throws.
 */
import { Board } from '../js/demo/board.js';
import { DspChip, compileProgram, decode, shiftOut, SAMPLE_RATE } from '../js/demo/dsp.js';
import { Machine, freshEeprom, EEPROM_WRITE_CYCLES } from '../js/demo/machine.js';
import { Resampler } from '../js/demo/resampler.js';
import { createDemoPort, MessageSplitter, STORAGE_KEY } from '../js/demo/demo.js';

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes, crc = 0) {
  crc = ~crc;
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return ~crc >>> 0;
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(ok, note) {
  if (!ok) throw new Error(note);
}
function same(got, want, note) {
  assert(JSON.stringify(got) === JSON.stringify(want), `${note}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}
async function json(name) {
  return (await fetch(`data/${name}`)).json();
}
async function firmware() {
  return new Uint8Array(await (await fetch('../assets/firmware-3.03-plain.bin')).arrayBuffer());
}
const PING = [0xF0, 0x00, 0x20, 0x32, 0x7F, 0x07, 0x48, 0x00, 0xF7];
/** The answer to a ping says version 3.03, build 3. What follows that differs from build to build: it is not looked at. */
const PING_REPLY = 'f000203200070840030303';
const isPing = (msg, note) => same(hex(msg).slice(0, PING_REPLY.length), PING_REPLY, note);
function peek(space, addr, n) {
  return [0xF0, 0, 0x20, 0x32, 0x7F, 7, 0x48, 1, space, addr & 0x7F, (addr >> 7) & 0x7F, addr >> 14, n, 0xF7];
}
function peeked(msg) {
  return Array.from({ length: msg[12] }, (_, i) => (msg[13 + 2 * i] << 4) | msg[14 + 2 * i]);
}

/** Every step of the script of data/demo-board.json gives what the Python emulator gave. */
async function boardParity(eepromWriteCycles) {
  const { steps, seconds } = await json('demo-board.json');
  const image = await firmware();
  const log = {};
  const entry = new Uint8Array(6), view = new DataView(entry.buffer);
  const power = (ee) => {
    const b = new Board(image, ee, { eepromWriteCycles });
    b.onxwrite = (lo, v) => {
      view.setUint32(0, b.cycles, true);
      entry[4] = lo;
      entry[5] = v;
      if (lo < 0x30) {
        log.dsp = crc32(entry, log.dsp);
        log.ndsp++;
      } else {
        log.disp = crc32(entry, log.disp);
        log.ndisp++;
      }
    };
    return b;
  };
  let b = power(freshEeprom()), sent = 0, dsp = 0, disp = 0;
  const names = ['cycles', 'pc', 'MIDI out', 'DSP writes', 'DSP crc', 'display writes', 'display crc', 'RAM', 'registers',
    'EEPROM', 'digits', 'stack'];
  steps.forEach(([step, want], n) => {
    Object.assign(log, { dsp: 0, disp: 0, ndsp: 0, ndisp: 0 });
    if (step[0] === 'midi') {
      b.midiIn(unhex(step[1]));
      b.runMs(step[2]);
    } else if (step[0] === 'press') {
      b.key = step[1];
      b.runMs(step[2]);
      b.key = 0;
      b.runMs(step[3]);
    } else if (step[0] === 'wheel') {
      for (let i = 0; i < Math.abs(step[1]); i++) {
        b.wheelBegin(step[1] > 0);
        b.runMs(1);
        b.wheelEnd();
        b.runMs(4);
      }
    } else {
      b = power(b.ee.mem);
    }
    const got = [b.cycles, b.pc, hex(b.takeTx()), log.ndsp, log.dsp, log.ndisp, log.disp, crc32(b.iram), crc32(b.sfr),
      crc32(b.ee.mem), hex(b.digits), b.maxSp];
    names.forEach((name, i) => same(got[i], want[i], `step ${n} ${JSON.stringify(step)}, ${name}`));
    sent += want[2].length / 2;
    dsp += want[3];
    disp += want[5];
  });
  return `${steps.length} steps, ${seconds} s of unit time: ${sent} MIDI bytes, ${dsp} DSP and ${disp} display writes the same`;
}

const word24 = (out, at, v) => {
  out[at] = v;
  out[at + 1] = v >> 8;
  out[at + 2] = v >> 16;
};

/** Firmware and DSP together give the same samples as the Python board driving the Python DSP, for the five programs and a stored one. */
async function soundParity(compile) {
  const { programs, stored } = await json('demo-sound.json');
  const image = await firmware();
  const eeprom = freshEeprom();
  eeprom.set(unhex(stored), 0x180);
  const notes = [];
  for (const p of programs) {
    const unit = new Machine(image, eeprom, { compile, eepromWriteCycles: 0 });
    const { board } = unit;
    board.runMs(400);
    board.midiIn([0xC0, p.program]);
    board.runMs(400);
    unit.startSound();
    assert(unit.chip.compiled === compile, `compiled: ${unit.chip.compiled}`);
    const todo = p.script.slice(), one = new Int32Array(2), buf = new Uint8Array(256 * 6);
    for (let i = 0; i < p.blocks.length * 256; i++) {
      while (todo.length && unit.origin + todo[0][0] * 1000 <= board.cycles) board.midiIn(unhex(todo.shift()[1]));
      unit.render(1, one);
      word24(buf, (i % 256) * 6, one[0]);
      word24(buf, (i % 256) * 6 + 3, one[1]);
      if (i % 256 === 255) same(crc32(buf), p.blocks[i >> 8], `program ${p.program}, samples ${i - 255}-${i}`);
    }
    same(crc32(new Uint8Array(unit.chip.c.buffer)), p.c, `program ${p.program}: coefficient memory at the end`);
    const d = new Uint8Array(768);
    unit.chip.d.forEach((v, k) => word24(d, 3 * k, v));
    same(crc32(d), p.d, `program ${p.program}: data memory at the end`);
    notes.push(p.blocks.length * 256);
  }
  return `${notes.join(', ')} samples of programs 0-5, bit for bit`;
}

/** Random programs: every instruction, saturation, odd addressing. */
async function randomPrograms(compile) {
  const { random } = await json('demo-sound.json');
  const used = new Set();
  let compiled = 0;
  random.forEach((t, n) => {
    const chip = new DspChip({ compile });
    const words = [0, 0x20];
    for (let i = 0; i < t.words.length; i += 6) words.push(parseInt(t.words.slice(i, i + 6).padEnd(6, '0'), 16));
    chip.load(words);
    compiled += chip.compiled ? 1 : 0;
    for (let k = 0; k < 256; k++) chip.c[k] = parseInt(t.c.slice(8 * k, 8 * k + 8), 16);
    chip.inL = (t.in[0] << 8) >> 8;
    chip.inR = (t.in[1] << 8) >> 8;
    const out = new Int32Array(96), state = new Uint8Array(48 * 6 + 1024 + 768);
    chip.run(48, out);
    assert(!chip.error, `program ${n}: ${chip.error}`);
    out.forEach((v, i) => word24(state, 3 * i, v));
    state.set(new Uint8Array(chip.c.buffer), 48 * 6);
    chip.d.forEach((v, k) => word24(state, 48 * 6 + 1024 + 3 * k, v));
    same(crc32(state), t.crc, `random program ${n}`);
    for (const w of words.slice(2)) {
      const i = decode(w);
      if (i) used.add(i.ctl < 0 ? `1:${i.f1}` : `3:${i.ctl}`).add(`2:${i.f2}`);
    }
  });
  if (compile) same(compiled, random.length, 'compiled');
  return `${random.length} programs, ${used.size} kinds of instruction`;
}

/** The two implementations against each other for longer, with the sequencer running and knobs moving. */
async function compiledAgainstInterpreted() {
  const image = await firmware();
  let samples = 0;
  for (let program = 0; program < 5; program++) {
    const units = [true, false].map((compile) => new Machine(image, null, { compile }));
    const outs = units.map(() => new Int32Array(1024));
    for (const u of units) {
      u.runMs(400);
      u.board.midiIn([0xC0, program, 0xB0, 105, 127, 0xB0, 104, 127]);
      u.startSound();
    }
    same(units.map((u) => u.chip.compiled), [true, false], 'compiled');
    let seed = program + 1;
    for (let i = 0; i < 180; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const cc = 70 + ((seed >> 8) % 26), v = (seed >> 16) & 0x7F;
      units.forEach((u, k) => {
        if (i % 8 === 0) u.board.midiIn([0xB0, cc, v, 0x90, 30 + (v % 40), 110]);
        u.render(512, outs[k]);
      });
      for (let k = 0; k < 1024; k++) assert(outs[0][k] === outs[1][k], `program ${program}, sample ${i * 512 + (k >> 1)}`);
      samples += 512;
    }
  }
  return `${samples} samples the same`;
}

/** How much faster than real time, whole unit, per program. */
async function speed(compile) {
  const image = await firmware();
  const notes = [];
  let worst = Infinity;
  for (let program = 0; program < 5; program++) {
    const unit = new Machine(image, null, { compile });
    unit.runMs(400);
    unit.board.midiIn([0xC0, program, 0x90, 40, 110, 0xB0, 104, 127]);
    unit.startSound();
    const out = new Int32Array(1024);
    for (let i = 0; i < 100; i++) unit.render(512, out);                // let the browser optimise it
    const t0 = performance.now();
    same(unit.chip.compiled, compile, 'compiled');
    const n = compile ? 1000 : 300;
    for (let i = 0; i < n; i++) unit.render(512, out);
    const x = (n * 512) / SAMPLE_RATE / ((performance.now() - t0) / 1000);
    notes.push(x.toFixed(1));
    worst = Math.min(worst, x);
  }
  const cpu = new Machine(image);
  cpu.runMs(3000);
  const t0 = performance.now();
  cpu.runMs(10000);
  notes.push(`the 8051 alone ${(10000 / (performance.now() - t0)).toFixed(1)}`);
  assert(worst > (compile ? 4 : 1.2), `too slow: ${notes}`);
  return `x real time, programs 0-4: ${notes.join(', ')}`;
}

function moSaturation() {
  const slow = (m, s) => {                                              // the definition, on big integers
    m = BigInt(m);
    const lim = [0xf800000000000n, 0xfe00000000000n, 0xff80000000000n][s];
    const mixed = (v, mask) => (v & mask) !== 0n && (v & mask) !== mask;
    let over = false;
    if (s < 3) {
      over = mixed(m, lim);
      m <<= [0n, 2n, 4n][s];
    } else {
      m >>= 8n;
    }
    over = over || mixed(m, 0xf800000000000n);
    if (over) m = m & 0x8000000000000n ? -(1n << 47n) : (1n << 47n) - 1n;
    return m;
  };
  let n = 0;
  for (let e = 38; e < 53; e++) {
    for (const base of [2 ** e, 1.5 * 2 ** e, 1.25 * 2 ** e]) {
      for (const off of [-3, -1, 0, 1, 2]) {
        for (const sign of [1, -1]) {
          for (let s = 0; s < 4; s++) {
            const m = sign * (base + off);
            same(String(BigInt(shiftOut(m, s))), String(slow(m, s)), `shiftOut(${m}, ${s})`);
            n++;
          }
        }
      }
    }
  }
  return `${n} values`;
}

/** A program with a backward branch, or an unknown instruction, falls back instead of failing. */
function fallback() {
  const idle = (0x3F << 18) | (0x08 << 11);
  const loop = [0, 0x20, (0x12 << 18) | 0x400 | 0x100 | 1, (0x0A << 18) | 0x500 | 2, (0x3F << 18) | (0x50 << 11) | 1, idle];
  same(compileProgram(Uint32Array.from([...loop.slice(2), ...new Array(252).fill(0)])), null, 'compiled a loop');
  const chip = new DspChip();
  chip.load(loop);
  chip.poke(1, 5);
  const out = new Int32Array(4);
  chip.run(2, out);
  assert(chip.running && !chip.error && chip.a === -5, `A = ${chip.a} ${chip.error}`);
  chip.load([0, 0x20, 0x34 << 18, idle]);
  chip.run(2, out);
  assert(!chip.running && chip.error, 'an unknown instruction went unnoticed');
  same([...out], [0, 0, 0, 0], 'output');
  return 'interpreted; silent with a reason';
}

function resampler() {
  const notes = [];
  for (const rate of [44100, 48000, 96000]) {
    for (const hz of [100, 1000, 12000]) {
      const r = new Resampler(SAMPLE_RATE, rate);
      const l = new Float32Array(128), rr = new Float32Array(128);
      let t = 0, errE = 0, sigE = 0, n = 0;
      const delay = 24 / SAMPLE_RATE;                                   // the filter's centre
      for (let b = 0; b < 200; b++) {
        while (r.available < 512) {
          const f = new Float32Array(256);
          for (let i = 0; i < 128; i++, t++) {
            f[2 * i] = Math.sin((2 * Math.PI * hz * t) / SAMPLE_RATE);
            f[2 * i + 1] = -f[2 * i];
          }
          r.push(f);
        }
        assert(r.pull(l, rr), 'ran dry');
        for (let i = 0; i < 128; i++, n++) {
          if (n < 200) continue;
          const want = Math.sin(2 * Math.PI * hz * (n / rate - delay - 1 / SAMPLE_RATE));
          errE += (l[i] - want) ** 2;
          sigE += want ** 2;
          assert(Math.abs(l[i] + rr[i]) < 1e-6, 'channels mixed up');
        }
      }
      const db = 10 * Math.log10(errE / sigE);
      assert(db < -55, `${hz} Hz at ${rate}: error ${db.toFixed(0)} dB`);
      notes.push(db.toFixed(0));
    }
  }
  return `error ${notes.join(', ')} dB`;
}

function splitter() {
  const s = new MessageSplitter();
  const got = [];
  for (const b of [0x90, 60, 0xF8, 1, 61, 2, 0xC0, 5, 0xF0, 1, 0xFE, 2, 0xF7, 7, 0xB0, 1]) got.push(...s.push([b]));
  got.push(...s.push([2]));
  same(got.map(hex), ['f8', '903c01', '903d02', 'c005', 'fe', 'f00102f7', 'b00102'], 'messages');
  return `${got.length} messages`;
}

// ---- the port, with its worker, in real time -------------------------------------------------------------------------
function listen(port) {
  const got = [];
  port.onmessage = (m) => got.push(m);
  return got;
}
async function until(f, ms, note) {
  const t0 = performance.now();
  while (!f()) {
    if (performance.now() - t0 > ms) throw new Error(`waited ${ms} ms for ${note}`);
    await sleep(5);
  }
  return performance.now() - t0;
}
async function ask(port, got, bytes) {
  got.length = 0;
  port.send(bytes);
  await until(() => got.length, 1000, 'a reply');
  return got[0];
}

async function portBasics() {
  localStorage.removeItem(STORAGE_KEY);
  const port = createDemoPort();
  const got = listen(port);
  same(typeof port.name, 'string', 'name');
  port.send(PING);                                                      // before the unit has started
  await until(() => got.length, 3000, 'the first ping');
  isPing(got[0], 'ping');
  let worst = 0;
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    await ask(port, got, PING);
    worst = Math.max(worst, performance.now() - t0);
  }
  assert(worst < 100, `a ping took ${worst.toFixed(0)} ms`);
  // three frames at once: three whole messages
  got.length = 0;
  port.send([...PING, ...peek(0, 0x79, 1), ...PING]);
  await until(() => got.length === 3, 1000, 'three replies');
  // the display: " --" when nothing is held, after the power-on frames
  await until(() => port.banks[1] === 0xBF && port.banks[2] === 0xBF, 4000, 'the idle display');
  // a key and the wheel: EQ LO shows the cutoff page, two steps change it
  const value = async () => peeked(await ask(port, got, peek(0, 0x24, 1)))[0];
  const before = await value();
  port.pressKey('EQ LO');
  await sleep(400);
  port.turnWheel(-1);
  await sleep(300);
  same(await value(), before - 1, 'cutoff after one step down');
  port.close();
  port.send(PING);
  return `slowest ping ${worst.toFixed(0)} ms`;
}

/** Saved setups and settings live through a power cycle and a new visit; reset forgets them. */
async function persistence() {
  localStorage.removeItem(STORAGE_KEY);
  let port = createDemoPort();
  let got = listen(port);
  await port.ready;
  const poke = [0xF0, 0, 0x20, 0x32, 0x7F, 7, 0x48, 2, 2, 0x70, 7, 0, 0, 0x55, 0xF7];     // EEPROM 0x3F0 <- 0x55
  const saved = new Promise((r) => port.addEventListener('eeprom', r, { once: true }));
  await ask(port, got, poke);
  await saved;
  port.powerCycle();
  await sleep(600);
  same(peeked(await ask(port, got, peek(2, 0x3F0, 1))), [0x55], 'after a power cycle');
  port.close();
  port = createDemoPort();
  got = listen(port);
  await port.ready;
  same(peeked(await ask(port, got, peek(2, 0x3F0, 1))), [0x55], 'on the next visit');
  port.resetEeprom();
  await sleep(600);
  same(peeked(await ask(port, got, peek(2, 0x3F0, 1))), [0xFF], 'after a reset');
  port.close();
  localStorage.setItem(STORAGE_KEY, 'not base64 !');
  port = createDemoPort();
  got = listen(port);
  await port.ready;
  isPing(await ask(port, got, PING), 'with rubbish in the storage');
  port.close();
  localStorage.removeItem(STORAGE_KEY);
  return 'kept, kept, forgotten, rubbish ignored';
}

/** Real sound through the audio graph, in real time: heard at the pitch played, no gaps, a light load. */
async function liveSound() {
  const port = createDemoPort({ persist: false });
  const got = listen(port);
  await port.ready;
  const stats = [];
  port.addEventListener('stats', (e) => stats.push(e.detail));
  await port.startSound();
  await port.startSound();                                              // twice does no harm
  const { context, gain } = port.sound;
  const sides = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
  gain.connect(sides);
  const ears = [0, 1].map((side) => {
    const ear = new AnalyserNode(context, { fftSize: 32768, smoothingTimeConstant: 0 });
    sides.connect(ear, side);
    return ear;
  });
  port.send([0x90, 45, 90]);                                            // A2, 110 Hz
  await sleep(4000);
  const heard = ears.map((ear) => {
    const y = new Float32Array(16384);
    ear.getFloatTimeDomainData(y);
    let best = 0, period = 0;
    for (let lag = Math.floor(context.sampleRate / 400); lag < context.sampleRate / 40; lag++) {
      let sum = 0;
      for (let i = 0; i < 8192; i++) sum += y[i] * y[i + lag];
      if (sum > best * 1.001) {                                         // two periods fit as well as one
        best = sum;
        period = lag;
      }
    }
    return { hz: context.sampleRate / period, peak: Math.max(...y.map(Math.abs)) };
  });
  const [{ hz, peak }, right] = heard;
  assert(peak > 0.01 && right.peak > 0.01, `silence (${peak}, ${right.peak})`);
  assert(Math.abs(hz - 110) < 1.5, `left ${hz.toFixed(1)} Hz`);
  assert(Math.abs(right.hz - 55) < 1, `right, the second oscillator: ${right.hz.toFixed(1)} Hz`);
  const t0 = performance.now();
  await ask(port, got, PING);
  const ping = performance.now() - t0;
  assert(ping < 120, `a ping took ${ping.toFixed(0)} ms`);
  const s = stats[stats.length - 1];
  assert(s.sound && s.compiled && Math.abs(s.speed - 1) < 0.1, JSON.stringify(s));
  assert(s.gaps <= 1, `${s.gaps} gaps`);
  await port.stopSound();
  await port.stopSound();
  isPing(await ask(port, got, PING), 'ping with the sound off again');
  port.close();
  return `${hz.toFixed(1)} Hz left, ${right.hz.toFixed(1)} Hz right, peak ${peak.toFixed(2)}, load ${(100 * s.load).toFixed(0)} % of a core, ${s.gaps} gaps, `
    + `ping ${ping.toFixed(0)} ms, sound card at ${context.sampleRate} Hz`;
}

/** Run under a policy like the app's: no compiling in the page itself (the port's worker has a policy of its own). */
export const tests = {
  'the board against the Python emulator': () => boardParity(0),
  'the same with a real EEPROM write time': () => boardParity(EEPROM_WRITE_CYCLES),
  'sound of the six programs against the Python simulator, interpreted': () => soundParity(false),
  'random DSP programs, interpreted': () => randomPrograms(false),
  'the output shifter against its definition': moSaturation,
  'speed, interpreted': () => speed(false),
  'sample-rate conversion': resampler,
  'MIDI message splitter': splitter,
  'the port: ping, keys, wheel, display': portBasics,
  'the EEPROM between visits': persistence,
  'live sound': liveSound,
};

/** Run where compiling is allowed. */
export const compilerTests = {
  'sound of the six programs against the Python simulator, compiled': () => soundParity(true),
  'random DSP programs, compiled': () => randomPrograms(true),
  'compiled against interpreted, longer': compiledAgainstInterpreted,
  'programs that do not compile': fallback,
  'speed, compiled': () => speed(true),
};
