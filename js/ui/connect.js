/** The bar at the top, the screen to connect from, and the notices under the bar. @module ui/connect */
import * as midi from '../webmidi.js';
import { packageToJson } from '../dsp/package.js';
import { discardStore, displacedPackage, putBackStored } from '../dsp/store.js';
import * as upload from '../dsp/upload.js';
import { App } from './app.js';
import { LINKS } from './links.js';
import { BUILD_NOTE, badge } from './status.js';
import { confirmDialog, download, fileName, fill, h, letGo, openButton, progressDialog, say, toast } from './dom.js';

/** @param {App} app @param {Element} host */
export function buildBar(app, host) {
  const lamp = h('i', { class: 'lamp' });
  const name = h('strong', {});
  const about = h('span', { class: 'bar-firmware' });
  const program = h('span', { class: 'bar-program' });
  /** @param {string} label @param {'303' | 'drum'} part @param {string[]} texts @param {number} first the first one's channel */
  const channel = (label, part, texts, first) => {
    const select = h('select', { onchange: () => app.run(async () => {
      const number = Number(select.value);
      await app.unit?.setChannel(part, number);
      await app.refresh();
      toast(`${label}: ${number ? `channel ${number}` : 'off'}, stored in the unit`);
    }) }, texts.map((t, i) => h('option', { value: String(i + first) }, t)));
    letGo(select);
    return { select, el: h('label', { class: 'bar-channel', title: 'The unit\'s MIDI channel. A change is stored in the unit and stays through power-off.' }, label, select) };
  };
  const numbers = Array.from({ length: 16 }, (_, i) => String(i + 1));
  const ch303 = channel('303 ch.', '303', ['off', ...numbers], 0);
  const chDrum = channel('Drum ch.', 'drum', numbers, 1);
  const volume = h('input', { type: 'range', min: 0, max: 100, value: 80, 'aria-label': 'Volume of the demo unit', oninput: () => {
    if (app.demo) app.demo.volume = Number(volume.value) / 100;
  } });
  const sound = h('label', { class: 'bar-volume' }, 'Volume', volume);
  const info = h('div', { class: 'bar-info' }, about, program, ch303.el, chDrum.el, badge('channels'));
  const quiet = h('button', { type: 'button', class: 'btn small', title: 'All notes off (CC 123). The sequencer runs on.', onclick: () => app.allNotesOff() }, 'Notes off');
  const leave = h('button', { type: 'button', class: 'btn small', onclick: () => app.disconnect() }, 'Disconnect');
  host.append(h('div', { class: 'bar-unit' }, lamp, name), info, h('div', { class: 'bar-end' }, sound, quiet, leave));

  function draw() {
    const { unit, state } = app;
    const on = state === 'on' && !!unit;
    lamp.className = `lamp ${on ? (unit.linked ? 'ok' : 'lost') : state}`;
    say(name, on ? (unit.linked ? unit.port.name : `${unit.port.name}: no answer`) : state === 'connecting' ? 'Connecting' : 'Not connected');
    for (const e of [info, quiet, leave]) e.hidden = !on;
    sound.hidden = !on || !app.demo;
    if (!on) return;
    say(about, `Firmware ${unit.firmware?.version}`);
    say(program, app.lab ? `DSP lab: ${app.lab.name}` : `Program ${app.pick}: ${app.programName(app.pick)}`);
    program.classList.toggle('lab', !!app.lab);
    if (document.activeElement !== ch303.select) ch303.select.value = String(unit.settings.ch303);
    if (document.activeElement !== chDrum.select) chDrum.select.value = String(unit.settings.drum);
    ch303.select.disabled = chDrum.select.disabled = app.busy;
    if (app.demo) volume.value = String(Math.round(100 * app.demo.volume));
  }
  for (const type of ['state', 'changed', 'notice']) app.addEventListener(type, draw);
  draw();
}

/** The program to go back to from one of the DSP lab. @param {App} app */
function backTo(app) {
  try {
    return upload.runningProgram(app.labOptions)?.prog ?? 0;
  } catch {
    return 0;
  }
}

