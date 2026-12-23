/** Setups: the unit's eight slots. Names and files are the page's own: the unit stores no names. @module ui/views/setups */
import { DUO_PROGRAM, EMPTY_PATTERN, KITS, NO_FEATURES, PROGRAMS, USER_PROGRAM, curves, fmtHz, kitOf, paramById } from '../../params.js';
import { SETUP_LENGTH, SLOTS, parseSetup, tooNew } from '../../setup.js';
import { badge } from '../status.js';
import { confirmDialog, download, fileName, fill, h, openButton, toast } from '../dom.js';

const NAMES_KEY = 'virtualizer-303.setup-names';
/** The two kinds of file. */
const ONE = 'virtualizer-303/setup';
const ALL = 'virtualizer-303/setups';
const MAX_NAMES = 400;
const NAME_LENGTH = 40;

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text) => (typeof text === 'string' && /^([0-9a-f]{2})+$/i.test(text)
  ? Uint8Array.from(text.match(/../g) ?? [], (x) => parseInt(x, 16)) : new Uint8Array());

/**
 * Names go with what is in a slot: so they are right again after a load, a copy or a visit to another unit. Each is kept twice, for
 * the sound in its slot ('3:d5...') and for the sound alone ('d5...'), which names it wherever it has no name of its own yet.
 */
const names = {
  /** @returns {Record<string, string>} */
  all() {
    try {
      const n = JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}');
      return n && typeof n === 'object' && !Array.isArray(n) ? n : {};
    } catch {
      return {};
    }
  },
  /** @param {number} slot @param {Uint8Array} bytes */
  get(slot, bytes) {
    const all = names.all();
    const sound = toHex(bytes);
    return String(all[`${slot}:${sound}`] ?? all[sound] ?? '');
  },
  /** @param {number} slot @param {Uint8Array} bytes @param {string} name
   *  @param {number[]} [twins] other slots with the same sound: they keep the name they have, or none */
  set(slot, bytes, name, twins = []) {
    const sound = toHex(bytes);
    const text = name.trim().slice(0, NAME_LENGTH);
    const now = [...twins.map((n) => [`${n}:${sound}`, names.get(n, bytes)]), [`${slot}:${sound}`, text], text && [sound, text]].filter(Boolean);
    const keys = new Set([sound, ...now.map(([k]) => k)]);
    const entries = [...Object.entries(names.all()).filter(([k]) => !keys.has(k)), ...now];
    try {
      localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_NAMES))));
    } catch { /* not kept, then */ }
  },
};

/** What is in a setup, as [heading, text] pairs. @param {import('../../setup.js').Setup} setup @param {import('../app.js').App} app */
function contents({ program, values: v }, app) {
  const p = PROGRAMS[program];
  const says = (id) => paramById(id).format(v[id]);
  const pattern = (random, builtIn) => (v[random] ? `random #${v[random]}` : v[builtIn] === EMPTY_PATTERN ? 'empty' : `built-in ${v[builtIn]}`);
  const lfos = [1, 2].filter((n) => v[`lfo${n}Depth`]).map((n) => `${n}: ${says(`lfo${n}Target`).toLowerCase()}`);
  return /** @type {[string, string][]} */ ([
    ['Program', program === USER_PROGRAM ? `5: ${app.unit?.stored ? `${app.programName(program)}, as it is stored` : 'none is stored, so program 0 comes instead'}` : `${program}: ${p.bass ? p.name.replace(/ \+ 606$/, '') : p.name}`],
    p.kit === '606' && p.bass && ['Kit', KITS[/** @type {import('../../params.js').Kit} */ (kitOf(program, v.drumBox > 0, app.features))]],
    ['Tempo', says('tempo')],
    p.bass && ['Bass', pattern('bassRandom', 'bassPattern')],
    program === DUO_PROGRAM && ['808 drums', pattern('bassRandom', 'bassPattern')],
    p.kit && [program === DUO_PROGRAM ? '606 drums' : 'Drums', pattern('drumRandom', 'drumPattern')],
    p.bass && ['Filter', `${fmtHz(curves.cutoffHz(v.cutoff))}, res. ${says('resonance')}`],
    lfos.length && ['LFO', lfos.join(', ')],
  ].filter(Boolean));
}

