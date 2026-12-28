/** Modulation: the two LFOs, with a picture of what they do to their target. */
import type { Model } from '../model';
import { LFO_SHAPES, LFO_SYNC, LFO_TARGETS, curves, fmtHz, optionOf } from '../params';
import { Part, type View, useShown } from './bits';
import { Knob, Menu, Pick } from './controls';

/** The highest speed value that is free; above it the speed is a note length. */
const FREE_TOP = 95;
/** Levels for the random shape, only for the picture. */
const RANDOM = [0.35, -0.8, 0.9, -0.2, 0.6, -0.55];
const RANDOM_SHAPE = 4;

/** A shape at a moment, -1 to 1. @param t in cycles */
function wave(shape: number, t: number) {
  const f = t - Math.floor(t);
  return [f < 0.25 ? 4 * f : f < 0.75 ? 2 - 4 * f : 4 * f - 4, 2 * f - 1, 1 - 2 * f, f < 0.5 ? 1 : -1, RANDOM[Math.floor(t) % RANDOM.length]][shape];
}
/** A few cycles as a path. @param at a point as 'x y', share 0-1 */
function trace(shape: number, at: (share: number, y: number) => string) {
  const cycles = shape === RANDOM_SHAPE ? 6 : 2, n = 48 * cycles;
  let d = '';
  for (let i = 0; i <= n; i++) d += `${i ? 'L' : 'M'}${at(i / n, wave(shape, Math.min(i / 48, cycles - 0.0001)))}`;
  return d;
}
const ICONS = LFO_SHAPES.map((_, shape) => trace(shape, (x, y) => `${(2 + 32 * x).toFixed(2)} ${(9 - 7 * y).toFixed(2)}`));
const [W, H] = [440, 120];
/** Where the speed of each LFO stood last, free and in tempo: also after another tab was open. */
const kept = { 1: { free: 48, sync: LFO_SYNC[3].from }, 2: { free: 48, sync: LFO_SYNC[3].from } };

function Lfo({ m, n }: { m: Model; n: 1 | 2 }) {
  const id = (what: string) => `lfo${n}${what}`, cc = n === 1 ? 106 : 110, set = (what: string) => (v: number) => m.set(id(what), v);
  const s = useShown(m, () => {
    const { param } = m.lfoTarget(n);
    return { shape: m.value(id('Shape')), speed: m.value(id('Speed')), depth: m.value(id('Depth')), target: m.value(id('Target')), off: m.reason(id('Depth')), param, at: param ? m.value(param.id) : 64, tied: param?.id === 'delayTime' && !!m.reason('delayTime'), program: m.program, stored: !!m.unit?.stored, name: m.programName(m.program) };
  });
  // The speed is one control on the unit; here it is free or a note length, and each remembers where it stood.
  const stood = kept[n], synced = s.speed > FREE_TOP, off = !!s.off;
  if (synced) stood.sync = s.speed;
  else stood.free = s.speed;
  const shape = LFO_SHAPES.findIndex((o) => s.shape <= o.to), option = optionOf(LFO_TARGETS, s.target), name = option.label.toLowerCase(), { param, at } = s;
  const clip = (v: number) => Math.max(0, Math.min(127, v)), y = (v: number) => (H - 4 - (H - 8) * v / 127).toFixed(1);
  const words = s.off ?? (!param ? `${option.label} does nothing in program ${s.program} (${s.name}).`
    : s.tied ? 'The delay time is tied to the tempo, so the LFO does not move it.'
      : !s.depth ? `Off. The ${name} stays at ${param.format(at)}.`
        : `The ${name} moves between ${param.format(clip(at - s.depth))} and ${param.format(clip(at + s.depth))}, around ${param.format(at)}.`);
  return (
    <Part title={`LFO ${n}`} of="lfo" class="lfo" data-lfo={n}>
      <div class="controls">
        <Menu label="Target" note={`CC ${cc + 3}`} look="wide" param={id('Target')} help={`What it moves. CC ${cc + 3}.`} off={off} on={LFO_TARGETS.indexOf(option)} pick={set('Target')} reset={() => m.set(id('Target'), 0)}
          options={LFO_TARGETS.map((o) => { const list = m.programWords(o.programs); return { value: o.from, label: o.label + (o.programs.includes(s.program) ? '' : ` (program${/\D/.test(list) ? 's' : ''} ${list})`) }; })} />
        <Pick label="Shape" note={`CC ${cc}`} look="shapes" param={id('Shape')} help={`Random takes a new value every cycle. CC ${cc}.`} off={off} on={shape} pick={set('Shape')} reset={() => m.set(id('Shape'), 0)}
          options={LFO_SHAPES.map((o, i) => ({ label: o.label, value: o.from, icon: <svg viewBox="0 0 36 18" aria-hidden="true"><path d={ICONS[i]} /></svg> }))} />
      </div>
      <div class="controls">
        <Pick label="Speed" note={`CC ${cc + 1}`} off={off} on={synced ? 1 : 0} options={[{ label: 'Free', value: 0 }, { label: 'In tempo', value: 1 }]} pick={(v) => m.set(id('Speed'), v ? stood.sync : stood.free)} />
        {synced
          ? <Menu label="One cycle lasts" note={`CC ${cc + 1}`} param={id('Speed')} help={`Follows MIDI clock when there is one, else the internal tempo. CC ${cc + 1}, from 96.`} off={off} on={LFO_SYNC.findIndex((o) => s.speed >= o.from && s.speed <= o.to)} options={LFO_SYNC.map((o) => ({ label: o.label, value: o.from }))} pick={set('Speed')} reset={() => m.set(id('Speed'), LFO_SYNC[3].from)} />
          : <Knob label="Rate" note={`CC ${cc + 1}`} look="big" param={id('Speed')} help={`0.05 to 20 Hz. CC ${cc + 1}, 0 to 95. Double-click: 1 Hz.`} off={off} value={s.speed} max={FREE_TOP} reset={48} format={(v) => fmtHz(curves.lfoHz(v))} set={set('Speed')} />}
        <Knob label="Depth" note={`CC ${cc + 2}`} look="big" param={id('Depth')} help={`How far it moves the target each way. CC ${cc + 2}. Double-click: off.`} off={off} value={s.depth} reset={0} format={(v) => (v ? `± ${v}` : 'off')} set={set('Depth')} />
      </div>
      {/* the target's whole range from bottom to top, two cycles from left to right */}
      <div class={`scope${!param || !s.depth ? ' idle' : ''}`} aria-hidden="true">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">{[1, 2, 3].map((i) => <path key={i} d={`M${W * i / 4} 0V${H}`} class="beat" />)}<path d={`M0 ${y(at)}H${W}`} class="middle" /><path d={trace(shape, (x, w) => `${(W * x).toFixed(1)} ${y(clip(at + s.depth * w))}`)} class="line" /></svg>
        <span>{param?.format(127)}</span><span>{param?.format(0)}</span>
      </div>
      <p class="lfo-words">{words}</p>
    </Part>
  );
}
export const Modulation = ({ t }: View) => (
  <>
    <h1>Modulation</h1>
    <div class="pair"><Lfo m={t.model} n={1} /><Lfo m={t.model} n={2} /></div>
    <p class="hint">An LFO moves its target around the value you set. The knobs on the other tabs keep showing that value; a thin outer ring shows how far the LFO reaches. For a drum decay choose the target first, then set the decay: choosing it starts from the middle.</p>
  </>
);
