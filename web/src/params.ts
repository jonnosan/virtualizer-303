/**
 * Every control of firmware 3.03: its CC, range, default, what its values mean and where its current value can be read.
 * The tests hold all of it to the firmware (tests/core/make_vectors.py). What the builds of the firmware have or have not is in
 * FEATURES. @module params
 */
import { EMPTY_PATTERN } from './patterns';

export * from './patterns';

/** The DSP's sample rate, Hz. */
export const RATE = 46875;

/** What a build of the firmware can do, from the last byte of its answer to a ping. Earlier builds, also some that call themselves build 3, answer 0 there and have none of it. */
export interface Features {
  /** program 5, one that is stored in the unit; coefficients that a program does not read are never written */
  user: boolean;
  /** the max 606 has a clap, where earlier builds have a compressor */
  clap: boolean;
  /** the kit of programs 1 and 3 can be chosen: 606 or 808 */
  box: boolean;
  /** program 6, two kits; Program Changes 7 to 10; 1 and 3 then choose the 606 */
  duo: boolean;
  /** any of them: the display keeps the last value, and the second oscillator is heard from power-on */
  calm: boolean;
}

export const featuresOf = (flags: number): Readonly<Features> => Object.freeze({ user: !!(flags & 1), clap: !!(flags & 2), box: !!(flags & 4), duo: !!(flags & 8), calm: flags !== 0 });
export const NO_FEATURES = featuresOf(0);

/** The drum kits. Two programs have one of two: 1 and 3 the 606 or the small 808 ('808s'), by CC 119; 4 the max 606, or in earlier builds the one with a compressor and without a clap ('max606c'). Program 6 has the 606 and, on the 303's channel, the small 808 ('808l'). */
export type Kit = '606' | '808s' | '808l' | '808' | 'max606' | 'max606c';

export const KITS: Readonly<Record<Kit, string>> = Object.freeze({ 606: '606 kit', '808s': '808 kit', '808l': '808 kit', 808: '808 kit', max606: 'Max 606 kit', max606c: 'Max 606 kit' });

/** The kit a program plays. @param box the 808 is chosen for programs 1 and 3 */
export function kitOf(program: number, box: boolean = false, features: Features = NO_FEATURES): Kit | null {
  const kit = PROGRAMS[program]?.kit ?? null;
  if (kit === '606' && program !== DUO_PROGRAM) return box && features.box ? '808s' : kit;
  return kit === 'max606' && !features.clap ? 'max606c' : kit;
}

/** The program that is stored in the unit. */
export const USER_PROGRAM = 5;
/** The program with two kits: the 808 on OUT L, played on the 303's channel, the 606 on OUT R. */
export const DUO_PROGRAM = 6;
/** The largest program number the unit keeps. (Program Changes 7 to 10 are programs 1, 3, 0 and 0 with a setting.) */
export const LAST_PROGRAM = DUO_PROGRAM;

export interface Program {
  /** the MIDI program number, from 0 */
  number: number;
  name: string;
  /** what OUT L carries */
  left: string;
  /** what OUT R carries */
  right: string;
  /** what kind of kit it has; kitOf() tells which one it plays */
  kit: '606' | '808' | 'max606' | null;
  /** whether it has the 303 voice */
  bass: boolean;
}

export const PROGRAMS: ReadonlyArray<Program> = Object.freeze([
  { number: 0, name: '303', left: 'Full 303', right: 'Second oscillator', kit: null, bass: true },
  { number: 1, name: '303 saw + 606', left: '303, saw', right: '606 kit', kit: '606', bass: true },
  { number: 2, name: '808', left: '808 kit, left', right: '808 kit, right', kit: '808', bass: false },
  { number: 3, name: '303 square + 606', left: '303, square', right: '606 kit', kit: '606', bass: true },
  { number: 4, name: 'Max 606', left: 'Max 606 kit, left', right: 'Max 606 kit, right', kit: 'max606', bass: false },
  { number: USER_PROGRAM, name: 'Your own', left: 'As the program has it', right: 'As the program has it', kit: null, bass: true },
  { number: DUO_PROGRAM, name: '808 + 606', left: '808 kit', right: '606 kit', kit: '606', bass: false },
]);

/**
 * Program Changes 7 to 10: a program with a setting. The unit keeps the program and the setting, and shows these numbers.
 */
export const PICKS: ReadonlyArray<{ number: number; program: number; name: string; left: string; right: string; }> = Object.freeze([
  { number: 7, program: 1, name: '303 saw + 808', left: '303, saw', right: '808 kit' },
  { number: 8, program: 3, name: '303 square + 808', left: '303, square', right: '808 kit' },
  { number: 9, program: 0, name: 'Input effect', left: 'IN L, filter and delay', right: '' },
  { number: 10, program: 0, name: 'Gated input', left: 'IN L, gated by the notes', right: '' },
]);

