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
/** The same done with version 6, on a unit in a rack, through the page from its public address. */
const again = (c: Claim, how: string): Claim => ({ ...c, how: `${c.how}. Version 6, 28 Dec 2026: ${how}` });
const no = (part: string, how = 'Not tried'): Claim => ({ part, unit: false, how });

export const CLAIMS = {
  connect: again(v5('Connecting to a unit through a MIDI interface'), 'connected, left and connected again'),
  back: no('The MIDI interface unplugged and in again: the page goes on by itself', 'New in version 6; on a simulated unit only'),
  ports: no('Another MIDI port chosen while connected', 'New in version 6; on a simulated unit only'),
  channels: again(v5('Changing the unit\'s MIDI channels'), 'set to 7, read back, and set back to 9'),
  panel: again(v5('The mirrored display, lights and keys'), 'four keys, and the pages that they lead to'),
  wheel: again(v5('Turning the wheel from the page'), 'four steps up and down'),
  programs: again(v5('Changing the program'), '0 to 4 and 6 to 10'),
  sound: again(v5('The sound controls'), '21 controls moved in program 0, and read back from the unit'),
  osc2: v5('The second oscillator\'s controls'),
  drive: v5('Drive and output level'),
  delay: v5('The delay controls'),
  liveInput: v5('The live input and FX mode', 'tried by hand, it worked'),
  keyboard: again(v5('Playing the unit from the page'), 'three notes, two of them overlapping, recorded: the pitch right, silent after'),
  pads: again(v5('Playing the drums from the page'), 'the eleven drums, recorded'),
  drums: again(v5('The drum controls'), 'all controls of the 808 moved'),
  pans: v5('The drum pans'),
  sequencer: again(v5('Start, stop, tempo and the live position'), 'started and stopped, recorded; the position moved'),
  clock: v5('Following a MIDI clock from another device', 'tried by hand, it worked'),
  patterns: v5('Choosing built-in and random patterns'),
  lfo: again(v5('The LFO controls'), 'every control moved and read back'),
  setups: again(v5('Saving, loading and erasing setups'), 'one saved in slot 7 and erased; the others the same before and after'),
  setupFiles: again(v5('Setups as files'), 'all of them downloaded, four times the same'),
  lab: again(v5('Uploading a DSP program'), 'mono101 bass loaded, played and recorded, and the way back'),
  user: again(v5('Storing a program of your own in the unit'), 'a stored program opened, and stored again'),
  kitChoice: v5('The 808 kit of programs 1 and 3'),
  clap: v5('The max 606\'s clap'),
  duo: v5('Program 6, the 808 and the 606 together'),
  check: no('Asking a unit whether firmware 3.03 is in it, on the Firmware tab', 'Version 5 counted it as tried, but there is no record of how; on a simulated unit only'),
  backup: no('Reading the presets of a unit with its original firmware'),
  restore: no('Sending a backup to a unit with its original firmware'),
  install: no('A DSP program that starts at power-on'),
} as const satisfies Claims;
