/**
 * What was tried on a real unit, and how: the one list. The "untested" labels beside the controls, Help's table and the README's come from it (a test
 * holds web/README.md to it). A row becomes tried only after that part was done on a real unit through this page; the demo unit and a simulated unit don't count.
 *
 * Version 6 (28 Dec 2026) is new code around the same device code. A row that version 5 earned stays only because version 6 sends the same messages in the
 * same order, no closer together: tests/golden runs both pages beside each other and fails where that isn't so. What connects, asks or waits in a way
 * of its own begins again at "no".
 */
import type { Claim, Claims } from 'jtx-panel-kit/core/claims';

const v5 = (part: string, how = 'the page passed its own tests on a real unit'): Claim => ({ part, unit: true, how: `Version 5, December 2026: ${how}. Version 6 sends the same (tests/golden)` });
const no = (part: string, how = 'Not tried'): Claim => ({ part, unit: false, how });

export const CLAIMS = {
  connect: v5('Connecting to a unit through a MIDI interface'),
  back: no('The MIDI interface unplugged and in again: the page goes on by itself', 'New in version 6; on a simulated unit only'),
  ports: no('Another MIDI port chosen while connected', 'New in version 6; on a simulated unit only'),
  channels: v5('Changing the unit\'s MIDI channels'),
  panel: v5('The mirrored display, lights and keys'),
  wheel: v5('Turning the wheel from the page'),
  programs: v5('Changing the program'),
  sound: v5('The sound controls'),
  osc2: v5('The second oscillator\'s controls'),
  drive: v5('Drive and output level'),
  delay: v5('The delay controls'),
  liveInput: v5('The live input and FX mode', 'tried by hand, it worked'),
  keyboard: v5('Playing the unit from the page'),
  pads: v5('Playing the drums from the page'),
  drums: v5('The drum controls'),
  pans: v5('The drum pans'),
  sequencer: v5('Start, stop, tempo and the live position'),
  clock: v5('Following a MIDI clock from another device', 'tried by hand, it worked'),
  patterns: v5('Choosing built-in and random patterns'),
  lfo: v5('The LFO controls'),
  setups: v5('Saving, loading and erasing setups'),
  setupFiles: v5('Setups as files'),
  lab: v5('Uploading a DSP program'),
  user: v5('Storing a program of your own in the unit'),
  kitChoice: v5('The 808 kit of programs 1 and 3'),
  clap: v5('The max 606\'s clap'),
  duo: v5('Program 6, the 808 and the 606 together'),
  check: no('Asking a unit whether firmware 3.03 is in it, on the Firmware tab', 'Version 5 counted it as tried, but there is no record of how; on a simulated unit only'),
  backup: no('Reading the presets of a unit with its original firmware'),
  restore: no('Sending a backup to a unit with its original firmware'),
  install: no('A DSP program that starts at power-on'),
} as const satisfies Claims;
