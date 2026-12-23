/** MIDI log: the last messages between the page and the unit, in hex and in words. @module ui/views/midi */
import { hex } from '../../midilog.js';
import { PAGE_VERSION } from '../status.js';
import { h, say, toast } from '../dom.js';

const two = (n, w = 2) => String(n).padStart(w, '0');
/** @param {number} at */
function clock(at) {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${two(d.getMilliseconds(), 3)}`;
}
/** @param {import('../../midilog.js').Entry} e */
const cells = (e) => [clock(e.at), e.out ? 'to unit' : 'from unit', hex(e.bytes) + (e.length > e.bytes.length ? ` ... ${e.length} bytes in all` : ''), e.text];

/** @param {import('../app.js').App} app */
export function build(app) {
  const { midi } = app;
  /** @type {Map<import('../../midilog.js').Entry, HTMLElement>} */
  const rows = new Map();
  const body = h('tbody', {});
  const empty = h('p', { class: 'hint' }, 'Nothing yet. Play a note or move a control.');
  const box = h('div', { class: 'midi-box', tabIndex: 0, role: 'region', 'aria-label': 'Messages' }, h('table', { class: 'midi-log' },
    h('thead', {}, h('tr', {}, ['Time', 'Way', 'Hex', 'Meaning'].map((x) => h('th', { scope: 'col' }, x)))), body), empty);
  const size = h('span', { class: 'quiet' });
  const hidden = h('p', { class: 'midi-hidden quiet' });
  let visible = false;
  let timer = 0;

  function draw() {
    timer = 0;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    const now = new Set(midi.entries);
    for (const [e, row] of rows) {
      if (now.has(e)) continue;
      row.remove();
      rows.delete(e);
    }
    for (const e of midi.entries) {
      if (rows.has(e)) continue;
      const row = h('tr', { class: e.out ? 'out' : 'in' }, cells(e).map((x) => h('td', {}, x)));
      rows.set(e, row);
      body.append(row);
    }
    empty.hidden = midi.entries.length > 0;
    say(size, `${midi.size.toLocaleString('en')} of ${midi.limit.toLocaleString('en')} bytes`);
    say(hidden, midi.hidden ? `${midi.hidden.toLocaleString('en')} messages not shown: the page reading the unit's memory, and blocks of transfers` : '');
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  midi.onchange = () => { if (visible && !timer) timer = window.setTimeout(draw, 100); };

  const pause = h('button', { type: 'button', class: 'btn', 'aria-pressed': 'false', onclick: () => {
    midi.paused = !midi.paused;
    pause.setAttribute('aria-pressed', String(midi.paused));
    say(pause, midi.paused ? 'Go on' : 'Pause');
  } }, 'Pause');
  const clear = h('button', { type: 'button', class: 'btn', onclick: () => midi.clear() }, 'Clear');
  const copy = h('button', { type: 'button', class: 'btn', onclick: async () => {
    try {
      await navigator.clipboard.writeText([
        `virtualizer-303 editor, version ${PAGE_VERSION}; ${app.unit?.firmware ? `firmware ${app.unit.firmware.version} build ${app.unit.firmware.build}${app.demo ? ' (demo unit)' : ''}` : 'no unit connected'}; ${navigator.userAgent}`,
        ...(midi.hidden ? [`${midi.hidden} messages in bulk not shown`] : []), ...midi.entries.map((e) => cells(e).join('\t'))].join('\n'));
      toast(`${midi.entries.length} messages copied`);
    } catch {
      toast('The browser did not allow copying.', 'error');
    }
  } }, 'Copy');
  const reads = h('input', { type: 'checkbox', onchange: () => { midi.bulk = reads.checked; } });
  const el = h('div', { class: 'view midi' }, h('section', { class: 'group' }, h('h3', {}, 'MIDI log', h('span', { class: 'group-why quiet' }, 'What this page sends and what the unit answers. The page does not hear what other devices send to the unit.')),
    h('div', { class: 'midi-tools' }, pause, clear, copy, h('label', { class: 'midi-reads' }, reads, 'Show every message, also the page\'s own reads (many a second)'), size), hidden, box));
  return { el, show: (/** @type {boolean} */ on) => {
    visible = on;
    if (on) draw();
  } };
}
