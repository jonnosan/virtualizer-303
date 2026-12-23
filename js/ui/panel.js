/** The unit's front panel: display, wheel, keys, ladders, as the unit shows them now. @module ui/panel */
import { PARAMS, PICKS, PROGRAMS, noteName } from '../params.js';
import { badge } from './status.js';
import { h, s, say, toast } from './dom.js';

/** The segments a-g of a digit, in a box of 30 x 50. */
const SEGMENTS = ['M6 2H24L20.5 6.5H9.5Z', 'M26 4V23L22.5 21V8.5Z', 'M26 27V46L22.5 41.5V29Z', 'M6 48H24L20.5 43.5H9.5Z', 'M4 27V46L7.5 41.5V29Z',
  'M4 4V23L7.5 21V8.5Z', 'M6 25L9 22.8H21L24 25L21 27.2H9Z'];

/** What the keys do in this firmware. */
const DOES = { EFFECT: 'Random bass', 'ENGINE L': 'Program', 'EDIT A': 'Page back', 'EQ HI': 'Resonance', 'IN/OUT': 'Start / stop',
  VARIATION: 'Random drums', 'ENGINE R': 'Saw / square', 'EDIT B': 'Next page', 'EQ LO': 'Cutoff', STORE: 'Setups' };
const ORDER = Object.keys(DOES);

/** The display's messages in words. */
const MESSAGES = { Go: 'Sequencer started', St: 'Sequencer stopped', SA: 'Setup saved', Ld: 'Setup loaded', no: 'Not possible now' };
/** A page's label -> what it sets. */
const PAGE_NAMES = Object.fromEntries(PARAMS.filter((p) => p.page).map((p) => [p.page, p.page === 'rc' ? 'Setup slot' : p.label]));
Object.assign(PAGE_NAMES, { SU: 'Second oscillator, waveform', SE: 'Second oscillator, interval', Sd: 'Second oscillator, detune',
  So: 'Second oscillator, OUT R', SF: 'Second oscillator, into filter', LE: 'Oscillator level' });

PAGE_NAMES.bo = 'Kit of programs 1 and 3';
/** A page's label -> its control change, for the words under the display. */
const PAGE_CC = Object.fromEntries(PARAMS.filter((p) => p.page && p.page !== 'rc' && p.cc !== null).map((p) => [p.page, p.cc]));
const PICK_NAMES = Object.fromEntries([...PROGRAMS, ...PICKS].map((p) => [p.number, p.name]));
const pageWords = (page) => `Page ${page}: ${PAGE_NAMES[page] ?? ''}${PAGE_CC[page] === undefined ? '' : ` (CC ${PAGE_CC[page]})`}`;

const DETENT = 15;                      // degrees of the page's wheel for one step

function digit(x) {
  const lights = SEGMENTS.map((d) => s('path', { d, class: 'segment' }));
  const point = s('circle', { cx: 30.5, cy: 46.5, r: 2.4, class: 'segment' });
  return {
    el: s('g', { transform: `translate(${x} 0) skewX(-5)` }, lights, point),
    show(segments, on) {
      lights.forEach((e, i) => e.classList.toggle('on', !!(segments >> i & 1)));
      point.classList.toggle('on', on);
    },
  };
}

