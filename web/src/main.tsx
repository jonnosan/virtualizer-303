/** The page begins here: everything that outlives a view, and what must happen when the tab is closed or hidden. */
import { render } from 'preact';
import { Asking } from 'jtx-panel-kit/core/asking';
import 'jtx-panel-kit/style/base.css';
import 'jtx-panel-kit/style/panel.css';
import 'jtx-panel-kit/style/soundcode.css';
import './style.css';
import { mindOldAddresses } from './addresses';
import { App } from './app';
import { LabCode } from './code';
import { Fitting } from './fitting';
import { Lab } from './lab';
import { Model } from './model';
import { SetupSlots } from './slots';
import { StockSide } from './stockside';
import type { Things } from './views/bits';

const model = new Model(), lab = new Lab(model), stock = new StockSide(model), asking = new Asking(() => model.tell('notice'));
const t: Things = { model, lab, slots: new SetupSlots(model), stock, asking, code: new LabCode(model, lab, asking), fitting: new Fitting(model, stock) };
/** For tests and for looking at things in the browser's console. */
(window as unknown as { virtualizer: Things }).virtualizer = t;

addEventListener('pagehide', () => model.stop());
// a hidden tab says in its title that a job still runs
const title = document.title, named = () => { document.title = document.hidden && model.link.holds ? 'Still running: keep this tab open' : title; };
document.addEventListener('visibilitychange', named);
model.on('state', named);
model.on('notice', named);
mindOldAddresses();
render(<App t={t} />, document.getElementById('app') as HTMLElement);
