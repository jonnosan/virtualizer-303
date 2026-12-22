// @ts-check
/**
 * What firmware 3.03 does to a DSP program that is not its own, taken from its source (fw303.asm, build_fw303.py).
 *
 * The uploader sets the firmware's program number to 0 (the full 303 voice). The firmware then goes on writing that voice's
 * coefficient slots on notes, controllers, sequencer steps and LFO ticks, whatever program is really running. On the chip a
 * write lands when the running program reads the slot. A write to a slot that it never reads is held, and spoils the next one: that
 * is stored with the held data (measured on a real unit).
 *
 * Builds with `features.user` (params.js) look through the program as it is loaded and leave out what it does not read. Earlier ones write
 * everything: for those a program must read every slot of LIVE_SLOTS, and those of POWER_ON_SLOTS too if it is to start at power-on.
 * (With program number 1 to 4 the firmware would go by what that program of its own reads.)
 */

/** RAM addresses the uploader uses (the firmware's memory map). SEQSP bit 7 is the FX mode,
 *  JOB and the byte after it are not 0 while a setup is being saved or loaded. */
export const RAM = { SEQSP: 0x0A, JOB: 0x4D, CHAN: 0x39, PCMODE: 0x3B, PROG: 0x79, INLEV: 0x7F };

/** EEPROM: the program goes over the 8 setups; the marker loads it at power-on. */
export const EEPROM = { PROGRAM: 0x000, PROGRAM_BYTES: 774, SETUPS_BYTES: 0x180, MARKER: 0x3F8, AUTOLOAD: 0xA3, NORMAL: 0xFF };

/** The slot through which the unit reads any coefficient; the ending of a program serves it. */
export const HOST_SLOT = 0xFF;

/** The setup words of all the firmware's programs: how the chip is wired to the converters and the delay memory. */
export const ST0_BOARD = 0x0288A2;
export const ST1_USUAL = 0x000020;

/**
 * Slots written while a program runs. `cc` is the controller that writes it (on the 303 channel, with CC receive on).
 * @typedef {{when: 'note'|'cc'|'tempo', cc?: number, what: string}} SlotWrite
 */

/** @type {Record<number, SlotWrite[]>} */
const LIVE = {
  0x10: [{ when: 'note', what: 'pitch: the phase step of the note, at every note on and off' }],
  0x11: [{ when: 'note', what: 'gate: velocity / 127 at note on, 0 at note off (CC 88 too)' }],
  0x1D: [{ when: 'note', what: 'pitch again, only at a note that does not overlap the one before' }],
  0x1B: [{ when: 'note', what: '1 at a note that does not overlap the one before (CC 88 too)' }],
  0x1C: [{ when: 'note', what: '1 at a note that does not overlap the one before' }],
  0x1F: [{ when: 'note', what: 'accent: 1 while a note of velocity 100 or more is held, else 0' }],
  0x4C: [{ when: 'cc', cc: 88, what: 'FX mode: 0 when on, 1 when off' }],
  0x4B: [{ when: 'cc', cc: 87, what: 'live input level, value / 128' }],
  0x4D: [{ when: 'cc', cc: 90, what: 'second oscillator interval (CC 94 too), ratio / 16' }],
  0x4E: [{ when: 'cc', cc: 89, what: 'second oscillator wave: 1/16 saw, 1 square' }],
  0x4F: [{ when: 'cc', cc: 92, what: 'second oscillator level, value / 128' }],
  0x51: [{ when: 'cc', cc: 95, what: 'second oscillator level into the filter, 0 to 1/16' }],
  0x48: [{ when: 'tempo', what: 'delay time in samples, while the delay follows the tempo (CC 114)' }],
};

