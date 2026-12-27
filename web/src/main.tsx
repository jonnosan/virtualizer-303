/** The page begins here: its model, and what must happen when the tab is hidden or closed. The views are still to come: until then this draws the bare
 *  minimum, enough to connect, to hear the demo unit and to see how things stand. */
import { render } from 'preact';
import 'jtx-panel-kit/style/base.css';
import { useLive } from 'jtx-panel-kit/app/live';
import { PortPicker } from 'jtx-panel-kit/view/PortPicker';
import { Lab } from './lab';
import { Model } from './model';
import { SetupSlots } from './slots';
import { StockSide } from './stockside';

/** The addresses that the page has always had (#play and so on), for its tabs. */
export const TABS = ['play', 'drums', 'sequencer', 'modulation', 'setups', 'lab', 'midi', 'install', 'help'] as const;

const model = new Model();
const page = { model, lab: new Lab(model), slots: new SetupSlots(model), stock: new StockSide(model) };
/** For tests and for looking at things in the browser's console. */
(window as unknown as { virtualizer: typeof page }).virtualizer = page;
addEventListener('pagehide', () => model.stop());

const all = (draw: () => void) => {
  const offs = (['state', 'changed', 'display', 'toast'] as const).map((t) => model.on(t, draw));
  return () => offs.forEach((off) => off());
};

function Page() {
  useLive(all);
  const { link, unit, failure } = model;
  return (
    <main>
      <h1>virtualizer-303</h1>
      <p id="status">{model.state === 'on' && unit ? `${unit.port.name}: firmware ${unit.firmware?.version}, program ${model.pick}: ${model.programName(model.pick)}, display ${model.display?.text}` : link.words}</p>
      {failure && <div role="alert"><b>{failure.title}</b>{failure.lines.map((l) => <p key={l}>{l}</p>)}</div>}
      {model.toast && <p role="status">{model.toast.text}</p>}
      {link.mode === 'none'
        ? <p><button id="demo" onClick={() => void model.connectDemo()}>Start the demo unit</button> <button id="midi" onClick={() => void model.connectMidi()}>Choose MIDI ports</button></p>
        : <p><button id="leave" onClick={() => void model.disconnect()}>Disconnect</button></p>}
      {link.ports && <PortPicker ports={link.ports} />}
    </main>
  );
}
render(<Page />, document.getElementById('app') as HTMLElement);
