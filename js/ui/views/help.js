/** Help: a short guide, the limits, credits. @module ui/views/help */
import { LINKS } from '../links.js';
import { BUILD_NOTE, PAGE_VERSION } from '../status.js';
import { h } from '../dom.js';
import { reportLink } from '../report.js';

const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const list = (...items) => h('ul', {}, items.map((i) => h('li', {}, i)));
const part = (title, ...body) => h('section', { class: 'group' }, h('h3', {}, title), body);

/** @param {import('../app.js').App} app */
export function build(app) {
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
    part('The unit\'s display',
      list('It shows dashes until the first key or wheel step, then the last value you set or looked at, for good. It does not show notes.',
        'While the sequencer runs and nobody touches the panel for about 10 seconds, one lit segment goes round the two digits: twice round is a bar. The middle bars are the notes, left for OUT L, right for OUT R. Any key brings the value back.',
        'Page bo chooses the drums beside the 303 in programs 1 and 3: 0 is the 606, 1 the 808. The Drums view has it too.',
        'Page Pr also shows 7 to 10: programs 1 and 3 with the 808, program 0 in FX mode with the live input up, and program 0 with the live input in place of its oscillators, gated by the notes.')),
    part('A program of your own',
      list('The DSP lab can run one without storing it: it is gone after a program change or when the unit is switched off.',
        '"Store in the unit" keeps one there as program 5. Then it needs no computer: choose it on page Pr, by Program Change 5 (counted from 0), or save a setup with it. It always comes as it was stored; switching to it takes up to 0.2 seconds.',
        'It lies where the original firmware keeps preset data, and each one you store replaces the one before.')),
    part('Keys of your computer',
      h('dl', { class: 'keys-list' }, h('dt', {}, 'A W S E D F T G Y H U J K'), h('dd', {}, 'notes, from C up'), h('dt', {}, 'Z, X'), h('dd', {}, 'octave down, up'),
        h('dt', {}, 'Shift'), h('dd', {}, 'accent'), h('dt', {}, 'two keys overlapped'), h('dd', {}, 'slide'), h('dt', {}, 'A S D F ... in Drums'), h('dd', {}, 'the pads')),
      h('p', {}, 'The keys are named by their place on a US keyboard; the on-screen keys show yours.')),
    part('Limits',
      list(...(BUILD_NOTE ? [BUILD_NOTE] : []), 'The unit cannot tell most drum levels, tunes, decays and pans. The page shows what it sent last, or the default after a program change or a restart. If another device changes them, the page does not know.',
        'Drum controls and pans are not stored in setups. A program change resets them, and so does another kit in programs 1 and 3.',
        'The patterns are fixed: eight built-in ones and 127 random ones for bass and for drums. There is no pattern editor.',
        'While the page is connected it asks the unit for its display many times a second. If your sequencer needs every bit of the MIDI line, disconnect.',
        'The demo unit has no live input and hears no MIDI from other devices. It is exact in its numbers, but it is an emulation: the unit\'s own output stage and converters are not in it.',
        [h('span', { class: 'untested' }, 'untested'), ' marks what nobody has yet tried on a real unit through this page. It works with the demo unit.'])),
    part('Nothing happens?',
      list('Other sound than expected: look at the program, and at the outputs. In programs 1 and 3 the 303 is on OUT L and the drums on OUT R. In program 0 OUT R has the second oscillator, an octave lower.',
        'Notes from your own keyboard need the right MIDI channel: the unit\'s two channels are at the top of the page.',
        'The unit does not answer: is firmware 3.03 in it? The original firmware does not answer this page. Is another program using the MIDI interface?',
        'Only one tab can use a unit at a time: if the page says that another one has it, disconnect there.',
        'The live input needs program 0 and its level raised.'),
      h('p', {}, 'Still stuck, or something is wrong? ', reportLink(app), ' on GitHub (it needs a free account there). The form opens with this page\'s version, the firmware and your browser filled in; please add the MIDI log.')),
    part('Firmware',
      list([h('a', { href: '#install' }, 'Putting firmware 3.03 into a unit'), ' that still has its original one: every step, on this page.'],
        [h('a', { href: '#install', onclick: () => { app.installPart = 'back'; } }, 'Going back to the original firmware'), ', and what to do when a unit does not start.'],
        'Which firmware is in your unit: the page shows it at the top while it is connected.',
        `This page is version ${PAGE_VERSION}. The MIDI log view shows what it sends and hears; Copy there makes a text for a report.`)),
    part('More', list(link(LINKS.manual, 'The manual: every page, control change and message'), link(LINKS.install, 'The installing guide as a document'), link(LINKS.dspFormat, 'Writing DSP programs'),
      link(LINKS.source, 'The source code of the firmware, and how to build it'), link(LINKS.repo, 'The project on GitHub: firmware, source and this page'), link(LINKS.background, 'Technical notes on the DSP1000P and its undocumented MIDI'))),
    part('Privacy',
      h('p', {}, 'This page sends nothing anywhere (Report a bug opens GitHub, where you see what you send). It talks to your unit and keeps its data in this browser: the MIDI ports used last, the names of setups, backups of a job under way, the demo unit\'s setups. Files that you open are only read here.')),
    part('Credits',
      list([h('b', {}, 'Jonno Downes'), ' made the firmware, its DSP programs and this page.'],
        [link('https://www.mamedev.org/', 'MAME'), ': the DSP emulation and the assembler rest on its TMS57002 core by Olivier Galibert (BSD-3-Clause; ', link(LINKS.thirdParty, 'licence'), ').'],
        ['Everything else is under the ', link(LINKS.licence, 'MIT licence'), '.']),
      h('p', {}, 'virtualizer-303 is a replacement firmware for the Behringer DSP1000P: a bass synth in the style of the TB-303 with 606 and 808 style drums. It is an independent project, not made or endorsed by Behringer or Roland. Their names and product names belong to them.'))));
  return { el, show: () => {} };
}