/** The day and time of a backup. @param {{time: string}} b */
function when(b) {
  const d = new Date(b.time);
  return Number.isNaN(d.getTime()) ? 'date unknown' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Ask before setups go into a unit that they do not seem to come from. @param {{time: string, program: string}} b @returns {Promise<boolean>} */
export const confirmOtherUnit = (b) => confirmDialog({ title: 'Put these setups into this unit?', yes: 'Overwrite the setups', danger: true,
  text: `What this unit holds does not go with the backup of ${when(b)} (kept for the program "${b.program || 'unknown'}"). It may be from another unit, or this one was changed since. All eight setups in this unit will be replaced. A program 5 that is stored in it stays.` });

/** What needs the person's attention, while it does. @param {App} app @param {Element} host */
export function buildNotices(app, host) {
  /** @returns {{kind: string, text: string, actions?: any[]}[]} */
  function list() {
    const { unit } = app;
    if (app.state !== 'on' || !unit) return [];
    const out = [];
    const button = (text, job) => h('button', { type: 'button', class: 'btn small', onclick: job }, text);
    if (!unit.linked && !app.busy) out.push({ kind: 'bad', text: 'The unit does not answer. The page goes on trying: check that it is on and that both MIDI cables are in.' });
    if (app.elsewhere) out.push({ kind: 'info', text: 'Another tab of this page is working with the setups of a unit. The DSP lab waits until it is done.' });
    /** Put setups back; if they do not seem to come from this unit, ask first.
     *  @param {(unit: any, progress: (p: any) => void, o: any) => Promise<any>} job @param {() => Promise<boolean>} ask
     *  @param {string} [title] @param {string} [done] */
    const putBack = (job, ask, title = 'Putting the setups back', done = 'The setups are back') => app.run(async () => {
      const attempt = async (confirmed) => {
        const dialog = progressDialog(title);
        try {
          await app.alone(async (u) => {
            try {
              if (await job(u, (p) => dialog.set(p.total ? p.done / p.total : 0, p.text), { ...app.labOptions, confirmed }) === false) {
                throw new Error(job === putBackStored ? 'This browser has nothing to put back.' : 'This browser has no setups to put back: nothing was written. Use a backup file.');
              }
            } finally {
              if (app.unit === u) await app.readKept(u);
            }
          });
          toast(done);
        } finally {
          dialog.close();
          app._emit('notice');
          app._emit('setups');
          app.changed();
        }
      };
      try {
        await attempt(false);
      } catch (e) {
        if (/** @type {any} */ (e).code !== 'other-unit') throw e;
        if (await ask()) await attempt(true);
      }
    });
    if (app.needsRepair && app.pending && !app.busy) {
      const { pending } = app;
      const fromFile = openButton('From a backup file', (text) => app.run(async () => {
        const backup = upload.backupFromText(text);
        await putBack((u, progress, o) => upload.repair(u, progress, { ...o, backup }), () => confirmOtherUnit(backup));
      }), { class: 'btn small' });
      const whose = pending.program && `${when(pending)}, while "${pending.program}" was going in or out`;
      out.push({ kind: 'bad', text: pending.damaged ? 'A job in the DSP lab broke off before the setups were back in the unit, and the backup this browser kept is damaged. A backup file can still help.'
        : pending.belongs ? `A job in the DSP lab broke off before the setups were back in the unit (${whose}). This browser still has them. Do not store setups on the unit before they are back.`
          : `This browser keeps setups from a job in the DSP lab that broke off (${whose}). They do not seem to come from this unit: if you have several, connect the other one.`,
      actions: [
        !pending.damaged && button(pending.belongs ? 'Put the setups back' : 'Put them into this unit', () => putBack(upload.repair, () => confirmOtherUnit(pending))), fromFile,
        button('Forget them', () => app.run(async () => {
          if (!await confirmDialog({ title: 'Forget the kept setups?', text: 'The backup in this browser is deleted. Slots that were overwritten stay as they are.', yes: 'Forget', danger: true })) return;
          await upload.discardPending(app.labOptions);
          await app.readKept(unit);
          app._emit('notice');
          app.changed();
        }))] });
    }
    if (app.leftOver && !app.busy) {
      const { leftOver } = app;
      out.push({ kind: 'bad', text: `The setups of this unit are still only in this browser: they were set aside for the program "${leftOver.program}" (${when(leftOver)}), which is no longer installed.`, actions: [
        button('Put the setups back', () => putBack(upload.uninstall, () => confirmOtherUnit(leftOver))),
        button('Save them as a file', () => download('setups-backup.json', upload.backupToText(leftOver))),
        button('Forget them', () => app.run(async () => {
          if (!await confirmDialog({ title: 'Forget the kept setups?', text: 'The backup in this browser is deleted. The unit stays as it is.', yes: 'Forget', danger: true })) return;
          await upload.discardInstalled(app.labOptions);
          await app.readKept(unit);
          app._emit('notice');
          app.changed();
        }))] });
    }
    if (app.displaced && app.features.user && !app.installed && !app.needsRepair && !app.busy) {
      const { kept, belongs, complete, broken } = app.displaced;
      const old = displacedPackage(kept);
      const what = old ? `The program that was there before, "${old.name}",` : 'What was there before';
      out.push({ kind: 'bad', text: `Storing "${kept.program}" as program 5 broke off (${when(kept)}). ${what} is still in this browser. ${complete ? 'The new program is in the unit, whole.'
        : belongs ? 'It is not in the unit any more.' : 'It does not seem to come from this unit: if you have several, connect the other one.'}${broken.length ? ` Setup ${broken.join(' and ')} was damaged on the way; "Put it back" repairs that too.` : ''}`, actions: [
        button(belongs ? 'Put it back' : 'Put it into this unit', () => putBack(putBackStored, () => confirmDialog({ title: 'Put it into this unit?', yes: 'Overwrite program 5', danger: true,
          text: 'What this unit holds does not go with it: it may be from another unit, or this one was changed since. A program 5 in this unit will be lost. The setups stay.' }),
        'Putting back what was there', old ? `"${old.name}" is back as program 5` : 'What was there before is back')),
        old && button('Save it as a file', () => download(`${fileName(old.name)}.json`, packageToJson(old))),
        button('Forget it', () => app.run(async () => {
          if (!await confirmDialog({ title: 'Forget what was stored before?', text: 'The copy in this browser is deleted. The unit stays as it is.', yes: 'Forget', danger: true })) return;
          await discardStore(app.labOptions);
          await app.readKept(unit);
          app._emit('notice');
          app.changed();
        }))] });
    }
    const s = unit.settings;
    if (!s.controlChange || !s.programChange) {
      out.push({ kind: 'warn', text: `The unit is set to ignore ${[!s.controlChange && 'control changes', !s.programChange && 'program changes'].filter(Boolean).join(' and ')}. The original firmware may have left it so.`,
        actions: [button('Switch it on in the unit', () => app.run(async () => { await unit.receiveAll(); await app.refresh(); }))] });
    }
    if (s.ch303 === s.drum) out.push({ kind: 'warn', text: 'Both parts have the same MIDI channel: in programs 1 to 4 the drums take every note and control. Give them different channels.' });
    if (!s.ch303) out.push({ kind: 'warn', text: 'The 303\'s MIDI channel is off, so most of this page cannot reach it. Choose a channel above.' });
    if (app.lab) {
      out.push({ kind: 'info', text: `"${app.lab.name}" runs on the unit's DSP${app.installed && !app.lab.compiled ? ': it is installed and starts with the unit' : ''}. The controls of the 303 reach it only where it uses the same slots.`,
        actions: [button('Back to the 303', () => app.setProgram(backTo(app)))] });
    }
    return out;
  }
  let shown = '';
  function draw() {
    const now = list();
    const key = JSON.stringify([now.map((n) => n.text), app.busy]);
    if (key === shown) return;
    shown = key;
    fill(host, now.map((n) => h('div', { class: `notice ${n.kind}`, role: n.kind === 'bad' ? 'alert' : 'status' }, h('p', {}, n.text), h('div', { class: 'buttons' }, n.actions ?? []))));
  }
  for (const type of ['state', 'changed', 'notice']) app.addEventListener(type, draw);
}

/** The screen without a connection. @param {App} app */
export function buildWelcome(app) {
  const failure = h('div', { class: 'failure', role: 'alert', hidden: true });
  const ports = h('div', { class: 'ports' });
  /** @type {MIDIAccess | null} */
  let access = null;

  const demo = h('button', { type: 'button', class: 'btn primary large', onclick: () => app.connectDemo() }, 'Start the demo unit');
  const find = h('button', { type: 'button', class: 'btn primary large', onclick: ask }, 'Choose MIDI ports');

  async function ask() {
    find.disabled = true;
    try {
      access = await midi.requestAccess();
      access.addEventListener('statechange', () => { if (app.state === 'none') draw(); });
      app.failure = null;
    } catch (e) {
      app.failure = { title: 'The browser did not give access to MIDI', lines: [
        'If you refused: click the icon to the left of the page\'s address, allow MIDI devices, and load the page again.',
        `The browser says: ${/** @type {Error} */ (e).message}`] };
    }
    find.disabled = false;
    draw();
  }

  /** The menus of the inputs and outputs there are now. */
  function drawPorts() {
    if (!midi.supported()) {
      return void fill(ports, h('p', {}, window.isSecureContext ? 'This browser has no Web MIDI, so it cannot reach a unit: for that use Chrome or Edge on a computer. The demo unit works here.'
        : 'Browsers give MIDI only to pages with an https address, or from this computer itself (localhost).'));
    }
    if (!access) {
      return void fill(ports, h('p', {}, 'The browser will ask whether this page may use your MIDI devices, system exclusive messages included: it needs them to read the unit.'), find);
    }
    const { inputs, outputs } = midi.listPorts(access);
    if (!inputs.length || !outputs.length) {
      return void fill(ports, h('p', {}, `There is no MIDI ${!inputs.length && !outputs.length ? 'interface' : inputs.length ? 'output' : 'input'}. Plug the interface in: it appears here by itself. The unit needs one with an input and an output.`));
    }
    const last = app.tried ?? App.remembered();
    const menu = (list, wanted) => h('select', {}, list.map((p) => h('option', { value: p.id, selected: p.name === wanted }, p.name ?? 'MIDI')));
    const output = menu(outputs, last?.output);
    const input = menu(inputs, last?.input ?? outputs[output.selectedIndex]?.name);
    output.addEventListener('change', () => {
      const same = inputs.findIndex((p) => p.name === outputs[output.selectedIndex].name);
      if (same >= 0) input.selectedIndex = same;
    });
    fill(ports, h('label', { class: 'field' }, 'To the unit\'s MIDI IN', output), h('label', { class: 'field' }, 'From the unit\'s MIDI OUT', input),
      h('button', { type: 'button', class: 'btn primary large', disabled: app.state === 'connecting', onclick: () => app.connectMidi(inputs[input.selectedIndex], outputs[output.selectedIndex]) }, 'Connect'));
  }

  function draw() {
    const f = app.failure;
    failure.hidden = !f;
    if (f) fill(failure, h('h3', {}, f.title), h('ul', {}, f.lines.map((l) => h('li', {}, l))));
    demo.disabled = app.state === 'connecting';
    drawPorts();
  }
  app.addEventListener('state', () => { if (app.state !== 'on') draw(); });

  // Somebody who has allowed MIDI before does not have to ask for the list again; nothing is sent before Connect.
  if (midi.supported()) {
    navigator.permissions?.query(/** @type {any} */ ({ name: 'midi', sysex: true })).then((p) => { if (p.state === 'granted') ask(); }, () => {});
  }
  draw();
  const yours = h('section', { class: 'way' }, h('h2', {}, 'Your unit', badge('connect')), ports, BUILD_NOTE && h('p', { class: 'build-note' }, BUILD_NOTE));
  const demos = h('section', { class: 'way' }, h('h2', {}, 'Demo unit'), h('p', {}, 'No hardware needed. The real firmware runs on an emulated unit in this browser, with sound. It has no live input and hears no other MIDI device; the rest of this page works on it.'), demo);
  const stock = h('section', { class: 'way' }, h('h2', {}, 'My unit still has its original firmware'),
    h('p', {}, 'New firmware means a new chip in the unit. The page takes you through it: saving your presets, the file for the chip, fitting it, and the way back.'),
    h('button', { type: 'button', class: 'btn large', onclick: () => { location.hash = '#install'; } }, 'Show me how'));
  const el = h('div', { class: 'view welcome' }, h('h1', {}, 'Play a DSP1000P as a bass synth and drum machine'),
    h('p', { class: 'lead' }, 'For units with firmware 3.03: every control, the drum kits, the sequencer, the LFOs and the setups, on one page.'), failure,
    h('div', { class: 'ways' }, midi.supported() ? [yours, demos, stock] : [demos, yours, stock]),   // what works here first
    h('p', { class: 'about' }, 'The page and the firmware are open source: ', h('a', { href: LINKS.repo, target: '_blank', rel: 'noopener' }, 'virtualizer-303 on GitHub'),
      ', with the ', h('a', { href: LINKS.install, target: '_blank', rel: 'noopener' }, 'installing guide'), ' and the ', h('a', { href: LINKS.manual, target: '_blank', rel: 'noopener' }, 'manual'), '.'));
  return { el };
}
