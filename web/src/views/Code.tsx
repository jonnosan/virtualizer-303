/** Sound code: the kit's tab, with what this unit has besides: an editor, a keyboard for the program that runs, program 5, and the start at power-on. All texts of a
 *  program come from strangers: they only ever become text. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { FilePick } from 'jtx-panel-kit/app/FilePick';
import { Findings, SoundCodeView } from 'jtx-panel-kit/app/SoundCode';
import { saveFile } from 'jtx-panel-kit/files/save';
import { MAX_INSTRUCTIONS, powerOnDifferences } from '../dsp/package';
import { type Backup, INSTALL_WARNING, backupFromText, installedBackup } from '../dsp/upload';
import { LINKS } from '../links';
import { NAME_LENGTH, SIZE } from '../stored';
import { USER_PROGRAM } from '../params';
import { Out, Part, Tag, type Things, type View, agree, useTold } from './bits';
import { Pick } from './controls';
import { Keys } from './Keys';
import { otherUnit } from './Notices';
import { textOf } from './Setups';

/** Lines of text with their numbers. `show`: scroll to this line and mark it */
function Editor({ id, label, text, bad, edit, show }: { id: string; label: string; text: string; bad: ReadonlySet<number>; edit(text: string): void; show: { line: number } | null }) {
  const area = useRef<HTMLTextAreaElement>(null), gutter = useRef<HTMLDivElement>(null), lines = text.split('\n');
  useEffect(() => {
    const e = area.current;
    if (!show || !e) return;
    const all = e.value.split('\n'), from = all.slice(0, show.line - 1).reduce((n, l) => n + l.length + 1, 0);
    e.focus();
    e.setSelectionRange(from, from + (all[show.line - 1]?.length ?? 0));
    e.scrollTop = Math.max(0, (show.line - 6) * e.scrollHeight / all.length);
  }, [show]);
  return (
    <div class="editor">
      <div class="gutter" ref={gutter} aria-hidden="true">{lines.map((_, i) => <span key={i} class={bad.has(i + 1) ? 'bad' : ''}>{i + 1}</span>)}</div>
      <textarea id={id} ref={area} aria-label={label} spellcheck={false} autocapitalize="off" autocomplete="off" wrap="off" value={text} onInput={(e) => edit(e.currentTarget.value)} onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; }} />
    </div>
  );
}

const mayReplace = async (t: Things) => !t.code.draft.changed || t.asking.ask({ lines: ['Replace the program in the editor?', 'Your changes to it are not saved to a file.'], yes: 'Replace', no: 'Cancel' });
/** Put a program into the editor, and show it. */
async function edit(t: Things, file: unknown) {
  if (!file || !await mayReplace(t)) return;
  t.code.draft.take(file);
  document.getElementById('editor')?.scrollIntoView({ block: 'start' });
}

function Editing({ t }: { t: Things }) {
  const { code } = t, d = code.draft, c = d.compiled, [data, setData] = useState(false), [line, setLine] = useState<{ line: number } | null>(null);
  const errors = d.errors, p = d.program, n = Math.max(0, c.words.length - 2), noLoad = code.why('load'), missing = c.warnings.find((x) => x.code === 'missing');
  const bad = new Set(c.errors.map((e) => e.line ?? 0));
  return (
    <section class="card wide" id="editor">
      <h2>Write one, or change one</h2>
      <p class="mute">The program text and its values, checked as you type. <Out to={LINKS.dspFormat}>How programs are written</Out></p>
      <label class="field">Name of the program <input id="draft-name" type="text" maxLength={60} value={d.name} onInput={(e) => d.edit({ name: e.currentTarget.value })} /></label>
      <Pick label="Edit" look="editing" on={data ? 1 : 0} options={[{ label: 'Program', value: 0 }, { label: 'Values and controls', value: 1 }]} pick={(v) => setData(!!v)} />
      {data ? <Editor id="draft-data" label="Starting values and controls, JSON" text={d.data} bad={new Set()} edit={(x) => d.edit({ data: x })} show={null} />
        : <Editor id="draft-source" label="Program text" text={d.source} bad={bad} edit={(x) => d.edit({ source: x })} show={line} />}
      <p id="draft-said" role="status" class={errors.length ? 'bad' : ''}>{errors.length ? `${errors.length} error${errors.length > 1 ? 's' : ''}: it cannot run yet.`
        : `Assembled: ${n} of ${MAX_INSTRUCTIONS} instructions. ${!Object.keys(c.midi).length ? 'It plays no notes.' : c.firmwareNotes ? 'MIDI notes and the unit\'s sequencer play it.' : 'Only this page\'s keyboard plays it.'}`}</p>
      <Findings errors={errors} warnings={code.warnings(c)} go={(x) => { setData(false); setLine({ line: x }); }} />
      {code.safe && missing && <p class="mute" id="left-out">{missing.message}. This unit leaves such writes out, so here it is no fault.</p>}
      {([[c.missing, false, 'on notes and controllers'], [c.missingAtPowerOn, true, 'at power-on']] as const).map(([list, on, when]) => list.length > 0 && <p key={when}><button type="button" class="small" data-add={on ? 'power-on' : 'live'} onClick={() => d.addReads(on)}>Add the reads</button> <span class="mute">of what the firmware writes {when}</span></p>)}
      <div class="row">
        <button type="button" class="main" id="draft-load" disabled={!p || !!noLoad} title={noLoad || undefined} onClick={() => { d.check(); if (d.program) void code.load(d.program); }}>Upload and run</button>
        <button type="button" id="draft-save" onClick={() => { const f = d.save(); if (f) saveFile(f.name, f.bytes); else t.model.say('The values and controls are no valid JSON yet.', true); }}>Save as a file</button>
      </div>
    </section>
  );
}

