/** The page: the kit's frame with this unit's tabs in it. It has a frame of its own and not the kit's ready-made page (app/panel): the unit has a line of its own
 *  (connection.ts), the panel is wide and low and stands above the tab, and firmware goes in as a chip. */
import { useCallback, useLayoutEffect, useState } from 'preact/hooks';
import { useLive } from 'jtx-panel-kit/app/live';
import { Question } from 'jtx-panel-kit/app/Question';
import { Notice, Shell } from 'jtx-panel-kit/app/Shell';
import { Start } from 'jtx-panel-kit/app/Start';
import { Strip } from 'jtx-panel-kit/app/Strip';
import { Trouble } from 'jtx-panel-kit/app/Trouble';
import { noMidi } from 'jtx-panel-kit/core/link';
import type { Report } from 'jtx-panel-kit/core/report';
import { LogView } from 'jtx-panel-kit/view/LogView';
import { PortPicker } from 'jtx-panel-kit/view/PortPicker';
import { TABS } from './addresses';
import { LINKS, REPO_NAME } from './links';
import type { Model } from './model';
import { Code } from './views/Code';
import { Drums } from './views/Drums';
import { Firmware } from './views/Firmware';
import { Brief, Front, Picture, UnitLine } from './views/Front';
import { Help } from './views/Help';
import { Modulation } from './views/Modulation';
import { Notices, Toast } from './views/Notices';
import { Play } from './views/Play';
import { Sequencer } from './views/Sequencer';
import { Setups } from './views/Setups';
import { Out, Tag, type Things, type View } from './views/bits';

/** The page and its version. */
export const PAGE = `virtualizer-303 editor ${__BUILD__}`;
/** The tabs that show the unit's sound: without a unit there is nothing on them. */
const NEEDS = ['play', 'drums', 'sequencer', 'modulation', 'setups', 'lab'];

/** No unit, though one was asked for: why, the ports, and what to try. */
function Silent({ m }: { m: Model }) {
  const { link, failure } = m, { ports } = link, open = !ports || ports.link === 'open';
  if (link.elsewhere || link.powerOn) return <Trouble link={link} causes={null} />;
  return (
    <section id="trouble">
      <h1>{!open ? (ports.link === 'unplugged' ? 'The MIDI interface is unplugged' : 'Choose the MIDI ports') : failure?.title ?? 'The unit does not answer'}</h1>
      {!open && ports.link === 'unplugged' && <p>Plug it in again: the page goes on by itself. It never goes to another port by itself.</p>}
      {open && failure?.lines.map((l) => <p key={l}>{l}</p>)}
      {ports && <><h2>Which ports</h2><PortPicker ports={ports} locked={link.holds ? `Not now: ${link.holds}.` : ''} /></>}
      {open && <><h2>What to try</h2><ul>
        <li><b>Still its original firmware?</b> Then it never answers this page: <a href="#firmware">put 3.03 in</a> first.</li>
        <li><b>The wrong port?</b> Choose the ones that your cables are on, for both directions.</li>
        <li><b>The cables:</b> both are needed. The interface's OUT goes to the unit's MIDI IN, and the unit's MIDI OUT to the interface's IN. MIDI THRU does not answer.</li>
        <li><b>Another program</b> may have the port, on Windows above all: close it.</li>
        <li><b>Another tab</b> with this page may have the unit: disconnect it there, or close that tab.</li>
      </ul><p class="mute">The page sends nothing but a question, every two seconds, and goes on by itself when the unit answers.</p></>}
    </section>
  );
}

