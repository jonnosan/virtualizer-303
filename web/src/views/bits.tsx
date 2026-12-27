/** What the views share: what they get, how they follow the model, and small parts. */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { Untested } from 'jtx-panel-kit/app/Untested';
import type { Asking, Question } from 'jtx-panel-kit/core/asking';
import { CLAIMS } from '../claims';
import type { LabCode } from '../code';
import type { Fitting } from '../fitting';
import type { Lab } from '../lab';
import type { Model, Topic } from '../model';
import type { SetupSlots } from '../slots';
import type { StockSide } from '../stockside';

/** Everything that lives longer than a view. */
export interface Things {
  model: Model;
  lab: Lab;
  slots: SetupSlots;
  stock: StockSide;
  asking: Asking;
  code: LabCode;
  fitting: Fitting;
}
export interface View {
  t: Things;
  go(tab: string): void;
}

const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const [x, y] = [Object.entries(a), Object.entries(b)];
  return x.length === y.length && x.every(([k, v]) => Object.is(v, (b as Record<string, unknown>)[k]));
};
const VALUES: readonly Topic[] = ['changed', 'state', 'notice'];
/** What `read` finds in the model, drawn again only when that has changed (compared one level deep). A tab has some thirty controls, and the model tells of a change
 *  up to sixty times a second: so each control follows by itself, and only the one that moved is drawn. */
export function useShown<T>(m: Model, read: () => T, topics: readonly Topic[] = VALUES): T {
  const [, again] = useReducer((n: number) => n + 1, 0);
  const now = read(), last = useRef(now), ask = useRef(read);
  last.current = now;
  ask.current = read;
  useLayoutEffect(() => {
    const look = () => { if (!same(last.current, ask.current())) again(undefined); };
    const offs = topics.map((t) => m.on(t, look));
    look();
    return () => offs.forEach((off) => off());
  }, [m]);
  return now;
}
/** The view as a whole again, whenever one of these is told. */
export function useTold(m: Model, topics: readonly Topic[]) {
  const [, again] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    const offs = topics.map((t) => m.on(t, () => again(undefined)));
    again(undefined);
    return () => offs.forEach((off) => off());
  }, [m]);
}

export const Tag = ({ of }: { of: keyof typeof CLAIMS }) => <Untested of={CLAIMS[of]} />;
export const Out = ({ to, children }: { to: string; children: ComponentChildren }) => <a href={to} target="_blank" rel="noopener noreferrer">{children}</a>;

/** Ask the owner. False also when the unit has gone or changed meanwhile: what was asked was about that one. */
export async function agree({ asking, model }: Pick<Things, 'asking' | 'model'>, q: Omit<Question, 'no'> & { no?: string }): Promise<boolean> {
  const { unit } = model;
  return await asking.ask({ no: 'Cancel', ...q }) && model.unit === unit;
}

/** After a choice made with the pointer a menu lets go of the focus, so that the computer's keys play again. A choice made with the keyboard keeps it. */
export function letsGo() {
  let pointed = false;
  return {
    onPointerDown: () => { pointed = true; },
    onKeyDown: () => { pointed = false; },
    after: (e: Event) => { if (pointed) (e.currentTarget as HTMLElement).blur(); pointed = false; },
  };
}

/** A part of the page: a heading, and beside it what is to be known of all of it. */
export const Part = ({ title, of, why, quiet, class: look = '', extra, children, ...more }: { title: ComponentChildren; of?: keyof typeof CLAIMS; why?: string | null; quiet?: ComponentChildren; class?: string; extra?: ComponentChildren; children: ComponentChildren; [data: `data-${string}`]: string }) => (
  <section class={`part ${look}`} {...more}>
    <h2>{title} {of && <Tag of={of} />}{extra}{why && <span class="reason">{why}</span>}{quiet && <span class="aside">{quiet}</span>}</h2>
    {children}
  </section>
);
/** A text as part of a file name. */
export const fileName = (t: string) => t.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
