/** A keyboard on the screen, for the mouse, fingers and the computer's keys. Overlapping notes slide, as on any keyboard. Whatever is held is let go of when the
 *  hand goes, the window loses the focus, or the view goes. (The kit's keyboard has two octaves, one velocity and no slide from key to key.) */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { noteName } from '../params';
import { Tag } from './bits';
import { Knob } from './controls';

/** Computer keys by their place, from C up. */
const CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon', 'Quote'];
const PRINTED = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P', ';', '\''];
const BLACK = new Set([1, 3, 6, 8, 10]);
/** From here on a note is accented. */
const ACCENT = 100;
const ACCENT_PLAYED = 115;
/** On a phone's screen one octave: more would be too narrow for a finger. */
const NARROW = '(max-width: 560px)';

/** What is printed on the computer's keys: it differs from country to country. */
export function usePrinted(codes: readonly string[], fallback: readonly string[]) {
  const [printed, setPrinted] = useState(fallback);
  useEffect(() => {
    let here = true;
    const { keyboard } = navigator as unknown as { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } };
    keyboard?.getLayoutMap().then((map) => { if (here) setPrinted(codes.map((c, i) => (map.get(c) ?? fallback[i]).toUpperCase())); }, () => {});
    return () => { here = false; };
  }, []);
  return printed;
}

/** Whether a key press is meant for something else. */
export function typing(e: KeyboardEvent) {
  const t = e.target;
  return e.ctrlKey || e.altKey || e.metaKey || !!document.querySelector('dialog[open]')
    || (t instanceof HTMLElement && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName)
      || (t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(t.type))));
}

/** Where the computer's keys play and how loud: the same on every tab. */
const kept = { home: 36, velocity: 90 };

export interface KeysProps {
  /** false: it did not go out */
  on(note: number, velocity: number): boolean | void;
  off(note: number): void;
  /** a line above the keys */
  hint: string;
  /** whether a loud note is an accent */
  accent?: boolean;
}
export function Keys({ on, off, hint, accent = true }: KeysProps) {
  const [, again] = useReducer((n: number) => n + 1, 0), printed = usePrinted(CODES, PRINTED);
  const narrow = useMemo(() => matchMedia(NARROW), []), octaves = narrow.matches ? 1 : 3;
  /** What holds which note: a computer key's code or a pointer's number. */
  const held = useRef(new Map<string | number, number>()).current, lowest = useRef(24), box = useRef<HTMLDivElement>(null), to = useRef({ on, off });
  to.current = { on, off };
  const { home, velocity } = kept;
  const base = lowest.current = Math.min(home, Math.max(lowest.current, home - 12 * (octaves - 1)));

  const press = (who: string | number, note: number, loud: number) => {
    const before = held.get(who);
    if (before === note || note > 127) return;
    if (to.current.on(note, Math.max(1, Math.min(127, Math.round(loud)))) === false) return;
    held.set(who, note);
    if (before !== undefined && ![...held.values()].includes(before)) to.current.off(before); // after the new note: that is a slide
    again(undefined);
  };
  const release = (who: string | number) => {
    const note = held.get(who);
    if (note === undefined) return;
    held.delete(who);
    if (![...held.values()].includes(note)) to.current.off(note);
    again(undefined);
  };
  const releaseAll = () => { for (const who of [...held.keys()]) release(who); };
  const shift = (by: number) => {
    const next = kept.home + 12 * by;
    if (next < 0 || next > 108) return;
    kept.home = next;
    again(undefined);
  };
  const hands = useRef({ press, release, releaseAll, shift });
  hands.current = { press, release, releaseAll, shift };

  // with the drawing: a note must end as soon as the view goes
  useLayoutEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.repeat || typing(e)) return;
      const h = hands.current;
      if (e.code === 'KeyZ') return h.shift(-1);
      if (e.code === 'KeyX') return h.shift(1);
      const i = CODES.indexOf(e.code);
      if (i < 0) return;
      e.preventDefault();
      h.press(e.code, kept.home + i, e.shiftKey ? ACCENT_PLAYED : kept.velocity);
    };
    const up = (e: KeyboardEvent) => hands.current.release(e.code), all = () => hands.current.releaseAll(), fit = () => { all(); again(undefined); };
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', all);
    narrow.addEventListener('change', fit);
    return () => {
      removeEventListener('keydown', down);
      removeEventListener('keyup', up);
      removeEventListener('blur', all);
      narrow.removeEventListener('change', fit);
      all();
    };
  }, []);

  /** The key under a finger; further down is louder. */
  const under = (e: PointerEvent) => {
    const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.pk');
    if (!key || !box.current?.contains(key)) return null;
    const r = key.getBoundingClientRect();
    return { note: Number(key.dataset.note), loud: e.shiftKey ? ACCENT_PLAYED : 55 + 70 * (e.clientY - r.top) / r.height };
  };
  const sounding = new Set(held.values()), whites = 7 * octaves + 1;
  let white = 0;
  const keys = Array.from({ length: 12 * octaves + 1 }, (_, i) => base + i).filter((n) => n < 128).map((note) => {
    const black = BLACK.has(note % 12), left = 100 * (black ? white - 0.31 : white) / whites;
    if (!black) white++;
    return (
      <div key={note} class={`pk ${black ? 'black' : 'white'}${sounding.has(note) ? ' on' : ''}`} data-note={note} style={{ left: `${left}%`, width: `${100 * (black ? 0.62 : 1) / whites}%` }}>
        <span>{printed[note - home] ?? ''}</span>{note % 12 === 0 && <b>{noteName(note)}</b>}
      </div>
    );
  });
  return (
    <section class={`piano${accent ? '' : ' flat'}`} aria-label="Keyboard">
      <div class="piano-side">
        <div class="stepper"><button type="button" class="small" aria-label="Octave down" onClick={() => shift(-1)}>−</button><output title="The note of the first computer key">{noteName(home)}</output><button type="button" class="small" aria-label="Octave up" onClick={() => shift(1)}>+</button></div>
        <Knob label="Key velocity" min={1} max={127} value={velocity} reset={90} look="little" format={(v) => (v >= ACCENT && accent ? `${v} accent` : String(v))}
          help="For the computer's keys. On the drawn keys the place decides: further down is louder." set={(v) => { kept.velocity = v; again(undefined); }} />
      </div>
      <div class="piano-main">
        <p class="hint" id="keys-hint">{hint} <Tag of="keyboard" /></p>
        <div class="piano-keys" ref={box} role="application" tabIndex={0} aria-label="Keyboard. The computer keys A W S E D F T G Y H U J K play notes, Z and X change the octave, Shift plays accents."
          onPointerDown={(e) => {
            if (e.button) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            const at = under(e);
            if (at) press(e.pointerId, at.note, at.loud);
          }}
          onPointerMove={(e) => {
            if (!held.has(e.pointerId)) return;
            const at = under(e);
            if (at) press(e.pointerId, at.note, at.loud);
          }}
          onPointerUp={(e) => release(e.pointerId)} onPointerCancel={(e) => release(e.pointerId)} onLostPointerCapture={(e) => release(e.pointerId)}>{keys}</div>
      </div>
    </section>
  );
}
