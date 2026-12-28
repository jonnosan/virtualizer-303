/** What needs the owner's attention, on every tab while it does; and the last word of whatever was done. */
import { type ComponentChildren, Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { FilePick } from 'jtx-panel-kit/app/FilePick';
import { Notice } from 'jtx-panel-kit/app/Shell';
import { saveFile } from 'jtx-panel-kit/files/save';
import type { Question } from 'jtx-panel-kit/core/asking';
import { packageToJson } from '../dsp/package';
import { displacedPackage } from '../dsp/store';
import { type Backup, backupFromText, backupToText } from '../dsp/upload';
import type { Done } from '../lab';
import { type Things, type View, agree, fileName, useTold } from './bits';
import { setupFile } from '../setupfiles';
import { textOf } from './Setups';

/** The day and time of a backup. */
function when(b: { time: string }) {
  const d = new Date(b.time);
  return Number.isNaN(d.getTime()) ? 'date unknown' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}
/** Asked before setups go into a unit that they do not seem to come from. */
export const otherUnit = (b: { time: string; program: string }): Omit<Question, 'no'> => ({ yes: 'Overwrite the setups', lines: ['Put these setups into this unit?',
  `What this unit holds does not go with the backup of ${when(b)} (kept for the program "${b.program || 'unknown'}"). It may be from another unit, or this one was changed since. All eight setups in this unit will be replaced. A program 5 that is stored in it stays.`] });

/** Do it; if it does not seem to belong to this unit, ask, and do it all the same. */
async function sure(t: Things, job: (confirmed: boolean) => Promise<Done<unknown>>, ask: Omit<Question, 'no'>) {
  if (await job(false) === 'other-unit' && await agree(t, ask)) await job(true);
}

export function Notices({ t, go, tab }: View & { tab: string }) {
  const { model: m, lab, asking, slots } = t, { unit, pending, leftOver, displaced } = m, job = lab.progress;
  useTold(m, ['notice', 'state', 'changed']);
  if (m.state !== 'on' || !unit) return null;
  const s = unit.settings, idle = !m.busy;
  const button = (id: string, text: string, act: () => unknown) => <button type="button" class="small" id={id} onClick={() => void act()}>{text}</button>;
  const forget = (what: 'pending' | 'leftOver' | 'displaced', lines: string[]) => async () => { if (await asking.ask({ lines, yes: 'Forget', no: 'Cancel' })) await lab.forget(what); };
  const row = (id: string, text: ComponentChildren, actions: ComponentChildren, alert = false) => <Notice id={id} alert={alert}>{text}<div class="row">{actions}</div></Notice>;
  const fromFile = (f: File) => m.run(async () => {
    const text = await textOf(t, f), backup: Backup | null = text === null ? null : backupFromText(text);
    if (backup) await sure(t, (ok) => lab.repair(ok, backup), otherUnit(backup));
  });
  const whose = pending?.program && `${when(pending)}, while "${pending.program}" was going in or out`;
  const old = displaced && displacedPackage(displaced.kept);
  return (
    <>
      {job && tab !== 'lab' && <Notice id="job"><b>{job.title}</b> {job.text} <progress max={1} value={job.share} aria-label={job.title} /> Leave this page open, and do not store setups on the unit until it is done. <button type="button" class="small" onClick={() => go('lab')}>Show it</button></Notice>}
      {m.elsewhere && <Notice id="elsewhere-job">Another tab of this page is working with the setups of a unit. Sound code waits until it is done.</Notice>}
      {idle && m.needsRepair && pending && row('pending', pending.damaged ? 'A job of Sound code broke off before the setups were back in the unit, and the backup this browser kept is damaged. A backup file can still help.'
        : pending.belongs ? `A job of Sound code broke off before the setups were back in the unit (${whose}). This browser still has them. Do not store setups on the unit before they are back.`
          : `This browser keeps setups from a job of Sound code that broke off (${whose}). They do not seem to come from this unit: if you have several, connect the other one.`, <>
        {!pending.damaged && button('pending-back', pending.belongs ? 'Put the setups back' : 'Put them into this unit', () => sure(t, (ok) => lab.repair(ok), otherUnit(pending)))}
        <span class="tiny"><FilePick id="pending-file" accept=".json,application/json" take={(f) => void fromFile(f)}>From a backup file</FilePick></span>
        {button('pending-forget', 'Forget them', forget('pending', ['Forget the kept setups?', 'The backup in this browser is deleted. Slots that were overwritten stay as they are.']))}</>, true)}
      {idle && leftOver && row('left-over', `The setups of this unit are still only in this browser: they were set aside for the program "${leftOver.program}" (${when(leftOver)}), which is no longer installed.`, <>
        {button('left-over-back', 'Put the setups back', () => sure(t, (ok) => lab.putLeftOverBack(ok), otherUnit(leftOver)))}
        {button('left-over-save', 'Save them as a file', () => saveFile('setups-backup.json', backupToText(leftOver)))}
        {button('left-over-forget', 'Forget them', forget('leftOver', ['Forget the kept setups?', 'The backup in this browser is deleted. The unit stays as it is.']))}</>, true)}
      {idle && !m.installed && !m.needsRepair && slots.left.map((x, i) => <Fragment key={`${x.time} ${x.slot}`}>{row(`setup-before-${i}`, `Writing setups broke off (${when(x)}). The setup that was in slot ${x.slot} before${x.name ? `, "${x.name}",` : ''} is still in this browser. If you have several units: it belongs to the one that was connected then.`, <>
        {button(`setup-back-${i}`, 'Put it back', async () => { if (await agree(t, { lines: [`Put setup ${x.slot} back?`, `Whatever is in slot ${x.slot} of this unit now is replaced.`], yes: 'Put it back' })) await slots.putBack(x); })}
        {button(`setup-save-${i}`, 'Save it as a file', () => saveFile(`setup-${fileName(x.name || String(x.slot))}.json`, setupFile(x)))}
        {button(`setup-forget-${i}`, 'Forget it', async () => { if (await asking.ask({ lines: ['Forget this setup?', 'The copy in this browser is deleted. The unit stays as it is.'], yes: 'Forget', no: 'Cancel' })) slots.forget(x); })}</>, true)}</Fragment>)}
      {m.demoForgets && <Notice id="demo-forgets">Another tab has the demo unit whose setups are kept. This one is a second demo unit and keeps nothing after you leave it: save what you want as a file.</Notice>}
      {idle && displaced && m.features.user && !m.installed && !m.needsRepair && row('displaced', `Storing "${displaced.kept.program}" as program 5 broke off (${when(displaced.kept)}). ${old ? `The program that was there before, "${old.name}",` : 'What was there before'} is still in this browser. ${displaced.complete ? 'The new program is in the unit, whole.'
        : displaced.belongs ? 'It is not in the unit any more.' : 'It does not seem to come from this unit: if you have several, connect the other one.'}${displaced.broken.length ? ` Setup ${displaced.broken.join(' and ')} was damaged on the way; "Put it back" repairs that too.` : ''}`, <>
        {button('displaced-back', displaced.belongs ? 'Put it back' : 'Put it into this unit', () => sure(t, (ok) => lab.putDisplacedBack(ok), { yes: 'Overwrite program 5', lines: ['Put it into this unit?', 'What this unit holds does not go with it: it may be from another unit, or this one was changed since. A program 5 in this unit will be lost. The setups stay.'] }))}
        {old && button('displaced-save', 'Save it as a file', () => saveFile(`${fileName(String(old.name))}.json`, packageToJson(old)))}
        {button('displaced-forget', 'Forget it', forget('displaced', ['Forget what was stored before?', 'The copy in this browser is deleted. The unit stays as it is.']))}</>, true)}
      {(!s.controlChange || !s.programChange) && row('ignores', `The unit is set to ignore ${[!s.controlChange && 'control changes', !s.programChange && 'program changes'].filter(Boolean).join(' and ')}. The original firmware may have left it so.`, button('receive', 'Switch it on in the unit', () => m.receiveAll()))}
      {s.ch303 === s.drum && <Notice id="same-channel">Both parts have the same MIDI channel: in programs 1 to 4 the drums take every note and control. Give them different channels.</Notice>}
      {!s.ch303 && <Notice id="channel-off">The 303's MIDI channel is off, so most of this page cannot reach it. Choose a channel beside the unit's display.</Notice>}
      {m.lab && tab !== 'lab' && row('lab-runs', `"${m.lab.name}" runs on the unit's DSP${m.installed && !m.lab.compiled ? ': it is installed and starts with the unit' : ''}. The controls of the 303 reach it only where it uses the same slots.`, idle && button('lab-back', 'Back to the 303', () => m.setProgram(lab.before)))}
    </>
  );
}

/** The last word, at the bottom of the page for a few seconds. */
export function Toast({ m }: { m: Things['model'] }) {
  useTold(m, ['toast']);
  const { toast } = m, [gone, setGone] = useState<unknown>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setGone(toast), toast.bad ? 7000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);
  const on = !!toast && gone !== toast;
  return <div id="toast" class={`toast${on ? ' on' : ''}${toast?.bad ? ' bad-news' : ''}`} role="status">{on ? toast.text : ''}</div>;
}
