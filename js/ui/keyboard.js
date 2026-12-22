/**
 * A keyboard on the screen, for the mouse, fingers and the computer's keys. Overlapping notes slide, as on any keyboard.
 * Only one of them listens to the computer's keys at a time: the one on show. @module ui/keyboard
 */
import { noteName } from '../params.js';
import { Knob } from './controls.js';
import { badge } from './status.js';
import { h, say } from './dom.js';

/** Computer keys by their place, from C up. */
const CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon', 'Quote'];
const PRINTED = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P', ';', '\''];
const BLACK = new Set([1, 3, 6, 8, 10]);
/** From here on a note is accented. */
const ACCENT = 100;
const ACCENT_PLAYED = 115;
const OCTAVES = 3;
/** On a phone's screen one octave: more would be too narrow for a finger. */
const NARROW = '(max-width: 560px)';

/** What is printed on the computer's keys: it differs from country to country. @param {string[]} codes @param {string[]} fallback */
export async function printedKeys(codes, fallback) {
  try {
    const map = await /** @type {any} */ (navigator).keyboard.getLayoutMap();
    return codes.map((c, i) => (map.get(c) ?? fallback[i]).toUpperCase());
  } catch {
    return fallback;
  }
}

/** Whether a key press is meant for something else. @param {KeyboardEvent} e */
export function typing(e) {
  const t = /** @type {HTMLElement} */ (e.target);
  return e.ctrlKey || e.altKey || e.metaKey || !!document.querySelector('dialog[open]')
    || (t instanceof HTMLElement && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName)
      || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes(/** @type {HTMLInputElement} */ (t).type))));
}

export class Keyboard {
  /**
   * @param {{noteOn: (note: number, velocity: number) => any, noteOff: (note: number) => any, hint?: () => string, accent?: boolean}} o
   *   hint: a line above the keys, asked again by update()
   */
  constructor({ noteOn, noteOff, hint, accent = true }) {
    this.play = noteOn;
    this.stop = noteOff;
    this.hintText = hint;
    this.base = 24;
    /** The computer's keys play from here. */
    this.home = 36;
    this.velocity = 90;
    this.active = false;
    /** What holds which note: a computer key's code or a pointer's number. @type {Map<string | number, number>} */
    this.held = new Map();
    this.printed = PRINTED;
    this.octaves = OCTAVES;
    const narrow = window.matchMedia(NARROW);
    const fit = () => { this.octaves = narrow.matches ? 1 : OCTAVES; };
    fit();
    narrow.addEventListener('change', () => { fit(); this.releaseAll(); this.draw(); });

    this.keys = h('div', { class: 'piano-keys', role: 'application', tabIndex: 0,
      'aria-label': 'Keyboard. The computer keys A W S E D F T G Y H U J K play notes, Z and X change the octave, Shift plays accents.' });
    this.hint = h('p', { class: 'piano-hint' });
    this.octave = h('output', {});
    const speed = new Knob({ label: 'Key velocity', min: 1, max: 127, reset: 90, format: (v) => (v >= ACCENT && accent ? `${v} accent` : String(v)),
      help: 'For the computer\'s keys. On the drawn keys the place decides: further down is louder.', oninput: (v) => { this.velocity = v; }, class: 'small' });
    this.el = h('section', { class: 'piano', 'aria-label': 'Keyboard' },
      h('div', { class: 'piano-side' },
        h('div', { class: 'stepper' }, h('button', { class: 'btn small', 'aria-label': 'Octave down', onclick: () => this.shift(-1) }, '−'), this.octave,
          h('button', { class: 'btn small', 'aria-label': 'Octave up', onclick: () => this.shift(1) }, '+')), speed.el),
      h('div', { class: 'piano-main' }, h('div', { class: 'piano-top' }, this.hint, badge('keyboard')), this.keys));
    this._listen();
    this.draw();
    printedKeys(CODES, PRINTED).then((p) => { this.printed = p; this.draw(); });
  }

