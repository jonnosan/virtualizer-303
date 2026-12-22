/** Help: a short guide, the limits, credits. @module ui/views/help */
import { LINKS } from '../links.js';
import { BUILD_NOTE } from '../status.js';
import { h } from '../dom.js';

const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const list = (...items) => h('ul', {}, items.map((i) => h('li', {}, i)));
const part = (title, ...body) => h('section', { class: 'group' }, h('h3', {}, title), body);

export function build() {
  const el = h('div', { class: 'view help' }, h('div', { class: 'help-cols' },
    part('Start',
      list([h('b', {}, 'No unit at hand? '), 'The demo unit runs the real firmware in your browser, with sound. Its setups are kept in this browser.'],
        [h('b', {}, 'With the unit: '), 'connect MIDI in both directions, the unit\'s MIDI OUT to the interface\'s input and its MIDI IN to the output. The page reads the unit\'s memory over MIDI, so one cable is not enough.'],
        [h('b', {}, 'Browser: '), 'Chrome or Edge on a computer. Allow the page to use MIDI devices when it asks.'],
        'Play view: choose program 0, press A on your computer\'s keyboard, turn Cutoff.',
        'Sequencer view: Start, then New random until you like it. Save it in the Setups view.')),
    part('Controls',
      list('Drag a knob up or down; hold Shift for fine steps.', 'Double-click a knob, or press Delete, for its default.',
        'Arrow keys move the knob that has the focus, Page Up and Page Down in larger steps, Home and End to the ends.',
        'A dimmed control does nothing in the program that runs; the text next to it says where it works.',
        'What you change on the unit\'s own panel appears here within a second.')),
    part('Keys of your computer',
      h('dl', { class: 'keys-list' }, h('dt', {}, 'A W S E D F T G Y H U J K'), h('dd', {}, 'notes, from C up'), h('dt', {}, 'Z, X'), h('dd', {}, 'octave down, up'),
        h('dt', {}, 'Shift'), h('dd', {}, 'accent'), h('dt', {}, 'two keys overlapped'), h('dd', {}, 'slide'), h('dt', {}, 'A S D F ... in Drums'), h('dd', {}, 'the pads')),
      h('p', {}, 'The keys are named by their place on a US keyboard; the on-screen keys show yours.')),
    part('Limits',
      list(...(BUILD_NOTE ? [BUILD_NOTE] : []), 'The unit cannot tell most drum levels, tunes, decays and pans. The page shows what it sent last, or the default after a program change or a restart. If another device changes them, the page does not know.',
        'Drum controls and pans are not stored in setups, and a program change resets them.',
        'The patterns are fixed: eight built-in ones and 127 random ones for bass and for drums. There is no pattern editor.',
        'While the page is connected it asks the unit for its display many times a second. If your sequencer needs every bit of the MIDI line, disconnect.',
        'The demo unit has no live input and hears no MIDI from other devices. It is exact in its numbers, but it is an emulation: the unit\'s own output stage and converters are not in it.',
        [h('span', { class: 'untested' }, 'untested'), ' marks what nobody has yet tried on a real unit through this page. It works with the demo unit.'])),
    part('Nothing happens?',
      list('Other sound than expected: look at the program, and at the outputs. In programs 1 and 3 the 303 is on OUT L and the drums on OUT R.',
        'Notes from your own keyboard need the right MIDI channel: the unit\'s two channels are at the top of the page.',
        'The unit does not answer: is firmware 3.03 in it? The original firmware does not answer this page. Is another program using the MIDI interface?',
        'Only one tab can use a unit at a time: if the page says that another one has it, disconnect there.',
        'The live input needs program 0 and its level raised.')),
    part('More', list(link(LINKS.manual, 'The manual: every page, control change and message'), link(LINKS.install, 'Installing the firmware'), link(LINKS.dspFormat, 'Writing DSP programs'),
      link(LINKS.repo, 'The project on GitHub: firmware, source and this page')),
      h('p', {}, 'virtualizer-303 is a replacement firmware for the Behringer DSP1000P: a bass synth in the style of the TB-303 with 606 and 808 style drums. It is an independent project, not made or endorsed by Behringer or Roland.'),
      h('p', {}, 'This page sends nothing anywhere: it talks to your unit and keeps its data in this browser.'),
      h('p', {}, 'Credits: the DSP emulation and the assembler rest on the TMS57002 core of the ', link('https://www.mamedev.org/', 'MAME'), ' project (Olivier Galibert, BSD-3-Clause; ', link(LINKS.thirdParty, 'licence'), '). Everything else is under the ', link(LINKS.licence, 'MIT licence'), '.'))));
  return { el, show: () => {} };
}
