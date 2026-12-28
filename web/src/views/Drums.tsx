/** Drums: pads, a desk with every drum control, the stereo picture. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { stepOf } from 'jtx-panel-kit/view/hands';
import type { Model } from '../model';
import { type Kit, type Param, DRUM_NOTES, DRUM_PATTERNS, DUO_PROGRAM, KITS, PARAMS, PROGRAMS, VOICES, fmtPan, randomDrums } from '../params';
import { Part, Tag, type View, useShown } from './bits';
import { Choices, Control, useName } from './controls';
import { typing, usePrinted } from './Keys';

const PAD_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const PAD_PRINTED = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', '\''];
/** The max 606 plays an accented hit from 112 up. */
const NORMAL = 90;
const LOUD = 120;

const FOUR = [['Kick', 'kick'], ['Snare', 'snare'], ['Closed hat', 'hats', 'closed'], ['Open hat', 'open']];
const MAX = [...FOUR, ['Low tom', 'lt'], ['High tom', 'ht'], ['Cymbal', 'cymbal']];
/** The desk's columns: heading, the voices whose controls stand there. */
const COLUMNS: Record<Kit, string[][]> = {
  606: FOUR,
  '808s': FOUR,
  '808l': FOUR,
  808: [...FOUR, ['Clap', 'clap'], ['Cowbell', 'cowbell'], ['Toms, claves, rim', 'toms']],
  max606: [...MAX, ['Clap', 'clap']],
  max606c: MAX,
};
/** The desk's rows: the kinds of control that stand there. */
const ROWS = [['level'], ['tune', 'tone'], ['decay'], ['noise', 'drop']];
const what = (p: Param) => p.id.split('.')[2];

/** The pattern that plays, as steps. Only the max 606 plays the claps in it. @param left the one program 6 plays on its 808 */
export function drumSteps(m: Model, left = false) {
  const n = m.value(left ? 'bassRandom' : 'drumRandom');
  const steps = n ? randomDrums(n) : DRUM_PATTERNS[m.value(left ? 'bassPattern' : 'drumPattern')];
  return m.kit === 'max606' ? steps : steps.map((x) => ({ ...x, clap: false }));
}

/** One kit. */
function Desk({ m, kit }: { m: Model; kit: Kit }) {
  const big = kit === 'max606' || kit === 'max606c', small = kit === '606' || kit === '808s' || kit === '808l', part = kit === '808l' ? '303' : 'drum';
  const mine = PARAMS.filter((p) => p.kit === kit), voices = Object.keys(VOICES).filter((v) => DRUM_NOTES[kit][v]), columns = COLUMNS[kit];
  const pans = mine.filter((p) => what(p) === 'pan'), bus = mine.filter((p) => p.voice === 'kit');
  const pads = useRef(new Map<string, HTMLElement>()).current, printed = usePrinted(PAD_CODES, PAD_PRINTED);
  const { box, duo } = useShown(m, () => ({ box: m.features.box && m.program !== DUO_PROGRAM, duo: m.program === DUO_PROGRAM }));
  const flash = (voice: string) => {
    const e = pads.get(voice);
    e?.classList.remove('hit');
    void e?.offsetWidth;                // start the animation again
    e?.classList.add('hit');
  };
  const hit = (voice: string, velocity: number) => { if (m.noteOn(DRUM_NOTES[kit][voice][0], velocity, part)) flash(voice); };
  const play = useRef(hit);
  play.current = hit;
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      const voice = voices[PAD_CODES.indexOf(e.code)];
      if (e.repeat || typing(e) || !voice) return;
      e.preventDefault();
      play.current(voice, e.shiftKey ? LOUD : NORMAL);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [kit]);
  // the pads light up with the sequencer
  useEffect(() => {
    let step: number | null = null;
    return m.on('display', () => {
      const next = m.display?.step ?? null;
      if (next !== null && next !== step) for (const [voice, on] of Object.entries(drumSteps(m, kit === '808l')[next])) if (on) flash(voice);
      step = next;
    });
  }, [m, kit]);
  return (
    <div class="kit" data-kit={kit}>
      <div class="kit-top">
        <Part title={KITS[kit]} of="pads" quiet={big ? 'Low on a pad, or Shift: an accented hit.' : 'This kit has one loudness: velocity does nothing.'}>
          <div class={`pads ${small ? 'four' : ''} ${big ? 'accented' : ''}`}>
            {voices.map((v, i) => (
              <button type="button" class="pad" key={v} data-voice={v} ref={(e) => { if (e) pads.set(v, e); else pads.delete(v); }}
                onPointerDown={(e) => {
                  if (e.button) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  hit(v, e.shiftKey || (big && e.clientY > r.top + r.height * 0.66) ? LOUD : NORMAL);
                }}
                onClick={(e) => { if (!e.detail) hit(v, e.shiftKey ? LOUD : NORMAL); }}>{VOICES[v]}<small>{printed[i]}</small></button>
            ))}
          </div>
          {small && box && <div class="controls kit-box"><Control m={m} id="drumBox" /><Tag of="kitChoice" /></div>}
        </Part>
        <Part title="Stereo" {...(pans.length ? { of: 'pans' as const } : {})} class="stereo">
          {pans.length ? <>
            <div class="lane-scale" aria-hidden="true"><span>L</span><span>C</span><span>R</span></div>
            {pans.map((p) => <Lane key={p.id} m={m} p={p} />)}
            <p class="hint">{kit === '808' ? 'As the drummer sees it. Toms, claves and rim shot move at their next hit.' : 'As the drummer sees it. The kick is always in the centre.'}</p>
          </> : <p class="hint">{duo ? `The ${KITS[kit]} is mono and comes out of OUT ${kit === '808l' ? 'L, played on the 303\'s channel' : 'R, played on the drum channel'}. Its place in the mix is up to your mixer.`
            : `The ${KITS[kit]} here is mono and comes out of OUT R by itself, next to the 303 on OUT L. Its place in the mix is up to your mixer.`}</p>}
        </Part>
      </div>
      <Part title="Voices" of="drums" extra={<button type="button" class="small" id="kit-reset" onClick={() => { for (const p of mine) m.set(p.id, p.default as number); }}>Reset the kit</button>}
        quiet={small ? 'Not stored in setups; a change of program or kit resets them.' : 'Not stored in setups; a program change resets them.'}>
        <p class="hint" id="drums-told">The unit can't say where these stand. After connecting, the page shows where they are after a program change.</p>
        <div class="desk">
          {columns.map(([name, ...group]) => (
            <section class="voice" key={name}><h3>{name} {kit === 'max606' && name === 'Clap' && <Tag of="clap" />}</h3>
              {ROWS.map((kinds) => {
                const p = mine.find((x) => kinds.includes(what(x)) && group.includes(x.voice as string));
                if (p) return <Control key={p.id} m={m} id={p.id} label={p.voice === 'hats' ? 'Level (both)' : p.label} />;
                return big && group[0] === 'open' && kinds[0] === 'level' ? <p class="hint" key="shared">level with the closed hat</p> : <div class="gap" key={kinds[0]} />;
              })}
            </section>
          ))}
          {bus.length > 0 && <section class="voice" key="bus"><h3>Whole kit</h3>{bus.map((p) => <Control key={p.id} m={m} id={p.id} />)}</section>}
        </div>
      </Part>
    </div>
  );
}

