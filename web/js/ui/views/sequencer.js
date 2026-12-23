/** Sequencer: transport, the patterns as 16 steps, where it is. @module ui/views/sequencer */
import { BASS_PATTERNS, DRUM_PATTERNS, DUO_PROGRAM, EMPTY_PATTERN, KITS, PROGRAMS, noteName, paramById, randomBass } from '../../params.js';
import { choices, control } from '../controls.js';
import { Keyboard } from '../keyboard.js';
import { badge } from '../status.js';
import { fill, h, s, say } from '../dom.js';
import { drumSteps } from './drums.js';
import { keysHint } from './play.js';

/** The lowest and highest note of any pattern: E1 and C3. */
const LOW = 28;
const HIGH = 48;
const VOICES = [['open', 'Open hat'], ['closed', 'Closed hat'], ['clap', 'Clap'], ['snare', 'Snare'], ['kick', 'Kick']];
/** The key that plays a pattern as written: A1. */
const ROOT = 33;

/** A bass pattern as bars on a grid. @param {import('../../params.js').BassStep[]} steps @param {number} w a step's width
 *  @param {number} row a semitone's height
 *  @param {boolean} [beats] lines between the beats */
function roll(steps, w, row, beats = true) {
  const height = (HIGH - LOW + 1) * row;
  const y = (n) => (HIGH - n) * row;
  const parts = [];
  steps.forEach((step, i) => {
    if (!step) return;
    const next = steps[i + 1];
    parts.push(s('rect', { x: i * w + w * 0.08, y: y(step.note), width: w * (step.slide ? 0.92 : 0.62), height: row, rx: Math.min(1.5, row / 3),
      class: step.accent ? 'note accent' : 'note' }));
    if (step.slide && next) {
      parts.push(s('path', { d: `M${(i + 1) * w} ${y(step.note) + row / 2}L${(i + 1) * w + w * 0.1} ${y(next.note) + row / 2}`, class: 'slide-line' }));
    }
  });
  return s('svg', { viewBox: `0 0 ${16 * w} ${height}`, class: 'roll', 'aria-hidden': 'true', preserveAspectRatio: 'none' },
    beats && [4, 8, 12].map((i) => s('path', { d: `M${i * w} 0V${height}`, class: 'beat-line' })), parts);
}

/** A drum pattern, small. The claps can be hidden: only one kit plays them. @param {import('../../params.js').DrumStep[]} steps */
function dots(steps) {
  return s('svg', { viewBox: '0 0 96 26', class: 'roll', 'aria-hidden': 'true', preserveAspectRatio: 'none' },
    steps.flatMap((step, i) => VOICES.map(([v], r) => (step[v] ? s('rect', { x: i * 6 + 1, y: r * 5.2 + 0.5, width: 4, height: 4, rx: 1, class: v === 'clap' ? 'note clap' : 'note' }) : null))));
}

/** A pattern in words. @param {import('../../params.js').BassStep[]} steps */
const spoken = (steps) => steps.map((x) => (x ? x.name + (x.accent ? ' accent' : '') + (x.slide ? ' slide' : '') : 'rest')).join(', ');

/** The big grid of a drum pattern. @param {HTMLElement} grid @param {import('../../params.js').DrumStep[]} steps @param {string[][]} rows
 *  @param {boolean} accents */
