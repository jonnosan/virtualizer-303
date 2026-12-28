/** Sequencer: transport, the patterns as 16 steps, where it is. */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Model } from '../model';
import { type BassStep, type DrumStep, BASS_PATTERNS, DRUM_PATTERNS, DUO_PROGRAM, EMPTY_PATTERN, KITS, PROGRAMS, noteName, paramById, randomBass } from '../params';
import { Part, Tag, type View, useShown } from './bits';
import { Choices, Control } from './controls';
import { drumSteps } from './Drums';
import { Dock } from './Play';

/** The lowest and highest note of any pattern: E1 and C3. */
const LOW = 28;
const HIGH = 48;
type Voice = keyof DrumStep;
const VOICES: [Voice, string][] = [['open', 'Open hat'], ['closed', 'Closed hat'], ['clap', 'Clap'], ['snare', 'Snare'], ['kick', 'Kick']];
/** The key that plays a pattern as written: A1. */
const ROOT = 33;

/** A bass pattern as bars on a grid. @param w a step's width @param row a semitone's height */
function Roll({ steps, w, row, beats = true }: { steps: readonly BassStep[]; w: number; row: number; beats?: boolean }) {
  const height = (HIGH - LOW + 1) * row, y = (n: number) => (HIGH - n) * row;
  return (
    <svg viewBox={`0 0 ${16 * w} ${height}`} class="roll" aria-hidden="true" preserveAspectRatio="none">
      {beats && [4, 8, 12].map((i) => <path key={i} d={`M${i * w} 0V${height}`} class="beat" />)}
      {steps.map((step, i) => {
        const next = steps[i + 1];
        return step && <g key={i}><rect x={i * w + w * 0.08} y={y(step.note)} width={w * (step.slide ? 0.92 : 0.62)} height={row} rx={Math.min(1.5, row / 3)} class={step.accent ? 'note accent' : 'note'} />
          {step.slide && next && <path d={`M${(i + 1) * w} ${y(step.note) + row / 2}L${(i + 1) * w + w * 0.1} ${y(next.note) + row / 2}`} class="slide" />}</g>;
      })}
    </svg>
  );
}
/** A drum pattern, small. Only one kit plays the claps. */
const Dots = ({ steps, claps }: { steps: readonly DrumStep[]; claps: boolean }) => (
  <svg viewBox="0 0 96 26" class="roll" aria-hidden="true" preserveAspectRatio="none">
    {steps.flatMap((step, i) => VOICES.map(([v], r) => step[v] && (v !== 'clap' || claps) && <rect key={`${i}${v}`} x={i * 6 + 1} y={r * 5.2 + 0.5} width={4} height={4} rx={1} class={v === 'clap' ? 'note clap' : 'note accent'} />))}
  </svg>
);
/** A pattern in words. */
const spoken = (steps: readonly BassStep[]) => steps.map((x) => (x ? x.name + (x.accent ? ' accent' : '') + (x.slide ? ' slide' : '') : 'rest')).join(', ');

/** Lights the step that plays, in whatever has a data-step under `ref`: many times a second, so past the drawing. */
function useStep(m: Model) {
  const ref = useRef<HTMLDivElement>(null);
  const mark = () => {
    const step = String(m.display?.step ?? '');
    for (const e of ref.current?.querySelectorAll<HTMLElement>('[data-step]') ?? []) e.classList.toggle('now', e.dataset.step === step);
  };
  useLayoutEffect(mark);
  useLayoutEffect(() => m.on('display', mark), [m]);
  return ref;
}

/** The big grid of a drum pattern. @param accents program 4: every hit on a beat is accented */
function DrumGrid({ m, steps, claps, accents }: { m: Model; steps: readonly DrumStep[]; claps: boolean; accents: boolean }) {
  const rows = VOICES.filter(([v]) => v !== 'clap' || claps), ref = useStep(m);
  return (
    <div class="grid drum" ref={ref} role="img" aria-label={rows.map(([v, name]) => `${name}: ${steps.map((x, i) => (x[v] ? i + 1 : 0)).filter(Boolean).join(' ') || 'none'}`).join('. ')}>
      {rows.flatMap(([v, name]) => [<span key={v}>{name}</span>, ...steps.map((x, i) => <i key={`${v}${i}`} data-step={i} class={`hit${x[v] ? ' on' : ''}${accents && i % 4 === 0 ? ' loud' : ''}${i % 4 ? '' : ' beat'}`} />)])}
    </div>
  );
}
function BassGrid({ m, steps }: { m: Model; steps: readonly BassStep[] }) {
  const ref = useStep(m);
  return (
    <div class="grid bass" ref={ref} role="img" aria-label={spoken(steps)}>
      <div class="grid-roll"><Roll steps={steps} w={20} row={4} /></div>
      <div class="grid-row">{steps.map((x, i) => <div key={i} data-step={i} class={x ? '' : 'rest'}><b>{x ? x.name : '·'}</b>{x?.accent && <i class="acc" title="Accent">acc</i>}{x?.slide && <i title="Slides into the next step">sld</i>}</div>)}</div>
    </div>
  );
}

