/** Drums: pads, a desk with every drum control, the stereo view. @module ui/views/drums */
import { DRUM_NOTES, DRUM_PATTERNS, PARAMS, PROGRAMS, VOICES, fmtPan, randomDrums } from '../../params.js';
import { control } from '../controls.js';
import { printedKeys, typing } from '../keyboard.js';
import { badge } from '../status.js';
import { h, newId, say } from '../dom.js';
import { Scope } from '../app.js';

const PAD_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const PAD_PRINTED = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', '\''];
/** The max 606 plays an accented hit from 112 up. */
const NORMAL = 90;
const LOUD = 120;

const KIT_NAMES = { 606: '606 kit', 808: '808 kit', max606: 'Max 606 kit' };
/** The desk's columns: heading, the voices whose controls stand there. */
const COLUMNS = {
  606: [['Kick', 'kick'], ['Snare', 'snare'], ['Closed hat', 'hats', 'closed'], ['Open hat', 'open']],
  808: [['Kick', 'kick'], ['Snare', 'snare'], ['Closed hat', 'hats', 'closed'], ['Open hat', 'open'], ['Clap', 'clap'], ['Cowbell', 'cowbell'],
    ['Toms, claves, rim', 'toms']],
  max606: [['Kick', 'kick'], ['Snare', 'snare'], ['Closed hat', 'hats', 'closed'], ['Open hat', 'open'], ['Low tom', 'lt'], ['High tom', 'ht'], ['Cymbal', 'cymbal']],
};
/** The desk's rows: the kinds of control that stand there. */
const ROWS = [['level'], ['tune', 'tone'], ['decay'], ['noise', 'drop']];

/** The kit of one program. @param {import('../app.js').App} app @param {string} kit */
function buildKit(app, kit) {
  const scope = new Scope();
  const mine = PARAMS.filter((p) => p.kit === kit);
  const what = (p) => p.id.split('.')[2];

  // ---- pads
  const voices = Object.keys(VOICES).filter((v) => DRUM_NOTES[kit][v]);
  const hit = (voice, velocity) => {
    if (app.noteOn(DRUM_NOTES[kit][voice][0], velocity, 'drum')) flash(voice);
  };
  const pads = Object.fromEntries(voices.map((voice, i) => {
    const code = h('span', { class: 'pad-code' }, PAD_PRINTED[i]);
    const el = h('button', { type: 'button', class: 'pad', 'data-voice': voice, onpointerdown: (e) => {
      if (e.button) return;
      const r = el.getBoundingClientRect();
      hit(voice, e.shiftKey || (kit === 'max606' && e.clientY > r.top + r.height * 0.66) ? LOUD : NORMAL);
    }, onclick: (e) => { if (!e.detail) hit(voice, e.shiftKey ? LOUD : NORMAL); } }, h('span', {}, VOICES[voice]), code);
    return [voice, { el, code }];
  }));
  printedKeys(PAD_CODES, PAD_PRINTED).then((p) => voices.forEach((v, i) => say(pads[v].code, p[i])));
  function flash(voice) {
    const { el } = pads[voice];
    el.classList.remove('hit');
    void el.offsetWidth;                // start the animation again
    el.classList.add('hit');
  }

  // ---- desk
  const columns = COLUMNS[kit];
  const cells = ROWS.flatMap((kinds) => columns.map(([, ...group]) => {
    const p = mine.find((x) => kinds.includes(what(x)) && group.includes(/** @type {string} */ (x.voice)));
    if (p) return h('div', { class: 'cell' }, control(app, scope, p.id, { label: p.voice === 'hats' ? 'Level (both)' : p.label }));
    const shared = kit === 'max606' && group[0] === 'open' && kinds[0] === 'level';
    return h('div', { class: 'cell none' }, shared && 'level with the closed hat');
  }));
  const desk = h('div', { class: 'desk' }, columns.map(([name]) => h('h4', {}, name)), cells);
  desk.style.setProperty('--columns', String(columns.length));
  const bus = mine.filter((p) => p.voice === 'kit');

  // ---- stereo
  const pans = mine.filter((p) => what(p) === 'pan');
  const lanes = pans.map((p) => lane(app, scope, p));
  const stereo = h('section', { class: 'group stereo' }, h('h3', {}, 'Stereo', pans.length ? badge('pans') : null),
    pans.length ? [h('div', { class: 'lane-scale' }, h('span', {}, 'L'), h('span', {}, 'C'), h('span', {}, 'R')), lanes,
      h('p', { class: 'hint' }, kit === '808' ? 'As the drummer sees it. Toms, claves and rim shot move at their next hit.' : 'As the drummer sees it. The kick is always in the centre.')]
      : h('p', { class: 'hint' }, 'The 606 kit is mono and comes out of OUT R by itself, next to the 303 on OUT L. Its place in the mix is up to your mixer.'));

  const reset = h('button', { class: 'btn small', onclick: () => { for (const p of mine) app.set(p.id, /** @type {number} */ (p.default)); } }, 'Reset the kit');
  const el = h('div', { class: 'kit' },
    h('div', { class: 'kit-top' },
      h('section', { class: 'group' }, h('h3', {}, KIT_NAMES[kit], badge('pads'),
        h('span', { class: 'group-why quiet' }, kit === 'max606' ? 'Low on a pad, or Shift: an accented hit.' : 'This kit has one loudness: velocity does nothing.')),
      h('div', { class: `pads ${kit}` }, voices.map((v) => pads[v].el))), stereo),
    h('section', { class: 'group' }, h('h3', {}, 'Voices', badge('drums'), reset,
      h('span', { class: 'group-why quiet' }, 'Not stored in setups; a program change resets them.')), desk),
    bus.length ? h('section', { class: 'group' }, h('h3', {}, 'Whole kit', badge('drums')), h('div', { class: 'row' }, bus.map((p) => control(app, scope, p.id)))) : null);

  return { el, scope, flash, play: (code, loud) => {
    const voice = voices[PAD_CODES.indexOf(code)];
    if (voice) hit(voice, loud ? LOUD : NORMAL);
    return !!voice;
  } };
}