function drumRows(grid, steps, rows, accents) {
  grid.setAttribute('aria-label', rows.map(([v, name]) => `${name}: ${steps.map((x, i) => (x[v] ? i + 1 : 0)).filter(Boolean).join(' ') || 'none'}`).join('. '));
  fill(grid, rows.map(([v, name]) => [h('span', { class: 'drum-name' }, name), steps.map((x, i) =>
    h('div', { class: `hit-cell${x[v] ? ' on' : ''}${accents && i % 4 === 0 ? ' loud' : ''}${i % 4 ? '' : ' beat'}`, 'data-step': i }))]));
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  // ---- transport
  const goText = h('span', {});
  const go = h('button', { type: 'button', class: 'go', onclick: () => app.toggleRun() },
    h('span', { class: 'go-sign', 'aria-hidden': 'true' }), goText, ' ', h('span', { class: 'cc' }, `CC ${paramById('run').cc}`));
  const clock = h('span', { class: 'clock' });
  const place = h('div', { class: 'place', 'aria-hidden': 'true' }, Array.from({ length: 16 }, (_, i) => h('i', { class: i % 4 ? '' : 'beat' })));
  const transpose = h('p', { class: 'hint' });
  const transport = h('section', { class: 'group transport' }, h('h3', {}, 'Transport', badge('sequencer')),
    h('div', { class: 'row' }, go, control(app, scope, 'tempo'),
      h('div', { class: 'transport-info' }, h('div', { class: 'fact' }, h('span', { class: 'label' }, 'Clock'), clock, badge('clock')), place, transpose)));
  scope.watch(() => {
    const running = app.value('run') > 0;
    go.classList.toggle('on', running);
    go.setAttribute('aria-pressed', String(running));
    say(goText, running ? 'Stop' : 'Start');
    go.disabled = app.busy;
    const midi = app.sound?.clock === 'midi';
    say(clock, midi ? 'MIDI clock: it sets the tempo' : 'Internal');
    clock.classList.toggle('midi', midi);
    const key = app.sound?.transpose ?? 0;
    const by = key - ROOT;
    say(transpose, !PROGRAMS[app.program].bass ? 'This program plays drums only.'
      : app.value('bassPattern') === EMPTY_PATTERN && !app.value('bassRandom') ? 'The bass pattern is empty: keys play as when the sequencer is stopped.'
      : key ? `Transposed by ${by > 0 ? '+' : ''}${by} semitones (${noteName(key)} held).`
        : 'Hold a key on the 303\'s channel to transpose: A1 is as written, A2 an octave up.');
  });

  /**
   * The part both patterns share: the big grid, the eight built-in ones, the random ones.
   * @param {{title: string, builtIn: string, random: string, thumbs: Element[], grid: Element, noun: string, part: string}} o
   */
  function section({ title, builtIn, random, thumbs, grid, noun, part }) {
    const name = h('span', {}, title);
    const why = h('span', { class: 'group-why' });
    const now = h('span', { class: 'pattern-name' });
    /** Choosing one kind ends the other: show that at once. */
    const choose = (id, v) => {
      if (id === builtIn && app.value(random)) app.touched.set(random, { value: 0, at: performance.now() });
      app.set(id, v);
    };
    const buttons = thumbs.map((t, i) => h('button', { type: 'button', class: 'thumb', 'aria-label': `${noun} pattern ${i}${i === EMPTY_PATTERN ? ', empty' : ''}`, 'data-pattern': i,
      onclick: () => choose(builtIn, i) }, h('b', {}, i === EMPTY_PATTERN ? `${i} empty` : String(i)), t));
    const number = h('input', { type: 'number', min: 1, max: 127, class: 'number', 'aria-label': `Number of the random ${noun.toLowerCase()} pattern`, placeholder: '1-127',
      onkeydown: (e) => { if (e.key === 'Enter') number.blur(); }, // and the computer's keys play again
      onchange: () => {
        const n = Math.round(Number(number.value));
        if (n >= 1 && n <= 127) choose(random, n);
      } });
    const dice = h('button', { type: 'button', class: 'btn', onclick: () => {
      let n = app.value(random);
      while (n === app.value(random)) n = 1 + Math.floor(Math.random() * 127);
      choose(random, n);
    } }, 'New random');
    const step = (by) => choose(random, (app.value(random) + by + 126) % 127 + 1);
    const prev = h('button', { type: 'button', class: 'btn small', 'aria-label': 'The number before', onclick: () => step(-1) }, '−');
    const next = h('button', { type: 'button', class: 'btn small', 'aria-label': 'The next number', onclick: () => step(1) }, '+');
    const all = [...buttons, number, dice, prev, next];
    const pick = choices(buttons, { label: `${noun} pattern`, class: 'thumbs' });
    const el = h('section', { class: `group pattern ${part}` }, h('h3', {}, name, badge('patterns'), ' ', h('span', { class: 'cc' }, `CC ${paramById(builtIn).cc}`), now, why), grid,
      h('div', { class: 'pattern-pick' }, pick.el,
        h('div', { class: 'random' }, h('span', { class: 'label' }, 'Random ', h('span', { class: 'cc' }, `CC ${paramById(random).cc}`)), h('div', { class: 'stepper' }, prev, number, next), dice)));
    scope.watch(() => {
      const n = app.value(random);
      const reason = app.reason(random);
      const silent = !paramById(random).programs.includes(app.program);
      pick.show(n ? -1 : app.value(builtIn));
      if (document.activeElement !== number) number.value = n ? String(n) : '';
      const kit = app.program === DUO_PROGRAM ? (part === 'drum' ? ', OUT R' : ', OUT L')
        : part === 'drum' && app.features.box && (app.kit === '606' || app.kit === '808s') ? `, ${KITS[app.kit]}` : '';
      say(name, app.program !== DUO_PROGRAM ? title : part === 'drum' ? '606 drums' : '808 drums');
      say(now, (n ? `random #${n}` : app.value(builtIn) === EMPTY_PATTERN ? 'empty' : `built-in ${app.value(builtIn)}`) + kit);
      say(why, !reason ? '' : silent ? `Silent here. ${reason}` : `It cannot be changed from here. ${reason}`);
      el.classList.toggle('off', silent);
      for (const b of all) b.disabled = !!reason;
    });
    return el;
  }

  // ---- where it is
  const bassGrid = h('div', { class: 'steps bass', role: 'img' });
  const drumGrid = h('div', { class: 'steps drum', role: 'img' });
  /** @type {number | null} */
  let step = null;
  function mark() {
    for (const grid of [bassGrid, drumGrid]) {
      for (const e of grid.querySelectorAll('[data-step]')) e.classList.toggle('now', Number(/** @type {HTMLElement} */ (e).dataset.step) === step);
    }
    [...place.children].forEach((e, i) => e.classList.toggle('now', i === step));
  }

  // ---- bass
  let bassShown = '';
  scope.watch(() => {
    const n = app.value('bassRandom');
    if (app.program === DUO_PROGRAM) {                         // the number picks one of the drum patterns, for the 808
      const steps = drumSteps(app, true);
      const key = `808 ${JSON.stringify(steps)}`;
      if (key === bassShown) return;
      bassShown = key;
      drumRows(bassGrid, steps, VOICES.filter(([v]) => v !== 'clap'), false);
      bassGrid.className = 'steps drum';
      mark();
      return;
    }
    bassGrid.className = 'steps bass';
    const steps = n ? randomBass(n) : BASS_PATTERNS[app.value('bassPattern')];
    const key = spoken(steps);
    if (key === bassShown) return;
    bassShown = key;
    bassGrid.setAttribute('aria-label', key);
    fill(bassGrid, h('div', { class: 'steps-roll' }, roll(steps, 20, 4)),
      h('div', { class: 'steps-row' }, steps.map((x, i) => h('div', { class: x ? 'step-cell' : 'step-cell rest', 'data-step': i }, h('b', {}, x ? x.name : '·'),
        h('span', {}, x?.accent && h('i', { class: 'mark-accent', title: 'Accent' }, 'acc'), x?.slide && h('i', { class: 'mark-slide', title: 'Slides into the next step' }, 'sld'))))));
    mark();
  });
  const bass = section({ title: 'Bass', builtIn: 'bassPattern', random: 'bassRandom', thumbs: BASS_PATTERNS.map((p, i) => h('span', { class: 'thumb-two' }, roll(p, 6, 1.24, false), dots(DRUM_PATTERNS[i]))), grid: bassGrid, noun: 'Bass', part: 'bass' });

  // ---- drums
  let drumShown = '';
  scope.watch(() => {
    const steps = drumSteps(app);
    const accents = app.program === 4;
    const rows = VOICES.filter(([v]) => v !== 'clap' || app.kit === 'max606');
    const key = JSON.stringify([steps, accents, rows.length]);
    if (key === drumShown) return;
    drumShown = key;
    drumRows(drumGrid, steps, rows, accents);
    mark();
  });
  const drums = section({ title: 'Drums', builtIn: 'drumPattern', random: 'drumRandom', thumbs: DRUM_PATTERNS.map(dots), grid: drumGrid, noun: 'Drum', part: 'drum' });
  scope.watch(() => {
    drums.classList.toggle('no-clap', app.kit !== 'max606');
    bass.classList.add('no-clap');
    bass.classList.toggle('duo', app.program === DUO_PROGRAM);
  });

  const keyboard = new Keyboard({ noteOn: (n, v) => app.noteOn(n, v), noteOff: (n) => app.noteOff(n), hint: () => keysHint(app) });
  scope.watch(() => keyboard.update());
  app.addEventListener('display', (e) => {
    const next = /** @type {any} */ (e).detail.step;
    if (next === step) return;
    step = next;
    if (scope.visible) mark();
  });
  return {
    el: h('div', { class: 'view sequencer' }, transport, h('div', { class: 'pattern-pair' }, bass, drums), h('div', { class: 'dock' }, keyboard.el)),
    show: (on) => {
      keyboard.activate(on);
      if (on) mark();
    },
  };
}
