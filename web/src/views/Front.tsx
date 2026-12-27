/** The unit's front panel: display, wheel, keys and ladders, as the unit shows them now; and the line under it with what belongs to the unit as a whole. */
import { useMemo, useRef, useState } from 'preact/hooks';
import type { Model } from '../model';
import { PARAMS, PICKS, PROGRAMS, USER_PROGRAM, noteName } from '../params';
import type { Display } from '../unit';
import { Tag, letsGo, useShown, useTold } from './bits';

/** The segments a-g of a digit, in a box of 30 x 50. */
const SEGMENTS = ['M6 2H24L20.5 6.5H9.5Z', 'M26 4V23L22.5 21V8.5Z', 'M26 27V46L22.5 41.5V29Z', 'M6 48H24L20.5 43.5H9.5Z', 'M4 27V46L7.5 41.5V29Z',
  'M4 4V23L7.5 21V8.5Z', 'M6 25L9 22.8H21L24 25L21 27.2H9Z'];
/** What the keys do in this firmware, in the order of the panel. */
const DOES = { EFFECT: 'Random bass', 'ENGINE L': 'Program', 'EDIT A': 'Page back', 'EQ HI': 'Resonance', 'IN/OUT': 'Start / stop',
  VARIATION: 'Random drums', 'ENGINE R': 'Saw / square', 'EDIT B': 'Next page', 'EQ LO': 'Cutoff', STORE: 'Setups' };
/** The display's messages in words. */
const MESSAGES: Record<string, string | undefined> = { Go: 'Sequencer started', St: 'Sequencer stopped', SA: 'Setup saved', Ld: 'Setup loaded', no: 'Not possible now' };
/** A page's label: what it sets. */
const PAGE_NAMES: Record<string, string | undefined> = { ...Object.fromEntries(PARAMS.filter((p) => p.page).map((p) => [p.page, p.page === 'rc' ? 'Setup slot' : p.label])),
  SU: 'Second oscillator, waveform', SE: 'Second oscillator, interval', Sd: 'Second oscillator, detune', So: 'Second oscillator, OUT R', SF: 'Second oscillator, into filter', LE: 'Oscillator level', bo: 'Kit of programs 1 and 3' };
/** A page's label: its control change. */
const PAGE_CC: Record<string, number | null | undefined> = Object.fromEntries(PARAMS.filter((p) => p.page && p.page !== 'rc' && p.cc !== null).map((p) => [p.page, p.cc]));
const pageWords = (page: string) => `Page ${page}: ${PAGE_NAMES[page] ?? ''}${PAGE_CC[page] === undefined ? '' : ` (CC ${PAGE_CC[page]})`}`;
/** Degrees of the page's wheel for one step. */
const DETENT = 15;

/** What the display says, in words. */
export function words(m: Model, d: Display): string {
  if (d.shows === 'steps') return 'The steps; the bars: notes on OUT L, OUT R';
  const message = MESSAGES[d.text];
  if (message) return message;
  if (d.shows === 'message' && /^\d+$/.test(d.text)) return `Random pattern ${d.text}`;
  // Earlier builds show the notes. One caption for all of them and the rests: they come several times a second.
  if (!m.features.calm && d.shows === 'idle' && (d.step !== null || m.sound?.running)) return 'The sequencer plays: its notes, by number';
  if (d.note !== null) return `Note ${d.note} (${noteName(d.note)})`;
  if (d.shows === 'idle' && d.text !== '--') return 'Starting: firmware 3.03';
  if (d.text === '--') return `Idle. ${pageWords(d.page)}`;
  if (slotOn(d)) return `Setup ${d.text[1]}, ${d.text[0] === 'P' ? 'used' : 'empty'}`;
  if (d.page === 'Pr' && /^\d+$/.test(d.text.trim())) {
    const n = Number(d.text);
    return `Program ${n}: ${m.features.duo || m.program === USER_PROGRAM ? m.programName(n) : [...PROGRAMS, ...PICKS].find((p) => p.number === n)?.name ?? ''}`;
  }
  return pageWords(d.page);
}
/** A setup slot is on show: STORE and ENGINE R work on it. */
const slotOn = (d: Display | null) => d?.page === 'rc' && /^[P-][0-7]$/.test(d.text);

