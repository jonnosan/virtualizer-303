/** The page's controls: knob, row of buttons, menu; and the ones bound to a control of the unit. @module ui/controls */
import { defaultOf, paramById } from '../params.js';
import { programList } from './app.js';
import { badge } from './status.js';
import { h, letGo, newId, s, say } from './dom.js';

const SWEEP = 270;                      // degrees from the lowest to the highest value
const TRAVEL = 170;                     // pixels of dragging for the whole range

/** The arc a knob turns through, as a path. */
const ARC = (() => {
  const at = (deg, r = 20) => {
    const a = (deg - 90) * Math.PI / 180;
    return `${(24 + r * Math.cos(a)).toFixed(3)} ${(24 + r * Math.sin(a)).toFixed(3)}`;
  };
  return `M${at(-SWEEP / 2)}A20 20 0 1 1 ${at(SWEEP / 2)}`;
})();

/**
 * A knob. Drag up and down (Shift: fine), arrow keys, Page Up / Down, Home, End; the mouse wheel once it has the focus;
 * double-click or Delete goes back to the start value.
 */
export class Knob {
  /**
   * @param {{label: string, min?: number, max?: number, reset?: number | null, centre?: number | null, format: (v: number) => string,
   *   help?: string, note?: string | null, oninput: (v: number) => void, fast?: number, class?: string}} o fast: the step of Page Up / Down
   */
  constructor({ label, min = 0, max = 127, reset = null, centre = null, format, help = '', note = null, oninput, fast = 10, class: cls = '' }) {
    Object.assign(this, { min, max, reset, centre, format, help, oninput, fast });
    this.value = reset ?? min;
    this.held = false;
    this.off = false;
    const id = newId();
    this.fillArc = s('path', { d: ARC, class: 'knob-fill', pathLength: 100 });
    this.modArc = s('path', { d: ARC, class: 'knob-mod', pathLength: 100, transform: 'translate(-3.12 -3.12) scale(1.13)' });
    this.pointer = s('g', {}, s('path', { d: 'M24 11.5V18', class: 'knob-pointer' }));
    this.dial = h('div', { class: 'dial', role: 'slider', tabIndex: 0, 'aria-labelledby': id, 'aria-valuemin': min, 'aria-valuemax': max },
      s('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true' }, s('path', { d: ARC, class: 'knob-track' }), this.modArc, this.fillArc,
        s('circle', { cx: 24, cy: 24, r: 14.5, class: 'knob-cap' }), s('circle', { cx: 24, cy: 24, r: 11, class: 'knob-top' }), this.pointer));
    this.read = h('span', { class: 'value', 'aria-hidden': 'true' });
    this.why = h('span', { class: 'why' });
    this.el = h('div', { class: `ctl knob ${cls}`, title: help }, h('span', { class: 'label', id }, label), note && h('span', { class: 'cc' }, note), this.dial, this.read, this.why);
    this._listen();
    this.modulate(0);
    this.draw();
  }

  _listen() {
    const { dial } = this;
    let y = 0;
    let exact = 0;
    dial.addEventListener('pointerdown', (e) => {
      if (this.off || e.button) return;
      e.preventDefault();
      dial.focus({ preventScroll: true });
      dial.setPointerCapture(e.pointerId);
      this.held = true;
      y = e.clientY;
      exact = this.value;
    });
    dial.addEventListener('pointermove', (e) => {
      if (!this.held) return;
      exact += (y - e.clientY) * (this.max - this.min) / TRAVEL * (e.shiftKey ? 0.15 : 1);
      exact = Math.max(this.min, Math.min(this.max, exact));
      y = e.clientY;
      this.input(Math.round(exact));
    });
    const release = () => { this.held = false; };
    dial.addEventListener('pointerup', release);
    dial.addEventListener('pointercancel', release);
    dial.addEventListener('lostpointercapture', release);
    dial.addEventListener('dblclick', () => this.toStart());
    dial.addEventListener('wheel', (e) => {
      if (this.off || document.activeElement !== dial) return;
      e.preventDefault();
      this.input(this.value - Math.sign(e.deltaY) * (e.shiftKey ? 1 : 2));
    }, { passive: false });
    dial.addEventListener('keydown', (e) => {
      const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: this.fast, PageDown: -this.fast }[e.key];
      if (this.off || e.ctrlKey || e.altKey || e.metaKey) return;
      if (step) this.input(this.value + step);
      else if (e.key === 'Home') this.input(this.min);
      else if (e.key === 'End') this.input(this.max);
      else if (e.key === 'Delete' || e.key === 'Backspace') this.toStart();
      else return;
      e.preventDefault();
    });
  }

  toStart() {
    if (this.reset !== null) this.input(this.reset);
  }

  /** Moved by the person. @param {number} v */
  input(v) {
    const n = Math.max(this.min, Math.min(this.max, v));
    if (this.off || n === this.value) return;
    this.value = n;
    this.draw();
    this.oninput(n);
  }

  /** Moved by the unit. @param {number} v */
  set(v) {
    if (this.held || v === this.value) return;
    this.value = Math.max(this.min, Math.min(this.max, v));
    this.draw();
  }

  /** @param {boolean} off @param {string | null} [why] shown under the knob */
  disable(off, why = null) {
    if (off !== this.off) {
      this.off = off;
      this.el.classList.toggle('off', off);
      this.dial.tabIndex = off ? -1 : 0;
      this.dial.setAttribute('aria-disabled', String(off));
    }
    say(this.why, why ?? '');
  }

  /** How far something else moves it each way. @param {number} depth */
  modulate(depth) {
    const lo = this.share(Math.max(this.min, this.value - depth));
    const hi = this.share(Math.min(this.max, this.value + depth));
    this.modArc.setAttribute('stroke-dasharray', `0 ${lo} ${depth ? Math.max(0.5, hi - lo) : 0} 200`);
  }

  /** @param {number} v @returns {number} 0-100 */
  share(v) {
    return 100 * (v - this.min) / (this.max - this.min);
  }

  draw() {
    const at = this.share(this.value);
    const from = this.centre === null ? 0 : this.share(this.centre);
    this.fillArc.setAttribute('stroke-dasharray', `0 ${Math.min(at, from)} ${Math.abs(at - from)} 200`);
    this.pointer.setAttribute('transform', `rotate(${(at / 100 - 0.5) * SWEEP} 24 24)`);
    const text = this.format(this.value);
    say(this.read, text);
    this.dial.setAttribute('aria-valuenow', String(this.value));
    this.dial.setAttribute('aria-valuetext', text);
  }
}