/** CC 70-86: [slot, curve]. CC 70-85 also write value / 128 to slot 0x20 + (CC - 70). */
const CURVES = {
  70: [0x14, 'cutoff: 40 Hz to 8 kHz as a one-pole coefficient'],
  71: [0x15, 'resonance: -(0 to 6) / 16'],
  72: [0x17, 'filter envelope amount, 0 to 1'],
  73: [0x1A, 'filter decay: 30 ms to 4 s as a factor a sample'],
  74: [0x48, 'delay time: 5 ms to 1.5 s in samples (0 = 1 sample)'],
  75: [0x49, 'delay feedback, 0 to 0.9'],
  76: [0x36, 'waveform: 0, or 1 from value 1 up'],
  77: [0x18, 'slide: 5 ms to 1 s as a smoothing rate (0 = at once)'],
  78: [0x13, 'level into the filter, 0 to 1/16'],
  79: [0x19, 'amplitude decay: 30 ms to 4 s as a factor a sample'],
  80: [0x3F, 'accent level, 0 to 1'],
  83: [0x33, 'accent amount on the filter, 0 to 1'],
  84: [0x32, 'accent discharge: 5 ms to 1 s as a rate'],
  85: [0x31, 'accent charge: 5 ms to 1 s as a rate'],
  86: [0x4A, 'delay level, 0 to 1'],
};
const RAW_NAMES = ['cutoff', 'resonance', 'envelope amount', 'filter decay', 'delay time', 'delay feedback', 'waveform', 'slide',
  'level', 'amplitude decay', 'accent level', 'drive', 'output level', 'accent amount', 'accent discharge', 'accent charge'];

for (const [cc, [slot, what]] of Object.entries(CURVES)) {
  (LIVE[/** @type {number} */ (slot)] ??= []).unshift({ when: 'cc', cc: Number(cc), what: /** @type {string} */ (what) });
}
RAW_NAMES.forEach((name, i) => {
  (LIVE[0x20 + i] ??= []).push({ when: 'cc', cc: 70 + i, what: `the plain value of CC ${70 + i} (${name}), value / 128` });
});

/** What the firmware writes to a slot while a program runs; empty for a slot it leaves alone. @param {number} slot */
export const firmwareWrites = (slot) => LIVE[slot] ?? [];

/** Every slot the firmware writes while a program runs. */
export const LIVE_SLOTS = Object.keys(LIVE).map(Number).sort((a, b) => a - b);

/**
 * What the firmware writes once after a start with the program in its EEPROM (marker 0xA3): the 303 voice's constants, then the
 * power-on panel values. Every other slot is 0. (In builds without features.calm c(4f), the second oscillator's level, is 0 too.) A program sees these instead of its own starting values.
 * @type {Map<number, number>}
 */
export const POWER_ON = new Map(`
0a 23d70a3d  0b dc28f5c3  13 064c9932  14 056899d0  15 e952a54b  17 468d1a34  18 000b7035  19 7fffa9e0  1a 7ffdb0d7
20 32000000  21 3c000000  22 46000000  23 3c000000  24 46000000  25 28000000  27 3c000000  28 64000000  29 6e000000
2a 32000000  2b 08000000  2c 7f000000  2d 28000000  2e 69000000  2f 5f000000  31 0002a804  32 0001c011  33 2850a143
37 7fffffff  38 028c42b1  3a 015baaf6  3b 005743d2  3f 3264c993  40 3ffe4eb1  41 2c91a9a8  42 0e5e79cd  43 050fbd79
45 7fffffff  46 7ffc8143  48 0000153c  49 24489122  4c 7fffffff  4d 04000000  4e 7fffffff  4f 1a000000  52 7fffffff
`.trim().split(/\s{2,}|\n/).map((x) => { const [k, v] = x.split(' '); return [parseInt(k, 16), parseInt(v, 16)]; }));

/** Every slot the firmware writes at that start, most of them with 0: all that its own 303 voice reads, c(0a) c(0b) c(10)-c(4f) c(51)-c(54). */
export const POWER_ON_SLOTS = [[0x0A, 0x0B], [0x10, 0x4F], [0x51, 0x54]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));

/** The note slots the firmware itself serves, by the names of a package's `midi` section. */
export const FIRMWARE_NOTE_SLOTS = { pitch: [0x10], pitchJump: [0x1D], gateVelocity: [0x11], trigger: [0x1B, 0x1C], accent: [0x1F] };

/** A velocity of this or more is an accent. */
export const ACCENT_VELOCITY = 100;

/** Notes 96-107, the 12 phase steps the firmware shifts to reach every note. */
const NOTES = Array.from({ length: 12 }, (_, s) => Math.round(440 * 2 ** ((96 + s - 69) / 12) / 46875 * 2 ** 32));

/** The phase step the firmware writes for a MIDI note, bit for bit. @param {number} note */
export function firmwarePitch(note) {
  const octave = Math.floor(note / 12);
  const v = NOTES[note % 12];
  return octave <= 8 ? v >>> (8 - octave) : (v * 2 ** (octave - 8)) >>> 0;
}
