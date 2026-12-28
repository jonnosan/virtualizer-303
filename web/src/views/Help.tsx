/** Help: a short guide, the limits, what was tried, credits. The sections are the ones that every page on the kit has; much of what is in them is this page's own, so
 *  the kit's Help can't draw it. */
import type { Report } from 'jtx-panel-kit/core/report';
import { ClaimTable } from 'jtx-panel-kit/app/Untested';
import { BugReport } from 'jtx-panel-kit/view/Links';
import { CLAIMS } from '../claims';
import { LINKS } from '../links';
import { Out, type View } from './bits';

export function Help({ t, go, page, report }: View & { page: string; report: () => Report }) {
  return (
    <div class="help">
      <h1>Help</h1>
      <h2 id="help-start">Start</h2>
      <ul>
        <li><b>No unit at hand?</b> The demo unit runs the real firmware in your browser, with sound. Its setups are kept in this browser. Only one tab at a time has that one: a demo unit in a second tab keeps nothing.</li>
        <li><b>With the unit:</b> connect MIDI in both directions, the unit's MIDI OUT to the interface's input and its MIDI IN to the output. The page reads the unit's memory over MIDI, so one cable is not enough. Press "Connect", allow MIDI, and choose both ports if the page asks. Next time it uses the same two.</li>
        <li><b>Browser:</b> Chrome or Edge on a computer. Firefox may work. Safari, iPhone and iPad have no MIDI: there only the demo unit works.</li>
        <li><b>First things to do:</b><ol><li>On the <a href="#play">Play</a> tab choose program 0, press A on your computer's keyboard, turn Cutoff.</li><li>On the <a href="#sequencer">Sequencer</a> tab press Start, then New random until you like it.</li><li>Save it on the <a href="#setups">Setups</a> tab.</li></ol></li>
      </ul>
      <h2 id="help-controls">Controls</h2>
      <ul>
        <li>Drag a knob up or down; hold Shift for fine steps. Double-click a knob, or press Delete, for its default.</li>
        <li>With the keyboard: Tab to a knob, then the arrow keys, Page Up and Page Down in larger steps, Home and End to the ends.</li>
        <li>A dimmed control does nothing in the program that runs; the text next to it says where it works.</li>
        <li>The small number under a name is its MIDI control change (CC): from any other device it does the same.</li>
        <li>What you change on the unit's own panel appears here within a second.</li>
        <li>On the other tabs the front panel is a small picture that follows the unit. "Show the panel" leads to the whole one. The unit's two MIDI channels are beside it.</li>
      </ul>
      <h3 id="help-keys">Keys of your computer</h3>
      <table><tbody>
        <tr><td>A W S E D F T G Y H U J K</td><td>notes, from C up (Play, Sequencer, and Sound code while a program of yours runs)</td></tr>
        <tr><td>Z, X</td><td>octave down, up</td></tr><tr><td>Shift</td><td>accent</td></tr><tr><td>two keys overlapped</td><td>slide</td></tr><tr><td>A S D F … on the Drums tab</td><td>the pads</td></tr>
      </tbody></table>
      <p>The keys are named by their place on a US keyboard; the on-screen keys show yours.</p>
      <h2 id="help-device">The DSP1000P with firmware 3.03</h2>
      <ul>
        <li><b>The display</b> shows dashes until the first key or wheel step, then the last value you set or looked at, for good. It does not show notes.</li>
        <li>While the sequencer runs and nobody touches the panel for about 10 seconds, one lit segment goes round the two digits: twice round is a bar. The middle bars are the notes, left for OUT L, right for OUT R. Any key brings the value back.</li>
        <li><b>Page bo</b> chooses the drums beside the 303 in programs 1 and 3: 0 is the 606, 1 the 808. The Drums tab has it too.</li>
        <li><b>Page Pr</b> also shows 7 to 10: programs 1 and 3 with the 808, program 0 in FX mode with the live input up, and program 0 with the live input in place of its oscillators, gated by the notes.</li>
        <li><b>A program of your own:</b> the <a href="#lab">Sound code</a> tab can run one without storing it: it is gone after a program change or when the unit is switched off.</li>
        <li>"Store in the unit" keeps one there as program 5. Then it needs no computer: choose it on page Pr, by Program Change 5 (counted from 0), or save a setup with it. It always comes as it was stored; switching to it takes up to 0.2 seconds.</li>
        <li>It lies where the original firmware keeps preset data, and each one you store replaces the one before.</li>
      </ul>
      <h2 id="help-firmware">Firmware</h2>
      <ul>
        <li><button type="button" class="link" id="help-on" onClick={() => { t.fitting.show('on'); go('firmware'); }}>Putting firmware 3.03 into a unit</button> that still has its original one: every step, on this page.</li>
        <li><button type="button" class="link" id="help-back" onClick={() => { t.fitting.show('off'); go('firmware'); }}>Going back to the original firmware</button>, and what to do when a unit does not start.</li>
        <li>Which firmware is in your unit: the top of the page shows it while the unit is connected. This page: {page}.</li>
      </ul>
      <h2 id="help-limits">Limits</h2>
      <ul>
        <li>The unit cannot tell most drum levels, tunes, decays and pans. The page shows what it sent last, or the default after a program change or a restart. If another device changes them, the page does not know.</li>
        <li>Drum controls and pans are not stored in setups. A program change resets them, and so does another kit in programs 1 and 3.</li>
        <li>The patterns are fixed: eight built-in ones and 127 random ones for bass and for drums. There is no pattern editor.</li>
        <li>While the page is connected it asks the unit for its display many times a second. If your sequencer needs every bit of the MIDI line, disconnect.</li>
        <li>The demo unit has no live input and hears no MIDI from other devices. It is exact in its numbers, but it is an emulation: the unit's own output stage and converters are not in it.</li>
        <li>Only one tab can use a unit at a time.</li>
      </ul>
      <h2 id="help-tried">What was tried on a real DSP1000P</h2>
      <p>The parts marked <span class="untested">untested</span> on the page are the ones with a "no" here. The demo unit doesn't count.</p>
      <ClaimTable claims={CLAIMS} />
      <h2 id="help-nothing">Nothing happens?</h2>
      <ul>
        <li><b>Other sound than expected:</b> look at the program, and at the outputs. In programs 1 and 3 the 303 is on OUT L and the drums on OUT R. In program 0 OUT R has the second oscillator, an octave lower.</li>
        <li><b>Notes from your own keyboard</b> need the right MIDI channel: the unit's two channels are beside its display, on every tab.</li>
        <li><b>The unit does not answer:</b> is firmware 3.03 in it? The original firmware does not answer this page: <a href="#firmware">put 3.03 in</a> first. Is another program using the MIDI interface?</li>
        <li><b>Another tab has the unit:</b> press "Take over" in this tab, on Play, or disconnect in the other one.</li>
        <li><b>The live input</b> needs program 0 and its level raised.</li>
        <li>Still stuck, or something is wrong? <BugReport about={report} /> on GitHub (it needs a free account there). The form opens with this page's version, the firmware and your browser filled in; please add the <a href="#log">MIDI log</a>.</li>
      </ul>
      <h2 id="help-more">More</h2>
      <ul>
        <li><Out to={LINKS.manual}>The manual</Out>: every page, control change and message</li><li><Out to={LINKS.install}>The installing guide</Out> as a document</li><li><Out to={LINKS.dspFormat}>Writing DSP programs</Out></li>
        <li><Out to={LINKS.source}>The source code of the firmware</Out>, and how to build it</li><li><Out to={LINKS.page}>The source of this page</Out></li><li><Out to={LINKS.background}>Technical notes on the DSP1000P</Out> and its undocumented MIDI</li>
      </ul>
      <h2 id="help-credits">Credits</h2>
      <ul>
        <li>Jonno Downes made the firmware, its DSP programs and this page. <Out to={LINKS.licence}>MIT licence</Out>.</li>
        <li><Out to="https://www.mamedev.org/">MAME</Out>: the DSP emulation and the assembler rest on its TMS57002 core by Olivier Galibert (BSD-3-Clause; <Out to={LINKS.thirdParty}>licence</Out>).</li>
        <li><Out to="https://preactjs.com">Preact</Out> (MIT licence) and <Out to="https://github.com/jonnosan/jtx-panel-kit">jtx-panel-kit</Out> (MIT licence) draw the page.</li>
      </ul>
      <p>virtualizer-303 is a replacement firmware for the Behringer DSP1000P: a bass synth in the style of the TB-303 with 606 and 808 style drums. It is an independent project, not made or endorsed by Behringer or Roland. Their names and product names belong to them.</p>
      <h2 id="help-privacy">Privacy</h2>
      <p>The page sends nothing anywhere. "Report a bug" opens a form on GitHub, where you see what you send before you send it.</p>
      <p>It keeps its data in your browser: the names of the two MIDI ports used last, the names of setups, backups of a job that is under way or broke off, or of an installed program, the name of a program of yours that runs in the unit and the number of the one to go back to, the demo unit's memory, and, until you close the tab, how far you got on the Firmware tab. Clearing the site's data removes all of it. Files that you open are only read here.</p>
    </div>
  );
}
