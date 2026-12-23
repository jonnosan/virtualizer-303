/** Drums: pads, a desk with every drum control, the stereo view. @module ui/views/drums */
import { DRUM_NOTES, DRUM_PATTERNS, DUO_PROGRAM, KITS, PARAMS, PROGRAMS, VOICES, fmtPan, randomDrums } from '../../params.js';
import { choices, control } from '../controls.js';
import { printedKeys, typing } from '../keyboard.js';
import { badge } from '../status.js';
import { h, newId, say } from '../dom.js';
import { Scope } from '../app.js';

const PAD_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const PAD_PRINTED = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', '\''];
/** The max 606 plays an accented hit from 112 up. */
const NORMAL = 90;
const LOUD = 120;

const FOUR = [['Kick', 'kick'], ['Snare', 'snare'], ['Closed hat', 'hats', 'closed'], ['Open hat', 'open']];
const MAX = [...FOUR, ['Low tom', 'lt'], ['High tom', 'ht'], ['Cymbal', 'cymbal']];
/** The desk's columns: heading, the voices whose controls stand there. */
const COLUMNS = {
  606: FOUR,
  '808s': FOUR,
  '808l': FOUR,
  808: [...FOUR, ['Clap', 'clap'], ['Cowbell', 'cowbell'], ['Toms, claves, rim', 'toms']],
  max606: [...MAX, ['Clap', 'clap']],
  max606c: MAX,
};
/** The desk's rows: the kinds of control that stand there. */
const ROWS = [['level'], ['tune', 'tone'], ['decay'], ['noise', 'drop']];