// ---- the firmware's curves -------------------------------------------------------------------------------------------

const exp = (v: number, lo: number, hi: number) => lo * (hi / lo) ** (v / 127);

/** What a CC value means, as numbers. The drum controls move in steps of two. */
export const curves = Object.freeze({
  cutoffHz: (v: number) => exp(v, 40, 8000),
  /** the ladder's feedback; the filter rings by itself from about 4.2 */
  feedback: (v: number) => 6 * v / 127,
  /** envelope and accent depth (1 = 4 octaves), accent level, delay level */
  depth: (v: number) => v / 127,
  /** time constant: the time to fall to 37 % */
  decayMs: (v: number) => exp(v, 30, 4000),
  /** time constant: the time for 63 % of the way. 0 jumps */
  glideMs: (v: number) => (v ? exp(v, 5, 1000) : 0),
  /** oscillator level into the filter */
  level: (v: number) => v / 127,
  /** 0 is one sample */
  delayMs: (v: number) => (v ? exp(v, 5, 1500) : 1000 / RATE),
  delayFeedback: (v: number) => 0.9 * v / 127,
  /** the whole milliseconds a 16th lasts (62.5 is 62) */
  stepMs: (v: number) => Math.ceil(15000 / (60 + 180 * v / 127) - 0.5),
  /** 0-95 only */
  lfoHz: (v: number) => 0.05 * 400 ** (v / 95),
  drumLevel: (v: number) => 4 ** (((v & 0x7E) - 64) / 64),
  drumTune: (v: number) => 2 ** (((v & 0x7E) - 64) / 64),
  drumDecay: (v: number) => 4 ** (((v & 0x7E) - 64) / 64),
  /** the gain of the left and of the right side */
  pan: (v: number) => [127 - v, v].map((x) => (x >= 63 ? 1 : x / 64)),
});

// ---- formatters ------------------------------------------------------------------------------------------------------

const signed = (x: number, digits: number) => {
  const t = Math.abs(x).toFixed(digits);
  return (Number(t) === 0 ? '' : x < 0 ? '-' : '+') + t;
};

export const fmtHz = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} kHz` : `${x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2)} Hz`);

export const fmtMs = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(x >= 10 ? 0 : 1)} ms`);
/** An amplitude in dB; 0 is silent. */
export const fmtDb = (x: number) => (x > 0 ? `${signed(20 * Math.log10(x), 1)} dB` : 'silent');
const fmtPercent = (x: number) => `${Math.round(100 * x)} %`;
const fmtFactor = (x: number) => `x${x.toFixed(2)}`;
const fmtOctaves = (x: number) => `${(4 * x).toFixed(1)} oct`;

/** C, or the side and how far the other one has faded in percent. @param v 0 left, 64 centre, 127 right */
export function fmtPan(v: number) {
  const [l, r] = curves.pan(v);
  return l === r ? 'C' : l > r ? `L ${Math.round(100 * (1 - r))}` : `R ${Math.round(100 * (1 - l))}`;
}

// ---- values with names -----------------------------------------------------------------------------------------------

/** the CC values from..to all mean label; send `from` */
export interface Option {
  from: number;
  to: number;
  label: string;
}

/** Names spread as the firmware does: value v has name number (v x mul) >> 8. */
function spread(labels: string[], mul: number): Option[] {
  const first = (i: number) => Math.ceil(256 * i / mul);
  return labels.map((label, i) => ({ from: first(i), to: Math.min(127, first(i + 1) - 1), label }));
}

export const LFO_SHAPES = Object.freeze(spread(['Triangle', 'Saw up', 'Saw down', 'Square', 'Random'], 10));

/** Programs 0 and 5 take the same notes and controls; 1 and 3 have a simpler 303 voice. */
const FULL303 = [0, USER_PROGRAM];
const VOICE303 = [0, 1, 3, USER_PROGRAM];
const DRUMS = [1, 2, 3, 4, DUO_PROGRAM];
const ALL = [0, 1, 2, 3, 4, USER_PROGRAM, DUO_PROGRAM];