/** @param {import('./app.js').App} app @param {Element} host */
export function buildPanel(app, host) {
  // ---- display
  const [half, tens, ones] = [digit(6), digit(42), digit(78)];
  const screen = s('svg', { viewBox: '0 0 116 50', role: 'img', 'aria-label': 'Display' }, half.el, tens.el, ones.el);
  const caption = h('div', { class: 'caption', 'aria-live': 'off' });

  // ---- ladders
  const ladder = (name) => {
    const lights = Array.from({ length: 8 }, () => h('i', {}));
    return { lights, el: h('div', { class: 'ladder', title: `The sequencer's step: ${name}` }, h('div', { class: 'ladder-lights' }, [...lights].reverse()), h('span', {}, name)) };
  };
  const [left, right] = [ladder('1-8'), ladder('9-16')];

  // ---- wheel
  let angle = 0;
  const dimple = s('g', {}, s('circle', { cx: 50, cy: 22, r: 8.5, class: 'wheel-dimple' }));
  const wheel = h('div', { class: 'wheel', role: 'spinbutton', tabIndex: 0, 'aria-label': 'Wheel', 'aria-valuetext': 'turn with the arrow keys',
    title: 'Turn: drag round, scroll, or arrow keys. From the dashes or the steps the first movement only brings the page, as on the unit.' },
  s('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' }, s('circle', { cx: 50, cy: 50, r: 47, class: 'wheel-rim' }),
    s('circle', { cx: 50, cy: 50, r: 41, class: 'wheel-face' }), dimple));
  const turn = (steps) => {
    if (app.state !== 'on' || !steps) return;
    angle += steps * DETENT;
    dimple.setAttribute('transform', `rotate(${angle} 50 50)`);
    app.turnWheel(steps);
  };
  let from = null;
  let rest = 0;
  const direction = (e) => {
    const r = wheel.getBoundingClientRect();
    return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2) * 180 / Math.PI;
  };
  wheel.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    wheel.focus({ preventScroll: true });
    wheel.setPointerCapture(e.pointerId);
    from = direction(e);
    rest = 0;
  });
  wheel.addEventListener('pointermove', (e) => {
    if (from === null) return;
    const now = direction(e);
    rest += ((now - from + 540) % 360) - 180;
    from = now;
    const steps = Math.trunc(rest / DETENT);
    rest -= steps * DETENT;
    turn(steps);
  });
  for (const type of ['pointerup', 'pointercancel']) wheel.addEventListener(type, () => { from = null; });
  let scrolled = 0;
  wheel.addEventListener('wheel', (e) => {
    e.preventDefault();
    scrolled += e.deltaMode ? e.deltaY * 40 : e.deltaY; // a mouse wheel's notch is about 100, a touchpad sends many small ones
    const steps = Math.trunc(scrolled / 60);
    scrolled -= steps * 60;
    turn(-Math.sign(steps) * Math.min(3, Math.abs(steps)));
  }, { passive: false });
  wheel.addEventListener('keydown', (e) => {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 8, PageDown: -8 }[e.key];
    if (!steps) return;
    e.preventDefault();
    turn(steps);
  });

  // ---- keys
  const keys = Object.fromEntries(ORDER.map((name) => {
    const does = h('span', { class: 'key-does' }, DOES[name]);
    const light = h('i', { class: 'key-light' });
    const el = h('button', { type: 'button', class: 'key', 'data-key': name, onclick: () => press(name) }, light, h('span', { class: 'key-cap' }), h('span', { class: 'key-name' }, name), does);
    return [name, { el, does, light }];
  }));
  const press = (name) => {
    if (app.state !== 'on') return;
    if (app.installed && name === 'STORE') {
      toast('A DSP program is installed where the setups are kept. Remove it in the DSP lab before you store a setup.', 'error');
      return;
    }
    app.pressKey(name);
  };

  host.append(h('div', { class: 'face-brand' }, h('strong', {}, 'virtualizer-303'), h('span', {}, 'bass synth / drum machine'), badge('panel')),
    h('div', { class: 'screen' }, h('div', { class: 'ladders' }, left.el, right.el), h('div', { class: 'glass' }, screen), caption),
    h('div', { class: 'wheel-box' }, wheel, h('div', { class: 'wheel-label' }, 'Value', badge('wheel'))),
    h('div', { class: 'keys' }, ORDER.map((n) => keys[n].el)));

  /** A setup slot is on show: STORE and ENGINE R work on it. */
  const slotOn = (d) => d?.page === 'rc' && /^[P-][0-7]$/.test(d.text);

  /** @param {import('../unit.js').Display} d */
  function words(d) {
    if (d.shows === 'steps') return 'The steps; the bars: notes on OUT L, OUT R';
    if (MESSAGES[d.text]) return MESSAGES[d.text];
    if (d.shows === 'message' && /^\d+$/.test(d.text)) return `Random pattern ${d.text}`;
    // Earlier builds show the notes. One caption for all of them and the rests: they come several times a second.
    if (!app.features.calm && d.shows === 'idle' && (d.step !== null || app.sound?.running)) return 'The sequencer plays: its notes, by number';
    if (d.note !== null) return `Note ${d.note} (${noteName(d.note)})`;
    if (d.shows === 'idle' && d.text !== '--') return 'Starting: firmware 3.03';
    if (d.text === '--') return `Idle. ${pageWords(d.page)}`;
    if (slotOn(d)) return `Setup ${d.text[1]}, ${d.text[0] === 'P' ? 'used' : 'empty'}`;
    if (d.page === 'Pr' && /^\d+$/.test(d.text.trim())) return `Program ${d.text.trim()}: ${app.features.duo || app.program === 5 ? app.programName(Number(d.text)) : PICK_NAMES[d.text.trim()] ?? ''}`;
    return pageWords(d.page);
  }

  function draw() {
    const d = app.state === 'on' ? app.display : null;
    host.classList.toggle('dark', !d || app.busy || !app.unit?.linked);
    const char = d?.digits[0].char ?? ' ';
    half.show((char.includes('1') ? 0b110 : 0) | (char.includes('-') ? 0b1000000 : 0), false);
    [tens, ones].forEach((x, i) => x.show(d ? d.digits[i + 1].segments : 0, !!d?.digits[i + 1].point));
    screen.setAttribute('aria-label', d ? `Display: ${d.text}` : 'Display: off');
    left.lights.forEach((e, i) => e.classList.toggle('on', !!d?.ladders.left[i]));
    right.lights.forEach((e, i) => e.classList.toggle('on', !!d?.ladders.right[i]));
    for (const name of ORDER) {
      keys[name].light.classList.toggle('on', !!d?.leds[name]);
      keys[name].el.disabled = !d;
    }
    say(keys.STORE.does, slotOn(d) ? 'Save here' : DOES.STORE);
    say(keys['ENGINE R'].does, slotOn(d) ? 'Load this' : DOES['ENGINE R']);
    say(caption, !d ? 'Not connected' : app.busy ? 'Paused while the unit is busy' : words(d));
  }
  app.addEventListener('display', draw);
  app.addEventListener('state', draw);
  app.addEventListener('notice', draw);
  draw();
}