/** One kit. @param {import('../app.js').App} app @param {import('../../params.js').Kit} kit */
function buildKit(app, kit) {
  const isMax = kit === 'max606' || kit === 'max606c';
  const isSmall = kit === '606' || kit === '808s' || kit === '808l';
  const part = kit === '808l' ? '303' : 'drum';
  const scope = new Scope();
  const mine = PARAMS.filter((p) => p.kit === kit);
  const what = (p) => p.id.split('.')[2];

  // ---- pads
  const voices = Object.keys(VOICES).filter((v) => DRUM_NOTES[kit][v]);
  const hit = (voice, velocity) => {
    if (app.noteOn(DRUM_NOTES[kit][voice][0], velocity, part)) flash(voice);
  };
  const pads = Object.fromEntries(voices.map((voice, i) => {
    const code = h('span', { class: 'pad-code' }, PAD_PRINTED[i]);
    const el = h('button', { type: 'button', class: 'pad', 'data-voice': voice, onpointerdown: (e) => {
      if (e.button) return;
      const r = el.getBoundingClientRect();
      hit(voice, e.shiftKey || (isMax && e.clientY > r.top + r.height * 0.66) ? LOUD : NORMAL);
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
    const shared = isMax && group[0] === 'open' && kinds[0] === 'level';
    return h('div', { class: 'cell none' }, shared && 'level with the closed hat');
  }));
  const desk = h('div', { class: 'desk' }, columns.map(([name]) => h('h4', {}, name, kit === 'max606' && name === 'Clap' && [' ', badge('clap')])), cells);
  desk.style.setProperty('--columns', String(columns.length));
  const bus = mine.filter((p) => p.voice === 'kit');

  // ---- stereo
  const pans = mine.filter((p) => what(p) === 'pan');
  const lanes = pans.map((p) => lane(app, scope, p));
  const mono = h('p', { class: 'hint' });
  const stereo = h('section', { class: 'group stereo' }, h('h3', {}, 'Stereo', pans.length ? badge('pans') : null),
    pans.length ? [h('div', { class: 'lane-scale' }, h('span', {}, 'L'), h('span', {}, 'C'), h('span', {}, 'R')), lanes,
      h('p', { class: 'hint' }, kit === '808' ? 'As the drummer sees it. Toms, claves and rim shot move at their next hit.' : 'As the drummer sees it. The kick is always in the centre.')]
      : mono);
  scope.watch(() => say(mono, app.program === DUO_PROGRAM ? `The ${KITS[kit]} is mono and comes out of OUT ${kit === '808l' ? 'L, played on the 303\'s channel' : 'R, played on the drum channel'}. Its place in the mix is up to your mixer.`
    : `The ${KITS[kit]} here is mono and comes out of OUT R by itself, next to the 303 on OUT L. Its place in the mix is up to your mixer.`));

  // ---- 606 or 808, in the programs that have both
  const box = isSmall && h('div', { class: 'row kit-box' }, control(app, scope, 'drumBox'), badge('kitChoice'));
  if (box) scope.watch(() => { box.hidden = !app.features.box || app.program === DUO_PROGRAM; });

  const reset = h('button', { class: 'btn small', onclick: () => { for (const p of mine) app.set(p.id, /** @type {number} */ (p.default)); } }, 'Reset the kit');
  const el = h('div', { class: 'kit' },
    h('div', { class: 'kit-top' },
      h('section', { class: 'group' }, h('h3', {}, KITS[kit], badge('pads'),
        h('span', { class: 'group-why quiet' }, isMax ? 'Low on a pad, or Shift: an accented hit.' : 'This kit has one loudness: velocity does nothing.')),
      h('div', { class: `pads ${isMax ? 'max606' : kit}` }, voices.map((v) => pads[v].el)), box), stereo),
    h('section', { class: 'group' }, h('h3', {}, 'Voices', badge('drums'), reset,
      h('span', { class: 'group-why quiet' }, isSmall ? 'Not stored in setups; a change of program or kit resets them.' : 'Not stored in setups; a program change resets them.')), desk),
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
    h('span', { class: 'lane-name', id }, p.voice === 'hats' ? 'Hats' : VOICES[/** @type {string} */ (p.voice)], ' ', h('span', { class: 'cc' }, `CC ${p.cc}`)), track, read);
}

/** The pattern that plays, as steps. Only the max 606 plays the claps in it. @param {import('../app.js').App} app
 *  @param {boolean} [left] the one program 6 plays on its 808 */
export function drumSteps(app, left = false) {
  const n = app.value(left ? 'bassRandom' : 'drumRandom');
  const steps = n ? randomDrums(n) : DRUM_PATTERNS[app.value(left ? 'bassPattern' : 'drumPattern') & 7];
  return app.kit === 'max606' ? steps : steps.map((x) => ({ ...x, clap: false }));
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  const kits = new Map();
  let now = null;
  let step = null;
  let visible = false;
  const title = h('h2', {});
  const why = h('p', {});
  const choice = PROGRAMS.filter((p) => p.kit).map((p) => ({ p, el: h('button', { class: 'btn', onclick: () => app.setProgram(p.number) }) }));
  const none = h('div', { class: 'empty' }, title, why, h('div', { class: 'buttons' }, choice.map((x) => x.el)));
  // Program 6 has two kits: one at a time is on the desk.
  let other = false;
  const sides = ['OUT L: 808 kit', 'OUT R: 606 kit'].map((text, i) => h('button', { type: 'button', class: 'seg', 'data-side': 'LR'[i], onclick: () => {
    other = i === 0;
    app.changed();
  } }, text));
  const pick = choices(sides, { label: 'Kit on the desk', class: 'segs drum' });
  const pickRow = h('div', { class: 'row' }, pick.el, badge('duo'));
  const el = h('div', { class: 'view drums' }, none);
  scope.watch(() => {
    const duo = app.program === DUO_PROGRAM;
    const kit = duo && other ? '808l' : app.kit;
    pick.show(other ? 0 : 1);
    say(title, `Program ${app.program} has no drums`);
    say(why, `${app.program ? 'A program of your own takes no notes on the drum channel' : 'The full 303 needs the whole unit'}. Choose a program with a kit:`);
    for (const { p, el: button } of choice) button.hidden = p.number === DUO_PROGRAM && !app.features.duo;
    for (const { p, el: button } of choice) say(button, `${p.number}: ${app.programName(p.number)}`);
    if (kit !== (now?.kit ?? null)) {
      now?.scope.show(false);
      now = null;
      if (kit) {
        if (!kits.has(kit)) kits.set(kit, { kit, ...buildKit(app, kit) });
        now = kits.get(kit);
        now.scope.show(visible);
      }
      el.replaceChildren(...(duo ? [pickRow] : []), now ? now.el : none);
    } else if (duo !== el.contains(pickRow)) {
      el.replaceChildren(...(duo ? [pickRow] : []), now ? now.el : none);
    } else now?.scope.update();
  });
  app.addEventListener('display', (e) => {
    const next = /** @type {any} */ (e).detail.step;
    if (visible && now && next !== null && next !== step) {
      for (const [voice, on] of Object.entries(drumSteps(app, now.kit === '808l')[next])) if (on) now.flash(voice);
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