/** label, programs, the CC it moves (on the 303's channel up to 'Delay level', then on the drum channel) */
const TARGETS: [label: string, programs: number[], cc: number][] = [
  ['Cutoff', VOICE303, 70], ['Resonance', VOICE303, 71], ['Envelope depth', VOICE303, 72], ['Filter decay', VOICE303, 73],
  ['Drive', VOICE303, 81], ['Delay time', FULL303, 74], ['Delay level', FULL303, 86],
  ['Kick decay', DRUMS, 22], ['Snare decay', DRUMS, 26], ['Closed hat decay', DRUMS, 29],
  ['Open hat decay', DRUMS, 31], ['Clap / low tom decay', [2, 4], 48], ['Cowbell / high tom decay', [2, 4], 51],
  ['Toms, claves, rim decay', [2], 54],
];
/** What an LFO can move: programs: where that does something, channel and cc: the control it moves. */
export const LFO_TARGETS = Object.freeze(spread(TARGETS.map((t) => t[0]), 28).map((o, i) =>
  ({ ...o, programs: TARGETS[i][1], channel: (i < 7 ? '303' : 'drum') as Channel, cc: TARGETS[i][2] })));

/** LFO speeds from 96 up: the length of one cycle, also in 16th steps. */
export const LFO_SYNC = Object.freeze(['8 bars', '4 bars', '2 bars', '1 bar', '1/2', '1/4', '1/8', '1/16']
  .map((label, i) => ({ from: 96 + 4 * i, to: 99 + 4 * i, label, sixteenths: 128 >> i })));

/** What CC 114 ties the delay time to, also in 16th steps (0: free). */
export const DELAY_SYNC = Object.freeze(spread(['Free', '1/32', '1/16', '1/8 triplet', '1/16 dotted', '1/8', '1/4 triplet',
  '1/8 dotted', '1/4'], 18).map((o, i) => ({ ...o, sixteenths: [0, 3, 6, 8, 9, 12, 16, 18, 24][i] / 6 })));

/** @param threshold the lowest value that means on */
const twoWay = (off: string, on: string, threshold: number = 64): Option[] =>
  [{ from: 0, to: threshold - 1, label: off }, { from: threshold, to: 127, label: on }];

/** The option a CC value means. */
export const optionOf = <T extends Option>(options: ReadonlyArray<T>, v: number) => options.find((o) => v >= o.from && v <= o.to) ?? options[0];

// ---- the table -------------------------------------------------------------------------------------------------------

/** Which of the unit's two MIDI channels. */
export type Channel = '303' | 'drum';

export interface Param {
  id: string;
  label: string;
  /** one of GROUPS */
  group: string;
  /** range: a knob. select, switch: see options (a switch has two). action: sending it does something, it has no value to show. program: a Program Change. setting: an EEPROM byte (Unit.setChannel). */
  kind: 'range' | 'select' | 'switch' | 'action' | 'program' | 'setting';
  cc: number | null;
  channel: Channel;
  /** the range worth sending, as CC values */
  min: number;
  max: number;
  /** what the unit starts with (drum controls: after every program change). null: an action, or as stored in the unit */
  default: number | null;
  /** the default in builds without features.calm, where it is another one */
  earlier?: number;
  /** only builds with this feature have it */
  needs?: keyof Features;
  /** the middle of a two-sided control, else null */
  centre: number | null;
  /** a CC value in words */
  format: (v: number) => string;
  /** the byte of the 8051's RAM that holds the current value; null: it cannot be read back */
  addr: number | null;
  /** that byte as a CC value (where several mean the same, the lowest) */
  fromRam: (byte: number) => number;
  /** the programs where it does something */
  programs: ReadonlyArray<number>;
  /** one line */
  help: string;
  options?: ReadonlyArray<Option>;
  /** its page's label on the unit's display */
  page?: string;
  /** the drum voice it belongs to */
  voice?: string;
  /** the kit whose control it is: it works while that kit plays */
  kit?: Kit;
  /** where a setting is stored */
  eeprom?: number;
}

function param(p: Pick<Param, 'id' | 'label' | 'group'> & Partial<Param>): Param {
  const options = p.options;
  const words: Partial<Param> = options ? { kind: options.length === 2 ? 'switch' : 'select', format: (v: number) => optionOf(options, v).label } : {};
  return Object.freeze({
    kind: 'range', cc: null, channel: '303', min: 0, max: 127, default: 0, centre: null, format: String, addr: null,
    fromRam: (b: number) => b, programs: ALL, help: '', ...words, ...p,
  });
}

const c = curves;

/** Controls whose RAM byte is the CC value itself. CC, id, label, page or null, default, format, help, more */
type Format = (v: number) => string;
type Row = [cc: number, id: string, label: string, page: string | null, def: number, format: Format | null, help: string, more?: Partial<Param>];
const plain = (group: string, rows: Row[]) => rows.map(([cc, id, label, page, def, format, help, more]) => param({
  cc, id, label, group, default: def, help, addr: cc - 70 + 0x24, programs: VOICE303, ...(page && { page }), ...(format && { format }),
  ...more,
}));

