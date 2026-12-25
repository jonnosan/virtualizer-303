/** Puts the page together: the bar, the panel, the views and their tabs. @module ui/main */
import { App } from './app.js';
import { buildBar, buildNotices, buildWelcome } from './connect.js';
import { buildPanel } from './panel.js';
import { h } from './dom.js';
import { footer } from './report.js';
import { build as play } from './views/play.js';
import { build as drums } from './views/drums.js';
import { build as sequencer } from './views/sequencer.js';
import { build as modulation } from './views/modulation.js';
import { build as setups } from './views/setups.js';
import { build as lab } from './views/lab.js';
import { build as midi } from './views/midi.js';
import { build as install } from './views/install.js';
import { build as help } from './views/help.js';

/** @type {[string, string, (app: App, scope: import('./app.js').Scope) => {el: HTMLElement, show: (on: boolean) => void}][]} */
const VIEWS = [['play', 'Play', play], ['drums', 'Drums', drums], ['sequencer', 'Sequencer', sequencer], ['modulation', 'Modulation', modulation],
  ['setups', 'Setups', setups], ['lab', 'DSP lab', lab], ['midi', 'MIDI log', midi], ['install', 'Firmware', install],
  ['help', 'Help', help]];

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const app = new App();
/** For tests and for looking at things in the browser's console. */
/** @type {any} */ (window).virtualizer = app;

buildBar(app, $('bar'));
buildNotices(app, $('notices'));
buildPanel(app, $('panel'));
$('foot').append(...footer(app));
const welcome = buildWelcome(app);

let current = VIEWS[0][0];
/** The views, each made when it is first wanted. @type {Map<string, {el: HTMLElement, show: (on: boolean) => void, scope: import('./app.js').Scope}>} */
const made = new Map();
/** @type {{el: HTMLElement, show?: (on: boolean) => void, scope?: import('./app.js').Scope} | null} */
let onShow = null;

const tabs = VIEWS.map(([id, name]) => h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': 'views', class: 'tab', onclick: () => go(id) }, name));
$('tabs').append(...tabs);
$('tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const i = (VIEWS.findIndex((v) => v[0] === current) + step + VIEWS.length) % VIEWS.length;
  go(VIEWS[i][0]);
  tabs[i].focus();
});
$('views').setAttribute('role', 'tabpanel');

/** @param {string} id */
function go(id) {
  current = id;
  if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  show();
}

function show() {
  VIEWS.forEach(([id], i) => {
    tabs[i].setAttribute('aria-selected', String(id === current));
    tabs[i].tabIndex = id === current ? 0 : -1;
  });
  $('views').setAttribute('aria-labelledby', `tab-${current}`);
  /** @type {typeof onShow} */
  let next = welcome;
  if (app.state === 'on' || current === 'help' || current === 'install') {
    if (!made.has(current)) {
      const scope = app.scope();
      const make = /** @type {(typeof VIEWS)[0]} */ (VIEWS.find((v) => v[0] === current))[2];
      made.set(current, { ...make(app, scope), scope });
    }
    next = made.get(current) ?? null;
  }
  if (next === onShow) return;
  onShow?.scope?.show(false);
  onShow?.show?.(false);
  onShow = next;
  $('views').replaceChildren(/** @type {any} */ (next).el);
  next?.scope?.show(true);
  next?.show?.(true);
}

function fromAddress() {
  const id = location.hash.slice(1);
  if (VIEWS.some((v) => v[0] === id)) current = id;
  show();
}
window.addEventListener('hashchange', fromAddress);
app.addEventListener('state', () => {
  document.body.classList.toggle('connected', app.state === 'on');
  show();
});
fromAddress();