/**
 * A choice as a row of buttons, for a few options.
 * @param {{label: string, options: {label: string, value: number, icon?: Element, title?: string}[], onpick: (value: number) => void,
 *   onreset?: () => void, help?: string, note?: string | null, class?: string}} o
 */
export function segmented({ label, options, onpick, onreset, help = '', note = null, class: cls = '' }) {
  const id = newId();
  const buttons = options.map((o) => h('button', { type: 'button', role: 'radio', class: 'seg', title: o.title ?? null, 'aria-label': o.icon ? o.label : null,
    onclick: () => onpick(o.value) }, o.icon ?? o.label));
  const why = h('span', { class: 'why' });
  const group = h('div', { class: 'segs', role: 'radiogroup', 'aria-labelledby': id, onkeydown: (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = (buttons.indexOf(/** @type {any} */ (document.activeElement)) + step + options.length) % options.length;
    buttons[i].focus();
    onpick(options[i].value);
  } }, buttons);
  const el = h('div', { class: `ctl choice ${cls}`, title: help, ondblclick: (e) => { if (e.target.className === 'label') onreset?.(); } },
    h('span', { class: 'label', id }, label), note && h('span', { class: 'cc' }, note), group, why);
  return {
    el,
    /** @param {number} index the option that is on */
    show(index) {
      buttons.forEach((b, i) => {
        b.setAttribute('aria-checked', String(i === index));
        b.tabIndex = i === Math.max(0, index) ? 0 : -1;
      });
    },
    /** @param {boolean} off @param {string | null} [text] */
    disable(off, text = null) {
      el.classList.toggle('off', off);
      for (const b of buttons) b.disabled = off;
      say(why, text ?? '');
    },
    buttons,
  };
}

/**
 * A row of choices that are made only with Enter, Space or a click: one stop for Tab, and the arrow keys move the focus alone,
 * because a choice is heard at once.
 * @param {HTMLElement[]} buttons @param {{label: string, class: string}} o
 */