const P0 = { programs: FULL303 };
const atOnce = (v: number) => (v ? fmtMs(c.glideMs(v)) : 'at once');

const SOUND_303 = [
  ...plain('Filter', [
    [70, 'cutoff', 'Cutoff', 'CU', 50, (v: number) => fmtHz(c.cutoffHz(v)), 'Filter cutoff frequency.'],
    [71, 'resonance', 'Resonance', 'rE', 60, (v: number) => fmtPercent(c.depth(v)),
      'From about 70 % the filter rings by itself, depending on the cutoff.'],
    [72, 'envDepth', 'Envelope depth', 'En', 70, (v: number) => fmtOctaves(c.depth(v)), 'How far each note opens the filter.'],
    [73, 'filterDecay', 'Filter decay', 'dE', 60, (v: number) => fmtMs(c.decayMs(v)), 'The time the filter takes to fall to 37 % again.'],
  ]),
  ...plain('Accent', [
    [83, 'accentDepth', 'Accent depth', 'AC', 40, (v: number) => fmtOctaves(c.depth(v)), 'How far an accent opens the filter.'],
    [80, 'accentLevel', 'Accent level', null, 50, (v: number) => fmtFactor(1 + c.depth(v)), 'How much louder an accent gets.'],
    [85, 'accentCharge', 'Accent build-up', null, 95, atOnce, 'How fast the accent builds up over accented notes in a row.'],
    [84, 'accentDischarge', 'Accent fall', null, 105, atOnce, 'How fast the accent falls back.'],
  ]),
  ...plain('Oscillator', [
    [76, 'waveform', 'Waveform', 'UA', 0, null, 'Programs 1 and 3 have a fixed waveform.',
      { ...P0, options: twoWay('Saw', 'Square', 1) }],
    [77, 'slide', 'Slide time', 'SL', 60, (v: number) => (v ? fmtMs(c.glideMs(v)) : 'jump'),
      'The glide between overlapping notes: the time for 63 % of the way.'],
    [78, 'oscLevel', 'Level into filter', 'LE', 100, (v: number) => fmtDb(c.level(v)), 'A higher level drives the filter harder.'],
  ]),
  ...plain('Output', [
    [79, 'ampDecay', 'Volume decay', null, 110, (v: number) => fmtMs(c.decayMs(v)), 'The time a held note takes to fade to 37 %.'],
    [81, 'drive', 'Drive', 'dr', 8, (v: number) => fmtDb(v / 8), 'Gain into hard clipping after the filter. 0 is silent, 8 changes nothing.'],
    [82, 'outputLevel', 'Output level', null, 127, (v: number) => fmtDb(v / 127), 'Level of OUT L, after everything else.'],
  ]),
  ...plain('Delay', [
    [74, 'delayTime', 'Delay time', 'dt', 70, (v: number) => (v ? fmtMs(c.delayMs(v)) : 'none'),
      'No effect while the delay is tied to the tempo.', P0],
    [114, 'delaySync', 'Delay sync', 'dS', 0, null, 'Ties the delay time to the tempo.',
      { ...P0, options: DELAY_SYNC, addr: 0xC6, fromRam: (b: number) => (DELAY_SYNC[b] ?? DELAY_SYNC[0]).from }],
    [75, 'delayFeedback', 'Delay feedback', 'Fb', 40, (v: number) => fmtPercent(c.delayFeedback(v)), 'How much of each echo comes back.', P0],
    [86, 'delayLevel', 'Delay level', 'dL', 0, (v: number) => (v ? fmtPercent(c.depth(v)) : 'off'), 'Level of the echoes.', P0],
  ]),
  ...plain('Second oscillator', [
    [89, 'osc2Wave', 'Waveform', 'SU', 127, null, 'The second oscillator follows the 303 at a fixed interval.',
      { ...P0, options: twoWay('Saw', 'Square'), addr: 0x7A, fromRam: (b: number) => (b ? 127 : 0) }],
    [90, 'osc2Semitones', 'Interval', 'SE', 52, (v: number) => `${signed(Math.max(-24, Math.min(24, v - 64)), 0)} st`,
      'Semitones above or below the 303.', { ...P0, min: 40, max: 88, centre: 64, addr: 0x7B, fromRam: (b: number) => b + 40 }],
    [94, 'osc2Detune', 'Detune', 'Sd', 64, (v: number) => `${signed(Math.max(-50, Math.min(50, v - 64)), 0)} cents`,
      'Fine tuning against the 303.', { ...P0, min: 14, max: 114, centre: 64, addr: 0x7C, fromRam: (b: number) => b + 14 }],
    [92, 'osc2Level', 'Level on OUT R', 'So', 26, (v: number) => fmtDb(v / 127),
      'By itself on the right output, past the filter. Raise it carefully: it is loud.', { ...P0, addr: 0x7D, earlier: 0 }],
    [95, 'osc2Mix', 'Level into filter', 'SF', 0, (v: number) => fmtDb(c.level(v)),
      'Into the filter beside the first oscillator, so it comes out of OUT L.', { ...P0, addr: 0x7E }],
  ]),
  ...plain('Live input', [
    [87, 'inputLevel', 'Live input', 'In', 0, (v: number) => fmtDb(v / 128), 'IN L into the filter. Every program change sets it to 0.',
      { ...P0, addr: 0x7F }],
    [88, 'fxMode', 'FX mode', 'Fh', 0, null, 'The input alone through filter, drive and delay, without playing notes.',
      { ...P0, options: twoWay('Off', 'On'), addr: 0x0A, fromRam: (b: number) => (b & 0x80 ? 127 : 0) }],
  ]),
];

