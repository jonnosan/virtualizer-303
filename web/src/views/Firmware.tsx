/** Firmware: from a unit with its original firmware to a working 3.03, and back, step by step. The program is in a chip on a socket, so the owner does most of it by
 *  hand; the page saves the presets, gives the file for the chip, and asks the unit what is in it. */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { FilePick } from 'jtx-panel-kit/app/FilePick';
import { Steps } from 'jtx-panel-kit/app/Steps';
import { noMidi } from 'jtx-panel-kit/core/link';
import type { Report } from 'jtx-panel-kit/core/report';
import { BugReport } from 'jtx-panel-kit/view/Links';
import { PortPicker } from 'jtx-panel-kit/view/PortPicker';
import { LINKS } from '../links';
import { IMAGES, type StockDemo } from '../stock';
import type { Way } from '../fitting';
import { Out, Tag, type View, useTold } from './bits';

const NAMES: Record<Way, Record<string, string>> = {
  on: { choose: 'Is this for me?', risk: 'What can go wrong', own: 'Save your presets', file: 'Get the file and burn the chip', chip: 'Change the chip', check: 'Switch on and check', sound: 'First sound' },
  off: { choose: 'Is this for me?', risk: 'What can go wrong', own: 'Save your setups', chip: 'Put the original chip back', presets: 'Your presets' },
};
const TROUBLES: [string, string][] = [
  ['Display dark or stuck', 'Switch off, mains lead out. Is the chip the right way round, is every pin in the socket? Then read it back in the programmer and compare the checksum. Put the original chip in: if that does not work either, look at the socket and at anything you moved'],
  ['The display starts as it always did', 'The original chip is in'],
  ['Two dashes, but no sound when you play', 'Most likely the MIDI channel. Press ENGINE L, then EDIT B until Ch shows, and set it with the wheel; 0 is off'],
  ['The channel is right, but there is no sound', 'A drum program may be on: press ENGINE L and choose 0. Look at the cable in OUT L and the level switches at the back'],
  ['Sound on one side only', 'The two outputs carry different instruments in most programs. The level switches at the back are also easy to push in by accident'],
  ['Sound, but this page finds nothing', 'The page needs MIDI both ways, and no other program at the interface'],
  ['The unit does not start with its original chip', 'Look at the chip and its socket first. If the original chip is lost or broken, a new one can be burned from the file you read out of it before you changed it'],
];
const list = (...items: ComponentChildren[]) => <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
const numbered = (...items: ComponentChildren[]) => <ol>{items.map((x, i) => <li key={i}>{x}</li>)}</ol>;