export function App({ t }: { t: Things }) {
  const { model: m, stock, asking } = t, { link } = m;
  useLive(useCallback((again) => { const offs = (['state', 'notice'] as const).map((x) => m.on(x, again)); return () => offs.forEach((off) => off()); }, [m]));
  const [tab, setTab] = useState('start'), go = useCallback((to: string) => { setTab(to); }, []);
  useLayoutEffect(() => { if (!location.hash.startsWith('#help-')) scrollTo(0, 0); }, [tab]);
  // a question about a unit that has gone
  useLayoutEffect(() => () => asking.answer(false), [m.unit]);

  // a silent unit is asked again every two seconds: that isn't worth a word each time
  const words = m.state === 'silent' && m.failure && link.ports?.link === 'open' && !link.elsewhere ? `${link.ports.port.name}: ${m.failure.title.startsWith('No answer') ? 'does not answer' : m.failure.title.toLowerCase()}` : link.words;
  const { mode } = link, on = mode !== 'none', linked = m.state === 'on' && link.linked && !!m.unit?.linked, cant = noMidi(), why = link.holds ?? '', shut = !!cant || !!why || stock.working;
  const demo = () => {
    if (mode === 'demo') return go('play');
    void (async () => { if (mode === 'none' || await m.disconnect()) { stock.letGo(); go('play'); await m.connectDemo(); } })();
  };
  const mine = () => void (async () => { if (mode === 'none' || await m.disconnect()) { stock.letGo(); if (await m.connectMidi()) go('play'); } })();
  const firmware = m.unit?.firmware, runs = firmware ? `firmware ${firmware.version}, build ${firmware.build}` : '';
  const now = !on ? 'no unit connected' : `${runs || 'no answer (original firmware?)'}${mode === 'demo' ? ', demo unit' : ''}`;
  const report = (): Report => ({ repo: REPO_NAME, page: PAGE, firmware: now });
  const v: View = { t, go }, inUse = <button type="button" class="main" id="in-use" onClick={() => go('play')}>In use now: show it</button>;
  const Now = ({ play: Play, drums: Drums, sequencer: Sequencer, modulation: Modulation, setups: Setups, lab: Code } as Record<string, (v: View) => ReturnType<typeof Play>>)[tab];
  /** a unit that had answered, and is silent now: its values stay in sight */
  const away = on && !linked && (link.elsewhere || m.state === 'silent' || (m.state === 'on' && !m.busy));
  const needs = () =>
    !on && m.state !== 'connecting' ? <><h1>{TABS.find((x) => x.id === tab)?.name}</h1><p>This part needs a unit, or the demo unit.</p><div class="row"><button type="button" class="main" id="play-demo" disabled={!!why} title={why || undefined} onClick={demo}>Start the demo unit</button><button type="button" id="play-mine" disabled={shut} title={why || undefined} onClick={mine}>Connect my DSP1000P</button></div></>
    : m.state === 'on' && !link.elsewhere ? <Now {...v} />
    : away ? <Silent m={m} />
    : <p role="status">Asking the unit…</p>;
  return (
    <>
      <Shell name="virtualizer-303" lamp={linked ? 'on' : on ? 'wait' : 'off'} busy={link.elsewhere ? null : link.session?.status.busy ?? null} status={`${words}${runs ? ` · ${runs}` : ''}`}
        actions={on
          ? <><button type="button" id="let-go" disabled={!linked} title="All notes off (CC 123). The sequencer runs on." onClick={() => m.allNotesOff()}>Notes off</button><button type="button" id="disconnect" onClick={() => void m.disconnect().then((ok) => ok && go('start'))}>Disconnect</button></>
          : <><button type="button" id="hdr-demo" disabled={!!why} title={why || undefined} onClick={demo}>Demo unit</button><button type="button" id="hdr-mine" disabled={shut} title={why || undefined} onClick={mine}>Connect…</button></>}
        tabs={TABS} tab={tab} go={go}
        notices={<>
          {link.message && <Notice id="message">{link.message}</Notice>}
          {away && tab !== 'start' && (m.state === 'on' || !NEEDS.includes(tab)) && <Notice id="trouble-away">{words}.{m.state === 'on' ? ' The page goes on trying: check that the unit is on and that both MIDI cables are in.' : <> <button type="button" class="small" onClick={() => go('play')}>What to do</button></>}</Notice>}
          <Notices {...v} tab={tab} />
        </>}
        panel={!on || tab === 'start' ? null : tab === 'play' ? <><Front m={m} /><p class="under"><Brief m={m} /><UnitLine m={m} /></p></>
          : <Strip words={<Brief m={m} />} more={<UnitLine m={m} />} show={() => go('play')}><Picture m={m} /></Strip>}
        about={report} sources={{ firmware: LINKS.firmwareSource, page: LINKS.repo, notes: LINKS.background }}
        small={<>{PAGE}. An independent project, not made or endorsed by Behringer or Roland. Their names belong to them.</>}>
        {tab === 'start' ? <Start name="virtualizer-303" lead="Play a DSP1000P as a bass synth and drum machine." cant={cant} picture={on ? undefined : <div class="picture" inert aria-hidden="true"><Picture m={m} /></div>}
            text="For units with firmware 3.03: every control, the drum kits, the sequencer, the LFOs and the setups, on one page. Free, open source, and unofficial."
            demo={{ id: 'demo', title: 'Demo unit', text: 'No hardware needed. The real firmware runs on an emulated unit in this browser, with sound. It has no live input and hears no other MIDI device; the rest of this page works on it.',
              children: mode === 'demo' ? inUse : <button type="button" class={on ? '' : 'main'} id="demo" disabled={!!why || m.state === 'connecting'} title={why || undefined} onClick={demo}>{on ? 'Start the demo unit instead' : 'Start the demo unit'}</button> }}
            cards={[{ id: 'mine', title: 'My DSP1000P has firmware 3.03', text: <>On a MIDI interface, with a cable each way. The browser asks whether this page may use your MIDI devices, system exclusive messages included: it needs them to read the unit. <Tag of="connect" /></>,
              children: mode === 'unit' ? inUse : <button type="button" class={on ? '' : 'main'} id="mine" disabled={shut} title={why || undefined} onClick={mine}>{on ? 'Connect it instead of the demo' : 'Connect my DSP1000P'}</button> },
            { id: 'stock', title: 'My unit still has its original firmware', text: 'New firmware means a new chip in the unit. The page takes you through it: saving your presets, the file for the chip, fitting it, and the way back.', children: <button type="button" id="stock" onClick={() => go('firmware')}>Show me how</button> }]}
            small={<>More to read: the <Out to={LINKS.manual}>manual</Out> and the <Out to={LINKS.install}>installing guide</Out>.</>} />
          : NEEDS.includes(tab) ? needs()
          : tab === 'firmware' ? <Firmware {...v} report={report} />
          : tab === 'log' ? <><h1>MIDI log</h1><LogView log={m.log} what="the unit's memory, and the blocks of transfers" about={() => `${PAGE}; ${now}`} report={report} /></>
          : <Help {...v} page={PAGE} report={report} />}
      </Shell>
      <Question asking={asking} />
      <Toast m={m} />
    </>
  );
}