/**
 * Read a file of one or of several setups. Everything in it is checked, so that a bad file changes nothing in the unit.
 * @param {string} text @returns {{slot: number | null, name: string, bytes: Uint8Array}[]}
 */
export function readSetupFile(text) {
  let f = null;
  try { f = JSON.parse(text); } catch { /* told below */ }
  const list = f?.format === ONE ? [f] : f?.format === ALL && Array.isArray(f.setups) ? f.setups : null;
  if (!list) throw new Error('This is not a file of setups from this page.');
  const out = list.map((x) => ({
    slot: Number.isInteger(x?.slot) && x.slot >= 0 && x.slot < SLOTS ? x.slot : null,
    name: typeof x?.name === 'string' ? x.name.slice(0, NAME_LENGTH) : '',
    bytes: fromHex(x?.bytes),
  }));
  if (!out.length || out.some((x) => x.bytes.length !== SETUP_LENGTH || !parseSetup(x.bytes).ok)) {
    throw new Error('This file is damaged: nothing was written to the unit.');
  }
  if (f.format === ALL && (out.some((x) => x.slot === null) || new Set(out.map((x) => x.slot)).size !== out.length)) {
    throw new Error('This file does not say which setup belongs in which slot.');
  }
  return out;
}

/** @param {import('../app.js').App} app */
export function build(app) {
  /** @type {import('../../unit.js').Slot[] | null} */
  let slots = null;
  let busy = false;
  let reading = false;
  let stale = true;
  let visible = false;

  const grid = h('div', { class: 'slots' });
  const all = h('div', { class: 'buttons' });
  const power = h('div', { class: 'buttons demo-power' });
  const blocked = h('div', { class: 'empty' }, h('h2', {}, 'No room for setups'),
    h('p', {}, 'A DSP program is installed where the unit keeps its setups. Remove it in the DSP lab, under "Start at power-on", and they come back.'));
  const el = h('div', { class: 'view setups' }, h('section', { class: 'group' },
    h('h3', {}, 'Setups in the unit', badge('setups'), h('span', { class: 'group-why quiet' }, 'Slot 0 is the power-on sound.')), grid, blocked, all, power,
    h('p', { class: 'hint' }, 'A setup keeps the program, the kit of programs 1 and 3, and all 303, sequencer and LFO settings. A setup with program 5 brings that program back as it is stored. A setup does not keep the drum controls and pans, FX mode or the MIDI channels. ',
      'Names are kept in this browser and in files; the unit stores none. The slots use memory where the original firmware kept its presets: back those up before the first save if you may want them again.')));

  /** There is a setup, if only for a later build. @param {import('../../unit.js').Slot | undefined} x */
  const filled = (x) => !!x && (x.ok || !!x.newer);

  /** The other slots with the same sound. @param {number} slot @param {Uint8Array} bytes */
  const twins = (slot, bytes) => (slots ?? []).filter((x) => x.slot !== slot && filled(x) && toHex(x.bytes) === toHex(bytes)).map((x) => x.slot);

  const setups = () => /** @type {import('../../unit.js').Unit} */ (app.unit).setups;

  /** One job at a time; the buttons wait. @param {() => Promise<any>} job */
  async function work(job) {
    if (busy || !app.unit || app.busy) return;
    busy = true;
    draw();
    await app.run(job);
    busy = false;
    stale = true;
    draw();
    await look();
  }

  /** Read the slots if they may have changed. */
  async function look() {
    if (!visible || !stale || busy || reading || !app.unit || app.busy || app.installed) return;
    reading = true;
    stale = false;
    const list = await app.run(() => setups().list({ low: true }));
    reading = false;
    if (list) slots = list;
    draw();
    if (list && stale) look();
  }

  async function save(slot) {
    const old = slots?.[slot];
    const name = filled(old) ? names.get(slot, old.bytes) : '';
    if (filled(old) && !await confirmDialog({ title: `Overwrite setup ${slot}?`, yes: 'Overwrite', danger: true,
      text: `${name ? `"${name}"` : `The setup in slot ${slot}`} will be replaced by the sound the unit has now.` })) return;
    await work(async () => {
      const saved = await setups().save(slot);
      if (name && !names.get(slot, saved.bytes)) names.set(slot, saved.bytes, name, twins(slot, saved.bytes));
      toast(`Saved to slot ${slot}${slot ? '' : ': the unit now starts with this sound'}`);
    });
  }

  const load = (slot) => work(async () => {
    await setups().load(slot);
    await app.refresh();
    toast(`Loaded setup ${slot}`);
  });

  async function erase(slot) {
    if (!await confirmDialog({ title: `Erase setup ${slot}?`, yes: 'Erase', danger: true,
      text: slot ? 'The slot will be empty.' : 'The slot will be empty, and the unit starts with its default sound.' })) return;
    await work(async () => {
      await setups().erase(slot);
      toast(`Slot ${slot} is empty`);
    });
  }

  /** @param {string} text @param {(list: ReturnType<typeof readSetupFile>) => void} check throws when the file is of the wrong kind */
  function open(text, check) {
    try {
      const list = readSetupFile(text);
      check(list);
      for (const x of list) {
        const why = tooNew(parseSetup(x.bytes), app.unit?.features ?? NO_FEATURES);
        if (why) throw new Error(`This unit cannot use ${list.length > 1 ? `setup ${x.slot} of the file` : 'the setup in the file'}. ${why} Nothing was written.`);
      }
      return list;
    } catch (e) {
      toast(String(/** @type {Error} */ (e).message), 'error');
      return null;
    }
  }

  /** @param {string} text @param {number} slot */
  async function upload(text, slot) {
    const list = open(text, (l) => { if (l.length > 1) throw new Error('This file holds several setups. Use "Upload all" for it.'); });
    if (!list) return;
    const [{ bytes, name }] = list;
    if (filled(slots?.[slot]) && !await confirmDialog({ title: `Overwrite setup ${slot}?`, yes: 'Overwrite', danger: true,
      text: `The setup in slot ${slot} will be replaced by ${name ? `"${name}"` : 'the one in the file'}.` })) return;
    await work(async () => {
      await setups().import(slot, bytes);
      if (name) names.set(slot, bytes, name, twins(slot, bytes));
      toast(`The file is in slot ${slot}. Load it to hear it.`);
    });
  }

  /** @param {string} text */
  async function uploadAll(text) {
    const list = open(text, (l) => { if (l.some((x) => x.slot === null)) throw new Error('This file does not name a slot. Use "Upload" on the slot you want.'); });
    if (!list) return;
    const used = list.filter((x) => filled(slots?.[/** @type {number} */ (x.slot)])).map((x) => x.slot);
    const s = list.length > 1 ? 's' : '';
    if (!await confirmDialog({ title: `Write ${list.length} setup${s}?`, yes: 'Write', danger: used.length > 0,
      text: `The file fills slot${s} ${list.map((x) => x.slot).join(', ')}. ${used.length ? `Overwritten: ${used.join(', ')}.` : 'Nothing is overwritten.'} Other slots stay as they are.` })) return;
    await work(async () => {
      for (const x of list) {
        await setups().import(/** @type {number} */ (x.slot), x.bytes);
        if (x.name) names.set(/** @type {number} */ (x.slot), x.bytes, x.name, twins(/** @type {number} */ (x.slot), x.bytes));
      }
      toast(`${list.length} setup${s} written`);
    });
  }

  /** @param {import('../../unit.js').Slot} x */
  const entry = (x) => ({ slot: x.slot, name: names.get(x.slot, x.bytes), bytes: toHex(x.bytes) });
  const file = (what) => `${JSON.stringify(what, null, 2)}\n`;

  /** @param {number} i */
  function card(i) {
    const x = slots?.[i];
    const off = busy || app.busy || !x;
    const button = (text, onclick, kind = '') => h('button', { type: 'button', class: `btn small ${kind}`, disabled: off, onclick }, text);
    const has = filled(x);
    const title = has
      ? h('input', { class: 'slot-name', value: names.get(i, x.bytes), placeholder: 'Name', maxlength: NAME_LENGTH, 'aria-label': `Name of setup ${i}`,
        onchange: (e) => names.set(i, x.bytes, e.target.value, twins(i, x.bytes)), onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } })
      : h('span', { class: 'slot-name' }, x ? 'Empty' : 'Reading');
    return h('article', { class: `slot${has ? ' used' : ''}`, 'data-slot': i, 'aria-label': `Setup ${i}` },
      h('div', { class: 'slot-head' }, h('span', { class: 'slot-number' }, String(i)), title, i === 0 && h('span', { class: 'power-on' }, 'power-on')),
      x?.ok ? h('dl', {}, contents(x, app).map(([k, t]) => [h('dt', {}, k), h('dd', {}, t)]))
        : h('p', { class: 'slot-empty' }, !x ? '' : x.newer ? `This unit takes the slot for empty. ${x.newer}` : i ? 'Save the present sound here, or upload a file.' : 'The unit starts with its default sound.'),
      h('div', { class: 'buttons' }, x?.ok && button('Load', () => load(i), 'primary'), button('Save here', () => save(i)),
        has && button('Download', () => download(`setup-${fileName(names.get(i, x.bytes) || String(i))}.json`, file({ format: ONE, version: 1, ...entry(x) }))),
        openButton('Upload', (text) => upload(text, i), { class: 'btn small', disabled: off }), has && button('Erase', () => erase(i))));
  }

  /** The button that had the focus before the cards were made anew: its slot (null: below the cards) and its text.
   *  @type {{slot: string | null, text: string} | null} */
  let wanted = null;

  /** Note which button has the focus. */
  function keepFocus() {
    const e = document.activeElement;
    if (e instanceof HTMLButtonElement && (grid.contains(e) || all.contains(e) || power.contains(e))) {
      wanted = { slot: /** @type {HTMLElement | null} */ (e.closest('[data-slot]'))?.dataset.slot ?? null, text: e.textContent ?? '' };
    } else if (e && e !== document.body) wanted = null; // the person has gone on to something else
  }

  /** Give the focus back to the same button, or if it is gone ("Erase" on an empty slot) to the first one in its place. It has to
   *  wait until the buttons work again. */
  function giveFocus() {
    if (!wanted || busy || app.busy || !slots) return;
    const place = wanted.slot === null ? (wanted.text.startsWith('Switch') ? power : all) : grid.querySelector(`[data-slot="${wanted.slot}"]`);
    const buttons = [...place?.querySelectorAll('button') ?? []].filter((b) => !b.disabled);
    const same = buttons.find((b) => b.textContent === wanted?.text) ?? buttons[0];
    if (document.activeElement === document.body) same?.focus({ preventScroll: true });
    wanted = null;
  }

  function draw() {
    // Somebody is typing a name: do not take the field away.
    if (!busy && document.activeElement?.tagName === 'INPUT' && grid.contains(document.activeElement)) return;
    keepFocus();
    grid.hidden = all.hidden = app.installed;
    blocked.hidden = !app.installed;
    fill(grid, Array.from({ length: SLOTS }, (_, i) => card(i)));
    const used = (slots ?? []).filter(filled);
    const off = busy || app.busy || !slots;
    fill(all, h('button', { type: 'button', class: 'btn', disabled: off || !used.length,
      onclick: () => download('setups.json', file({ format: ALL, version: 1, setups: used.map(entry) })) }, 'Download all'),
    openButton('Upload all', uploadAll, { disabled: off }), badge('setupFiles'));
    // also with a program installed: that one starts with the unit
    fill(power, app.demo ? h('button', { type: 'button', class: 'btn', disabled: busy || app.busy, onclick: () => {
      app.demo?.powerCycle();
      app.unit?.restarted();
      setTimeout(() => app.refresh(), 1200);
      toast('The demo unit has been switched off and on');
    } }, 'Switch the demo unit off and on') : null);
    giveFocus();
  }

  app.addEventListener('setups', () => {
    stale = true;
    look();
  });
  app.addEventListener('state', () => {
    slots = null;
    stale = true;
    busy = false;
    wanted = null;
  });
  app.addEventListener('notice', () => {
    if (!visible) return;
    draw();
    look();
  });
  return { el, show: (on) => {
    visible = on;
    if (!on) return;
    stale = true;
    draw();
    look();
  } };
}