/** One voice between left and right. */
function Lane({ m, p }: { m: Model; p: Param }) {
  const name = useName(), { value, off } = useShown(m, () => ({ value: m.value(p.id), off: !!m.reason(p.id) })), held = useRef(false);
  const set = (v: number) => {
    const n = Math.max(0, Math.min(127, Math.round(v)));
    if (!off && n !== m.value(p.id)) m.set(p.id, n);
  };
  const follow = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect(), v = 127 * (e.clientX - r.left) / r.width;
    set(Math.abs(v - 64) < 2.5 ? 64 : v);
  };
  const release = () => { held.current = false; };
  return (
    <div class="lane" data-param={p.id} title={`${p.help}\nCC ${p.cc}. Double-click: ${fmtPan(p.default ?? 64)}.`}>
      <span id={name}>{p.voice === 'hats' ? 'Hats' : VOICES[p.voice as string]} <small class="cc">CC {p.cc}</small></span>
      <div class="lane-track" role="slider" tabIndex={0} aria-labelledby={name} aria-valuemin={0} aria-valuemax={127} aria-valuenow={value} aria-valuetext={fmtPan(value)}
        onPointerDown={(e) => {
          if (e.button) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          held.current = true;
          follow(e);
        }}
        onPointerMove={(e) => { if (held.current) follow(e); }} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onDblClick={() => set(p.default as number)}
        onKeyDown={(e) => {
          const step = stepOf(e.key, 8);
          if (step) set(m.value(p.id) + 2 * step);
          else if (e.key === 'Home') set(0);
          else if (e.key === 'End') set(127);
          else if (e.key === 'Delete' || e.key === 'Backspace') set(p.default as number);
          else return;
          e.preventDefault();
        }}><i style={{ left: `${100 * value / 127}%` }} /></div>
      <output>{fmtPan(value)}</output>
    </div>
  );
}

/** Which of program 6's kits is on the desk: also after another tab was open. */
const kept = { left: false };

export function Drums({ t }: View) {
  const m = t.model, [left, show] = useState(kept.left), setLeft = (on: boolean) => { kept.left = on; show(on); };
  const { duo, kit, program, names } = useShown(m, () => ({ duo: m.program === DUO_PROGRAM, kit: m.kit, program: m.program, names: PROGRAMS.map((p) => m.programName(p.number)).join('\n') }));
  const now = duo && left ? '808l' : kit;
  return (
    <>
      <h1>Drums</h1>
      {duo && <div class="controls"><Choices label="Kit on the desk" look="segs drum" on={left ? 0 : 1} list={['OUT L: 808 kit', 'OUT R: 606 kit']} item={(text, i) => ({ 'data-side': 'LR'[i], onClick: () => setLeft(i === 0), children: text })} /><Tag of="duo" /></div>}
      {now ? <Desk key={now} m={m} kit={now} /> : (
        <section class="card" id="no-drums"><h2>Program {program} has no drums</h2><p>{program ? 'A program of your own takes no notes on the drum channel' : 'The full 303 needs the whole unit'}. Choose a program with a kit:</p>
          <div class="row">{PROGRAMS.filter((p) => p.kit && (p.number !== DUO_PROGRAM || m.features.duo)).map((p) => <button type="button" key={p.number} onClick={() => void m.setProgram(p.number)}>{p.number}: {names.split('\n')[p.number]}</button>)}</div></section>
      )}
    </>
  );
}