/** What both patterns share: the big grid, the built-in ones, the random ones. */
function Pattern({ m, part }: { m: Model; part: 'bass' | 'drum' }) {
  const [builtIn, random, noun] = part === 'bass' ? ['bassPattern', 'bassRandom', 'Bass'] : ['drumPattern', 'drumRandom', 'Drum'];
  const s = useShown(m, () => ({ n: m.value(random), at: m.value(builtIn), why: m.reason(random), silent: !paramById(random).programs.includes(m.program), duo: m.program === DUO_PROGRAM, kit: m.kit, box: m.features.box, loud: m.program === 4 }));
  const [typed, setTyped] = useState<string | null>(null), claps = s.kit === 'max606', duo = s.duo && part === 'bass';
  const choose = (id: string, v: number) => {
    if (id === builtIn && m.value(random)) m.assume(random, 0);     // choosing one kind ends the other
    m.set(id, v);
  };
  const step = (by: number) => choose(random, (m.value(random) + by + 126) % 127 + 1);
  const number = (text: string) => {
    const n = Math.round(Number(text));
    if (n >= 1 && n <= 127) choose(random, n);
    setTyped(null);
  };
  const title = !s.duo ? (part === 'bass' ? 'Bass' : 'Drums') : part === 'drum' ? '606 drums' : '808 drums';
  const where = s.duo ? (part === 'drum' ? ', OUT R' : ', OUT L') : part === 'drum' && s.box && (s.kit === '606' || s.kit === '808s') ? `, ${KITS[s.kit]}` : '';
  const now = (s.n ? `random #${s.n}` : s.at === EMPTY_PATTERN ? 'empty' : `built-in ${s.at}`) + where;
  return (
    <Part title={title} of="patterns" class={`pattern ${part}${duo ? ' duo' : ''}${s.silent ? ' off' : ''}`} extra={<><small class="cc">CC {paramById(builtIn).cc}</small> <span class="pattern-name">{now}</span></>}
      why={!s.why ? null : s.silent ? `Silent here. ${s.why}` : `It cannot be changed from here. ${s.why}`}>
      {part === 'bass' && !duo ? <BassGrid m={m} steps={s.n ? randomBass(s.n) : BASS_PATTERNS[s.at]} /> : <DrumGrid m={m} steps={drumSteps(m, duo)} claps={claps && !duo} accents={s.loud} />}
      <Choices label={`${noun} pattern`} look="thumbs" on={s.n ? -1 : s.at} list={BASS_PATTERNS} item={(bass, i) => ({
        'data-pattern': i, disabled: !!s.why, 'aria-label': `${noun} pattern ${i}${i === EMPTY_PATTERN ? ', empty' : ''}`, onClick: () => choose(builtIn, i),
        children: <><b>{i === EMPTY_PATTERN ? `${i} empty` : i}</b>{part === 'bass' && !duo ? <Roll steps={bass} w={6} row={1.24} beats={false} /> : <Dots steps={DRUM_PATTERNS[i]} claps={claps && !duo} />}</>,
      })} />
      <div class="random">
        <span class="label">Random <small class="cc">CC {paramById(random).cc}</small></span>
        <span class="stepper"><button type="button" class="small" aria-label="The number before" disabled={!!s.why} onClick={() => step(-1)}>−</button>
          <input type="number" min={1} max={127} class="number" aria-label={`Number of the random ${noun.toLowerCase()} pattern`} placeholder="1-127" disabled={!!s.why} value={typed ?? (s.n || '')}
            onInput={(e) => setTyped(e.currentTarget.value)} onChange={(e) => number(e.currentTarget.value) /* at each step of the arrow keys, and when a typed number is done */} onBlur={() => setTyped(null)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); /* and the computer's keys play again */ }} />
          <button type="button" class="small" aria-label="The next number" disabled={!!s.why} onClick={() => step(1)}>+</button></span>
        <button type="button" data-do="random" disabled={!!s.why} onClick={() => {
          let n = m.value(random);
          while (n === m.value(random)) n = 1 + Math.floor(Math.random() * 127);
          choose(random, n);
        }}>New random</button>
      </div>
    </Part>
  );
}

function Transport({ m }: { m: Model }) {
  const s = useShown(m, () => {
    const key = m.sound?.transpose ?? 0, by = key - ROOT;
    return {
      running: m.value('run') > 0, busy: m.busy, midi: m.sound?.clock === 'midi',
      transpose: !PROGRAMS[m.program].bass ? 'This program plays drums only.'
        : m.value('bassPattern') === EMPTY_PATTERN && !m.value('bassRandom') ? 'The bass pattern is empty: keys play as when the sequencer is stopped.'
          : key ? `Transposed by ${by > 0 ? '+' : ''}${by} semitones (${noteName(key)} held).` : 'Hold a key on the 303\'s channel to transpose: A1 is as written, A2 an octave up.',
    };
  });
  const ref = useStep(m);
  return (
    <Part title="Transport" of="sequencer" class="transport">
      <div class="controls">
        <button type="button" class={`go${s.running ? ' on' : ''}`} id="run" aria-pressed={s.running} disabled={s.busy} onClick={() => void m.toggleRun()}><i aria-hidden="true" />{s.running ? 'Stop' : 'Start'} <small class="cc">CC {paramById('run').cc}</small></button>
        <Control m={m} id="tempo" look="big" />
        <div class="transport-info">
          <p><span class="label">Clock</span> <b id="clock" class={s.midi ? 'midi' : ''}>{s.midi ? 'MIDI clock: it sets the tempo' : 'Internal'}</b> <Tag of="clock" /></p>
          <div class="place" ref={ref} aria-hidden="true">{Array.from({ length: 16 }, (_, i) => <i key={i} data-step={i} class={i % 4 ? '' : 'beat'} />)}</div>
          <p class="hint">{s.transpose}</p>
        </div>
      </div>
    </Part>
  );
}
export const Sequencer = ({ t }: View) => (
  <>
    <h1 class="hide">Sequencer</h1>
    <Transport m={t.model} />
    <div class="pair"><Pattern m={t.model} part="bass" /><Pattern m={t.model} part="drum" /></div>
    <Dock m={t.model} />
  </>
);