export function choices(buttons, { label, class: cls }) {
  let on = 0;
  /** @param {number} at */
  const stop = (at) => buttons.forEach((b, i) => { b.tabIndex = i === at ? 0 : -1; });
  const el = h('div', { class: cls, role: 'radiogroup', 'aria-label': label, onkeydown: (e) => {
    const usable = buttons.filter((b) => !/** @type {HTMLButtonElement} */ (b).disabled && !b.hidden);
    const at = usable.indexOf(e.target);
    const n = usable.length;
    const next = { ArrowRight: (at + 1) % n, ArrowDown: (at + 1) % n, ArrowLeft: (at + n - 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    const to = next === undefined ? undefined : buttons.indexOf(usable[next]);
    if (at < 0 || to === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    stop(to);
    buttons[to].focus();
  }, onfocusout: (e) => { if (!el.contains(e.relatedTarget)) stop(on); } }, buttons);
  for (const b of buttons) b.setAttribute('role', 'radio');
  return {
    el,
    /** @param {number} index the choice that is on; -1: none */
    show(index) {
      buttons.forEach((b, i) => b.setAttribute('aria-checked', String(i === index)));
      on = Math.max(0, index);
      if (!el.contains(document.activeElement)) stop(on);
    },
  };
}

/**
 * A choice from a menu.
 * @param {{label: string, options: {label: string, value: number}[], onpick: (value: number) => void, onreset?: () => void, help?: string, note?: string | null, class?: string}} o
 */
export function menu({ label, options, onpick, onreset, help = '', note = null, class: cls = '' }) {
  const id = newId();
  const items = options.map((o) => h('option', { value: String(o.value) }, o.label));
  const select = h('select', { id, onchange: () => onpick(Number(select.value)) }, items);
  letGo(select);
  const why = h('span', { class: 'why' });
  const el = h('div', { class: `ctl choice ${cls}`, title: help }, h('label', { class: 'label', htmlFor: id, ondblclick: () => onreset?.() }, label), note && h('span', { class: 'cc' }, note), select, why);
  return {
    el,
    items,
    /** @param {number} index */
    show(index) {
      if (select.selectedIndex !== index) select.selectedIndex = index;
    },
    /** @param {boolean} off @param {string | null} [text] */
    disable(off, text = null) {
      el.classList.toggle('off', off);
      select.disabled = off;
      say(why, text ?? '');
    },
  };
}

/** The part of the unit a control belongs to, as a class: it gives the colour. @param {import('../params.js').Param} p */
const partClass = (p) => (p.channel === 'drum' ? 'drum' : 'bass');

/**
 * A control of the unit (params.js), bound to the app: it follows the unit, sends what is done to it, and is dimmed with the
 * reason while the program ignores it.
 * @param {import('./app.js').App} app @param {import('./app.js').Scope} scope @param {string} id
 * @param {{label?: string, class?: string, quiet?: () => string | null}} [o] quiet: a reason that is already written next to the
 *   control, so that it does not say it again
 */
export function control(app, scope, id, { label, class: cls = '', quiet } = {}) {
  const p = paramById(id);
  const name = label ?? p.label;
  const start = () => defaultOf(p, app.features);
  const help = () => [p.help, p.cc === null ? '' : `CC ${p.cc}${p.page ? `, page ${p.page}` : ''}. Double-click: ${p.format(start() ?? 0)}.`].filter(Boolean).join('\n');
  const reset = () => { const v = start(); if (v !== null) app.set(id, v); };
  const base = { label: name, note: p.cc === null ? null : `CC ${p.cc}`, help: help(), class: `${partClass(p)} ${cls}` };
  /** @type {any} */
  let w;
  if (p.options) {
    const options = p.options.map((o) => ({ label: o.label, value: o.from }));
    const make = p.options.length <= 2 ? segmented : menu;
    w = make({ ...base, options, onpick: (v) => app.set(id, v), onreset: reset });
  } else {
    w = new Knob({ ...base, min: p.min, max: p.max, reset: start(), centre: p.centre, format: p.format, oninput: (v) => app.set(id, v) });
  }
  w.el.dataset.param = id;
  scope.watch(() => {
    const v = app.value(id);
    if (p.options) w.show(p.options.findIndex((o) => v >= o.from && v <= o.to));
    else {
      w.reset = start();
      w.set(v);
    }
    const why = app.reason(id);
    w.disable(!!why, why && why !== quiet?.() ? why : null);
    w.el.title = why ? `${why}\n${p.help}` : help();
    if (w.modulate) w.modulate(app.modulation(id));
  });
  return w.el;
}

/**
 * A section of the panel: a heading on a line, controls below. If the unit takes none of them now, the heading gives the reason that
 * most of them have, and only the others say theirs.
 * @param {import('./app.js').App} app @param {import('./app.js').Scope} scope
 * @param {{title: string, feature?: string, ids: (string | {id: string, label?: string, class?: string})[], class?: string, narrow?: boolean}} o narrow: too narrow for a reason
 *   in the heading: the controls say it themselves
 */
export function group(app, scope, { title, feature, ids, class: cls = '', narrow = false }) {
  const list = ids.map((x) => (typeof x === 'string' ? { id: x } : x));
  /** The reason for the heading, or null. */
  const shared = () => {
    if (narrow) return null;
    const reasons = list.map((x) => app.reason(x.id));
    if (reasons.includes(null)) return null;
    const count = (r) => reasons.filter((x) => x === r).length;
    const most = reasons.reduce((a, b) => (count(b) > count(a) ? b : a));
    return 2 * count(most) > reasons.length ? most : null;
  };
  const why = h('span', { class: 'group-why' });
  const el = h('section', { class: `group ${cls}`, 'aria-label': title }, h('h3', {}, title, feature && badge(feature), why),
    h('div', { class: 'row' }, list.map((x) => control(app, scope, x.id, { label: x.label, class: x.class, quiet: shared }))));
  scope.watch(() => say(why, shared() ?? ''));
  return el;
}

export { programList };
