/** DSP lab: load, edit, check and run a program of one's own on the unit's audio DSP. All texts of a package come from strangers:
 *  they only ever become text nodes. @module ui/views/lab */
import { MAX_INSTRUCTIONS } from '../../dsp/asm.js';
import { formatValue } from '../../dsp/coef.js';
import { addReads, compilePackage, controlPosition, controlValue, newPackage, packageToJson, parsePackage, powerOnDifferences } from '../../dsp/package.js';
import * as upload from '../../dsp/upload.js';
import { Knob, segmented } from '../controls.js';
import { Keyboard } from '../keyboard.js';
import { LINKS } from '../links.js';
import { badge } from '../status.js';
import { confirmOtherUnit } from '../connect.js';
import { add, confirmDialog, download, fileName, fill, h, letGo, openButton, progressDialog, say, toast } from '../dom.js';

const PROGRAMS = new URL('../../../assets/programs/', import.meta.url);
/** Steps of a knob: a control of a package has a range of its own. */
const KNOB_STEPS = 500;
const CHECK_MS = 250;
/** What the second editor holds; the rest of a package is its name and the program text. */
const DATA_FIELDS = ['author', 'notes', 'coefs', 'controls', 'midi'];

/** How far an upload is, of all its phases together: [from, share of the time]. */
const PHASES = { check: [0, 0.01], backup: [0.01, 0.06], write: [0.07, 0.5], load: [0.57, 0.02], values: [0.59, 0.11], restore: [0.7, 0.29], verify: [0.99, 0.01], done: [1, 0] };
const share = (p) => PHASES[p.phase][0] + PHASES[p.phase][1] * (p.total ? p.done / p.total : 0);

/** Lines of text with their numbers. */
class Editor {
  /** @param {string} label @param {() => void} changed @param {() => void} left */
  constructor(label, changed, left = () => {}) {
    this.gutter = h('div', { class: 'gutter', 'aria-hidden': 'true' });
    this.area = h('textarea', { 'aria-label': label, spellcheck: false, autocapitalize: 'off', autocomplete: 'off', wrap: 'off', oninput: () => {
      this.number();
      changed();
    }, onscroll: () => { this.gutter.scrollTop = this.area.scrollTop; }, onblur: left });
    this.el = h('div', { class: 'editor' }, this.gutter, this.area);
    /** @type {Set<number>} */
    this.bad = new Set();
  }

  get text() {
    return this.area.value;
  }

  set text(t) {
    this.area.value = t;
    this.area.scrollTop = 0;
    this.number();
  }

  number() {
    const n = this.area.value.split('\n').length;
    if (this.gutter.childElementCount !== n) fill(this.gutter, Array.from({ length: n }, (_, i) => h('span', {}, String(i + 1))));
    this.mark(this.bad);
  }

  /** @param {Set<number>} lines */
  mark(lines) {
    this.bad = lines;
    [...this.gutter.children].forEach((e, i) => e.classList.toggle('bad', lines.has(i + 1)));
  }

  /** @param {number} line */
  go(line) {
    const lines = this.area.value.split('\n');
    const from = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    this.area.focus();
    this.area.setSelectionRange(from, from + (lines[line - 1]?.length ?? 0));
    this.area.scrollTop = Math.max(0, (line - 6) * this.area.scrollHeight / lines.length);
  }
}