const pattern = (v: number) => (v === EMPTY_PATTERN ? `${v}, empty` : String(v & 7));
/** The random patterns' byte in RAM when the empty pattern is chosen. */
const RAM_EMPTY = 0x80;
const random = (v: number) => (v ? `#${v}` : 'built-in');

/** The tempo CC nearest to a 16th of that many ms. */
const tempoCC = (ms: number) => Math.max(0, Math.min(127, Math.round((15000 / Math.max(ms, 1) - 60) * 127 / 180)));

const SEQUENCER = plain('Sequencer', [
  [104, 'run', 'Run', null, 0, null, 'Starts from step 1, or stops.',
    { programs: ALL, options: twoWay('Stopped', 'Running'), addr: 0x0B, fromRam: (b: number) => (b & 1 ? 127 : 0) }],
  [105, 'tempo', 'Tempo', 'tE', 46, (v: number) => `${(15000 / c.stepMs(v)).toFixed(1)} BPM`,
    'A MIDI clock at the unit takes over whenever it arrives.', { programs: ALL, addr: 0x12, fromRam: tempoCC }],
  [102, 'bassPattern', 'Bass pattern', 'bP', 0, pattern, 'One of the eight built-in patterns, or 8, the empty one; ends a random one.',
    { programs: [...VOICE303, DUO_PROGRAM], max: EMPTY_PATTERN, addr: 0x0A, fromRam: (b: number) => b >> 4 & 7 }],
  [115, 'bassRandom', 'Random bass', null, 0, random, 'A numbered random pattern, 1-127; 0 goes back to the built-in one.',
    { programs: [...VOICE303, DUO_PROGRAM], addr: 0xC4 }],
  [103, 'drumPattern', 'Drum pattern', 'dP', 0, pattern, 'One of the eight built-in patterns, or 8, the empty one; ends a random one.',
    { programs: DRUMS, max: EMPTY_PATTERN, addr: 0x0B, fromRam: (b: number) => b >> 4 & 7 }],
  [116, 'drumRandom', 'Random drums', null, 0, random, 'A numbered random pattern, 1-127; 0 goes back to the built-in one.',
    { programs: DRUMS, addr: 0xC5 }],
  [119, 'drumBox', 'Kit', 'bo', 0, null, 'The four drums beside the 303. A change sets the drum controls back to 64.',
    { programs: [1, 3], options: twoWay('606', '808'), addr: 0x0B, fromRam: (b: number) => (b & 0x80 ? 127 : 0), needs: 'box' }],
]);

/** @param n 1 or 2 @param cc its first CC @param at its first RAM byte */
const lfo = (n: number, cc: number, at: number) => plain(`LFO ${n}`, [
  [cc + 3, `lfo${n}Target`, 'Target', null, 0, null, 'What it moves, around the value you set there.',
    { programs: ALL, options: LFO_TARGETS, addr: at, fromRam: (b: number) => (LFO_TARGETS[b >> 4] ?? LFO_TARGETS[0]).from }],
  [cc, `lfo${n}Shape`, 'Shape', null, 0, null, 'Random takes a new value every cycle.',
    { programs: ALL, options: LFO_SHAPES, addr: at, fromRam: (b: number) => (LFO_SHAPES[b & 15] ?? LFO_SHAPES[0]).from }],
  [cc + 1, `lfo${n}Speed`, 'Speed', null, 48, (v: number) => (v < 96 ? fmtHz(c.lfoHz(v)) : optionOf(LFO_SYNC, v).label),
    'Free up to 95; from 96 on one cycle lasts 8 bars down to a 16th, in tempo.', { programs: ALL, addr: at + 1, fromRam: (b: number) => b ^ 48 }],
  [cc + 2, `lfo${n}Depth`, 'Depth', null, 0, (v: number) => (v ? `+/- ${v}` : 'off'), 'How far it moves the target each way.',
    { programs: ALL, addr: at + 2 }],
]);