  /** @param {number} by octaves */
  shift(by) {
    const home = this.home + 12 * by;
    if (home < 0 || home > 108) return;
    this.home = home;
    this.draw();
  }

  draw() {
    this.base = Math.min(this.home, Math.max(this.base, this.home - 12 * (this.octaves - 1)));
    const count = 12 * this.octaves + 1;
    const whites = 7 * this.octaves + 1;
    /** @type {Map<number, HTMLElement>} */
    this.byNote = new Map();
    let white = 0;
    const list = [];
    for (let note = this.base; note < this.base + count && note < 128; note++) {
      const black = BLACK.has(note % 12);
      const code = note - this.home;
      const key = h('div', { class: black ? 'pk black' : 'pk white', 'data-note': note }, h('span', { class: 'pk-code' }, this.printed[code] ?? ''),
        !black && note % 12 === 0 && h('span', { class: 'pk-name' }, noteName(note)));
      key.style.left = `${100 * (black ? white - 0.31 : white) / whites}%`;
      key.style.width = `${100 * (black ? 0.62 : 1) / whites}%`;
      if (!black) white++;
      this.byNote.set(note, key);
      list.push(key);
    }
    this.keys.replaceChildren(...list);
    say(this.octave, `${noteName(this.home)}`);
    this.octave.title = 'The note of the first computer key';
    this.light();
  }

  light() {
    const on = new Set(this.held.values());
    for (const [note, key] of this.byNote) key.classList.toggle('on', on.has(note));
  }

  update() {
    say(this.hint, this.hintText?.() ?? '');
  }

  /** @param {string | number} who @param {number} note @param {number} velocity */
  press(who, note, velocity) {
    const before = this.held.get(who);
    if (before === note || note > 127) return;
    if (this.play(note, Math.max(1, Math.min(127, Math.round(velocity)))) === false) return;
    this.held.set(who, note);
    if (before !== undefined && ![...this.held.values()].includes(before)) this.stop(before); // after the new note: that is a slide
    this.light();
  }

  /** @param {string | number} who */
  release(who) {
    const note = this.held.get(who);
    if (note === undefined) return;
    this.held.delete(who);
    if (![...this.held.values()].includes(note)) this.stop(note);
    this.light();
  }

  releaseAll() {
    for (const who of [...this.held.keys()]) this.release(who);
  }

  /** @param {boolean} on whether it listens to the computer's keys */
  activate(on) {
    this.active = on;
    if (!on) this.releaseAll();
    this.update();
  }

  _listen() {
    /** @param {PointerEvent} e */
    const under = (e) => {
      const key = /** @type {HTMLElement | null} */ (document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.pk') ?? null);
      if (!key || !this.keys.contains(key)) return null;
      const r = key.getBoundingClientRect();
      return { note: Number(key.dataset.note), velocity: e.shiftKey ? ACCENT_PLAYED : 55 + 70 * (e.clientY - r.top) / r.height };
    };
    this.keys.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      this.keys.focus({ preventScroll: true });
      this.keys.setPointerCapture(e.pointerId);
      const at = under(e);
      if (at) this.press(e.pointerId, at.note, at.velocity);
    });
    this.keys.addEventListener('pointermove', (e) => {
      if (!this.held.has(e.pointerId)) return;
      const at = under(e);
      if (at) this.press(e.pointerId, at.note, at.velocity);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.keys.addEventListener(type, (e) => this.release(/** @type {PointerEvent} */ (e).pointerId));
    }
    window.addEventListener('keydown', (e) => {
      if (!this.active || e.repeat || typing(e)) return;
      if (e.code === 'KeyZ') return this.shift(-1);
      if (e.code === 'KeyX') return this.shift(1);
      const i = CODES.indexOf(e.code);
      if (i < 0) return;
      e.preventDefault();
      this.press(e.code, this.home + i, e.shiftKey ? ACCENT_PLAYED : this.velocity);
    });
    window.addEventListener('keyup', (e) => this.release(e.code));
    window.addEventListener('blur', () => this.releaseAll());
  }
}