export function Firmware({ t, go, report }: View & { report: () => Report }) {
  const { model: m, stock, fitting: f, asking } = t, { walk, way, practice } = f, at = walk.at, busy = stock.working, demo: StockDemo | null = stock.demo, cannot = stock.cannot, none = noMidi();
  const [, again] = useState(0);
  useTold(m, ['notice', 'state']);
  const tick = (id: string, text: ComponentChildren) => <label class="check"><input id={`fw-${id}`} type="checkbox" checked={walk.ticked(id)} disabled={busy} onChange={(e) => f.tick(id, e.currentTarget.checked)} /> <span>{text}</span></label>;
  const result = (step: string) => {
    const r = f.result(step);
    return r && <div class={`result ${r.is}`} id="fw-result" role="status">{r.lines.map((l, i) => <p key={i}>{i ? l : <b>{l}</b>}</p>)}</div>;
  };
  /** The way to the unit for a step that talks to it: the ports, or what is missing. */
  const ports = () => demo ? <p class="mute">The make-believe unit answers here, not a real one.</p>
    : cannot === 'connected' ? <p class="unknown" id="fw-connected">The page is connected to {m.demo ? 'the demo unit' : 'a unit'}, and this step needs the line for itself. <button type="button" class="small" onClick={() => void m.disconnect()}>Disconnect it</button></p>
      : none ? <p class="unknown">{none} This step needs MIDI.</p>
        : cannot === 'no-midi' ? <div class="row"><button type="button" id="fw-midi" onClick={() => void stock.allow()}>Choose the MIDI ports</button></div>
          : stock.ports && <PortPicker ports={stock.ports} locked={busy ? 'Not while the page talks to the unit.' : ''} />;
  const choice = (id: Way, title: string, text: ComponentChildren) => <label class="opt"><input type="radio" name="way" id={`way-${id}`} checked={way === id} disabled={busy} onChange={() => f.begin(id)} /> <b>{title}</b><span>{text}</span></label>;
  const connect = async () => {
    if (practice ? m.demo : m.link.mode === 'unit') return go('play');
    stock.letGo();
    if (m.link.mode !== 'none' && !await m.disconnect()) return;
    if (practice) await m.connectDemo();
    else if (await m.connectMidi()) go('play');      // where the ports are chosen
  };
  const send = async () => {
    if (await asking.ask({ yes: 'Send', no: 'Cancel', lines: ['Replace all presets in the unit?', 'The unit writes the whole file over its memory: all 100 presets and the MIDI settings. It must be waiting for it now, with moving dots on the display and both level ladders lit.'] })) await f.send();
  };
  const step: Record<string, () => ComponentChildren> = {
    choose: () => <>
      {choice('on', 'Put firmware 3.03 in', 'A new chip makes the unit a bass synth and drum machine. The 32 effects and the 100 presets are not available while it is in.')}
      {choice('off', 'Go back to the original firmware', 'The original chip, and your presets from the backup.')}
      {way === 'on' ? list(<><b>For:</b> the Behringer Virtualizer Pro DSP1000P whose program chip is labelled REV 1.0a. It was done on one such unit.</>, <><b>Not for:</b> any other model, also with a similar name. None was tried, and other hardware will not run it.</>,
        <><b>Which version is in yours?</b> Hold EFFECT while you switch on: the display shows 1.0.</>,
        <><b>What you need:</b> a blank 28-pin chip, best a Winbond W27C512 (it can be erased and used again); a programmer that takes it; a screwdriver, and a chip puller or a small flat blade. For the backup: a MIDI interface, two MIDI cables, and Chrome or Edge.</>,
        <><b>Time:</b> allow an evening the first time.</>,
        <><b>What you lose:</b> the presets stay in the unit's memory until you store a setup or a program of your own: each of these overwrites some.</>)
        : list(<><b>What comes back:</b> everything, with the original chip and your backup.</>, <><b>What does not:</b> setups and programs of your own that 3.03 stored, once the backup is in.</>, 'If you never stored a setup or a program with 3.03, your presets are still in the unit: only change the chip.')}
    </>,
    risk: () => <>
      <p><b>You do this at your own risk. There is mains voltage inside the unit.</b></p>
      {list('Switch off, pull the mains lead out and wait a few minutes before you open it. Do not touch the power supply. If you are not used to working inside mains equipment, ask someone who is.', 'Touch bare metal first: static can kill a chip.',
        'A chip put in the wrong way round is usually destroyed at power-on. Bent pins are the other common mistake.', 'The original chip undoes everything. Take care of it, and never erase or program it.')}
      <p>This is an independent project, not supported by the maker.</p>
      {tick('risk', 'I have read that, and do this at my own risk.')}
    </>,
    own: () => way === 'on' ? <>
      <p>Do this first, with the original chip still in. The page asks the unit for its whole memory and saves it as a file. Nothing in the unit changes. <Tag of="backup" /></p>
      {ports()}
      {demo && <label class="field">What goes wrong <select id="fw-trouble" value={demo.trouble} onChange={(e) => { demo.trouble = e.currentTarget.value as StockDemo['trouble']; again((n) => n + 1); }}><option value="none">Nothing</option><option value="cut">The backup breaks off</option><option value="silent">The unit does not answer</option></select></label>}
      <div class="row"><button type="button" class={f.result('own')?.is === 'good' ? '' : 'main'} id="fw-read" disabled={busy || !!cannot} onClick={() => void f.read()}>Read the presets</button></div>
      {result('own')}
      <p class="mute">No MIDI interface? Then write down the presets you care for. Without a backup only the factory presets can be brought back.</p>
      {tick('own', 'The backup is in a safe place, or I can do without my own presets.')}
    </> : <>
      <p>The backup will overwrite what 3.03 has stored in the unit. Setups that you want to keep: save them as files on the <a href="#setups">Setups</a> tab first, while the 3.03 chip is still in. A program of your own: "Open the stored one" on the <a href="#lab">Sound code</a> tab, then save it as a file.</p>
      {tick('own', 'I have saved the setups that I want to keep, or there are none.')}
    </>,
    file: () => <>
      <p>This is firmware 3.03: new code, free to use. The page checks the file before it saves it.</p>
      <div class="scroll"><table id="fw-files"><thead><tr><th>Chip</th><th>File</th><th>Size</th><th>Checksum</th></tr></thead><tbody>
        {IMAGES.map((x) => <tr key={x.name}><td>{x.chip}</td><td><button type="button" class={x.copies === 2 ? 'main small' : 'small'} onClick={() => void f.save(x)}>Save {x.name}</button></td><td>{(32768 * x.copies).toLocaleString('en')} bytes</td><td><code>{x.sum}</code></td></tr>)}
      </tbody></table></div>
      <details><summary>SHA-256 of the files</summary>{IMAGES.map((x) => <p key={x.name}>{x.name}: <code>{x.sha256}</code></p>)}</details>
      {numbered('Choose the exact chip type in the programmer and let it read the chip\'s ID (W27C512: DA 08). An ID that is wrong by one bit usually means a bent pin or a bad contact.', 'Blank check. If the chip is not blank, erase it.',
        'Load the file as plain binary at address 0. The programmer\'s checksum must be the one in the table.', 'Program and verify.', 'Empty the programmer\'s buffer, read the chip back and compare the checksum once more.')}
      <p>Burn the file as it is. The board crosses two data lines, and the file already allows for that.</p>
      {tick('burned', practice ? 'Pretend that the new chip is burned.' : 'The new chip is burned, and read back it had the same checksum.')}
    </>,
    chip: () => <>
      {way === 'off' && <p>Take the 3.03 chip out and put the original one in, with the same care about the direction.</p>}
      {numbered('Mains lead out. Take the top panel off to reach the board behind the front panel. The chip is the large one on a socket, with 28 pins and a DSP1000P label. A dab of glue may hold it.',
        'Note which way its notch points, or take a photo. On our unit it points toward the top panel, and a small white mark on the board shows that end.',
        ...(way === 'on' ? ['Lift it out evenly, a little at each end. Read it in the programmer as a 27C256, twice, compare, and keep the file. Put the chip away with its pins in conductive foam.'] : ['Lift it out evenly, a little at each end.']),
        `Check that all 28 pins of the ${way === 'on' ? 'new' : 'original'} chip are straight, and put it in the same way round as the ${way === 'on' ? 'original' : 'one that was in'}.`, 'Press it home and look along both sides for a pin that is folded under or outside the socket.', 'Close the unit before you connect the mains.')}
      {tick('fitted', practice ? `Pretend that the ${way === 'on' ? 'new' : 'original'} chip is in.` : `The ${way === 'on' ? 'new' : 'original'} chip is in, the right way round, and the unit is closed.`)}
    </>,
    check: () => <>
      {list(<>The display must show <b>3.</b> for a moment, then <b>03</b>, then two dashes. If it does, the new firmware runs.</>, 'The first start puts the stored MIDI settings right: a channel from 1 to 16 stays, any other becomes 1; the drums get channel 10. Your presets are not touched.')}
      <p>Then let the page ask it: <Tag of="check" /></p>
      {ports()}
      <div class="row"><button type="button" class={f.result('check')?.is === 'good' ? '' : 'main'} id="fw-ask" disabled={busy || !!cannot} onClick={() => void f.ask()}>Ask the unit</button></div>
      {result('check')}
    </>,
    sound: () => {
      const on = m.state === 'on' && (practice ? !!m.demo : m.link.mode === 'unit');
      return <>
        {numbered('Turn your monitors down.', <>Connect, choose program 0 on the <a href="#play">Play</a> tab and press A on your computer's keyboard. The bass comes out of OUT L.</>, 'Turn up slowly, then move Cutoff and Resonance.', <>On the <a href="#sequencer">Sequencer</a> tab press Start.</>)}
        <div class="row"><button type="button" class={on ? '' : 'main'} id="fw-connect" disabled={busy || m.state === 'connecting' || (!practice && !!none)} onClick={() => void connect()}>{on ? 'To the Play tab' : practice ? 'Start the demo unit with 3.03 in it' : 'Connect my DSP1000P'}</button></div>
        {on && <p class="good" id="fw-answer" role="status">✓ Connected: firmware {m.unit?.firmware?.version} is in it. The panel is on the <a href="#play">Play</a> tab.</p>}
      </>;
    },
    presets: () => <>
      <p>Switch on. Presets that 3.03 overwrote are wrong now. Put them right in one of these two ways.</p>
      <h3>Your own presets, from the backup <Tag of="restore" /></h3>
      {numbered('Hold IN/OUT and press STORE for the MIDI menu. Press IN/OUT until d shows, set it to 1 with the wheel, press STORE. Dots move on the display, both ladders light up: the unit waits.', 'Choose the file here and send it.')}
      <div class="row"><FilePick id="fw-backup" accept=".syx,application/octet-stream" main={!f.backup} off={busy} take={(x) => void x.arrayBuffer().then((b) => f.choose(x.name, new Uint8Array(b)))}>Choose the backup file</FilePick></div>
      {f.backup && ports()}
      {f.backup && <div class="row"><button type="button" class="main" id="fw-restore" disabled={busy || !!cannot} onClick={() => void send()}>Send it to the unit</button></div>}
      {result('presets')}
      <p class="mute">This way of loading is known from the original firmware's code. We have not tried it on a unit; if it fails, the factory reset still works.</p>
      <h3>The factory presets</h3>
      <p>Hold EFFECT and STORE while switching on, for about 2 seconds. All 100 presets go back to the factory ones; your own are lost. Then check the MIDI menu.</p>
    </>,
  };
  return (
    <>
      <h1>Firmware</h1>
      <p>The unit cannot be updated over MIDI: its program is in a chip on a socket, and new firmware means a new chip. Nothing else in the unit is altered. Put the original chip back and it is a DSP1000P again.</p>
      <div class="row" role="group" aria-label="Which unit"><button type="button" id="fw-mine" aria-pressed={!practice} disabled={busy} onClick={() => f.begin(way, false)}>My DSP1000P</button><button type="button" id="fw-demo" aria-pressed={practice} disabled={busy} onClick={() => f.begin(way, true)}>Practise on a make-believe one</button></div>
      {practice && <p class="mute" id="fw-practice">A make-believe unit with {demo?.chip === '3.03' ? 'the 3.03 chip' : 'its original firmware'}. Its backup is not for a real unit.</p>}
      <Steps steps={walk.steps.map((s) => ({ id: s.id, name: NAMES[way][s.id], ...(s.id === 'choose' && { note: way === 'on' ? 'put 3.03 in' : 'go back' }) }))} at={at} busy={busy} missing={walk.missing(at)[0] ?? ''} go={(id) => void walk.go(id)} next={() => void walk.next()}>{step[at]()}</Steps>
      <h2>Nothing happens?</h2>
      <div class="scroll"><table id="troubles"><thead><tr><th>What you see</th><th>What to try</th></tr></thead><tbody>{TROUBLES.map(([see, attempt]) => <tr key={see}><td>{see}</td><td>{attempt}</td></tr>)}</tbody></table></div>
      <p>Something else? <BugReport about={report} />, with what the page said and what the unit shows. The same guide as a document, with more detail: <Out to={LINKS.install}>INSTALL.md</Out>.</p>
    </>
  );
}