const SETUPS = [
  { cc: 117, id: 'saveSetup', label: 'Save setup', max: 7, page: 'rc', format: pattern, help: 'Overwrites the slot. Slot 0 is the power-on sound.' },
  { cc: 118, id: 'loadSetup', label: 'Load setup', max: 7, page: 'rc', format: pattern, help: 'An empty slot changes nothing.' },
  { cc: 123, id: 'allNotesOff', label: 'All notes off', format: () => '', help: 'Ends the held note; the sequencer runs on.' },
].map((p) => param({ kind: 'action', group: 'Setups', default: null, ...p }));

const channelName = (v: number) => (v ? String(v) : 'off');
const UNIT = ([
  { id: 'program', label: 'Program', kind: 'program', max: 10, addr: 0x79, page: 'Pr', format: (v: number) => (PROGRAMS[v] ?? PICKS.find((x) => x.number === v))?.name ?? '',
    help: 'A change resets the drum controls and takes about 20 ms, to program 5 up to 0.19 s.' },
  { id: 'channel303', label: '303 channel', kind: 'setting', max: 16, default: null, addr: 0x39, eeprom: 0x3E8, page: 'Ch',
    format: channelName, help: 'For notes, controls and program changes; 0 is off.' },
  { id: 'channelDrum', label: 'Drum channel', kind: 'setting', channel: 'drum', min: 1, max: 16, default: null, addr: 0x3A,
    eeprom: 0x3F9, page: 'dC', format: channelName, help: 'Use another channel than the 303 has.' },
] satisfies Omit<Parameters<typeof param>[0], 'group'>[]).map((p) => param({ group: 'Unit', ...p }));

// ---- the drums: 64 is the kit as designed ----------------------------------------------------------------------------

/** CC, voice, what, its value at 64, more */
type Knob = [cc: number, voice: keyof typeof DRUM_GROUPS, what: keyof typeof DRUM_KINDS, base?: number, more?: Partial<Param>];
const MAX_CONTROLS: Knob[] = [
  [20, 'kick', 'level', 0.269], [21, 'kick', 'tune'], [22, 'kick', 'decay', 65],
  [24, 'snare', 'level', 0.271], [25, 'snare', 'tune'], [26, 'snare', 'decay', 28], [27, 'snare', 'noise', 0.75],
  [28, 'hats', 'level', 0.408], [29, 'closed', 'decay', 24], [31, 'open', 'decay', 170],
  [46, 'lt', 'level', 0.17], [47, 'lt', 'tune'], [48, 'lt', 'decay', 45],
  [49, 'ht', 'level', 0.113], [50, 'ht', 'tune'], [51, 'ht', 'decay', 39],
  [55, 'cymbal', 'level', 0.576], [56, 'cymbal', 'decay', 400],
];
/** kit -> [CC, voice, what, its value at 64: a level as a share of the most it can be, a decay in ms, more] */
const KIT_CONTROLS: Record<Exclude<Kit, '808l'>, Knob[]> = {
  606: [
    [20, 'kick', 'level', 0.539], [21, 'kick', 'tune'], [22, 'kick', 'decay', 65],
    [24, 'snare', 'level', 0.45], [25, 'snare', 'tune'], [26, 'snare', 'decay', 28], [27, 'snare', 'noise', 0.996],
    [28, 'hats', 'level', 0.358], [29, 'closed', 'decay', 28], [30, 'open', 'level', 0.668], [31, 'open', 'decay', 220],
  ],
  // The full 808's settings on the 606's drums. The kick's tune starts higher, so it reaches its end sooner.
  '808s': [
    [20, 'kick', 'level', 0.514], [21, 'kick', 'tune', undefined, { max: 121 }], [22, 'kick', 'decay', 170],
    [24, 'snare', 'level', 0.392], [25, 'snare', 'tune'], [26, 'snare', 'decay', 28], [27, 'snare', 'noise', 0.8],
    [28, 'hats', 'level', 0.131], [29, 'closed', 'decay', 6], [30, 'open', 'level', 0.999], [31, 'open', 'decay', 130],
  ],
  808: [
    [20, 'kick', 'level', 0.514], [21, 'kick', 'tune'], [22, 'kick', 'decay', 170], [23, 'kick', 'drop'],
    [24, 'snare', 'level', 0.392], [25, 'snare', 'tune'], [26, 'snare', 'decay', 28], [27, 'snare', 'noise', 0.8],
    [28, 'hats', 'level', 0.131], [29, 'closed', 'decay', 6], [30, 'open', 'level', 0.999], [31, 'open', 'decay', 130],
    [46, 'clap', 'level', 0.9], [47, 'clap', 'tone'], [48, 'clap', 'decay', 25],
    [49, 'cowbell', 'level', 0.165], [50, 'cowbell', 'tune'], [51, 'cowbell', 'decay', 73],
    [52, 'toms', 'level', 0.431], [53, 'toms', 'tune'], [54, 'toms', 'decay'],
  ],
  max606: [...MAX_CONTROLS, [57, 'clap', 'level', 0.17], [59, 'clap', 'decay', 14], [58, 'kit', 'drive', 0.113]],
  max606c: [...MAX_CONTROLS, [57, 'kit', 'compression'], [58, 'kit', 'drive', 0.125], [59, 'kit', 'release', 120]],
};