/** @param {import('../app.js').App} app @param {import('../app.js').Scope} scope */
export function build(app, scope) {
  /** The package on the page. */
  let pkg = newPackage('Untitled', '');
  let compiled = compilePackage(pkg);
  let dataError = '';
  let changed = false;
  let loaded = false;
  let timer = 0;
  /** The running program's keyboard. @type {Keyboard | null} */
  let keyboard = null;
  let visible = false;
  let shownFor = /** @type {any} */ (undefined);

  // ---- the program on the page
  const examples = h('select', { 'aria-label': 'Example programs', onchange: async () => {
    const name = examples.value;
    examples.selectedIndex = 0;
    if (name && await mayReplace()) loadExample(name);
  } }, h('option', { value: '' }, 'Load an example'));
  letGo(examples);
  const title = h('input', { class: 'lab-name', 'aria-label': 'Name of the program', maxlength: 60, oninput: () => { pkg.name = title.value; edited(); } });
  const about = h('p', { class: 'lab-notes' });
  const source = new Editor('Program text', () => edited());
  const data = new Editor('Starting values and controls, JSON', () => edited());
  const tabs = segmented({ label: 'Edit', class: 'neutral', options: [{ label: 'Program', value: 0 }, { label: 'Values and controls', value: 1 }], onpick: (v) => showTab(v) });
  const summary = h('p', { class: 'lab-summary', role: 'status' });
  const findings = h('ul', { class: 'findings' });

  function showTab(v) {
    tabs.show(v);
    source.el.hidden = v !== 0;
    data.el.hidden = v !== 1;
  }

  const mayReplace = async () => !changed || confirmDialog({ title: 'Replace the program on the page?', text: 'Your changes to it are not saved to a file.', yes: 'Replace', danger: true });

  /** @param {any} p a parsed package */
  function take(p) {
    pkg = p && typeof p === 'object' && !Array.isArray(p) ? { ...p } : {};
    compiled = compilePackage(pkg);
    title.value = compiled.name;
    source.text = compiled.source;
    data.text = `${JSON.stringify(Object.fromEntries(DATA_FIELDS.filter((k) => k in pkg).map((k) => [k, pkg[k]])), null, 2)}\n`;
    dataError = '';
    changed = false;
    say(about, [compiled.author && `By ${compiled.author}.`, compiled.notes].filter(Boolean).join(' '));
    report();
  }

  function edited() {
    changed = true;
    clearTimeout(timer);
    timer = setTimeout(check, CHECK_MS);
  }

  /** Work out what the editors hold now. */
  function check() {
    clearTimeout(timer);
    timer = 0;
    if (source.text !== compiled.source) {
      pkg.source = source.text;
      delete pkg.words;                 // they were the old text's
    }
    dataError = '';
    try {
      const d = JSON.parse(data.text || '{}');
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('an object in { } is needed');
      for (const k of Object.keys(d)) if (!DATA_FIELDS.includes(k)) throw new Error(`the field "${k}" does not belong here (${DATA_FIELDS.join(', ')} do)`);
      for (const k of DATA_FIELDS) {
        if (k in d) pkg[k] = d[k];
        else delete pkg[k];
      }
    } catch (e) {
      dataError = String(/** @type {Error} */ (e).message);
    }
    compiled = compilePackage(pkg);
    report();
  }

  const good = () => !dataError && !compiled.errors.length;

  function report() {
    const errors = [...(dataError ? [{ message: `Values and controls: ${dataError}`, tab: 1 }] : []), ...compiled.errors];
    source.mark(new Set(compiled.errors.map((e) => e.line ?? 0)));
    const n = Math.max(0, compiled.words.length - 2);
    say(summary, errors.length ? `${errors.length} error${errors.length > 1 ? 's' : ''}: it cannot run yet.`
      : `Assembled: ${n} of ${MAX_INSTRUCTIONS} instructions. ${!Object.keys(compiled.midi).length ? 'It plays no notes.'
        : compiled.firmwareNotes ? 'MIDI notes and the unit\'s sequencer play it.' : 'Only this page\'s keyboard plays it.'}`);
    summary.classList.toggle('bad', errors.length > 0);
    const item = (kind) => (x) => h('li', { class: kind }, x.line ? h('button', { type: 'button', class: 'line-link', onclick: () => { showTab(0); source.go(x.line); } }, `line ${x.line}`) : null, ` ${x.message}`,
      (x.code === 'missing' || x.code === 'missing-at-power-on') && [' ', h('button', { type: 'button', class: 'btn small', onclick: () => {
        source.text = addReads(source.text, x.code === 'missing' ? compiled.missing : compiled.missingAtPowerOn);
        edited();
        check();
      } }, 'Add the reads')]);
    fill(findings, errors.map(item('error')), compiled.warnings.map(item('warning')));
    buttons();
  }

  async function loadExample(name) {
    try {
      const r = await fetch(new URL(name, PROGRAMS));
      if (!r.ok) throw new Error(`${r.status}`);
      take(await r.json());
    } catch {
      toast('The example could not be loaded.', 'error');
    }
  }

  async function loadList() {
    loaded = true;
    try {
      const list = await (await fetch(new URL('index.json', PROGRAMS))).json();
      add(examples, list.map((f) => h('option', { value: f }, f.replace(/\.json$/, '').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()))));
      if (!changed) await loadExample(list[0]);
    } catch {
      toast('The list of examples could not be loaded.', 'error');
    }
  }

  // ---- running it
  /** A long job with the unit, behind a dialog. @param {string} name @param {boolean} cancels
   *  @param {(unit: any, progress: (p: any) => void, o: any) => Promise<any>} job @returns {Promise<any>} undefined: it failed
   *  @throws {upload.UploadError} 'other-unit': nothing was done, the person has to be asked */
  async function withProgress(name, cancels, job) {
    const stop = new AbortController();
    const dialog = progressDialog(name, { cancel: cancels ? () => stop.abort() : undefined, hint: 'Leave this page open and do not store setups on the unit until it is done.' });
    try {
      return await app.alone(async (unit) => {
        try {
          return await job(unit, (p) => {
            dialog.set(share(p), p.text);
            if (['values', 'restore', 'done'].includes(p.phase)) dialog.lock();
          }, { ...app.labOptions, signal: stop.signal });
        } finally {
          if (app.unit === unit) {
            await app.readKept(unit);
            await unit.readSound().catch(() => {}); // the program's number, which findLab() looks at
            app.findLab();              // a program that failed may run all the same: then there has to be a way back
          }
        }
      });
    } catch (e) {
      const { code, needsRepair } = /** @type {any} */ (e);
      if (code === 'other-unit') throw e;
      if (code === 'cancelled') {
        if (needsRepair) toast('Cancelled, but the setups are not back in the unit yet: see the notice at the top of the page.', 'error');
        else toast('Cancelled. The setups are as before.');
      } else toast(String(/** @type {Error} */ (e).message), 'error');
      return undefined;
    } finally {
      dialog.close();
      app._emit('notice');
      app._emit('setups');
      app.changed();
    }
  }

  async function start() {
    check();
    if (!good() || !app.unit) return;
    const now = compiled;
    if (!await confirmDialog({ title: `Run "${now.name}" on the unit?`, yes: 'Upload and run', text: h('div', {},
      h('p', {}, 'Turn your monitors down first: a new program can be loud, and for a moment it runs with the values the last one left.'),
      h('p', {}, 'It takes about half a minute. The setups are moved out of the way and put back; the program runs until you go back to the 303 or switch the unit off.')) })) return;
    keyboard?.releaseAll();
    const r = await withProgress(`Uploading "${now.name}"`, true, (unit, progress, o) => upload.uploadProgram(unit, now, progress, o));
    if (r) {
      app.lab = { name: now.name, compiled: now };
      toast(`"${now.name}" runs on the unit`);
    }
    app._emit('notice');
    app.changed();
  }

  async function back() {
    keyboard?.releaseAll();
    const r = await app.run(() => app.alone((unit) => upload.returnToFirmware(unit, app.labOptions)));
    if (!r) return;
    app.labEnded();
    toast(r.soundKept ? 'The 303 is back, with its sound' : 'The 303 is back, with the default sound');
  }

  const runButton = h('button', { type: 'button', class: 'btn primary', onclick: start }, 'Upload and run');
  const backButton = h('button', { type: 'button', class: 'btn', onclick: back }, 'Back to the 303');
  const running = h('div', { class: 'lab-running' });

  /** The running program's controls and keyboard. */
  function drawRunning() {
    if (shownFor === app.lab) return;
    shownFor = app.lab;
    app.lastWords = null;
    keyboard?.activate(false);
    keyboard = null;
    if (!app.lab) {
      return void fill(running, h('p', { class: 'hint' }, 'The unit runs its own program. Upload one, and its controls and a keyboard appear here.'));
    }
    const c = app.lab.compiled;
    if (!c) {
      return void fill(running, h('h4', {}, app.lab.name), h('p', { class: 'hint' }, app.installed
        ? 'It is installed and started with the unit. Its controls are not here: upload it again to get them, or go back to the 303.' :
        'This browser started it on an earlier visit, so its controls are not here. Upload it again to get them, or go back to the 303. If the unit has been switched off since, the 303 already runs.'));
    }
    const unit = app.unit;
    const player = new upload.ProgramPlayer(unit, c);
    const plays = Object.keys(c.midi).length > 0;
    const quiet = (job) => { Promise.resolve(job).catch((e) => { if (app.unit === unit) toast(String(e.message), 'error'); }); };
    if (plays) {
      app.lastWords = () => player.stopNow();
      // Notes one after the other: a slot written late must not undo the next note.
      let queue = Promise.resolve();
      const next = (job) => { queue = queue.then(job); quiet(queue); queue = queue.catch(() => {}); };
      keyboard = new Keyboard({ accent: !!c.midi.accent, hint: () => (c.firmwareNotes ? 'MIDI notes and the unit\'s sequencer play it too.' : 'Only these keys play it: the unit does not know its slots.'),
        noteOn: (n, v) => (c.firmwareNotes ? app.noteOn(n, v) : next(() => player.noteOn(n, v))),
        noteOff: (n) => (c.firmwareNotes ? app.noteOff(n) : next(() => player.noteOff(n))) });
      keyboard.activate(visible);
    }
    fill(running, h('h4', {}, c.name), c.controls.length ? h('div', { class: 'row' }, c.controls.map((x) => slotControl(unit, x, quiet))) : h('p', { class: 'hint' }, 'This program has no controls.'),
      keyboard?.el);
  }

  /** A control of the running program; writes follow each other, only the last value waits.
   *  @param {any} unit @param {import('../../dsp/package.js').Control} x @param {(job: Promise<any>) => void} quiet */
  function slotControl(unit, x, quiet) {
    let want = /** @type {number | null} */ (null);
    let busy = false;
    const send = async (value) => {
      want = value;
      if (busy) return;
      busy = true;
      try {
        while (want !== null) {
          const v = want;
          want = null;
          await upload.setControl(unit, x, v);
        }
      } finally {
        busy = false;
      }
    };
    if (x.ends) {
      const w = segmented({ label: x.label, help: x.help, class: 'lab', options: [{ label: 'Off', value: 0 }, { label: 'On', value: 1 }], onpick: (v) => { w.show(v); quiet(send(v)); } });
      w.show(x.default);
      w.el.dataset.control = x.id;
      return w.el;
    }
    const at = (v) => controlValue(x, v / KNOB_STEPS);
    const knob = new Knob({ label: x.label, help: x.help, max: KNOB_STEPS, reset: Math.round(KNOB_STEPS * controlPosition(x, x.default)), fast: KNOB_STEPS / 10, class: 'lab',
      format: (v) => formatValue(x.curve, at(v)), oninput: (v) => quiet(send(at(v))) });
    knob.el.dataset.control = x.id;
    return knob.el;
  }

  // ---- at power-on
  const installState = h('p', {});
  const installButton = h('button', { type: 'button', class: 'btn', onclick: async () => {
    check();
    if (!good()) return;
    const now = compiled;
    const differs = powerOnDifferences(now).length;
    if (!await confirmDialog({ title: `Start "${now.name}" at every power-on?`, yes: 'Install', danger: true, text: h('div', {}, h('p', {}, upload.INSTALL_WARNING),
      differs ? h('p', {}, `${differs} of its ${now.start.size} slots start with another value than in the package.`) : null) })) return;
    const replaceKept = !app.installed && app.hasBackup;
    if (replaceKept && !await confirmDialog({ title: 'Replace the setups this browser keeps?', yes: 'Replace them', danger: true,
      text: 'This browser still keeps the setups from an earlier installation. There is room for one backup only: this installation replaces it. If you may need it, cancel and use "Save the kept backup" first.' })) return;
    const r = await withProgress(`Installing "${now.name}"`, true, (unit, progress, o) => upload.installAtPowerOn(unit, now, progress, { ...o, confirmed: true, replaceKept }));
    if (r) {
      app.installed = true;
      app.lab = { name: now.name, compiled: now };
      download('setups-backup.json', upload.backupToText(r.backup));
      toast('Installed. The backup of the setups has been downloaded: keep it.');
    }
    app._emit('notice');
    app.changed();
  } }, 'Install the program on the page');
  const saveBackup = h('button', { type: 'button', class: 'btn', onclick: () => app.run(() => {
    const b = upload.installedBackup(app.labOptions);
    if (b) download('setups-backup.json', upload.backupToText(b));
    else toast('This browser has no backup of the setups.', 'error');
  }) }, 'Save the kept backup');
  /** @param {import('../../dsp/upload.js').Backup} [backup] */
  async function remove(backup) {
    const wasInstalled = app.installed;
    if (!backup && !app.hasBackup
      && !await confirmDialog({ title: 'Remove without a backup?', text: 'This browser has no backup of the setups, so all eight slots will be empty. If you have the backup file, cancel and use "Remove, with a backup file".', yes: 'Remove', danger: true })) return;
    if (!wasInstalled && !await confirmDialog({ title: 'Put the setups of this file into the unit?', yes: 'Overwrite the setups', danger: true,
      text: `All eight setups in the unit will be replaced by those of the backup of ${new Date(backup?.time ?? '').toLocaleString('en-GB')}.` })) return;
    const run = (confirmed) => withProgress(wasInstalled ? 'Removing the program' : 'Putting the setups back', false,
      (unit, progress, o) => upload.uninstall(unit, progress, { ...o, confirmed, ...(backup && { backup }) }));
    let r;
    try {
      r = await run(!wasInstalled);     // without an installed program the person has just been asked
    } catch (e) {
      if (/** @type {any} */ (e).code !== 'other-unit') throw e;
      if (!await confirmOtherUnit(backup ?? /** @type {any} */ (upload.installedBackup(app.labOptions)))) return;
      r = await run(true);
    }
    if (!r) return;
    app.installed = false;
    toast(!wasInstalled ? 'The setups of the file are in the unit.' : r.setupsRestored ? 'Removed. The setups are back.' : 'Removed. The setup slots are empty.');
    app._emit('notice');
    app._emit('setups');
    app.changed();
  }
  const removeButton = h('button', { type: 'button', class: 'btn', onclick: () => app.run(() => remove()) }, 'Remove');
  const removeFile = openButton('Remove, with a backup file', (text) => app.run(() => remove(upload.backupFromText(text))));
  const restoreFile = openButton('Put setups back from a backup file', (text) => app.run(() => remove(upload.backupFromText(text))));

  function buttons() {
    const ready = !!app.unit && !app.busy && !app.needsRepair && !app.elsewhere;
    runButton.disabled = !ready || !good();
    runButton.textContent = app.lab ? 'Upload and run instead' : 'Upload and run';
    backButton.disabled = !app.unit || app.busy;       // also while the setups are not back: the program may be loud
    backButton.hidden = !app.lab;
    installButton.disabled = !ready || !good();
    for (const b of [removeButton, removeFile[0], restoreFile[0]]) {
      b.hidden = b === restoreFile[0] ? app.installed : !app.installed;
      b.disabled = !ready;
    }
    saveBackup.hidden = !app.hasBackup;
    say(installState, app.installed ? 'A program is installed: it starts with the unit, and the eight setups are out of the unit until you remove it.'
      : 'A program can stay in the unit and start by itself. It takes the place of the eight setups for as long as it is installed.');
  }

  scope.watch(() => {
    buttons();
    drawRunning();
  });
  app.addEventListener('notice', () => { if (visible) scope.update(); });
  showTab(0);
  take(newPackage('Untitled', ''));

  const el = h('div', { class: 'view lab' },
    h('p', { class: 'lab-intro' }, h('strong', {}, 'Experimental. '), 'Run a program of your own on the unit\'s audio DSP in place of the 303. A bad program can be loud or silent; switching the unit off and on always brings the 303 back, unless you install it below. ',
      h('a', { href: LINKS.dspFormat, target: '_blank', rel: 'noopener' }, 'How programs are written')),
    h('div', { class: 'lab-cols' },
      h('section', { class: 'group lab-edit' }, h('h3', {}, 'Program'), h('div', { class: 'buttons' }, examples,
        openButton('Open a file', async (text) => {
          if (!await mayReplace()) return;
          try { take(parsePackage(text)); } catch (e) { toast(String(/** @type {Error} */ (e).message), 'error'); }
        }),
        h('button', { type: 'button', class: 'btn', onclick: () => {
          check();
          if (dataError) return void toast('The values and controls are no valid JSON yet.', 'error');
          download(`${fileName(compiled.name)}.json`, packageToJson(pkg));
          changed = false;
        } }, 'Save as a file')), title, about, tabs.el, source.el, data.el),
      h('div', { class: 'lab-side' },
        h('section', { class: 'group' }, h('h3', {}, 'Check'), summary, findings),
        h('section', { class: 'group' }, h('h3', {}, 'On the unit', badge('lab')), h('div', { class: 'buttons' }, runButton, backButton), running),
        h('section', { class: 'group' }, h('h3', {}, 'Start at power-on', badge('install')), installState, h('div', { class: 'buttons' }, installButton, saveBackup, removeButton, removeFile, restoreFile)))));
  return { el, show: (on) => {
    visible = on;
    keyboard?.activate(on);
    if (on && !loaded) loadList();
  } };
}
