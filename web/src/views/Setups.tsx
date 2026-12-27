/** Setups: the unit's eight slots. Names and files are the page's own: the unit stores no names. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { FilePick } from 'jtx-panel-kit/app/FilePick';
import { saveFile } from 'jtx-panel-kit/files/save';
import { NAME_LENGTH, contents, toHex } from '../setupfiles';
import { SetupSlots, filled } from '../slots';
import { Part, Tag, type Things, type View, agree, fileName, useTold } from './bits';

/** Largest file read, bytes: all of ours are far smaller. */
const MOST = 1 << 20;
export async function textOf(t: Things, f: File): Promise<string | null> {
  if (f.size > MOST) return t.model.say('This file is too large to be one of this page.', true), null;
  return f.text();
}

export function Setups({ t, go }: View) {
  const { model: m, slots } = t, box = useRef<HTMLDivElement>(null), wanted = useRef<{ slot: string; text: string; list?: unknown; waited?: true } | null>(null);
  useTold(m, ['changed', 'state', 'notice']);
  useLayoutEffect(() => {
    slots.show(true);
    return () => slots.show(false);
  }, [slots]);
  const off = slots.busy || m.busy || !slots.list;
  // A button that waits loses the focus: give it back to the same one, or if that is gone ("Erase" on an empty slot) to the first in its place
  useLayoutEffect(() => {
    const w = wanted.current;
    if (w && off) Object.assign(w, { waited: true, list: slots.list });
    if (!w?.waited || off) return;
    if (slots.list !== w.list) wanted.current = null;        // read anew: no more buttons come or go
    if (document.activeElement !== document.body) return;
    const all = [...box.current?.querySelectorAll<HTMLButtonElement>(`[data-slot="${w.slot}"] button`) ?? []].filter((b) => !b.disabled);
    (all.find((b) => b.textContent === w.text) ?? all[0])?.focus({ preventScroll: true });
  });

  const nameOf = (slot: number) => (slots.name(slot) ? `"${slots.name(slot)}"` : `The setup in slot ${slot}`);
  const save = async (slot: number) => {
    if (filled(slots.list?.[slot]) && !await agree(t, { lines: [`Overwrite setup ${slot}?`, `${nameOf(slot)} will be replaced by the sound the unit has now.`], yes: 'Overwrite' })) return;
    await slots.save(slot);
  };
  const erase = async (slot: number) => {
    if (await agree(t, { lines: [`Erase setup ${slot}?`, slot ? 'The slot will be empty.' : 'The slot will be empty, and the unit starts with its default sound.'], yes: 'Erase' })) await slots.erase(slot);
  };
  const upload = async (slot: number, f: File) => {
    const text = await textOf(t, f), [x] = (text !== null && slots.open(text, true)) || [];
    if (!x) return;
    if (filled(slots.list?.[slot]) && !await agree(t, { lines: [`Overwrite setup ${slot}?`, `The setup in slot ${slot} will be replaced by ${x.name ? `"${x.name}"` : 'the one in the file'}.`], yes: 'Overwrite' })) return;
    await slots.write([{ slot, name: x.name, bytes: x.bytes }], `The file is in slot ${slot}. Load it to hear it.`);
  };
  const uploadAll = async (f: File) => {
    const text = await textOf(t, f), list = (text !== null && slots.open(text, false)) || [];
    if (!list.length) return;
    const all = list.map((x) => ({ ...x, slot: x.slot as number })), used = all.filter((x) => filled(slots.list?.[x.slot])).map((x) => x.slot), s = all.length > 1 ? 's' : '';
    if (!await agree(t, { lines: [`Write ${all.length} setup${s}?`, `The file fills slot${s} ${all.map((x) => x.slot).join(', ')}. ${used.length ? `Overwritten: ${used.join(', ')}.` : 'Nothing is overwritten.'} Other slots stay as they are.`], yes: 'Write' })) return;
    await slots.write(all, `${all.length} setup${s} written`);
  };

  const card = (i: number) => {
    const x = slots.list?.[i], has = filled(x), name = slots.name(i);
    const button = (text: string, act: () => unknown, main = false) => <button type="button" class={main ? 'small main' : 'small'} disabled={off} onClick={(e) => { wanted.current = { slot: String(i), text: e.currentTarget.textContent ?? '' }; void act(); }}>{text}</button>;
    return (
      <article key={i} class={`slot${has ? ' used' : ''}`} data-slot={i} aria-label={`Setup ${i}`}>
        <div class="slot-head"><b>{i}</b>{has
          ? <input key={`${toHex(x.bytes)} ${name}`} type="text" defaultValue={name} placeholder="Name" maxLength={NAME_LENGTH} aria-label={`Name of setup ${i}`} onChange={(e) => slots.rename(i, e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          : <span>{x ? 'Empty' : m.state === 'on' ? 'Reading' : ''}</span>}{i === 0 && <small>power-on</small>}</div>
        {x?.ok ? <dl>{contents(x, { features: m.features, user: m.unit?.stored ? m.programName(5) : null }).map(([k, text]) => <div key={k}><dt>{k}</dt><dd>{text}</dd></div>)}</dl>
          : <p class="hint">{!x ? '' : x.newer ? `This unit takes the slot for empty. ${x.newer}` : i ? 'Save the present sound here, or upload a file.' : 'The unit starts with its default sound.'}</p>}
        <div class="row">{x?.ok && button('Load', () => slots.load(i), true)}{button('Save here', () => save(i))}
          {has && button('Download', () => { const file = slots.file(i); if (file) saveFile(`setup-${fileName(name || String(i))}.json`, file); })}
          <span class="tiny"><FilePick id={`upload-${i}`} accept=".json,application/json" off={off} take={(f) => void upload(i, f)}>Upload</FilePick></span>{has && button('Erase', () => erase(i))}</div>
      </article>
    );
  };
  return (
    <>
      <h1>Setups</h1>
      <Part title="Setups in the unit" of="setups" quiet="Slot 0 is the power-on sound.">
        {m.installed ? <div class="card" id="no-room"><h3>No room for setups</h3><p>A DSP program is installed where the unit keeps its setups. Remove it on the <a href="#lab">Sound code</a> tab, under "Start at power-on", and they come back.</p></div> : <>
          <div class="slots" ref={box}>{Array.from({ length: SetupSlots.count }, (_, i) => card(i))}</div>
          <div class="row" id="all-slots"><button type="button" disabled={off || !slots.list?.some(filled)} onClick={() => saveFile('setups.json', slots.fileOfAll())}>Download all</button>
            <FilePick id="upload-all" accept=".json,application/json" off={off} take={(f) => void uploadAll(f)}>Upload all</FilePick><Tag of="setupFiles" /></div></>}
        {m.demo && <div class="row"><button type="button" id="demo-power" disabled={slots.busy || m.busy} onClick={() => m.powerCycleDemo()}>Switch the demo unit off and on</button></div>}
        <p class="hint">A setup keeps the program, the kit of programs 1 and 3, and all 303, sequencer and LFO settings. A setup with program 5 brings that program back as it is stored. A setup does not keep the drum controls and pans, FX mode or the MIDI channels.</p>
        <p class="hint">Names are kept in this browser and in files; the unit stores none. The slots use memory where the original firmware kept its presets: <button type="button" class="link" onClick={() => { t.fitting.show('on'); go('firmware'); }}>back those up</button> before the first save if you may want them again.</p>
      </Part>
    </>
  );
}