/** The headings the drum controls stand under. */
export const DRUM_GROUPS = Object.freeze({
  kick: 'Kick', snare: 'Snare', hats: 'Hats', closed: 'Closed hat', open: 'Open hat', clap: 'Clap', cowbell: 'Cowbell',
  toms: 'Toms, claves, rim', lt: 'Low tom', mt: 'Mid tom', ht: 'High tom', cymbal: 'Cymbal', claves: 'Claves', rim: 'Rim shot',
  kit: 'Whole kit',
});

/** The most a level can be raised is to full scale: 1 / base. */
const drumDb = (base: number) => (v: number) => fmtDb(Math.min(c.drumLevel(v), 1 / base));
const drumMs = (base: number | undefined) => (base ? (v: number) => fmtMs(base * c.drumDecay(v)) : (v: number) => fmtFactor(c.drumDecay(v)));
/** what -> its label, formatter (from the value at 64), help */
const DRUM_KINDS: Record<'level' | 'tune' | 'decay' | 'noise' | 'drop' | 'tone' | 'compression' | 'drive' | 'release', [label: string, format: (base: any) => Format, help: string]> = {
  level: ['Level', drumDb, '64 is the level the kit was designed with.'],
  tune: ['Tune', () => (v: number) => `${signed(12 * Math.log2(c.drumTune(v)), 1)} st`, 'An octave down to almost an octave up.'],
  decay: ['Decay', drumMs, 'The time to fall to 37 %: a quarter of the original to four times as long.'],
  noise: ['Noise', drumDb, 'The noise in the snare.'],
  drop: ['Pitch drop', () => (v: number) => fmtFactor(c.drumLevel(v)), 'How far the pitch falls at the start of the kick.'],
  tone: ['Tone', () => (v: number) => fmtFactor(c.drumTune(v)), 'How bright the clap is.'],
  compression: ['Compression', () => (v: number) => fmtFactor(c.drumLevel(v)), '0 still compresses, at a quarter of the original amount.'],
  drive: ['Drive', drumDb, 'Gain of the whole kit into hard clipping.'],
  release: ['Release', drumMs, 'Release time of the compressor.'],
};

const KIT_PROGRAMS: Record<Kit, number[]> = { 606: [1, 3, DUO_PROGRAM], '808s': [1, 3], '808l': [DUO_PROGRAM], 808: [2], max606: [4], max606c: [4] };
/** These wait in RAM for the next hit, so they can be read back. */
const KNOB_ADDR: Record<number, number | undefined> = { 30: 0xC8, 52: 0xC9, 53: 0xCA, 54: 0xCB };

const DRUM_CONTROLS = (Object.entries({ ...KIT_CONTROLS, '808l': KIT_CONTROLS['808s'] /* on the 303's channel */ }) as [Kit, Knob[]][]).flatMap(([kit, rows]) => rows.map(([cc, voice, what, base, more]) => {
  const [label, format, help] = DRUM_KINDS[what];
  return param({
    id: `${kit}.${voice}.${what}`, label, group: DRUM_GROUPS[voice], cc, channel: kit === '808l' ? '303' : 'drum', default: 64, centre: 64, format: format(base as number),
    addr: kit === '808l' && cc === 30 ? 0xC9 : KNOB_ADDR[cc] ?? null, programs: KIT_PROGRAMS[kit], voice, kit, help: help + (KNOB_ADDR[cc] ? ' Heard from the next hit on.' : ''), ...more,
  });
}));

