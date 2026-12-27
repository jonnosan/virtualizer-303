/** Play: the program, the 303's sound, a keyboard. */
import type { Model } from '../model';
import { DUO_PROGRAM, EMPTY_PATTERN, PICKS, PROGRAMS, USER_PROGRAM } from '../params';
import { Part, type View, useShown } from './bits';
import { Choices, Group } from './controls';
import { Keys } from './Keys';

const ALL = [...PROGRAMS, ...PICKS];
/** The row of programs. */
export function Programs({ m }: { m: Model }) {
  const s = useShown(m, () => ({ pick: m.lab ? -1 : m.pick, stored: !!m.unit?.stored, busy: m.busy, user: m.features.user, duo: m.features.duo, names: ALL.map((p) => m.programName(p.number)).join('\n'), kits: `${m.kitOf(1)} ${m.kitOf(3)}` }));
  const names = s.names.split('\n'), list = ALL.map((p, i) => ({ p, name: names[i] })).filter(({ p }) => (p.number !== USER_PROGRAM || s.user) && (p.number < DUO_PROGRAM || s.duo));
  return (
    <Part title="Program" of="programs" quiet="A change resets the drum controls, the live input and FX mode.">
      <Choices label="Program" look="programs" on={list.findIndex(({ p }) => p.number === s.pick)} list={list} item={({ p, name }) => {
        const own = p.number === USER_PROGRAM, none = own && !s.stored;
        const right = 'kit' in p && p.kit === '606' && !s.duo && m.kitOf(p.number) === '808s' ? 'Small 808 kit' : p.right;
        return {
          'data-program': p.number, disabled: s.busy || none, onClick: () => void m.setProgram(p.number),
          children: <><b>{p.number}</b><strong>{name}</strong>{own ? <span>{none ? 'None stored: Sound code can store one' : 'Your own, stored in the unit'}</span> : <span><i>L</i> {p.left}{right && <><br /><i>R</i> {right}</>}</span>}</>,
        };
      }} />
    </Part>
  );
}

/** What the keys do now. */
export function keysHint(m: Model): string {
  const program = PROGRAMS[m.program], blocked = m.unit?.blocked('303', 'note');
  if (m.pick === 10) return 'The live input plays in place of the oscillators: a key opens it, its pitch does nothing. The sequencer\'s bass pattern chops it.';
  if (m.program === DUO_PROGRAM) return 'No 303 voice here: its channel plays the 808 kit, C2 kick, D2 snare, F#2 and A#2 the hats.';
  if (!program.bass) return 'This program has no 303 voice. Choose program 0, 1 or 3 to play.';
  if (blocked) return blocked;
  const transposes = m.sound?.running && (m.value('bassRandom') || m.value('bassPattern') !== EMPTY_PATTERN);
  if (m.program === USER_PROGRAM && !transposes) return 'Your own program plays. What velocity, accents and the controls do is up to it; it starts as it is stored.';
  if (transposes) return 'The sequencer runs: a held key transposes it (A1 = as written).';
  return 'Overlap two notes to slide. Lower on a key is louder; the marked zone, or Shift, plays an accent.';
}
/** The keyboard at the bottom, where it stays in sight on a window that is high enough. */
export function Dock({ m }: { m: Model }) {
  const hint = useShown(m, () => keysHint(m));
  return <div class="dock"><Keys on={(n, v) => m.noteOn(n, v)} off={(n) => m.noteOff(n)} hint={hint} /></div>;
}

export function Play({ t }: View) {
  const m = t.model;
  return (
    <>
      <h1 class="hide">Play</h1>
      <Programs m={m} />
      <div class="groups">
        <Group m={m} title="Sound" of="sound" look="main" ids={['waveform', { id: 'cutoff', look: 'big' }, { id: 'resonance', look: 'big' }, { id: 'envDepth', look: 'big', label: 'Env. depth' }, { id: 'filterDecay', look: 'big' }, { id: 'ampDecay', look: 'big' }, { id: 'oscLevel', look: 'big', label: 'Into filter' }]} />
        <Group m={m} title="Accent and slide" of="sound" ids={[{ id: 'accentDepth', label: 'Depth' }, { id: 'accentLevel', label: 'Level' }, { id: 'accentCharge', label: 'Build-up' }, { id: 'accentDischarge', label: 'Fall' }, 'slide']} />
        <Group m={m} title="Drive" of="drive" ids={['drive', { id: 'outputLevel', label: 'Output' }]} />
        <Group m={m} title="Delay" of="delay" ids={[{ id: 'delaySync', label: 'Sync' }, { id: 'delayTime', label: 'Time' }, { id: 'delayFeedback', label: 'Feedback' }, { id: 'delayLevel', label: 'Level' }]} />
        <Group m={m} title="Second oscillator" of="osc2" ids={['osc2Wave', 'osc2Semitones', 'osc2Detune', { id: 'osc2Level', label: 'To OUT R' }, { id: 'osc2Mix', label: 'Into filter' }]} />
        <Group m={m} title="Live input" of="liveInput" narrow ids={[{ id: 'inputLevel', label: 'Level' }, 'fxMode']} />
      </div>
      <Dock m={m} />
    </>
  );
}
