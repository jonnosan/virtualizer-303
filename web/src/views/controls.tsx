/** The page's controls: a knob, a row of buttons, a menu; and the ones that belong to a control of the unit. */
import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useMemo, useRef, useState } from 'preact/hooks';
import { stepOf } from 'jtx-panel-kit/view/hands';
import type { CLAIMS } from '../claims';
import type { Model } from '../model';
import { type Param, defaultOf, paramById } from '../params';
import { Part, letsGo, useShown } from './bits';

const SWEEP = 270;                      // degrees from the lowest to the highest value
const TRAVEL = 170;                     // pixels of dragging for the whole range
/** The arc a knob turns through, as a path. */
const ARC = (() => {
  const at = (deg: number, r = 20) => {
    const a = (deg - 90) * Math.PI / 180;
    return `${(24 + r * Math.cos(a)).toFixed(3)} ${(24 + r * Math.sin(a)).toFixed(3)}`;
  };
  return `M${at(-SWEEP / 2)}A20 20 0 1 1 ${at(SWEEP / 2)}`;
})();

let count = 0;
export const useName = () => useMemo(() => `x${++count}`, []);

export interface KnobProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  /** where a double-click or Delete puts it; null: nowhere */
  reset?: number | null;
  /** the middle of a two-sided control */
  centre?: number | null;
  format(v: number): string;
  set(v: number): void;
  help?: string;
  /** a small line under the name: the control change */
  note?: string | null;
  /** it does nothing now */
  off?: boolean;
  /** and why, under it */
  why?: string | null;
  /** how far an LFO moves it each way */
  depth?: number;
  look?: string;
  param?: string;
}
/**
 * A knob. Drag up and down (Shift: fine), arrow keys, Page Up / Down, Home, End; the mouse wheel once it has the focus; double-click or Delete goes back to
 * the start value. (The kit's knobs are part of a drawn panel, and its `drag` has no fine steps.)
 */