interface Shown { half: string; tens: number; ones: number; points: [boolean, boolean]; text: string; left: boolean[]; right: boolean[] }
const DARK: Shown = { half: ' ', tens: 0, ones: 0, points: [false, false], text: 'off', left: [], right: [] };
/** For the start screen: "03", as the unit shows it when it is switched on. */
export const HELLO: Shown = { half: ' ', tens: 0b0111111, ones: 0b1001111, points: [false, false], text: '03', left: [true], right: [] };
const shownOf = (d: Display): Shown => ({ half: d.digits[0].char, tens: d.digits[1].segments, ones: d.digits[2].segments, points: [d.digits[1].point, d.digits[2].point], text: d.text, left: d.ladders.left, right: d.ladders.right });

const Digit = ({ x, segments, point }: { x: number; segments: number; point: boolean }) => (
  <g transform={`translate(${x} 0) skewX(-5)`}>
    {SEGMENTS.map((d, i) => <path key={i} d={d} class={segments >> i & 1 ? 'lit' : ''} />)}
    <circle cx={30.5} cy={46.5} r={2.4} class={point ? 'lit' : ''} />
  </g>
);
/** The display and the two ladders, as one picture. */
function Glass({ s }: { s: Shown }) {
  const ladder = (x: number, on: boolean[]) => Array.from({ length: 8 }, (_, i) => <rect key={i} x={x} y={46 - 6 * i} width={12} height={4} rx={1} class={on[i] ? 'step lit' : 'step'} />);
  return (
    <svg viewBox="0 0 156 54" role="img" aria-label={`Display: ${s.text || 'the steps'}`}>
      {ladder(0, s.left)}{ladder(17, s.right)}
      <rect x={36} y={0} width={120} height={54} rx={4} class="well" />
      <g transform="translate(38 2)">
        <Digit x={6} segments={(s.half.includes('1') ? 0b110 : 0) | (s.half.includes('-') ? 0b1000000 : 0)} point={false} />
        <Digit x={42} segments={s.tens} point={s.points[0]} /><Digit x={78} segments={s.ones} point={s.points[1]} />
      </g>
    </svg>
  );
}
/** Whether the panel follows the unit just now. */
const awake = (m: Model) => m.state === 'on' && !!m.display && !m.busy && !!m.unit?.linked && m.link.linked;
/** The small one for the tabs that need the room. */
export function Picture({ m }: { m: Model }) {
  useTold(m, ['display', 'state', 'notice']);
  return <div class={`front glass${awake(m) ? '' : ' dark'}`}><Glass s={m.display ? shownOf(m.display) : m.state === 'none' ? HELLO : DARK} /></div>;
}