/** In the unit, as program 5. */
function Stored({ t }: { t: Things }) {
  const { model: m, code, lab } = t, d = code.draft, p = d.program, { user } = m, has = !!m.unit?.stored, no = code.why('store'), unfit = p ? lab.unfit(p.compiled) : 'The program in the editor has errors, so it cannot be stored.';
  if (m.unit && !m.features.user) return null;
  const drop = async () => {
    if (await agree(t, { lines: [`Remove "${user?.name || 'program 5'}" from the unit?`, 'The unit then has no program 5, and a setup that uses it brings program 0 instead. If you may want it again, open it here first and save it as a file.'], yes: 'Remove' })) await code.does(() => lab.removeStored());
  };
  return (
    <Part class="card" title="Program 5: your own, kept in the unit" of="user" data-part="stored">
      <p id="stored-now">{has ? `Stored: ${user?.name || 'a program without a name'}${user ? `, ${user.instructions} instructions, ${user.bytes} of ${SIZE} bytes` : ''}. ${m.program === USER_PROGRAM ? 'It runs now.' : 'It does not run now.'}`
        : 'None is stored. The unit can keep one program of your own beside the built-in ones; it needs no computer to play it.'}</p>
      {has && <div class="row"><button type="button" id="stored-select" disabled={m.busy || m.program === USER_PROGRAM} onClick={() => void lab.selectStored()}>Select program 5</button>
        <button type="button" id="stored-open" disabled={m.busy} onClick={() => void (async () => { if (await mayReplace(t)) { const f = await lab.openStored(); if (f) d.take(f); } })()}>Open the stored one</button>
        <button type="button" id="stored-remove" disabled={!!no} onClick={() => void drop()}>Remove it</button></div>}
      <label class="field">Name in the unit <input id="stored-name" type="text" maxLength={NAME_LENGTH} value={d.short} onInput={(e) => { d.short = e.currentTarget.value; m.tell('notice'); }} /></label>
      <p class="mute" id="stored-size">{unfit || `The program in the editor takes ${lab.sizeOf(d.compiled)} of ${SIZE} bytes.`}{!unfit && m.installed ? ' Remove the program that starts at power-on first: it lies in the same place.' : ''}</p>
      <div class="row"><button type="button" id="stored-store" disabled={!!no || !!unfit} title={no || undefined} onClick={() => { d.check(); if (d.program) void code.store(d.program, d.short); }}>Store the one in the editor</button></div>
    </Part>
  );
}

