/** Building elements without HTML strings, and the page's dialogs, messages and files. @module ui/dom */

const PROPERTIES = new Set(['value', 'checked', 'disabled', 'htmlFor', 'textContent', 'hidden', 'selected', 'tabIndex', 'type', 'open', 'spellcheck']);

/** @param {Element} e @param {Record<string, any>} props on...: a listener; null or false: left out */
export function assign(e, props) {
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || (v === false && !PROPERTIES.has(k))) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (PROPERTIES.has(k) && k in e) /** @type {any} */ (e)[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  return e;
}

/** An element. Texts become text nodes, never HTML. @param {string} tag @param {Record<string, any>} [props] @param {...any} kids
 *  @returns {any} */
export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  add(e, kids);
  assign(e, props);
  return e;
}

/** An SVG element. @param {string} tag @param {Record<string, any>} [props] @param {...any} kids @returns {any} */
export function s(tag, props = {}, ...kids) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  add(e, kids);
  for (const [k, v] of Object.entries(props)) if (v !== null && v !== undefined && v !== false) e.setAttribute(k, String(v));
  return e;
}

/** @param {Element} e @param {any[]} kids */
export function add(e, kids) {
  e.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
  return e;
}

/** Replace what an element holds. @param {Element} e @param {...any} kids */
export function fill(e, ...kids) {
  e.replaceChildren();
  return add(e, kids);
}

/** Set a text only when it differs, so that nothing is redrawn or read out again. @param {Element} e @param {string} text */
export function say(e, text) {
  if (e.textContent !== text) e.textContent = text;
}

/** After a choice made with the pointer a menu lets go of the focus, so that the computer's keys play again. A choice made with the
 *  keyboard keeps it. @param {HTMLSelectElement} select */
export function letGo(select) {
  let pointed = false;
  select.addEventListener('pointerdown', () => { pointed = true; });
  select.addEventListener('keydown', () => { pointed = false; });
  select.addEventListener('change', () => { if (pointed) select.blur(); });
  select.addEventListener('blur', () => { pointed = false; });
}

let ids = 0;
/** An id for aria references. */
export const newId = () => `x${++ids}`;

// ---- messages --------------------------------------------------------------------------------------------------------

let toastTimer = 0;
/** A line at the bottom of the page for a few seconds. @param {string} text @param {'info' | 'error'} [kind] */
export function toast(text, kind = 'info') {
  const e = /** @type {HTMLElement} */ (document.getElementById('toast'));
  e.textContent = text;
  e.className = `toast on ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { e.className = 'toast'; }, kind === 'error' ? 7000 : 3000);
}

/**
 * Ask before something that cannot be undone.
 * @param {{title: string, text: any, yes: string, no?: string, danger?: boolean}} what @returns {Promise<boolean>}
 */
export function confirmDialog({ title, text, yes, no = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'dialog', 'aria-label': title, onclose: () => { d.remove(); resolve(d.returnValue === 'yes'); } },
      h('form', { method: 'dialog' }, h('h2', {}, title), h('div', { class: 'dialog-text' }, text),
        h('div', { class: 'buttons end' }, h('button', { value: 'no', class: 'btn' }, no),
          h('button', { value: 'yes', class: danger ? 'btn danger' : 'btn primary' }, yes))));
    document.body.append(d);
    d.showModal();
  });
}

/**
 * A dialog that stays while a long job runs; the rest of the page is out of reach meanwhile.
 * @param {string} title @param {{cancel?: () => void, hint?: string}} [options]
 */
export function progressDialog(title, { cancel, hint } = {}) {
  const bar = h('progress', { max: 1, value: 0, 'aria-label': title });
  const line = h('p', { class: 'progress-line' });
  const button = cancel && h('button', { class: 'btn', onclick: () => { button.disabled = true; cancel(); } }, 'Cancel');
  const d = h('dialog', { class: 'dialog', 'aria-label': title, oncancel: (e) => e.preventDefault() },
    h('h2', {}, title), line, bar, hint && h('p', { class: 'hint' }, hint), button && h('div', { class: 'buttons end' }, button));
  const stay = (e) => e.preventDefault();
  window.addEventListener('beforeunload', stay);
  document.body.append(d);
  d.showModal();
  return {
    /** @param {number} share 0-1 @param {string} text */
    set(share, text) {
      bar.value = share;
      say(line, text);
    },
    /** From here on it cannot be cancelled. */
    lock() {
      if (button) button.disabled = true;
    },
    close() {
      window.removeEventListener('beforeunload', stay);
      d.close();
      d.remove();
    },
  };
}

// ---- files -----------------------------------------------------------------------------------------------------------

/** Offer a text or bytes as a file. @param {string} name @param {string | Uint8Array} data */
export function download(name, data) {
  const type = typeof data === 'string' ? 'application/json' : 'application/octet-stream';
  const url = URL.createObjectURL(new Blob([/** @type {any} */ (data)], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Largest file read, bytes: all of ours are far smaller. */
const MAX_FILE = 1 << 20;

/** A button that lets the person choose a file and hands over its text.
 *  @param {string} label @param {(text: string, name: string) => void} got @param {Record<string, any>} [props] */
export function openButton(label, got, props = {}) {
  const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_FILE) toast('This file is too large to be one of this page.', 'error');
    else got(await file.text(), file.name);
  } });
  return [h('button', { class: 'btn', ...props, onclick: () => input.click() }, label), input];
}

/** The same, but it hands over the file's bytes. @param {string} label @param {(bytes: Uint8Array, name: string) => void} got */
export function openBytes(label, got) {
  const input = h('input', { type: 'file', hidden: true, onchange: async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_FILE) toast('This file is too large to be one of this page.', 'error');
    else got(new Uint8Array(await file.arrayBuffer()), file.name);
  } });
  return [h('button', { type: 'button', class: 'btn', onclick: () => input.click() }, label), input];
}

/** A text as part of a file name. @param {string} t */
export const fileName = (t) => t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
