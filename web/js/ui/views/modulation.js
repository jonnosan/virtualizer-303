/** Modulation: the two LFOs, with a picture of what they do to their target. @module ui/views/modulation */
import { LFO_SHAPES, LFO_SYNC, LFO_TARGETS, curves, fmtHz, optionOf } from '../../params.js';
import { Knob, menu, segmented } from '../controls.js';
import { badge } from '../status.js';
import { h, s, say } from '../dom.js';

/** The highest speed value that is free; above it the speed is a note length. */
const FREE_TOP = 95;
/** Levels for the random shape, only for the picture. */
const RANDOM = [0.35, -0.8, 0.9, -0.2, 0.6, -0.55];
const RANDOM_SHAPE = 4;

/** A shape at a moment, -1 to 1. @param {number} shape @param {number} t in cycles */
function wave(shape, t) {
  const f = t - Math.floor(t);
  return [f < 0.25 ? 4 * f : f < 0.75 ? 2 - 4 * f : 4 * f - 4, 2 * f - 1, 1 - 2 * f, f < 0.5 ? 1 : -1, RANDOM[Math.floor(t) % RANDOM.length]][shape];
}

/** A few cycles as a path. @param {number} shape @param {(share: number, y: number) => string} at a point as 'x y', share 0-1 */
function trace(shape, at) {
  const cycles = shape === RANDOM_SHAPE ? 6 : 2;
  const n = 48 * cycles;
  let d = '';
  for (let i = 0; i <= n; i++) d += `${i ? 'L' : 'M'}${at(i / n, wave(shape, Math.min(i / 48, cycles - 0.0001)))}`;
  return d;
}