function Wheel({ m, off }: { m: Model; off: boolean }) {
  const [angle, setAngle] = useState(0), hand = useRef<{ from: number; rest: number } | null>(null), scrolled = useRef(0);
  const turn = (steps: number) => {
    if (off || !steps) return;
    setAngle((a) => a + steps * DETENT);
    void m.turnWheel(steps);
  };
  const direction = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2) * 180 / Math.PI;
  };
  const release = () => { hand.current = null; };
  return (
    <div class="wheel" role="spinbutton" tabIndex={0} aria-label="Wheel" aria-valuetext="turn with the arrow keys" aria-disabled={off} title="Turn: drag round, scroll, or arrow keys. From the dashes or the steps the first movement only brings the page, as on the unit."
      onPointerDown={(e) => {
        if (e.button) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        hand.current = { from: direction(e), rest: 0 };
      }}
      onPointerMove={(e) => {
        const h = hand.current;
        if (!h) return;
        const now = direction(e);
        h.rest += ((now - h.from + 540) % 360) - 180;
        h.from = now;
        const steps = Math.trunc(h.rest / DETENT);
        h.rest -= steps * DETENT;
        turn(steps);
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onWheel={(e) => {
        e.preventDefault();
        scrolled.current += e.deltaMode ? e.deltaY * 40 : e.deltaY; // a mouse wheel's notch is about 100, a touchpad sends many small ones
        const steps = Math.trunc(scrolled.current / 60);
        scrolled.current -= steps * 60;
        turn(-Math.sign(steps) * Math.min(3, Math.abs(steps)));
      }}
      onKeyDown={(e) => {
        const steps = ({ ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 8, PageDown: -8 } as Record<string, number>)[e.key];
        if (!steps) return;
        e.preventDefault();
        turn(steps);
      }}>
      <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx={50} cy={50} r={47} class="rim" /><circle cx={50} cy={50} r={41} class="face" /><circle cx={50} cy={22} r={8.5} class="dimple" transform={`rotate(${angle} 50 50)`} /></svg>
    </div>
  );
}

/** The whole panel, to be worked. */
export function Front({ m }: { m: Model }) {
  useTold(m, ['display', 'state', 'notice']);
  const on = m.state === 'on', d = on ? m.display : null, store = slotOn(d);
  return (
    <div class={`front whole${awake(m) ? '' : ' dark'}`}>
      <div class="screen"><Glass s={d ? shownOf(d) : m.state === 'none' ? HELLO : DARK} /><p class="says" id="says">{!d ? 'Not connected' : m.busy ? 'Paused while the unit is busy' : words(m, d)}</p></div>
      <div class="wheel-box"><Wheel m={m} off={!d} /><span>Value <Tag of="wheel" /></span></div>
      <div class="keys">
        {Object.entries(DOES).map(([name, does]) => (
          <button type="button" key={name} data-key={name} disabled={!d} onClick={() => void m.pressKey(name)}>
            <i class={d?.leds[name] ? 'lit' : ''} /><b>{name}</b><span>{store && name === 'STORE' ? 'Save here' : store && name === 'ENGINE R' ? 'Load this' : does}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Which program plays, in words. */
export const programWords = (m: Model) => (m.lab ? `Sound code: ${m.lab.name}` : `Program ${m.pick}: ${m.programName(m.pick)}`);
export function Brief({ m }: { m: Model }) {
  const text = useShown(m, () => (m.state === 'on' ? programWords(m) : 'The panel wakes up when the unit answers'));
  return <span id="program">{text}</span>;
}

const CHANNELS = Array.from({ length: 16 }, (_, i) => i + 1);
/** What belongs to the unit as a whole, on every tab: its two MIDI channels, and how loud the demo unit is. */
export function UnitLine({ m }: { m: Model }) {
  const s = useShown(m, () => ({ ch303: m.unit?.settings.ch303 ?? 0, drum: m.unit?.settings.drum ?? 0, busy: m.busy, demo: !!m.demo })), hand = useMemo(letsGo, []);
  const [volume, setVolume] = useState(() => Math.round(100 * (m.demo?.volume ?? 0.8)));
  const channel = (part: '303' | 'drum', label: string, value: number, list: number[]) => (
    <label title="The unit's MIDI channel. A change is stored in the unit and stays through power-off.">{label} <select id={`channel-${part}`} value={String(value)} disabled={s.busy} onPointerDown={hand.onPointerDown} onKeyDown={hand.onKeyDown}
      onChange={(e) => { void m.setChannel(part, Number(e.currentTarget.value)); hand.after(e); }}>{list.map((n) => <option key={n} value={String(n)}>{n || 'off'}</option>)}</select></label>
  );
  if (m.state !== 'on') return null;
  return (
    <span class="unit-line">
      {channel('303', '303 ch.', s.ch303, [0, ...CHANNELS])}{channel('drum', 'Drum ch.', s.drum, CHANNELS)}<Tag of="channels" />
      {s.demo && <label>Volume <input id="volume" type="range" min={0} max={100} value={volume} aria-label="Volume of the demo unit" onInput={(e) => { const v = Number(e.currentTarget.value); setVolume(v); if (m.demo) m.demo.volume = v / 100; }} /></label>}
    </span>
  );
}