/** One voice between left and right. @param {import('../app.js').App} app @param {Scope} scope @param {import('../../params.js').Param} p */
function lane(app, scope, p) {
  const id = newId();
  const dot = h('i', { class: 'lane-dot' });
  const read = h('span', { class: 'lane-value' });
  let value = 64;
  let held = false;
  const track = h('div', { class: 'lane-track', role: 'slider', tabIndex: 0, 'aria-labelledby': id, 'aria-valuemin': 0, 'aria-valuemax': 127 }, dot);
  const show = (v) => {
    value = v;
    dot.style.left = `${100 * v / 127}%`;
    say(read, fmtPan(v));
    track.setAttribute('aria-valuenow', String(v));
    track.setAttribute('aria-valuetext', fmtPan(v));
  };
  const set = (v) => {
    if (app.reason(p.id)) return;
    const n = Math.max(0, Math.min(127, Math.round(v)));
    if (n === value) return;
    show(n);
    app.set(p.id, n);
  };
  const follow = (e) => {
    const r = track.getBoundingClientRect();
    const v = 127 * (e.clientX - r.left) / r.width;
    set(Math.abs(v - 64) < 2.5 ? 64 : v);
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    track.focus({ preventScroll: true });
    track.setPointerCapture(e.pointerId);
    held = true;
    follow(e);
  });
  track.addEventListener('pointermove', (e) => { if (held) follow(e); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) track.addEventListener(type, () => { held = false; });
  const reset = () => set(/** @type {number} */ (p.default));
  track.addEventListener('dblclick', reset);
  track.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 2, ArrowUp: 2, ArrowLeft: -2, ArrowDown: -2, PageUp: 16, PageDown: -16 }[e.key];
    if (step) set(value + step);
    else if (e.key === 'Home') set(0);
    else if (e.key === 'End') set(127);
    else if (e.key === 'Delete' || e.key === 'Backspace') reset();
    else return;
    e.preventDefault();
  });
  scope.watch(() => { if (!held) show(app.value(p.id)); });
  return h('div', { class: 'lane', 'data-param': p.id, title: `${p.help}\nCC ${p.cc}. Double-click: ${fmtPan(p.default ?? 64)}.` },
    h('span', { class: 'lane-name', id }, p.voice === 'hats' ? 'Hats' : VOICES[/** @type {string} */ (p.voice)]), track, read);
}

/** The pattern that plays, as steps. @param {import('../app.js').App} app */
export function drumSteps(app) {
  const n = app.value('drumRandom');
  return n ? randomDrums(n) : DRUM_PATTERNS[app.value('drumPattern') & 7];
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  const kits = new Map();
  let now = null;
  let step = null;
  let visible = false;
  const none = h('div', { class: 'empty' }, h('h2', {}, 'Program 0 has no drums'), h('p', {}, 'The full 303 needs the whole unit. Choose a program with a kit:'),
    h('div', { class: 'buttons' }, PROGRAMS.filter((p) => p.kit).map((p) => h('button', { class: 'btn', onclick: () => app.setProgram(p.number) }, `${p.number}: ${p.name}`))));
  const el = h('div', { class: 'view drums' }, none);
  scope.watch(() => {
    const kit = PROGRAMS[app.program].kit;
    if (kit !== (now?.kit ?? null)) {
      now?.scope.show(false);
      now = null;
      if (kit) {
        if (!kits.has(kit)) kits.set(kit, { kit, ...buildKit(app, kit) });
        now = kits.get(kit);
        now.scope.show(visible);
      }
      el.replaceChildren(now ? now.el : none);
    } else now?.scope.update();
  });
  app.addEventListener('display', (e) => {
    const next = /** @type {any} */ (e).detail.step;
    if (visible && now && next !== null && next !== step) {
      for (const [voice, on] of Object.entries(drumSteps(app)[next])) if (on) now.flash(voice);
    }
    step = next;
  });
  window.addEventListener('keydown', (e) => {
    if (!visible || !now || e.repeat || typing(e)) return;
    if (now.play(e.code, e.shiftKey)) e.preventDefault();
  });
  return { el, show: (on) => {
    visible = on;
    now?.scope.show(on);
  } };
}