const icon = (shape) => s('svg', { viewBox: '0 0 36 18', class: 'shape', 'aria-hidden': 'true' },
  s('path', { d: trace(shape, (x, y) => `${(2 + 32 * x).toFixed(2)} ${(9 - 7 * y).toFixed(2)}`) }));

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope @param {number} n 1 or 2 */
function lfo(app, scope, n) {
  const id = (what) => `lfo${n}${what}`;
  const cc = n === 1 ? 106 : 110;
  const set = (what) => (v) => app.set(id(what), v);
  const shape = segmented({ label: 'Shape', note: `CC ${cc}`, help: `Random takes a new value every cycle. CC ${cc}.`, class: 'bass shapes', onpick: set('Shape'),
    options: LFO_SHAPES.map((o, i) => ({ label: o.label, value: o.from, icon: icon(i), title: o.label })), onreset: () => app.set(id('Shape'), 0) });

  // The speed is one control on the unit; here it is free or a note length.
  let free = 48;
  let sync = LFO_SYNC[3].from;
  const mode = segmented({ label: 'Speed', note: `CC ${cc + 1}`, class: 'bass', options: [{ label: 'Free', value: 0 }, { label: 'In tempo', value: 1 }],
    onpick: (v) => app.set(id('Speed'), v ? sync : free) });
  const rate = new Knob({ label: 'Rate', note: `CC ${cc + 1}`, max: FREE_TOP, reset: 48, format: (v) => fmtHz(curves.lfoHz(v)), oninput: set('Speed'), class: 'bass big',
    help: `0.05 to 20 Hz. CC ${cc + 1}, 0 to 95. Double-click: 1 Hz.` });
  const length = menu({ label: 'One cycle lasts', note: `CC ${cc + 1}`, class: 'bass', options: LFO_SYNC.map((o) => ({ label: o.label, value: o.from })), onpick: set('Speed'),
    onreset: () => app.set(id('Speed'), LFO_SYNC[3].from), help: `Follows MIDI clock when there is one, else the internal tempo. CC ${cc + 1}, from 96.` });
  const depth = new Knob({ label: 'Depth', note: `CC ${cc + 2}`, reset: 0, format: (v) => (v ? `± ${v}` : 'off'), oninput: set('Depth'), class: 'bass big',
    help: `How far it moves the target each way. CC ${cc + 2}. Double-click: off.` });
  const target = menu({ label: 'Target', note: `CC ${cc + 3}`, class: 'bass wide', options: LFO_TARGETS.map((o) => ({ label: o.label, value: o.from })), onpick: set('Target'),
    onreset: () => app.set(id('Target'), 0), help: `What it moves. CC ${cc + 3}.` });
  for (const [w, what] of [[shape, 'Shape'], [depth, 'Depth'], [target, 'Target'], [rate, 'Speed']]) w.el.dataset.param = id(what);

  // ---- the picture: the target's whole range from bottom to top, two cycles from left to right
  const [W, H] = [440, 120];
  const middle = s('path', { class: 'scope-mid' });
  const line = s('path', { class: 'scope-line' });
  const high = h('span', {});
  const low = h('span', {});
  const words = h('p', { class: 'scope-words' });
  const picture = h('div', { class: 'scope' }, s('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    [1, 2, 3].map((i) => s('path', { d: `M${W * i / 4} 0V${H}`, class: 'beat-line' })), middle, line), h('div', { class: 'scope-ends' }, high, low));

  scope.watch(() => {
    const [vShape, vSpeed, vDepth, vTarget] = ['Shape', 'Speed', 'Depth', 'Target'].map((x) => app.value(id(x)));
    const shapeIndex = LFO_SHAPES.findIndex((o) => vShape <= o.to);
    shape.show(shapeIndex);
    const synced = vSpeed > FREE_TOP;
    if (synced) sync = vSpeed;
    else free = vSpeed;
    mode.show(synced ? 1 : 0);
    rate.el.hidden = synced;
    length.el.hidden = !synced;
    rate.set(free);
    length.show(LFO_SYNC.findIndex((o) => vSpeed >= o.from && vSpeed <= o.to));
    depth.set(vDepth);
    const option = optionOf(LFO_TARGETS, vTarget);
    target.show(LFO_TARGETS.indexOf(option));
    target.items.forEach((e, i) => {
      const { label, programs } = LFO_TARGETS[i];
      const words = app.programWords(programs);
      say(e, label + (programs.includes(app.program) ? '' : ` (program${/\D/.test(words) ? 's' : ''} ${words})`));
    });
    const blocked = app.reason(id('Depth'));
    for (const w of [shape, mode, rate, length, depth, target]) w.disable(!!blocked);

    const { param } = app.lfoTarget(n);
    const at = param ? app.value(param.id) : 64;
    const clip = (v) => Math.max(0, Math.min(127, v));
    const y = (v) => (H - 4 - (H - 8) * v / 127).toFixed(1);
    middle.setAttribute('d', `M0 ${y(at)}H${W}`);
    line.setAttribute('d', trace(shapeIndex, (x, w) => `${(W * x).toFixed(1)} ${y(clip(at + vDepth * w))}`));
    picture.classList.toggle('idle', !param || !vDepth);
    say(high, param ? param.format(127) : '');
    say(low, param ? param.format(0) : '');
    const name = option.label.toLowerCase();
    say(words, blocked ?? (!param ? `${option.label} does nothing in program ${app.program} (${app.programName(app.program)}).`
      : param.id === 'delayTime' && app.reason('delayTime') ? 'The delay time is tied to the tempo, so the LFO does not move it.'
        : !vDepth ? `Off. The ${name} stays at ${param.format(at)}.`
          : `The ${name} moves between ${param.format(clip(at - vDepth))} and ${param.format(clip(at + vDepth))}, around ${param.format(at)}.`));
  });
  return h('section', { class: 'group lfo' }, h('h3', {}, `LFO ${n}`, badge('lfo')), h('div', { class: 'row' }, target.el, shape.el),
    h('div', { class: 'row' }, mode.el, rate.el, length.el, depth.el), picture, words);
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  return { el: h('div', { class: 'view modulation' }, h('div', { class: 'lfos' }, lfo(app, scope, 1), lfo(app, scope, 2)),
    h('p', { class: 'hint' }, 'An LFO moves its target around the value you set. The knobs in the other views keep showing that value; a thin outer ring shows how far the LFO reaches. ',
      'For a drum decay choose the target first, then set the decay: choosing it starts from the middle.')) };
}
