/** Play: the program, the 303's sound, a keyboard. @module ui/views/play */
import { PROGRAMS } from '../../params.js';
import { choices, group } from '../controls.js';
import { Keyboard } from '../keyboard.js';
import { badge } from '../status.js';
import { h } from '../dom.js';

/** The row of programs, for every view that wants it. @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function programRow(app, scope) {
  const buttons = PROGRAMS.map((p) => h('button', { type: 'button', class: 'program', 'data-program': p.number, onclick: () => app.setProgram(p.number) },
    h('span', { class: 'program-number' }, String(p.number)), h('span', { class: 'program-name' }, p.name),
    h('span', { class: 'program-outs' }, h('span', {}, h('b', {}, 'L '), p.left), h('span', {}, h('b', {}, 'R '), p.right))));
  const row = choices(buttons, { label: 'Program', class: 'program-row' });
  scope.watch(() => {
    row.show(app.lab ? -1 : app.program);
    for (const b of buttons) b.disabled = app.busy;
  });
  return h('section', { class: 'programs' }, h('h3', {}, 'Program', badge('programs'), h('span', { class: 'group-why quiet' }, 'A change resets the drum controls, the live input and FX mode.')),
    row.el);
}

/** What the keys do now. @param {import('../app.js').App} app */
export function keysHint(app) {
  const program = PROGRAMS[app.program];
  if (!program.bass) return 'This program has no 303 voice. Choose program 0, 1 or 3 to play.';
  if (app.unit?.blocked('303', 'note')) return app.unit.blocked('303', 'note') ?? '';
  if (app.sound?.running) return 'The sequencer runs: a held key transposes it (A1 = as written).';
  return 'Overlap two notes to slide. Lower on a key is louder; the marked zone, or Shift, plays an accent.';
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  const keyboard = new Keyboard({ noteOn: (n, v) => app.noteOn(n, v), noteOff: (n) => app.noteOff(n), hint: () => keysHint(app) });
  scope.watch(() => keyboard.update());
  const big = 'big';
  const el = h('div', { class: 'view play' }, programRow(app, scope),
    h('div', { class: 'groups' },
      group(app, scope, { title: 'Sound', feature: 'sound', class: 'main', ids: ['waveform', { id: 'cutoff', class: big }, { id: 'resonance', class: big },
        { id: 'envDepth', class: big, label: 'Env. depth' }, { id: 'filterDecay', class: big }, { id: 'ampDecay', class: big }, { id: 'oscLevel', class: big, label: 'Into filter' }] }),
      group(app, scope, { title: 'Accent and slide', feature: 'sound', ids: [{ id: 'accentDepth', label: 'Depth' }, { id: 'accentLevel', label: 'Level' },
        { id: 'accentCharge', label: 'Build-up' }, { id: 'accentDischarge', label: 'Fall' }, 'slide'] }),
      group(app, scope, { title: 'Drive', feature: 'drive', ids: ['drive', { id: 'outputLevel', label: 'Output' }] }),
      group(app, scope, { title: 'Delay', feature: 'delay', ids: [{ id: 'delaySync', label: 'Sync' }, { id: 'delayTime', label: 'Time' },
        { id: 'delayFeedback', label: 'Feedback' }, { id: 'delayLevel', label: 'Level' }] }),
      group(app, scope, { title: 'Second oscillator', feature: 'osc2', ids: ['osc2Wave', 'osc2Semitones', 'osc2Detune', { id: 'osc2Level', label: 'To OUT R' },
        { id: 'osc2Mix', label: 'Into filter' }] }),
      group(app, scope, { title: 'Live input', feature: 'liveInput', narrow: true, ids: [{ id: 'inputLevel', label: 'Level' }, 'fxMode'] })),
    h('div', { class: 'dock' }, keyboard.el));
  return { el, show: (on) => keyboard.activate(on) };
}