export function Knob({ label, value, min = 0, max = 127, reset = null, centre = null, format, set, help, note, off = false, why, depth = 0, look = '', param }: KnobProps) {
  const name = useName(), hand = useRef<{ y: number; exact: number; id: number } | null>(null), own = useRef(value), seen = useRef(value), [, again] = useState(0);
  // Under a hand the unit's word doesn't count. Nor does a value that was there before the last step: keys repeat faster than the page is drawn
  if (!hand.current && value !== seen.current) own.current = value;
  if (!hand.current) seen.current = value;
  const now = own.current;
  const to = (v: number) => {
    const n = Math.max(min, Math.min(max, v));
    if (off || n === own.current) return;
    own.current = n;
    set(n);
    again((x) => x + 1);
  };
  const share = (v: number) => 100 * (v - min) / (max - min);
  const at = share(now), from = centre === null ? 0 : share(centre), lo = share(Math.max(min, now - depth)), hi = share(Math.min(max, now + depth));
  const release = () => {
    if (!hand.current) return;
    hand.current = null;
    seen.current = NaN;
    setTimeout(() => again((x) => x + 1), 100);  // where the unit made something else of it
  };
  return (
    <div class={`ctl knob ${look}${off ? ' off' : ''}`} title={help} data-param={param}>
      <span class="label" id={name}>{label}</span>
      {note && <span class="cc">{note}</span>}
      <div class="dial" role="slider" tabIndex={off ? -1 : 0} aria-labelledby={name} aria-valuemin={min} aria-valuemax={max} aria-valuenow={now} aria-valuetext={format(now)} aria-disabled={off}
        onPointerDown={(e) => {
          if (off || e.button) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          hand.current = { y: e.clientY, exact: own.current, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const h = hand.current;
          if (!h || h.id !== e.pointerId) return;
          h.exact = Math.max(min, Math.min(max, h.exact + (h.y - e.clientY) * (max - min) / TRAVEL * (e.shiftKey ? 0.15 : 1)));
          h.y = e.clientY;
          to(Math.round(h.exact));
        }}
        onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onDblClick={() => reset !== null && to(reset)}
        onWheel={(e) => {
          if (off || document.activeElement !== e.currentTarget) return;
          e.preventDefault();
          to(own.current - Math.sign(e.deltaY) * (e.shiftKey ? 1 : 2));
        }}
        onKeyDown={(e) => {
          if (off || e.ctrlKey || e.altKey || e.metaKey) return;
          const step = stepOf(e.key);
          if (step) to(own.current + step);
          else if (e.key === 'Home') to(min);
          else if (e.key === 'End') to(max);
          else if ((e.key === 'Delete' || e.key === 'Backspace') && reset !== null) to(reset);
          else return;
          e.preventDefault();
        }}>
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <path d={ARC} class="track" />
          {depth > 0 && <path d={ARC} class="mod" pathLength={100} transform="translate(-3.12 -3.12) scale(1.13)" stroke-dasharray={`0 ${lo} ${Math.max(0.5, hi - lo)} 200`} />}
          <path d={ARC} class="fill" pathLength={100} stroke-dasharray={`0 ${Math.min(at, from)} ${Math.abs(at - from)} 200`} />
          <circle cx={24} cy={24} r={14.5} class="cap" />
          <path d="M24 11.5V18" class="pointer" transform={`rotate(${(at / 100 - 0.5) * SWEEP} 24 24)`} />
        </svg>
      </div>
      <span class="value" aria-hidden="true">{format(now)}</span>
      {why && <span class="reason">{why}</span>}
    </div>
  );
}

export interface PickProps {
  label: string;
  options: readonly { label: string; value: number; icon?: ComponentChildren }[];
  /** the index of the one that is on */
  on: number;
  pick(value: number): void;
  /** a double-click on the name */
  reset?(): void;
  help?: string;
  note?: string | null;
  off?: boolean;
  why?: string | null;
  look?: string;
  param?: string;
}
/** A choice as a row of buttons, for a few options. The arrow keys choose. */
export function Pick({ label, options, on, pick, reset, help, note, off = false, why, look = '', param }: PickProps) {
  const name = useName();
  return (
    <div class={`ctl choice ${look}${off ? ' off' : ''}`} title={help} data-param={param}>
      <span class="label" id={name} onDblClick={reset}>{label}</span>
      {note && <span class="cc">{note}</span>}
      <div class="segs" role="radiogroup" aria-labelledby={name} onKeyDown={(e) => {
        const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
        if (!step) return;
        e.preventDefault();
        const all = [...e.currentTarget.children] as HTMLElement[], i = (all.indexOf(document.activeElement as HTMLElement) + step + options.length) % options.length;
        all[i]?.focus();
        pick(options[i].value);
      }}>
        {options.map((o, i) => <button type="button" role="radio" key={o.value} aria-checked={i === on} tabIndex={i === Math.max(0, on) ? 0 : -1} disabled={off} aria-label={o.icon ? o.label : undefined} title={o.icon ? o.label : undefined} onClick={() => pick(o.value)}>{o.icon ?? o.label}</button>)}
      </div>
      {why && <span class="reason">{why}</span>}
    </div>
  );
}
/** A choice from a menu. */
export function Menu({ label, options, on, pick, reset, help, note, off = false, why, look = '', param }: PickProps) {
  const name = useName(), hand = useMemo(letsGo, []);
  return (
    <div class={`ctl choice ${look}${off ? ' off' : ''}`} title={help} data-param={param}>
      <label class="label" for={name} onDblClick={reset}>{label}</label>
      {note && <span class="cc">{note}</span>}
      <select id={name} disabled={off} value={String(options[on]?.value ?? '')} onPointerDown={hand.onPointerDown} onKeyDown={hand.onKeyDown} onChange={(e) => {
        pick(Number(e.currentTarget.value));
        hand.after(e);
      }}>{options.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}</select>
      {why && <span class="reason">{why}</span>}
    </div>
  );
}

/**
 * A row of choices that are made only with Enter, Space or a click: one stop for Tab, and the arrow keys move the focus alone, because a choice is heard at once.
 * @param on the index of the choice that is on; -1: none
 */
export function Choices<T>({ label, look, on, list, item }: { label: string; look: string; on: number; list: readonly T[]; item(x: T, i: number): ButtonHTMLAttributes<HTMLButtonElement> & { [data: `data-${string}`]: string | number } }) {
  const [stop, setStop] = useState<number | null>(null), props = list.map(item), usable = (i: number) => !!props[i] && !props[i].disabled;
  const first = usable(stop ?? on) ? (stop ?? on) : props.findIndex((_, i) => usable(i));
  return (
    <div class={look} role="radiogroup" aria-label={label} onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setStop(null); }} onKeyDown={(e) => {
      const all = [...e.currentTarget.children] as HTMLButtonElement[], can = all.flatMap((b, i) => (b.disabled ? [] : [i])), at = can.indexOf(all.indexOf(e.target as HTMLButtonElement)), n = can.length;
      const next = ({ ArrowRight: (at + 1) % n, ArrowDown: (at + 1) % n, ArrowLeft: (at + n - 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
      if (at < 0 || next === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      setStop(can[next]);
      all[can[next]].focus();
    }}>
      {props.map((p, i) => <button type="button" role="radio" key={i} {...p} aria-checked={i === on} tabIndex={i === first ? 0 : -1} />)}
    </div>
  );
}

const partOf = (p: Param) => (p.channel === 'drum' ? 'drum' : 'bass');
const ccOf = (p: Param) => (p.cc === null ? null : `CC ${p.cc}`);
/**
 * A control of the unit (params.ts): it follows the unit, sends what is done to it, and is dimmed with the reason while the program ignores it.
 * @param said a reason that is already written next to the control, so that it does not say it again
 */
export function Control({ m, id, label, look = '', said = null }: { m: Model; id: string; label?: string; look?: string; said?: string | null }) {
  const p = paramById(id), name = label ?? p.label;
  const { value, why, depth, start } = useShown(m, () => ({ value: m.value(id), why: m.reason(id), depth: m.modulation(id), start: defaultOf(p, m.features) }));
  const help = why ? `${why}\n${p.help}` : [p.help, p.cc === null ? '' : `CC ${p.cc}${p.page ? `, page ${p.page}` : ''}. Double-click: ${p.format(start ?? 0)}.`].filter(Boolean).join('\n');
  const base = { label: name, note: ccOf(p), help, look: `${partOf(p)} ${look}`, param: id, off: !!why, why: why && why !== said ? why : null };
  if (!p.options) return <Knob {...base} value={value} min={p.min} max={p.max} reset={start} centre={p.centre} format={p.format} depth={depth} set={(v) => m.set(id, v)} />;
  const choice = { ...base, options: p.options.map((o) => ({ label: o.label, value: o.from })), on: p.options.findIndex((o) => value >= o.from && value <= o.to), pick: (v: number) => m.set(id, v), reset: () => { if (start !== null) m.set(id, start); } };
  return p.options.length <= 2 ? <Pick {...choice} /> : <Menu {...choice} />;
}

export type Of = string | { id: string; label?: string; look?: string };
/**
 * A part of the page with controls. If the unit takes none of them now, the heading gives the reason that most of them have, and only the others say theirs.
 * @param narrow too narrow for a reason in the heading: the controls say it themselves
 */
export function Group({ m, title, of, ids, look = '', narrow = false }: { m: Model; title: string; of?: keyof typeof CLAIMS; ids: readonly Of[]; look?: string; narrow?: boolean }) {
  const list = ids.map((x) => (typeof x === 'string' ? { id: x } : x));
  const said = useShown(m, () => {
    const reasons = list.map((x) => m.reason(x.id));
    if (narrow || reasons.includes(null)) return null;
    const times = (r: string | null) => reasons.filter((x) => x === r).length;
    const most = reasons.reduce((a, b) => (times(b) > times(a) ? b : a));
    return 2 * times(most) > reasons.length ? most : null;
  });
  return <Part title={title} of={of} why={said} class={`group ${look}`}><div class="controls">{list.map((x) => <Control key={x.id} m={m} said={said} {...x} />)}</div></Part>;
}