const MAXES: Kit[] = ['max606', 'max606c'];
/** CC, voice, default, the kits that have it; seen from the drummer's seat */
const PANS: [cc: number, voice: keyof typeof DRUM_GROUPS, def: number, kits: Kit[]][] = [
  [70, 'kick', 64, ['808']], [71, 'snare', 52, ['808', ...MAXES]], [72, 'lt', 104, ['808', ...MAXES]], [73, 'mt', 80, ['808']],
  [74, 'ht', 40, ['808', ...MAXES]], [75, 'hats', 24, ['808', ...MAXES]], [76, 'cymbal', 96, MAXES], [77, 'clap', 76, ['808', 'max606']],
  [78, 'cowbell', 88, ['808']], [79, 'claves', 36, ['808']], [80, 'rim', 48, ['808']],
];
/** 808 pans that wait in RAM for the next hit. Those of the low and mid tom do too (5D, 5E), but build 2's monitor works in these
 *  two bytes itself, so a peek cannot see them there. */
const PAN_ADDR: Record<number, number | undefined> = { 74: 0x5F, 79: 0x60, 80: 0x61 };
/** The 808's pan CCs that only wait for the next hit. */
export const TUNED_PANS = Object.freeze([72, 73, 74, 79, 80]);

const DRUM_PANS = (['808', ...MAXES] as Kit[]).flatMap((kit) => PANS.filter((p) => p[3].includes(kit)).map(([cc, voice, def]) => param({
  id: `${kit}.${voice}.pan`, label: 'Pan', group: DRUM_GROUPS[voice], cc, channel: 'drum', default: def, centre: 64, format: fmtPan,
  addr: (kit === '808' && PAN_ADDR[cc]) || null, programs: KIT_PROGRAMS[kit], voice, kit,
  help: 'In the centre both sides are at full level.' + (kit === '808' && TUNED_PANS.includes(cc) ? ' Heard from the next hit on.' : ''),
})));

/** Every control. */
export const PARAMS: ReadonlyArray<Param> = Object.freeze(
  [...SOUND_303, ...SEQUENCER, ...lfo(1, 106, 0xD1), ...lfo(2, 110, 0xD8), ...SETUPS, ...UNIT, ...DRUM_CONTROLS, ...DRUM_PANS]);

/** The groups, in the order of the table. */
export const GROUPS = Object.freeze([...new Set(PARAMS.map((p) => p.group))]);

const BY_ID = new Map(PARAMS.map((p) => [p.id, p]));

export function paramById(id: string): Param {
  const p = BY_ID.get(id);
  if (!p) throw new RangeError(`no such control: ${id}`);
  return p;
}

/** What a control starts with, in a build. */
export const defaultOf = (p: Param, features: Features) => (features.calm ? p.default : p.earlier ?? p.default);

/** Whether a kit's controls work: it plays, or it is the other one of program 6. @param kit the one on
 *  the drum channel */
export const kitPlays = (wanted: Kit | undefined, kit: Kit | null, program: number) => wanted === kit || (wanted === '808l' && program === DUO_PROGRAM);

/** The controls that do something in a program, with a kit. */
export const paramsFor = (program: number, kit: Kit | null = kitOf(program)) => PARAMS.filter((p) => p.programs.includes(program) && (!p.kit || kitPlays(p.kit, kit, program)));

/** The control a CC means. The kits use the same numbers for different things, so a drum CC needs the kit that plays. */
export const paramByCC = (channel: Channel, number: number, kit: Kit | null = null): Param | undefined =>
  PARAMS.find((p) => p.cc === number && p.channel === channel && ((channel === '303' && !p.kit) || p.kit === kit));

/**
 * The value of every control that a copy of the RAM shows, by id.
 * @param ram the byte at an address; undefined: not read
 * @param kit the kit that plays: of the drum controls only its own are looked at
 * @param program with 6 also those of its other kit
 */
export function valuesFromRam(ram: (addr: number) => number | undefined, kit: Kit | null, program: number = 0): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of PARAMS) {
    if (p.addr === null || (p.kit && !kitPlays(p.kit, kit, program))) continue;
    const b = ram(p.addr);
    if (b !== undefined) out[p.id] = p.fromRam(b);
  }
  for (const [random, builtIn] of [['bassRandom', 'bassPattern'], ['drumRandom', 'drumPattern']]) {
    if (out[random] === RAM_EMPTY) Object.assign(out, { [random]: 0, [builtIn]: EMPTY_PATTERN });
  }
  return out;
}
