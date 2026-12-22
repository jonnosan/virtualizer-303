/**
 * What has been proven on a real unit through the browser. Everything else carries a small 'untested' label in the page.
 * After a test on the hardware set `tested: true` here; nothing else has to change. The demo unit does not count: it is an
 * emulation. (All that is true below was tried with build 2 of the firmware.) @module ui/status
 */
import { h } from './dom.js';

/** Shown on the start screen and in Help. When build 3 has run on a real unit make it '': the page then says nothing. */
export const BUILD_NOTE = 'Build 3 of the firmware has not been tried on a real unit yet; build 2 has. This page is made for both, and the demo unit runs the final build 3.';

/** feature -> what is to be proven, and whether it has been. @type {Record<string, {what: string, tested: boolean}>} */
export const STATUS = {
  connect: { what: 'connecting to a unit through a MIDI interface', tested: true },
  channels: { what: 'changing the unit\'s MIDI channels', tested: true },
  panel: { what: 'the mirrored display, lights and keys', tested: true },
  wheel: { what: 'turning the wheel from the page', tested: true },
  programs: { what: 'changing the program', tested: true },
  sound: { what: 'the sound controls', tested: true },
  osc2: { what: 'the second oscillator\'s controls', tested: true },
  drive: { what: 'drive and output level', tested: true },
  delay: { what: 'the delay controls', tested: true },
  liveInput: { what: 'the live input and FX mode', tested: true },
  keyboard: { what: 'playing the unit from the page', tested: true },
  pads: { what: 'playing the drums from the page', tested: true },
  drums: { what: 'the drum controls', tested: true },
  pans: { what: 'the drum pans', tested: true },
  sequencer: { what: 'start, stop, tempo and the live position', tested: true },
  clock: { what: 'following a MIDI clock from another device', tested: true },
  patterns: { what: 'choosing built-in and random patterns', tested: true },
  lfo: { what: 'the LFO controls', tested: true },
  setups: { what: 'saving, loading and erasing setups', tested: true },
  setupFiles: { what: 'setups as files', tested: true },
  lab: { what: 'uploading a DSP program', tested: true },
  user: { what: 'storing a program of your own in the unit', tested: false },
  kitChoice: { what: 'the 808 kit of programs 1 and 3', tested: false },
  clap: { what: 'the max 606\'s clap', tested: false },
  install: { what: 'a DSP program that starts at power-on', tested: false },
};

/** The label of a feature, or null when it is proven. @param {string} feature */
export function badge(feature) {
  const s = STATUS[feature];
  if (!s) throw new RangeError(`no such feature: ${feature}`);
  if (s.tested) return null;
  return h('span', { class: 'untested', title: `Not yet tried on a real unit through this page: ${s.what}.`, 'data-feature': feature }, 'untested');
}