/** A program that starts with the unit. */
function PowerOnStart({ t }: { t: Things }) {
  const { model: m, code, lab } = t, no = code.why('load'), p = code.draft.program;
  const install = async () => {
    code.draft.check();
    const p = code.draft.program, now = p?.compiled;
    if (!p || !now) return;
    const differs = powerOnDifferences(now).length, replace = lab.wouldReplaceKept;
    if (!await agree(t, { lines: [`Start "${now.name}" at every power-on?`, INSTALL_WARNING, ...(m.features.user ? ['Program 5 lies in the same place and cannot be used meanwhile. For most programs "Store in the unit" above is the better way: it leaves the setups alone and keeps the starting values.'] : []),
      ...(differs ? [`${differs} of its ${now.start.size} slots start with another value than in the file.`] : [])], yes: 'Install' })) return;
    if (replace && !await agree(t, { lines: ['Replace the setups this browser keeps?', 'This browser still keeps the setups from an earlier installation. There is room for one backup only: this installation replaces it. If you may need it, cancel and use "Save the kept backup" first.'], yes: 'Replace them' })) return;
    const backup = await code.install(p, replace);
    if (backup) saveFile('setups-backup.json', backup);
  };
  const remove = async (backup?: Backup) => {
    const was = m.installed;
    if (!backup && !m.hasBackup && !await agree(t, { lines: ['Remove without a backup?', 'This browser has no backup of the setups, so all eight slots will be empty. If you have the backup file, cancel and use "Remove, with a backup file".'], yes: 'Remove' })) return;
    if (!was && !await agree(t, { lines: ['Put the setups of this file into the unit?', `All eight setups in the unit will be replaced by those of the backup of ${new Date(backup?.time ?? '').toLocaleString('en-GB')}.${m.user ? ` Program 5, "${m.user.name || 'without a name'}", stays as it is.` : ''}`], yes: 'Overwrite the setups' })) return;
    if (await code.does(() => lab.uninstall(backup, !was)) !== 'other-unit') return;     // without an installed program the owner has just been asked
    const kept = backup ?? installedBackup(m.labOptions);
    if (kept && await agree(t, otherUnit(kept))) await code.does(() => lab.uninstall(backup, true));
  };
  const file = (f: File) => m.run(async () => {
    const text = await textOf(t, f);
    if (text !== null) await remove(backupFromText(text));
  });
  return (
    <Part class="card" title="Start at power-on" of="install" data-part="power-on">
      <p id="install-now">{m.installed ? 'A program is installed: it starts with the unit, and the eight setups are out of the unit until you remove it.'
        : 'A program can stay in the unit and start by itself. It takes the place of the eight setups for as long as it is installed.'}</p>
      <div class="row">
        <button type="button" id="install" disabled={!!no || !p} title={no || undefined} onClick={() => void install()}>Install the one in the editor</button>
        {m.hasBackup && <button type="button" id="kept-backup" onClick={() => { const b = lab.keptBackup(); if (b) saveFile('setups-backup.json', b); }}>Save the kept backup</button>}
        {m.installed && <button type="button" id="uninstall" disabled={!!no} onClick={() => void m.run(() => remove())}>Remove</button>}
        <FilePick id="backup-file" accept=".json,application/json" off={!!no} take={(f) => void file(f)}>{m.installed ? 'Remove, with a backup file' : 'Put setups back from a backup file'}</FilePick>
      </div>
    </Part>
  );
}

export function Code({ t }: View) {
  const { model: m, code, lab } = t, c = m.lab?.compiled, plays = !!c && Object.keys(c.midi).length > 0;
  useTold(m, ['notice', 'changed', 'state']);
  useLayoutEffect(() => void code.examples(), [code]);
  // a job was begun further down: how far it is, and Stop, are at the top
  const running = !!code.now;
  useEffect(() => { if (running) document.getElementById('sc-now')?.scrollIntoView({ block: 'center' }); }, [running]);
  return (
    <div class="code">
      <SoundCodeView code={code} mark={() => <Tag of="lab" />}
        intro={<p><b>Experimental.</b> Run a program of your own on the unit's audio DSP in place of the 303. A bad program can be loud or silent; switching the unit off and on brings the 303 back, unless the program is installed at the bottom of this tab, or stored as program 5 and named by setup 0.</p>}
        within={(p) => <div class="row"><button type="button" class="small" data-do="edit" onClick={() => void edit(t, p.file)}>Open it in the editor</button></div>}
        aboutFiles={<>{code.file && !!code.file.errors.length && !!code.lastFile && <p><button type="button" class="small" id="file-edit" onClick={() => void edit(t, code.lastFile)}>Open it in the editor</button> <span class="mute">to put it right</span></p>}<p class="mute">A JSON file with a program for the TMS57002, its starting values and its controls. It is only read and checked here: nothing is sent until you load it. <Out to={LINKS.dspFormat}>How programs are written</Out></p></>}>
        <Editing t={t} />
        <Stored t={t} />
        <PowerOnStart t={t} />
      </SoundCodeView>
      {m.lab && !c && <p class="unknown" id="no-controls">{m.installed ? 'The program that runs is installed and started with the unit. Its controls are not here: load it again to get them, or go back to the unit\'s own program.'
        : 'This browser started the program that runs on an earlier visit, so its controls are not here. Load it again to get them, or go back to the unit\'s own program. If the unit has been switched off since, that already runs.'}</p>}
      {plays && <div class="dock"><Keys key={m.lab?.name} accent={!!c.midi.accent} on={(n, v) => lab.noteOn(n, v)} off={(n) => lab.noteOff(n)} hint={c.firmwareNotes ? `${c.name}: MIDI notes and the unit's sequencer play it too.` : `${c.name}: only these keys play it, since the unit does not know its slots.`} /></div>}
    </div>
  );
}
