/** Play: the program, the 303's sound, a keyboard. @module ui/views/play */
import { DUO_PROGRAM, EMPTY_PATTERN, PICKS, PROGRAMS, USER_PROGRAM } from '../../params.js';
import { choices, group } from '../controls.js';
import { Keyboard } from '../keyboard.js';
import { badge } from '../status.js';
import { h, say } from '../dom.js';

/** The row of programs, for every view that wants it. @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function programRow(app, scope) {
  const parts = [...PROGRAMS, ...PICKS].map((p) => {
    const name = h('span', { class: 'program-name' }, p.name);
    const right = h('span', {}, p.right);
    const own = p.number === USER_PROGRAM;
    return { p, name, right, own, el: h('button', { type: 'button', class: 'program', 'data-program': p.number, onclick: () => app.setProgram(p.number) },
      h('span', { class: 'program-number' }, String(p.number)), name,
      h('span', { class: 'program-outs' }, own ? right : [h('span', {}, h('b', {}, 'L '), p.left), p.right && h('span', {}, h('b', {}, 'R '), right)])) };
  });
  const buttons = parts.map((x) => x.el);
  const row = choices(buttons, { label: 'Program', class: 'program-row' });
  scope.watch(() => {
    row.show(app.lab ? -1 : parts.findIndex((x) => x.p.number === app.pick));
    for (const { p, name, right, own, el } of parts) {
      const none = own && !app.unit?.stored;
      el.hidden = (own && !app.features.user) || (p.number >= DUO_PROGRAM && !app.features.duo);
      el.disabled = app.busy || none;
      say(name, app.programName(p.number));
      if (own) say(right, none ? 'None stored: the DSP lab can store one' : 'Your own, stored in the unit');
      else if ('kit' in p && p.kit === '606' && !app.features.duo) say(right, app.kitOf(p.number) === '808s' ? 'Small 808 kit' : p.right);
    }
  });
  return h('section', { class: 'programs' }, h('h3', {}, 'Program', badge('programs'), h('span', { class: 'group-why quiet' }, 'A change resets the drum controls, the live input and FX mode.')),
    row.el);
}

/** What the keys do now. @param {import('../app.js').App} app */
export function keysHint(app) {
  const program = PROGRAMS[app.program];
  if (app.pick === 10) return 'The live input plays in place of the oscillators: a key opens it, its pitch does nothing. The sequencer\'s bass pattern chops it.';
  if (app.program === DUO_PROGRAM) return 'No 303 voice here: its channel plays the 808 kit, C2 kick, D2 snare, F#2 and A#2 the hats.';
  if (!program.bass) return 'This program has no 303 voice. Choose program 0, 1 or 3 to play.';
  if (app.unit?.blocked('303', 'note')) return app.unit.blocked('303', 'note') ?? '';
  const transposes = app.sound?.running && (app.value('bassRandom') || app.value('bassPattern') !== EMPTY_PATTERN);
  if (app.program === USER_PROGRAM && !transposes) return 'Your own program plays. What velocity, accents and the controls do is up to it; it starts as it is stored.';
  if (transposes) return 'The sequencer runs: a held key transposes it (A1 = as written).';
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
