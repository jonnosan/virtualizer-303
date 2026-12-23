/** Firmware: from a unit with its original firmware to a working 3.03, and back. Works without a connection. @module ui/views/install */
import * as midi from '../../webmidi.js';
import { DUMP, DUMP_LENGTH, IMAGES, IMAGE_BUILD, StockDemo, ask, dumpProblem, imageFile, isDemoDump, isDump, unpack, whoIsThere } from '../../stock.js';
import { LINKS } from '../links.js';
import { badge } from '../status.js';
import { confirmDialog, download, fill, h, openBytes, say, toast } from '../dom.js';

const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const b = (text) => h('b', {}, text);
const list = (...items) => h('ul', {}, items.map((i) => h('li', {}, i)));
const numbered = (...items) => h('ol', {}, items.map((i) => h('li', {}, i)));
const button = (text, onclick, cls = 'btn') => h('button', { type: 'button', class: cls, onclick }, text);
const table = (head, rows) => h('div', { class: 'table-box' }, h('table', { class: 'facts' }, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
  h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
/** @param {number | null} n @param {any} title @param {...any} body */
const step = (n, title, ...body) => h('section', { class: 'group step' }, h('h3', {}, n && h('span', { class: 'step-number' }, String(n)), title), h('div', { class: 'step-body' }, body));
const resultBox = () => h('div', { class: 'result', role: 'status', hidden: true });

/** @param {HTMLElement} box @param {'good' | 'bad' | 'busy'} kind @param {string} first @param {...any} more */
function tell(box, kind, first, ...more) {
  box.hidden = false;
  box.className = `result ${kind}`;
  fill(box, h('p', {}, b(first)), more.map((x) => (typeof x === 'string' ? h('p', {}, x) : x)));
}

/** @param {import('../app.js').App} app */
export function build(app) {
  /** @type {StockDemo | null} */
  let demo = null;
  /** @type {MIDIAccess | null} */
  let access = null;
  /** Every place that shows the port menus. @type {(() => void)[]} */
  const drawn = [];
  const redraw = () => drawn.forEach((f) => f());
  let chosen = { input: '', output: '' };
  let working = false;

  // ---- the ports, for the steps that talk to the unit
  async function allow() {
    try {
      access = await midi.requestAccess();
      access.addEventListener('statechange', redraw);
    } catch (e) {
      toast(`The browser did not give access to MIDI: ${/** @type {Error} */ (e).message}`, 'error');
    }
    redraw();
  }

  /** The way to the unit: menus, or what is missing. @param {any} go the step's button */
  function way(go) {
    const box = h('div', { class: 'ports-row' });
    const draw = () => {
      const there = access && midi.listPorts(access);
      const ready = !!there && there.inputs.length > 0 && there.outputs.length > 0;
      go.disabled = working || !(demo || (ready && app.state !== 'on'));
      if (demo) fill(box, h('p', { class: 'quiet' }, 'The demo unit answers here, not a real one.'));
      else if (app.state === 'on') fill(box, h('p', { class: 'warn-text' }, `The page is connected to ${app.demo ? 'the demo unit' : 'a unit with firmware 3.03'}. Disconnect it (top right) to use this step.`));
      else if (!midi.supported()) fill(box, h('p', { class: 'warn-text' }, 'This browser has no Web MIDI: for this step use Chrome or Edge on a computer.'));
      else if (!there) fill(box, button('Choose MIDI ports', allow));
      else if (!ready) fill(box, h('p', { class: 'warn-text' }, 'No MIDI interface with an input and an output is there. Plug it in: it appears here by itself.'));
      else {
        const menu = (ports, key) => {
          if (!ports.some((p) => p.name === chosen[key])) chosen[key] = ports[0].name ?? '';
          return h('select', { onchange: (e) => { chosen = { ...chosen, [key]: e.target.value }; redraw(); } }, ports.map((p) => h('option', { value: p.name, selected: p.name === chosen[key] }, p.name)));
        };
        fill(box, h('label', { class: 'field' }, 'To the unit\'s MIDI IN', menu(there.outputs, 'output')), h('label', { class: 'field' }, 'From the unit\'s MIDI OUT', menu(there.inputs, 'input')));
      }
    };
    drawn.push(draw);
    return box;
  }

  /** Do something with the unit at the chosen ports. @param {HTMLElement} result @param {(port: import('../../webmidi.js').Port) => Promise<any>} job */
  async function withUnit(result, job) {
    if (working) return;
    working = true;
    redraw();
    let port = null;
    try {
      if (demo) port = app.listenIn(demo);
      else {
        const { inputs, outputs } = midi.listPorts(/** @type {MIDIAccess} */ (access));
        const [i, o] = [inputs.find((p) => p.name === chosen.input), outputs.find((p) => p.name === chosen.output)];
        if (!i || !o) throw new Error('the MIDI port is gone.');
        port = app.listenIn(await midi.openPort(i, o));
      }
      await job(port);
    } catch (e) {
      tell(result, 'bad', `It did not work: ${/** @type {Error} */ (e).message}`, 'Another program may have the MIDI interface: on Windows many serve only one at a time.');
    } finally {
      port?.close();
      working = false;
      redraw();
    }
  }

  // ---- the demo unit with its original firmware
  const trouble = h('select', { onchange: () => { if (demo) demo.trouble = trouble.value; } },
    [['none', 'Nothing'], ['cut', 'The backup breaks off'], ['silent', 'The unit does not answer']].map(([v, t]) => h('option', { value: v }, t)));
  const fitted = button('', () => {
    if (demo) demo.chip = demo.chip === '3.03' ? 'original' : '3.03';
    drawDemo();
  });
  const demoButton = button('', () => {
    demo = demo ? null : new StockDemo();
    trouble.value = 'none';
    drawDemo();
  });
  const demoTools = h('div', { class: 'demo-tools' }, h('label', { class: 'field' }, 'What goes wrong', trouble), fitted);
  const demoWords = h('p', {});
  function drawDemo() {
    demoTools.hidden = !demo;
    say(demoButton, demo ? 'Stop the demo' : 'Try the steps on a demo unit');
    say(fitted, demo?.chip === '3.03' ? 'Put the original chip back' : 'Pretend the new chip is in');
    say(demoWords, demo ? `Demo: a make-believe unit with ${demo.chip === '3.03' ? 'the 3.03 chip' : 'its original firmware'}. Its backup is not for a real unit.`
      : 'No unit at hand, or first want to see how it goes? The steps that talk to the unit also work with a make-believe one that has its original firmware.');
    redraw();
  }

  // ---- the backup
  const backupResult = resultBox();
  const read = button('Read the presets', () => withUnit(backupResult, async (port) => {
    tell(backupResult, 'busy', 'Reading ...');
    const dump = await ask(port, DUMP, isDump, 4000);
    const problem = dump && dumpProblem(dump);
    if (dump && !problem) {
      const channel = unpack(dump)[0x3E8];
      const name = `${demo ? 'demo-not-for-a-real-unit' : 'dsp1000p-presets'}-${new Date().toISOString().slice(0, 10)}.syx`;
      download(name, dump);
      return tell(backupResult, 'good', `The unit's whole memory is saved: ${name}, checked.`,
        `Look for it in your downloads and keep it somewhere safe.${channel >= 1 && channel <= 16 ? ` The unit's MIDI channel is ${channel}; firmware 3.03 takes it over.` : ''}`);
    }
    if (dump) return tell(backupResult, 'bad', `${problem} Nothing was saved.`, 'Press the button again. If it happens each time, try another cable or interface: some lose parts of long messages.');
    const who = await whoIsThere(port);
    if (who.kind === 'ours') return tell(backupResult, 'bad', `This unit already has firmware ${who.version}.`, 'It does not give the original dump. Presets that were not overwritten are still in the unit: put the original chip back to save them.');
    if (who.kind === 'stock') return tell(backupResult, 'bad', 'The unit answers, but its dump did not arrive.', 'Press the button again. If it happens each time, try another cable or interface: some do not pass long messages.');
    return tell(backupResult, 'bad', 'Nothing answered.', list('MIDI must go both ways: the unit\'s MIDI OUT to the interface\'s input, its MIDI IN to the output.',
      'The unit does not answer while its MIDI channel is off. Hold IN/OUT and press STORE for its MIDI menu, and set channel c to a number.', 'Are these the right ports? Does another program have the interface?'));
  }), 'btn primary');

  // ---- the files
  const files = IMAGES.map((image) => {
    const save = button(`Save ${image.name}`, async () => {
      save.disabled = true;
      try {
        download(image.name, await imageFile(image));
        toast('Saved and checked');
      } catch (e) {
        toast(/** @type {Error} */ (e).message, 'error');
      }
      save.disabled = false;
    }, image.copies === 2 ? 'btn primary' : 'btn');
    return [image.chip, save, `${(32768 * image.copies).toLocaleString('en')} bytes`, h('code', {}, image.sum)];
  });

  // ---- is it in
  const checkResult = resultBox();
  const check = button('Ask the unit', () => withUnit(checkResult, async (port) => {
    tell(checkResult, 'busy', 'Asking ...');
    const who = await whoIsThere(port);
    if (who.kind === 'ours') {
      const right = who.build === IMAGE_BUILD;
      return tell(checkResult, right ? 'good' : 'bad', `Firmware ${who.version} answers.`,
        right ? 'It is the one this page offers. The display must also have shown 3. and then 03 when you switched on.' : 'But it is not the one this page offers, so the chip that is in is another one.',
        demo ? button('Open the demo unit', () => {
          demo = null;
          drawDemo();
          location.hash = '#play';
          app.connectDemo();
        }, 'btn primary') : button('Go on: connect and play', () => { location.hash = '#play'; }, 'btn primary'));
    }
    if (who.kind === 'stock') return tell(checkResult, 'bad', 'The original firmware answers.', 'The original chip is still in the unit, or in it again.');
    return tell(checkResult, 'bad', 'Nothing answered.', 'If the display showed 3., then 03, then two dashes, the chip works and only MIDI is missing: look at the two cables and the ports. If not, see "Nothing happens?" below.');
  }), 'btn primary');

  // ---- going back
  const restoreResult = resultBox();
  /** @type {Uint8Array | null} */
  let backup = null;
  const send = button('Send it to the unit', () => withUnit(restoreResult, async (port) => {
    if (!backup) return;
    if (isDemoDump(backup) && !demo) return tell(restoreResult, 'bad', 'This file is from the demo unit. It is not for a real one.');
    if (!await confirmDialog({ title: 'Replace all presets in the unit?', yes: 'Send', danger: true,
      text: 'The unit writes the whole file over its memory: all 100 presets and the MIDI settings. It must be waiting for it now, with moving dots on the display and both level ladders lit.' })) return;
    port.send(backup);
    await new Promise((r) => { setTimeout(r, 900); });
    tell(restoreResult, 'good', 'The file is sent.', 'The unit now stores it and restarts by itself. It gives no answer, so look at the display. If it goes on waiting, send again. A key on the unit ends the waiting and changes nothing.');
  }), 'btn primary');
  const sendPorts = way(send);
  const sendRow = h('div', { class: 'step-body', hidden: true }, sendPorts, h('div', { class: 'buttons' }, send, badge('restore')));
  const open = openBytes('Choose the backup file', (bytes, name) => {
    const problem = dumpProblem(bytes);
    backup = problem ? null : bytes;
    sendRow.hidden = !backup;
    if (problem) tell(restoreResult, 'bad', problem, 'It must be the .syx file that step 3 saved.');
    else tell(restoreResult, 'good', `${name} is a whole dump.`, 'Let the unit wait for it as described above, then send.');
  });

  const back = step(null, 'Going back to the original firmware',
    list([b('What comes back: '), 'everything, with the original chip and your backup. ', b('What does not: '), 'setups and programs of your own that 3.03 stored, once the backup is in. Save setups you want to keep as a file first (Setups view).'],
      'If you never stored a setup or a program with 3.03, your presets are still in the unit: only change the chip.'),
    numbered('Mains lead out. Change the chips as in step 5, with the same care about the direction.', 'Switch on. Presets that 3.03 overwrote are wrong now. Put them right in one of the two ways below.'),
    h('h4', {}, 'Your own presets, from the backup'),
    numbered('Hold IN/OUT and press STORE for the MIDI menu. Press IN/OUT until d shows, set it to 1 with the wheel, press STORE. Dots move on the display, both ladders light up: the unit waits.', 'Choose the file here and send it.'),
    h('div', { class: 'buttons' }, open), restoreResult, sendRow,
    h('p', { class: 'quiet' }, 'This way of loading is known from the original firmware\'s code. We have not tried it on a unit; if it fails, the factory reset still works.'),
    h('h4', {}, 'The factory presets'),
    h('p', {}, 'Hold EFFECT and STORE while switching on, for about 2 seconds. All 100 presets go back to the factory ones; your own are lost. Then check the MIDI menu.'),
    h('h4', {}, 'The unit does not start any more'),
    h('p', {}, 'Look at the chip and its socket first: see "Nothing happens?" above. If the original chip is lost or broken, a new one can be burned from the file you read out of it in step 5.'));

  const el = h('div', { class: 'view install' },
    h('h1', {}, 'Put firmware 3.03 into a DSP1000P'),
    h('p', { class: 'lead' }, 'The unit cannot be updated over MIDI: its program is in a chip on a socket, and new firmware means a new chip. Nothing else in the unit is altered. Put the original chip back and it is a DSP1000P again.'),
    h('p', {}, h('button', { type: 'button', class: 'as-link', onclick: () => back.scrollIntoView({ behavior: 'smooth' }) }, 'Going back to the original firmware'), ' is at the end of this page.'),
    h('div', { class: 'demo-box' }, demoWords, demoButton, demoTools),

    step(1, 'Is this for you?',
      list([b('For: '), 'the Behringer Virtualizer Pro DSP1000P whose program chip is labelled REV 1.0a. It was done on one such unit.'],
        [b('Not for: '), 'any other model, also with a similar name. None was tried, and other hardware will not run it.'],
        [b('Which version is in yours? '), 'Hold EFFECT while you switch on: the display shows 1.0.'],
        [b('What you need: '), 'a blank 28-pin chip, best a Winbond W27C512 (it can be erased and used again); a programmer that takes it; a screwdriver, and a chip puller or a small flat blade. For the backup: a MIDI interface, two MIDI cables, and Chrome or Edge.'],
        [b('Time: '), 'allow an evening the first time.'],
        [b('What you lose: '), 'the 32 effects and the 100 presets are not available while the new chip is in. The presets stay in the unit\'s memory until you store a setup or a program of your own: each of these overwrites some.'])),

    step(2, 'The risks',
      h('p', { class: 'warn-text' }, b('You do this at your own risk. There is mains voltage inside the unit.')),
      list('Switch off, pull the mains lead out and wait a few minutes before you open it. Do not touch the power supply. If you are not used to working inside mains equipment, ask someone who is.',
        'Touch bare metal first: static can kill a chip.', 'A chip put in the wrong way round is usually destroyed at power-on. Bent pins are the other common mistake.',
        'The original chip undoes everything. Take care of it, and never erase or program it.')),

    step(3, ['Save your presets', badge('backup')],
      h('p', {}, 'Do this first, with the original chip still in. The page asks the unit for its whole memory and saves it as a file. Nothing in the unit changes.'),
      way(read), h('div', { class: 'buttons' }, read), backupResult,
      h('p', { class: 'quiet' }, 'No MIDI interface? Then write down the presets you care for. Without a backup only the factory presets can be brought back.')),

    step(4, 'Get the file and burn the chip',
      h('p', {}, 'This is firmware 3.03: new code, free to use. The page checks the file before it saves it.'),
      table(['Chip', 'File', 'Size', 'Checksum'], files),
      h('details', {}, h('summary', {}, 'SHA-256 of the files'), IMAGES.map((x) => h('p', { class: 'hash' }, `${x.name}: `, h('code', {}, x.sha256)))),
      numbered('Choose the exact chip type in the programmer and let it read the chip\'s ID (W27C512: DA 08). An ID that is wrong by one bit usually means a bent pin or a bad contact.',
        'Blank check. If the chip is not blank, erase it.', 'Load the file as plain binary at address 0. The programmer\'s checksum must be the one in the table.', 'Program and verify.',
        'Empty the programmer\'s buffer, read the chip back and compare the checksum once more.'),
      h('p', {}, 'Burn the file as it is. The board crosses two data lines, and the file already allows for that.')),

    step(5, 'Change the chip',
      numbered('Mains lead out. Take the top panel off to reach the board behind the front panel. The chip is the large one on a socket, with 28 pins and a DSP1000P label. A dab of glue may hold it.',
        'Note which way its notch points, or take a photo. On our unit it points toward the top panel, and a small white mark on the board shows that end.',
        'Lift it out evenly, a little at each end. Read it in the programmer as a 27C256, twice, compare, and keep the file. Put the chip away with its pins in conductive foam.',
        'Check that all 28 pins of the new chip are straight, and put it in the same way round as the original.', 'Press it home and look along both sides for a pin that is folded under or outside the socket.', 'Close the unit before you connect the mains.')),

    step(6, ['Switch on and check', badge('check')],
      list(['The display must show ', b('3.'), ' for a moment, then ', b('03'), ', then two dashes. If it does, the new firmware runs.'],
        'The first start puts the stored MIDI settings right: a channel from 1 to 16 stays, any other becomes 1; the drums get channel 10. Your presets are not touched.'),
      h('p', {}, 'Then let the page ask it:'), way(check), h('div', { class: 'buttons' }, check), checkResult),

    step(7, 'Nothing happens?',
      table(['What you see', 'What to try'], [
        ['Display dark or stuck', 'Switch off, mains lead out. Is the chip the right way round, is every pin in the socket? Then read it back in the programmer and compare the checksum. Put the original chip in: if that does not work either, look at the socket and at anything you moved'],
        ['The display starts as it always did', 'The original chip is in'],
        ['Two dashes, but no sound when you play', 'Most likely the MIDI channel. Press ENGINE L, then EDIT B until Ch shows, and set it with the wheel; 0 is off'],
        ['The channel is right, but there is no sound', 'A drum program may be on: press ENGINE L and choose 0. Look at the cable in OUT L and the level switches at the back'],
        ['Sound on one side only', 'The two outputs carry different instruments in most programs. The level switches at the back are also easy to push in by accident'],
        ['Sound, but this page finds nothing', 'The page needs MIDI both ways, and no other program at the interface'],
      ])),

    step(8, 'First sound',
      numbered('Turn your monitors down.', 'Connect in the Play view, choose program 0 and press A on your computer\'s keyboard. The bass comes out of OUT L.', 'Turn up slowly, then move Cutoff and Resonance.', 'In the Sequencer view press Start.'),
      h('div', { class: 'buttons' }, button('To the Play view', () => { location.hash = '#play'; }))),
    back,
    h('p', { class: 'quiet' }, 'The same guide as a document, with more detail: ', link(LINKS.install, 'INSTALL.md'), '. ', h('span', { class: 'untested' }, 'untested'), ' marks what works with the demo unit but has not been tried on a real unit through this page.'));
  drawDemo();
  app.addEventListener('state', redraw);
  return { el, show: (/** @type {boolean} */ on) => {
    if (!on) return;
    redraw();
    if (app.installPart === 'back') back.scrollIntoView();
    else window.scrollTo(0, 0);
    app.installPart = null;
  } };
}
