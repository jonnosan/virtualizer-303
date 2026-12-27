# 3.03 user manual

For a Behringer DSP1000P with firmware 3.03. To fit the firmware, see [INSTALL.md](INSTALL.md).

- [What it is](#what-it-is)
- [Quick start](#quick-start)
- [Inputs and outputs](#inputs-and-outputs)
- [The programs](#the-programs)
- [The panel](#the-panel)
- [The pages](#the-pages)
- [Playing the 303](#playing-the-303)
- [Second oscillator](#second-oscillator)
- [Delay](#delay)
- [Live input and FX mode](#live-input-and-fx-mode)
- [The drums](#the-drums)
- [LFOs](#lfos)
- [The sequencer](#the-sequencer)
- [Setups](#setups)
- [A program of your own](#a-program-of-your-own)
- [The web editor](#the-web-editor)
- [MIDI](#midi)
- [CC list: the 303's channel](#cc-list-the-303s-channel)
- [CC list: the drum channel](#cc-list-the-drum-channel)
- [SysEx monitor](#sysex-monitor)
- [Known limits](#known-limits)
- [MIDI implementation chart](#midi-implementation-chart)

Notes are named so that 60 is C4 (some makers call it C3): A1 is note 33, 55 Hz. Programs are numbered from 0, as in the
MIDI message and on the panel.

## What it is

3.03 turns the DSP1000P into a monophonic bass synth in the style of the TB-303, with 606 and 808 style drum kits and a
step sequencer. You play it over MIDI or let the sequencer run. The panel changes the sound, starts and stops the
sequencer and stores setups. The original effects and presets are not in this firmware.

## Quick start

1. Connect OUT L and OUT R to a mixer, and MIDI IN to a keyboard or sequencer. Switch on. The display shows ` 3.`, ` 03`,
   then ` --`.
2. Play low notes (around 28-52) on the 303's MIDI channel. No sound? The display does not show notes, so check the channel
   first: press ENGINE L, press EDIT B until `Ch` shows, turn the wheel.
3. Press EQ LO and turn the wheel: the filter cutoff. EQ HI: the resonance.
4. Play some notes harder (velocity 100 or more): those are accents. Overlap two notes: that is a slide.
5. Press IN/OUT: the sequencer starts (`Go`). Press EFFECT for a random bass line, as often as you like. Hold a key on
   your keyboard to transpose. IN/OUT again stops it (`St`).
6. Press ENGINE L and turn the wheel one step, to 1: the 303 is now on OUT L and a 606 kit on OUT R. Press IN/OUT, then
   VARIATION for random drum patterns.
7. Press STORE twice to keep all this as the power-on sound (`SA`). **This overwrites preset data of the original
   firmware: [back it up first](INSTALL.md#1-back-up-the-unit).**

## Inputs and outputs

| Connector | Use |
|---|---|
| OUT L, OUT R | See [the programs](#the-programs). In programs 0, 1 and 3 the two carry different instruments, so give each its own mixer channel |
| IN L | The live input, program 0 only. Off until you raise its level |
| IN R | Not used |
| MIDI IN | Notes, control changes, program changes, clock, SysEx |
| MIDI OUT | Only the answers to [SysEx monitor](#sysex-monitor) messages. The panel and the sequencer send nothing |
| MIDI THRU | A copy of MIDI IN, made by the hardware |

The operating level switches at the back (+4 dBu / -10 dBV) work as before. They are easy to push in by accident: check
them if one side is quiet.

## The programs

Choose one by Program Change on the 303's channel, or on page `Pr`.

| Number from 0 (panel) | Number from 1 | OUT L | OUT R |
|---|---|---|---|
| 0 | 1 | the full 303: saw or square, drive, delay, live input, FX mode | the second oscillator, a square an octave lower |
| 1 | 2 | 303 voice, saw only | [606 or 808 kit](#606-or-808-in-programs-1-and-3), mono |
| 2 | 3 | 808 kit, left side | 808 kit, right side |
| 3 | 4 | 303 voice, square only | 606 or 808 kit, mono |
| 4 | 5 | max 606 kit (eight voices, drive), left side | the same, right side |
| 5 | 6 | [a program of your own](#a-program-of-your-own), if one is stored | |
| 6 | 7 | [808 kit, mono](#two-kits-program-6), played on the 303's channel | 606 kit, mono, played on the drum channel |
| 7 | 8 | program 1 with the 808 kit: 303 saw | 808 kit, mono |
| 8 | 9 | program 3 with the 808 kit: 303 square | 808 kit, mono |
| 9 | 10 | program 0 as an effect: the live input through filter, drive and delay ([FX mode](#live-input-and-fx-mode)) | |
| 10 | 11 | program 0 with the live input in place of the oscillators: the notes gate it | |

7 to 10 are short cuts to a program with a setting: the page `Pr` shows them also when you get there by `bo`, `Fh` or a CC.
"Program 1" below means 7 too, "program 3" also 8, and "program 0" also 9 and 10.


- Program Changes 11 to 127 (12 to 128) are ignored. So is 5 when no program is stored, and a change to the program that is
  already running.
- A change takes about 20 ms, to program 5 up to 0.19 s, with a click and a short gap. The sequencer runs on.
- The 303's sound settings are kept through a change. 1 and 3 choose the 606 kit, 7 and 8 the 808. Drum controls and pans go back to their defaults, and
  the live input and FX mode are switched off.
- The 303 voice in programs 1 and 3 has the same filter, envelopes, slide and drive as program 0. It has no delay,
  waveform switch, live input or second oscillator, and an accent there does not shorten the filter decay.

At power-on the unit loads setup 0 if one has been saved, otherwise program 0 with the default sound.

## The panel

The keys, to the right of the wheel:

| | | | | |
|---|---|---|---|---|
| EFFECT | ENGINE L | EDIT A | EQ HI | IN/OUT |
| VARIATION | ENGINE R | EDIT B | EQ LO | STORE |

### Keys and their lights

| Key | Does | Works in programs | Its light |
|---|---|---|---|
| EDIT A | previous page | all | not used |
| EDIT B | next page | all | not used |
| EQ LO | the cutoff page `CU` | 0 1 3 | on while that page is on show |
| EQ HI | the resonance page `rE` | 0 1 3 | on while that page is on show |
| ENGINE L | the program page `Pr` | all | on while that page is on show |
| ENGINE R | saw / square. While a setup slot is on show: load it | saw / square: 0. Loading: all | not used |
| IN/OUT | start / stop the sequencer | all | flashes on every beat while it runs |
| EFFECT | a new random bass pattern | 0 1 3 | on while a random bass pattern is selected |
| VARIATION | a new random drum pattern | 1 2 3 4 | on while a random drum pattern is selected |
| STORE | shows setup slot 0. While a slot is on show: save to it | all | on while the slot on show holds a setup |

A key that the running program has no use for shows `no` and does nothing. The lights of EFFECT and VARIATION stay dark in
such a program. EDIT A and EDIT B step over the pages the program does not use and go round at the ends. A press counts
when the key has been down for about 50 ms. Two keys together have no function of their own.

### Display

| Display | Means |
|---|---|
| ` 3.` then ` 03` | power-on: firmware 3.03 |
| ` --` | ready; no key and no wheel step yet |
| two letters | a page's label, for 0.8 s; then its value |
| a number | the page's value. It stays |
| a number with the **left** digit's point lit | the number of a random pattern |
| the **right** digit's point flashing | the beat, while the sequencer runs |
| `P0` to `P7` | setup slot 0-7, which holds a setup |
| `-0` to `-7` | setup slot 0-7, empty |
| one segment going round | the sequencer's steps: see below |

Messages stay for one second, then the page's value comes back:

| Message | Means |
|---|---|
| `Go` | the sequencer has been started |
| `St` | the sequencer has been stopped |
| `SA` | setup saved, and read back correctly |
| `Ld` | setup loaded |
| `no` | nothing done: the key has no use in this program, the slot is empty, or a save failed |

The display follows when MIDI changes the value on show. It does not show notes.

**The steps.** While the sequencer runs and nobody has touched a key or the wheel for about 10 s, the two digits show the 16
steps. One outer segment is lit. It goes clockwise round both digits, one place a step and twice round in a bar; step 1 is at
the top left. The digits' middle bars show the notes, the left one for OUT L, the right one for OUT R:

| Program | Left bar | Right bar |
|---|---|---|
| 0 | the 303 | the same, if the second oscillator's level is above 0 |
| 1, 3 | the 303 | any drum |
| 2, 4 | the kick | any other drum (the real pans are not looked at) |
| 5 | the voice | the same |

A bar lights for half a step, and right through a note that slides. Any key does its work and brings the page back; so
does stopping the sequencer. The first wheel movement only brings the page back.

### Wheel

- Clockwise raises the value, one at a time. Steps less than about 0.12 s apart count four times.
- The wheel acts at once on the value on show, however long it has been there.
- From ` --`, the steps, or a message that a key brought up from one of these, the first movement only shows the page and its
  value and changes nothing. After about 0.3 s the wheel works as usual.
- The program page is stricter, because a turn there switches the program. When the wheel brought it back so, or when it
  appeared by itself (after a program change, after such a message, or when the steps end), it shows its label and ignores the
  wheel until that has rested for half a second.
- Keys always act at once.

### Level ladders

The two ladders do not show levels. While the sequencer runs they show its step, one light at a time: steps 1-8 up the
left ladder, 9-16 up the right one. They are dark when it is stopped, and after a start until step 1 plays.

## The pages

In the order EDIT B goes through them. The default is the value with no setup in slot 0. Program 5 has the pages of program 0.

| Label | Setting | Range | Default | Programs | By MIDI |
|---|---|---|---|---|---|
| `CU` | filter cutoff | 0-127 | 50 | 0 1 3 | CC 70 |
| `rE` | resonance | 0-127 | 60 | 0 1 3 | CC 71 |
| `En` | envelope depth | 0-127 | 70 | 0 1 3 | CC 72 |
| `dE` | filter decay | 0-127 | 60 | 0 1 3 | CC 73 |
| `AC` | accent: how far it opens the filter | 0-127 | 40 | 0 1 3 | CC 83 |
| `dt` | delay time | 0-127 | 70 | 0 | CC 74 |
| `Fb` | delay feedback | 0-127 | 40 | 0 | CC 75 |
| `dL` | delay level | 0-127 | 0 | 0 | CC 86 |
| `UA` | waveform: 0 saw, 1 square | 0-1 | 0 | 0 | CC 76 |
| `SL` | slide time | 0-127 | 60 | 0 1 3 | CC 77 |
| `LE` | oscillator level into the filter | 0-127 | 100 | 0 1 3 | CC 78 |
| `dr` | drive | 0-127 | 8 | 0 1 3 | CC 81 |
| `SU` | second oscillator: 0 saw, 1 square | 0-1 | 1 | 0 | CC 89 |
| `SE` | second oscillator: semitones | -24 to 24 | -12 | 0 | CC 90 |
| `Sd` | second oscillator: detune in cents | -50 to 50 | 0 | 0 | CC 94 |
| `So` | second oscillator: level on OUT R | 0-127 | 26 | 0 | CC 92 |
| `SF` | second oscillator: level into the filter | 0-127 | 0 | 0 | CC 95 |
| `Pr` | program | 0-10; 5 is passed over when no program of your own is stored | 0 | all | Program Change |
| `bP` | bass pattern, 8 = empty; in program 6 the 808 kit's drum pattern | 0-8 | 0 | 0 1 3 6 | CC 102 |
| `dP` | drum pattern, 8 = empty | 0-8 | 0 | 1 2 3 4 6 | CC 103 |
| `bo` | drum box of programs 1 and 3: 0 = 606, 1 = 808 | 0-1 | 0 | 1 3 | CC 119 |
| `dS` | delay tied to the tempo, 0 = free | 0-8 | 0 | 0 | CC 114 |
| `tE` | tempo in BPM | 60-199 | 125 | all | CC 105 |
| `rc` | setup slot | 0-7 | 0 | all | CC 117, 118 |
| `In` | live input level | 0-127 | 0 | 0 | CC 87 |
| `Fh` | FX mode: 0 off, 1 on | 0-1 | 0 | 0 | CC 88 |
| `Ch` | MIDI channel of the 303, 0 = off | 0-16 | as stored | all | |
| `dC` | MIDI channel of the drums | 1-16 | as stored; 10 if never set | all | |

- On `bP` and `dP` a random pattern shows its number, 1-127, with the left digit's point lit. A wheel step from there goes
  back to the built-in patterns.
- `Ch` and `dC` are stored by themselves one second after the last step, or when you leave the page. They stay through
  power-off.
- `rc` stays on show like any page, and **STORE then saves to that slot at once**. Go to another page when you have finished.
- If a program change takes the page on show away, the display goes to `Pr`.
- These settings have a CC but no page: amplitude decay (79), accent level (80), output level (82), accent discharge and
  charge (84, 85), the LFOs (106-113), and all drum controls and pans.

## Playing the 303

**Notes.** The voice plays one note at a time, and the last note wins. When you release it the voice stops, even if you
still hold an older key. All notes 0-127 play. The oscillators are simple ones, so very high notes pick up digital
aliasing; the range the voice is made for is about 24-60 (C1-C4).

**Velocity** sets the loudness, in proportion: velocity 64 is half as loud (-6 dB) as 127.

**Accent.** A velocity of 100 or more is an accent. It opens the filter further (`AC`, CC 83), adds level (CC 80), and in
program 0 shortens the filter decay. The accent builds up: over several accented notes in a row the filter opens further
each time, and it falls back when they stop. CC 85 sets how fast it builds up, CC 84 how fast it falls.

**Slide.** Play a note while the one before is still held. The pitch glides to it, and the envelopes do not start again.
`SL` (CC 77) sets the glide time. At 0 the pitch jumps.

### What the controls do

| Control | At 0 | Default | At 127 |
|---|---|---|---|
| Cutoff (70) | 40 Hz | 50: about 320 Hz | 8 kHz |
| Resonance (71) | none | 60 | the filter rings by itself; that starts at roughly 90, depending on the cutoff |
| Envelope depth (72) | none | 70: about 2.2 octaves | 4 octaves |
| Filter decay (73) | 0.03 s | 60: about 0.3 s | 4 s |
| Slide time (77) | jump | 60: about 0.06 s | 1 s |
| Level into the filter (78) | silent | 100 | drives the filter a little harder |
| Amplitude decay (79) | 0.03 s | 110: about 2.1 s | 4 s |
| Accent level (80) | no extra level | 50: up to x1.4 | up to x2 |
| Drive (81) | **silent** | 8: unity gain | x16, hard clipping |
| Output level (82) | silent | 127 | full |
| Accent depth (83) | none | 40: about 1.3 octaves | 4 octaves |
| Accent discharge (84) | at once | 105: about 0.4 s | 1 s |
| Accent charge (85) | at once | 95: about 0.26 s | 1 s |

Decay and slide times are time constants (the time to fall to 37 %, or to cover 63 % of the way), so the sound lasts
longer than the figure. Envelope and accent add up, to 4 octaves together. Drive comes after the filter and makes the
sound louder: lower the output level as you raise it.

## Second oscillator

Program 0 only. It follows the 303's pitch and slide at a fixed interval. With the default settings it is a square an octave
below, on OUT R only, about as loud as the 303 on OUT L (within 2 dB).

| To | Use |
|---|---|
| set its level on OUT R, by itself | `So`, CC 92; 0 silences it |
| mix it into the 303's filter, so that it comes out of OUT L | `SF`, CC 95. Equal to `LE` it is as loud as the first oscillator |
| set the interval | `SE`, CC 90: -24 to +24 semitones |
| detune it | `Sd`, CC 94: -50 to +50 cents |
| choose saw or square | `SU`, CC 89 |

On OUT R it follows the 303's amplitude envelope and accent level but skips the filter, the drive, the delay and the
output level. At full level it is about 14 dB louder than the 303's default sound, so raise it carefully.

## Delay

Program 0 only, on OUT L, after the drive. It is silent until you raise its level (`dL`, CC 86). The feedback (`Fb`,
CC 75) goes up to 0.9, so it always dies away.

The time (`dt`, CC 74) runs from 5 ms to 1.5 s; the default, 70, is about 116 ms. 0 is no delay.

To tie it to the tempo, use `dS` or CC 114:

| `dS` | CC 114 | Delay time |
|---|---|---|
| 0 | 0-14 | free: `dt` sets it |
| 1 | 15-28 | 1/32 |
| 2 | 29-42 | 1/16 |
| 3 | 43-56 | 1/8 triplet |
| 4 | 57-71 | dotted 1/16 |
| 5 | 72-85 | 1/8 |
| 6 | 86-99 | 1/4 triplet |
| 7 | 100-113 | dotted 1/8 |
| 8 | 114-127 | 1/4 |

It follows the MIDI clock's tempo when there is one, otherwise the internal tempo. While it is tied, `dt` has no effect;
its value is kept and applies again when you set `dS` to 0.

## Live input and FX mode

Program 0 only, IN L only.

- **Input with the voice**: raise `In` (CC 87). The input joins the oscillator ahead of the filter, so you hear it while
  a note is playing, filtered and shaped with it. 64 is -6 dB.
- **FX mode** (`Fh` = 1, or CC 88 at 64 or more): the volume envelope is held open and both oscillators are silent. You
  hear the input alone through filter, drive and delay. Cutoff, resonance and LFOs work on it. Notes and the sequencer
  still trigger the filter envelope and the accent, and while a note sounds its velocity sets the level.

- **Gated input** (program 10): both oscillators are silent and the input takes their place, so the notes shape it as they shape the 303:
  it is heard only while a note sounds, with the filter envelope, the volume decay, accents and velocity. The sequencer's bass
  pattern then chops the input in time. The pitch of a note does nothing. For short stabs turn the volume decay down (CC 79). Program Change 0, `Fh`, CC 88, a setup or any
  other program ends it. Program 10 raises `In` to 127 by itself, as 9 does.

Raise `In` in FX mode too, or there is nothing to hear. With the resonance above about 90 the filter whistles for as long
as FX mode is on. Leave CC 79 alone in FX mode: it lets the volume decay again. A program change turns both the input and
FX mode off. A setup keeps the input level but never FX mode.

## The drums

Drums play on the drum channel (`dC`, 10 unless you change it) in programs 1 to 4 and 6. In program 0 there are none.

### Notes

A dash means that the kit does not have that voice. In programs 1 and 3 the notes are the same [with the 808 kit](#606-or-808-in-programs-1-and-3).

| Note | Name | 606 (programs 1, 3, 6) | 808 (program 2) | Max 606 (program 4) |
|---|---|---|---|---|
| 36 | C2 | kick | kick | kick |
| 37 | C#2 | - | rim shot | - |
| 38 | D2 | snare | snare | snare |
| 39 | D#2 | - | clap | clap |
| 41 | F2 | - | low tom | low tom |
| 42 | F#2 | closed hat | closed hat | closed hat |
| 43 | G2 | - | - | low tom |
| 45 | A2 | - | mid tom | - |
| 46 | A#2 | open hat | open hat | open hat |
| 48 | C3 | - | high tom | high tom |
| 49 | C#3 | - | - | cymbal |
| 51 | D#3 | - | - | cymbal |
| 56 | G#3 | - | cowbell | - |
| 75 | D#5 | - | claves | - |

- **Velocity** has no effect in the 606 kit and in both 808 kits. In the max 606, 112 and up plays an accented hit and anything lower
  a normal one.
- A closed hat cuts an open hat off.
- The 808's toms, claves and rim shot are one voice: each new hit cuts the one before.
- Note-offs are ignored.

### 606 or 808 in programs 1 and 3

Page `bo`, or CC 119 on the 303's channel (0-63 the 606, 64-127 the 808), chooses the sound of the four drums beside the 303.

- The 808 here is a small one: kick, snare, closed and open hat, mono. Its hats are 5 to 12 dB softer than the 606's, like those of
  the full 808 in program 2; CC 28 raises them. Its kick is longer than the 606's and has a steady pitch where the full 808's slides.
- Change it whenever you like, also while the sequencer plays. The drum controls then go back to 64.
- It is the same as choosing program 7 or 8 (the 808) in place of 1 or 3 (the 606), without the gap of a program change.
- The choice is stored in setups. In the other programs it changes nothing.

### Two kits: program 6

The 808 kit is on OUT L and the 606 kit on OUT R, each mono. They are the kits of programs 1 and 3, with a MIDI channel each:

| Kit | Output | Channel | Sequencer pattern | New random pattern |
|---|---|---|---|---|
| 808 | OUT L | the 303's, `Ch` | `bP`, CC 102 | EFFECT, CC 115 |
| 606 | OUT R | the drums', `dC` | `dP`, CC 103 | VARIATION, CC 116 |

- Notes 36, 38, 42 and 46 and CC 20-31 mean the same on both channels, each for its own kit. The other control changes of the 303's channel
  (tempo, start, setups and so on) work as always.
- Both sides play drum patterns from the same list. With the same number on both, the two kits play together.
- With one MIDI channel for both, only the 606 can be played; the sequencer still plays both.
- The LFOs' drum targets move the 606. There are no pans, and page `bo` is not there.

### Drum controls

Control changes on the drum channel. **64 is the original setting** of every one of them.

| Kind | At 0 | At 64 | At 127 |
|---|---|---|---|
| Level | -12 dB | as designed | up to +12 dB, less where the voice reaches its maximum |
| Tune | an octave down | as designed | almost an octave up |
| Decay | a quarter as long | as designed | almost four times as long |

Snare noise, kick pitch drop and drive work like a level. The controls move in steps of two: 64 and 65 are
the same.

**606 or 808, programs 1, 3 and 6**

| Voice | Level | Tune | Decay | Other |
|---|---|---|---|---|
| Kick | 20 | 21 | 22 | |
| Snare | 24 | 25 | 26 | 27 noise; downwards only in the 606 |
| Closed hat | 28, both hats | | 29 | |
| Open hat | 30; downwards only in the 808 | | 31 | |

**808, program 2**

| Voice | Level | Tune | Decay | Other |
|---|---|---|---|---|
| Kick | 20 | 21 | 22 | 23 pitch drop |
| Snare | 24 | 25 | 26 | 27 noise |
| Closed hat | 28, both hats | | 29 | |
| Open hat | 30, downwards only | | 31 | |
| Clap | 46 | 47 tone | 48 | |
| Cowbell | 49 | 50 | 51 | |
| Toms, claves, rim shot | 52 | 53 | 54 | one set for all five |

**Max 606, program 4**

| Voice | Level | Tune | Decay | Other |
|---|---|---|---|---|
| Kick | 20 | 21 | 22 | |
| Snare | 24 | 25 | 26 | 27 noise |
| Closed hat | 28, both hats | | 29 | |
| Open hat | with 28 | | 31 | |
| Low tom | 46 | 47 | 48 | |
| High tom | 49 | 50 | 51 | |
| Cymbal | 55 | | 56 | |
| Clap | 57 | | 59, the tail | |
| Whole kit | | | | 58 drive |

CC 30 and CC 52-54 take effect at the next hit, the others at once. Drum controls and pans are not stored in setups, and
every program change resets them, as does a change of kit in programs 1 and 3. The one exception is a drum decay that an LFO moves, which setups keep: see [LFOs](#lfos).

### Pans

Programs 2 and 4, on the drum channel. 0 is hard left, 64 the centre, 127 hard right. In the centre both sides are at
full level; towards one side the other fades to silence. The defaults are the kit as the drummer sees it.

| CC | Voice | Default | 808 | Max 606 |
|---|---|---|---|---|
| 70 | kick | 64 | yes | no, always in the centre |
| 71 | snare | 52 | yes | yes |
| 72 | low tom | 104 | yes | yes |
| 73 | mid tom | 80 | yes | - |
| 74 | high tom | 40 | yes | yes |
| 75 | both hats | 24 | yes | yes |
| 76 | cymbal | 96 | - | yes |
| 77 | clap | 76 | yes | yes |
| 78 | cowbell | 88 | yes | - |
| 79 | claves | 36 | yes | - |
| 80 | rim shot | 48 | yes | - |

In the 808 the pans of the toms, claves and rim shot (72, 73, 74, 79, 80) take effect at that drum's next hit.

## LFOs

There are two, set by CC on the 303's channel. They have no panel page. Both are off (depth 0) by default.

| Control | LFO 1 | LFO 2 | Default |
|---|---|---|---|
| Shape | CC 106 | CC 110 | 0, triangle |
| Speed | CC 107 | CC 111 | 48, about 1 Hz |
| Depth | CC 108 | CC 112 | 0, off |
| Target | CC 109 | CC 113 | 0, cutoff |

| Shape value | Shape |
|---|---|
| 0-25 | triangle |
| 26-51 | saw up |
| 52-76 | saw down |
| 77-102 | square |
| 103-127 | random, a new value every cycle |

| Speed value | Speed |
|---|---|
| 0-95 | free: 0.05 Hz (0), 0.23 Hz (24), 1 Hz (48), 4.7 Hz (72), 20 Hz (95) |
| 96-99 | one cycle in 8 bars |
| 100-103 | 4 bars |
| 104-107 | 2 bars |
| 108-111 | 1 bar |
| 112-115 | half a bar |
| 116-119 | a beat |
| 120-123 | an 8th |
| 124-127 | a 16th |

| Target value | Target | Programs |
|---|---|---|
| 0-9 | cutoff | 0 1 3 |
| 10-18 | resonance | 0 1 3 |
| 19-27 | envelope depth | 0 1 3 |
| 28-36 | filter decay | 0 1 3 |
| 37-45 | drive | 0 1 3 |
| 46-54 | delay time, when it is not tied to the tempo | 0 |
| 55-63 | delay level | 0 |
| 64-73 | kick decay | 1 2 3 4 |
| 74-82 | snare decay | 1 2 3 4 |
| 83-91 | closed hat decay | 1 2 3 4 |
| 92-100 | open hat decay | 1 2 3 4 |
| 101-109 | clap decay (808), low tom decay (max 606) | 2 4 |
| 110-118 | cowbell decay (808), high tom decay (max 606) | 2 4 |
| 119-127 | decay of the 808's toms, claves and rim shot | 2 |

- The LFO moves the target around the value last set by CC or wheel, by up to the depth in each direction, and stops at 0
  and 127. The display keeps showing the value you set.
- For a drum decay, choose the target first and then set that drum's decay CC: choosing the target starts it from 64.
- That drum decay is kept with the LFO and stored in setups. A program change sets it back to 64, like every other drum
  control.
- Setting the depth to 0, or choosing another target, puts the old target back to its own value.
- Synced speeds follow MIDI clock when it is running, otherwise the internal tempo. The cycle does not line up with
  step 1.

## The sequencer

One bar of 16 steps of a 16th each, repeated. It plays the bass pattern and, in programs 1 to 4, the drum pattern. In the
drum programs 2 and 4 the bass is silent. [Program 6](#two-kits-program-6) plays two drum patterns.

| To | On the panel | By MIDI, 303's channel |
|---|---|---|
| start and stop | IN/OUT | CC 104 (64 and up starts, below stops), or MIDI Start, Stop, Continue |
| set the tempo | `tE` | CC 105, or MIDI clock |
| choose a bass pattern | `bP` | CC 102, 0-7, 8 = [empty](#the-empty-pattern) |
| choose a drum pattern | `dP` | CC 103, 0-7, 8 = [empty](#the-empty-pattern) |
| get a random bass pattern | EFFECT | CC 115, 1-127 |
| get a random drum pattern | VARIATION | CC 116, 1-127 |
| transpose the bass | | hold a key: A1 (33) is no change, A2 (45) an octave up |

- The patterns are fixed; there is no pattern editor.
- IN/OUT, CC 104 and MIDI Start always begin at step 1.
- A new pattern takes effect from the next step and keeps the place in the bar.
- While the sequencer runs, keys on the 303's channel transpose the bass instead of playing. The last key pressed counts,
  until you release it. Notes on the drum channel play along as usual. With the empty bass pattern the keys play.

### Bass patterns

`!` = accent, `~` = slides into the next note, `-` = rest.

| Pattern | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | A1 | - | A1 | A2! | - | C2~ | D2 | - | A1 | - | E2! | - | G1 | - | A1~ | A2 |
| 1 | A1 | A1 | A2 | A1! | C2 | A1 | A2! | A1 | A1 | G1~ | A1 | E2! | A1 | A2~ | G2 | E2 |
| 2 | A1! | - | - | A1 | - | - | A2~ | A1 | - | A1! | - | - | C2~ | D2 | - | E2 |
| 3 | A1~ | A2~ | A1 | - | A1! | - | G1~ | A1 | - | C2 | - | A1! | - | E2~ | D2 | C2 |
| 4 | A1 | - | A2 | - | A1 | - | A2 | - | G1 | - | G2 | - | E1! | - | E2~ | G2 |
| 5 | A1! | A1 | A1 | A2~ | A1 | A1 | C3! | A1 | A1 | A2 | A1! | A1 | G2~ | E2 | D2 | C2 |
| 6 | E2~ | E2 | - | A1! | - | A1 | A2! | - | D2~ | C2 | - | A1 | - | G1! | A1~ | A2 |
| 7 | A1 | - | - | - | A1! | - | - | - | C2 | - | - | - | G1~ | A1 | E2! | - |

### Drum patterns

K = kick, S = snare, c = closed hat, o = open hat, P = clap, which only the max 606 plays, `-` = nothing. In the max 606 the hits on steps 1, 5, 9 and 13 are
accented.

| Pattern | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | Kc | - | c | - | KSc | - | co | - | Kc | - | c | - | KSc | - | co | - |
| 1 | Kc | c | o | c | KScP | c | o | c | Kc | c | o | c | KScP | c | o | c |
| 2 | Kc | - | c | - | Sc | - | Kc | - | Kc | - | c | - | Sc | - | c | - |
| 3 | K | - | c | - | KP | - | c | - | K | - | c | - | KP | - | c | - |
| 4 | Kc | - | c | c | Sc | - | c | c | c | - | Kc | c | Sc | - | c | Sc |
| 5 | Kc | c | c | Kc | Sc | c | Kc | c | c | c | Kc | c | Sc | Kc | o | c |
| 6 | Kc | - | Kc | - | Sc | - | c | - | c | - | Kc | K | Sc | - | c | - |
| 7 | Ko | - | o | - | KSo | - | o | S | Ko | S | o | - | KSo | - | KSo | S |

### The empty pattern

Pattern 8, on `bP` and `dP`, has no notes. The bass and the drums each have it, so one can play without the other.

With both empty the unit ignores a sequencer that sends MIDI Start: its own sequencer runs without a sound, the delay and the LFOs
still follow the clock, and keys on the 303's channel play notes as if it were stopped. To have it so from power-on, choose 8 on both
pages and save setup 0: STORE, STORE.

### Random patterns

A number from 1 to 127 always gives the same pattern, so one you like can be called up again by CC 115 or 116, and setups
keep it.

- Bass patterns use A minor pentatonic around A1, with rests, accents and slides, and start with an accented A1.
- Drum patterns have a kick on step 1, kicks mostly on the beats, snares mostly on steps 5 and 13, and hats.
- CC 115 or 116 at 0, any CC 102 or 103, or a wheel step on `bP` or `dP` goes back to the built-in patterns. (At 0 they leave
  the [empty pattern](#the-empty-pattern) as it is.)

### Tempo and clock

- **Internal tempo**: 60-199 BPM on the panel, 60-240 by CC 105 (BPM = 60 + 180 x value / 127). Each 16th is a whole
  number of milliseconds, so the tempo is rounded a little. Useful values: 28 = 100 BPM, 42 = 120, 46 = 125, 57 = 140,
  71 = 161.
- **Above 199 BPM**, from CC 105 or a MIDI clock, `tE` shows 199. A clockwise wheel step then changes nothing; a step
  back goes to about 198.
- **MIDI clock** takes over whenever it arrives. The unit takes the clock's tempo over (60 to 300 BPM) and keeps it for the
  internal tempo and the tied delay. If the clock stops while the sequencer runs, the sequencer goes on by itself after a
  quarter of a second.
- **IN/OUT or CC 104 while a clock runs**: step 1 plays on the clock's next 16th, counted from the last MIDI Start, or from
  the first clock. Without a clock it plays at once.
- **MIDI Start**: step 1 plays on the first clock after it. **Continue** goes on from where the sequencer stopped. If no
  clock follows within a quarter of a second, the internal tempo is used. **Stop** stops.
- Clock, Start, Stop and Continue are followed whatever the MIDI channels are. To play nothing at a Start, choose the
  [empty pattern](#the-empty-pattern).

## Setups

There are eight, 0 to 7, and they stay through power-off. **Slot 0 is the power-on sound.**

| Stored | Not stored |
|---|---|
| the program, and the kit of programs 1 and 3 | the MIDI channels (stored by themselves) |
| all 303 settings (CC 70-86) | drum controls and pans, except a drum decay that an LFO moves |
| the second oscillator and the live input level | FX mode |
| delay sync, tempo | whether the sequencer runs |
| bass and drum pattern, built-in or random | held notes |
| both LFOs | |

| To | Do |
|---|---|
| save as the power-on sound | STORE (`P0` or `-0` shows), STORE again: `SA` |
| save to another slot | STORE, turn to the slot, STORE: `SA` |
| load | STORE, turn to the slot, ENGINE R: `Ld` |
| save or load by MIDI | CC 117 saves, CC 118 loads; the value is the slot |
| start with the default sound in spite of slot 0 | hold any key while switching on. That press does nothing else. Save to slot 0 afterwards to replace what is there |

- STORE and ENGINE R save and load only while a slot number is on show, and then however long it has been there. From another
  page, a message or the steps, STORE shows slot 0 first.
- A save overwrites the slot without asking. There is no way to clear a slot from the panel.
- The sequencer runs on through a save, and through a load of a setup with the same program. If the program differs, there
  is the short gap of a program change.
- Loading a setup with the same program leaves the drum controls and pans as they are. Another program, or the other kit in
  programs 1 and 3, sets them to their defaults.
- A setup saved in program 9 or 10 brings back program 0 with the live input up, but with the oscillators and without FX mode.
- A setup may name program 5. It then brings that program back **as it is stored**: the panel's values are kept in the setup and
  shown, but not sent to the program. If no good program is stored any more, program 0 is loaded instead, with the setup's values.
- Each slot is checked when it is loaded. One that is damaged, or was cut short by a power loss, counts as empty.
- The setups use memory where the original firmware keeps its presets: see
  [INSTALL.md](INSTALL.md#1-back-up-the-unit).

## A program of your own

The unit can hold one more DSP program, which a computer sends to it over MIDI. It is then program 5: Program Change 5
(counted from 0), page `Pr`, and setups can name it. Without one, `Pr` passes 5 over and Program Change 5 is ignored. Tested on
a real unit with one program and three sets of values.

- It comes as it was stored: the firmware does not send the panel's values to it. Until you turn a page's wheel or send a CC,
  the panel shows the values from before.
- From then on notes, slides, accents, control changes, pages, LFOs and the sequencer's bass write what they write in program
  0, as far as the program reads it. What each does is up to the program. The drum channel does nothing.
- **What it does not read is not written.** On the chip a write to a coefficient that the program never reads gets stuck and spoils the
  next one. So the unit looks through the instructions when it loads the program and leaves such writes out. It counts `c(xx)`, and `c*`
  after an `lcak`, up to the first branch. A coefficient read only behind a branch, or through a pointer set in another way, counts as
  not read: its control then does nothing. So does `c*` in or after an `rptk`, until the next `lcak`: write repeated reads out one by one,
  or add an `lacc c(xx)` for each slot.
- A delay tied to the tempo (`dS`) writes the delay time when the tempo changes. Set `dS` to 0 if the program uses that
  coefficient for something else.
- A tweaked sound is not stored back. To change what is stored, send the program again.
- **Switching to it takes up to 0.19 s**, longer than to the others, because the unit's memory is slow. MIDI that arrives
  meanwhile waits, up to 63 bytes, and is played after it; if more comes, [some is lost](#known-limits). A running sequencer keeps its place in the
  bar with MIDI clock, but one or two steps are not heard; on the internal tempo
  the steps due meanwhile follow right after it.
- **Storing one disturbs the timing of a running sequencer**, heard on a real unit: every four bytes keep the firmware busy for
  up to 45 ms, and a whole program is about 150 such writes. Stop the sequencer first if it matters. It is right again afterwards.
- **It is stored over preset data of the original firmware**: [back that up first](INSTALL.md#1-back-up-the-unit).
- A wrong DSP program can make loud noise. Turn your monitors down.

### How it is stored

In the EEPROM from 0x180 to at most 0x3E7, 616 bytes. The bytes at 0x3E8 and after it are settings: never write past 0x3E7.

| Byte | Content |
|---|---|
| 0, 1 | `50 35` ("P5") |
| 2 | `01`, the format's version |
| 3 | n, the number of instructions, 1-200 |
| 4 | m, the number of coefficients, 0-119 |
| 5 | `00` |
| 6-13 | a name, 8 ASCII characters filled up with spaces. The unit does not use it |
| 14 on | n x 3 bytes: the instructions, high byte first |
| then | m x 5 bytes: the slot (00-FE), then its 32-bit value, high byte first |
| last two | s1 and s2, the check sums |

- 3n + 5m is at most 600.
- The two set-up words ST0 and ST1 are **not** stored. The unit sends the usual ones, `0288A2` and `000020`, and fills the
  instructions up to 256 with zero words.
- Every slot from 00 to FE that is not listed is set to 0, so leave out those that are 0.
- **The sums** go over all bytes before them. Start with s1 = s2 = 0; for each byte s1 = (s1 + byte) mod 256, then
  s2 = (s2 + s1) mod 256.
- How to write a program, and how it must end, is in [SOURCE.md](SOURCE.md#writing-for-the-tms57002). Without that ending it still plays,
  but ops 01 and 02 of the SysEx monitor refuse to read or write its coefficients.

At power-on, after every poke to this region, and once more while it loads, the unit checks "P5", the version, the numbers n and m
with their limit, and the two sums. A program that fails counts as none. It does not check the rest: byte 5, the name, the slot
numbers and the instructions are the sender's to get right. (Slot FF is the one op 01 uses to read coefficients. A value stored for
it is not used.)

### Sending it

With op 02 of the [SysEx monitor](#sysex-monitor), space 2, up to 4 bytes a message. Wait for each answer.

1. Write `00` to 0x180. From here on no program is stored.
2. Write the bytes from 0x184 to the end.
3. Write the first four bytes. The answer to this one can take 0.25 s, because the unit checks the whole program.
4. Program Change 5. (If program 5 was running, it goes on with the old one until then.)

If the transfer breaks off, there is no program 5 until you send it again. Writing `00` to 0x180 removes one. To read what
is stored, use op 01. The Sound code tab of the [web editor](#the-web-editor) does all this. `tests/user_program.py` makes the bytes and the messages, and is short enough to copy into a web page.

### A worked example

A plain saw: 17 instructions, one coefficient, 72 bytes. The program adds the note's increment `c(10)` to a phase `c(12)`,
multiplies by the velocity `c(11)` and by the output level `c(2C)` (CC 82), and sends that to both outputs.

| Address | Bytes | What |
|---|---|---|
| 0x180 | `50 35 01 11 01 00` | "P5", version 1, 17 instructions, 1 coefficient, 0 |
| 0x186 | `53 41 57 20 20 20 20 20` | the name "SAW" |
| 0x18E | `01 E0 00` | `raom` |
| 0x191 | `48 05 12` | `lacc c(12)` |
| 0x194 | `10 05 10` | `add c(10),a` |
| 0x197 | `00 0D 12` | `sacc c(12)` |
| 0x19A | `88 05 11` | `mpy c(11),a` |
| 0x19D | `00 00 00` | `nop` |
| 0x1A0 | `18 05 16` | `add c(16),m` |
| 0x1A3 | `88 05 2C` | `mpy c(2c),a` |
| 0x1A6 | `00 00 00` | `nop` |
| 0x1A9 | `00 00 00` | `nop` |
| 0x1AC | `01 00 00` | `domh so0_l` |
| 0x1AF | `01 08 00` | `domh so0_r` |
| 0x1B2 | `FF 80 10` | `bioz 10` |
| 0x1B5 | `48 05 FF` | `lacc c(ff)` |
| 0x1B8 | `00 40 00` | `lcaa` |
| 0x1BB | `01 88 00` | `lpc c*` |
| 0x1BE | `FC 40 00` | `idle` |
| 0x1C1 | `2C 40 00 00 00` | slot 2C = 0x40000000, a half |
| 0x1C6 | `87 1F` | s1, s2 |

| Message | Does |
|---|---|
| `F0 00 20 32 7F 07 48 02 02 00 03 00 00 00 F7` | step 1: `00` to 0x180 |
| `F0 00 20 32 7F 07 48 02 02 04 03 00 00 01 00 53 41 F7` | step 2, the first poke: `01 00 53 41` to 0x184 |
| `F0 00 20 32 7F 07 48 02 02 00 03 00 00 50 35 01 11 F7` | step 3: `50 35 01 11` to 0x180 |

Between the last two come the other pokes, 4 bytes at a time.

## The web editor

<https://vp303.jamtronix.com> controls the unit from a browser: every sound control with its value in Hz, ms or dB, the drums, the
sequencer, the LFOs (which have no panel page), the setups and a copy of the front panel. It can save setups as files on your computer
and put them back.

1. Use Chrome or Edge on a computer. Other browsers may have no Web MIDI.
2. Connect MIDI both ways: the unit's MIDI OUT to the interface's input, its MIDI IN to the interface's output.
3. Open the page, press "Connect my DSP1000P", allow MIDI devices, and choose both ports if the page asks. It finds the unit whatever its
   MIDI channel is, and next time it uses the same ports.

"Start the demo unit" does the same with an emulated unit, with sound and without any hardware. The page's Help tab has the rest.

While it is connected the page asks the unit for its display many times a second. If a sequencer needs the whole MIDI line, disconnect
the page.

## MIDI

### Channels

| Part | Page | Range | Receives |
|---|---|---|---|
| The 303 | `Ch` | 1-16, 0 = off | notes, control changes, program changes; also the sequencer, setup and LFO controls for every program |
| The drums | `dC` | 1-16 | notes and control changes, in programs 1-4 and 6 |

- There is no omni mode.
- With `Ch` at 0 the drums still play, and clock and SysEx still work.
- **Use two different channels.** If they are the same, the drums take all notes and control changes in programs 1-4, and
  only program changes still get through to the rest.
- Two stored switches have no page: control change receive (EEPROM 0x3EB, bit 0; it applies to both channels) and program change
  receive (0x3EA, bit 0). The first start turns both on ([what it does](INSTALL.md#what-the-first-start-does)).

### Not received

These are ignored: pitch bend, channel and polyphonic aftertouch, RPN and NRPN, 14-bit controllers, Bank Select, mod wheel,
volume, pan (CC 10), expression, sustain pedal, All Sound Off (120), Reset All Controllers (121), the mode messages
(124-127), Song Position, Song Select, MTC, Active Sensing and System Reset.

## CC list: the 303's channel

Settings are remembered even in programs that do not use them, except CC 87 and 88. Program 5 takes everything program 0 takes.

| CC | Name | Values | Default | Programs | Panel |
|---|---|---|---|---|---|
| 0-69 | nothing | | | | |
| 70 | Cutoff | 40 Hz to 8 kHz | 50 | 0 1 3 | `CU` |
| 71 | Resonance | rings by itself from about 90 | 60 | 0 1 3 | `rE` |
| 72 | Envelope depth | 0 to 4 octaves | 70 | 0 1 3 | `En` |
| 73 | Filter decay | 0.03 to 4 s | 60 | 0 1 3 | `dE` |
| 74 | Delay time | 5 ms to 1.5 s; no effect while tied to the tempo | 70 | 0 | `dt` |
| 75 | Delay feedback | 0 to 0.9 | 40 | 0 | `Fb` |
| 76 | Waveform | **0 saw, 1-127 square** | 0 | 0 | `UA` |
| 77 | Slide time | 0 jump, then 5 ms to 1 s | 60 | 0 1 3 | `SL` |
| 78 | Oscillator level into the filter | 0 silent | 100 | 0 1 3 | `LE` |
| 79 | Amplitude decay | 0.03 to 4 s | 110 | 0 1 3 | |
| 80 | Accent level | x1 to x2 | 50 | 0 1 3 | |
| 81 | Drive | 0 silent, 8 unity, 127 x16 | 8 | 0 1 3 | `dr` |
| 82 | Output level (OUT L) | 0 silent | 127 | 0 1 3 | |
| 83 | Accent depth on the filter | 0 to 4 octaves | 40 | 0 1 3 | `AC` |
| 84 | Accent discharge time | 0 at once, then 5 ms to 1 s | 105 | 0 1 3 | |
| 85 | Accent charge time | 0 at once, then 5 ms to 1 s | 95 | 0 1 3 | |
| 86 | Delay level | 0 off | 0 | 0 | `dL` |
| 87 | Live input level | 0 off, 64 = -6 dB; a program change sets it to 0 | 0 | 0 | `In` |
| 88 | FX mode | 0-63 off, 64-127 on; a program change turns it off | off | 0 | `Fh` |
| 89 | Second oscillator: wave | 0-63 saw, 64-127 square | square | 0 | `SU` |
| 90 | Second oscillator: semitones | 40-88 = -24 to +24, 64 = 0; outside that the end value | 52 (-12) | 0 | `SE` |
| 91 | nothing | | | | |
| 92 | Second oscillator: level on OUT R | 0 off | 26 | 0 | `So` |
| 93 | nothing | | | | |
| 94 | Second oscillator: detune | 14-114 = -50 to +50 cents, 64 = 0; outside that the end value | 64 | 0 | `Sd` |
| 95 | Second oscillator: level into the filter | 0 off | 0 | 0 | `SF` |
| 96-101 | nothing | | | | |
| 102 | Bass pattern; in program 6 the 808's drum pattern | 0-7; 8 is empty; from 9 they start over (9 = 1, 16 = 0) | 0 | 0 1 3 6 | `bP` |
| 103 | Drum pattern | 0-7; 8 is empty; from 9 they start over (9 = 1, 16 = 0) | 0 | 1 2 3 4 6 | `dP` |
| 104 | Sequencer start / stop | 64-127 start from step 1, 0-63 stop | stopped | all | IN/OUT |
| 105 | Tempo | 60 to 240 BPM | 46 (125 BPM) | all | `tE` |
| 106 | LFO 1 shape | [table](#lfos) | 0 | all | |
| 107 | LFO 1 speed | [table](#lfos) | 48 | all | |
| 108 | LFO 1 depth | 0 off | 0 | all | |
| 109 | LFO 1 target | [table](#lfos) | 0 | all | |
| 110 | LFO 2 shape | as LFO 1 | 0 | all | |
| 111 | LFO 2 speed | as LFO 1 | 48 | all | |
| 112 | LFO 2 depth | 0 off | 0 | all | |
| 113 | LFO 2 target | as LFO 1 | 0 | all | |
| 114 | Delay tied to the tempo | [table](#delay) | 0 (free) | 0 | `dS` |
| 115 | Random bass pattern; in program 6 a drum pattern for the 808 | 1-127 its number, 0 built-in | 0 | 0 1 3 6 | EFFECT |
| 116 | Random drum pattern | 1-127 its number, 0 built-in | 0 | 1 2 3 4 6 | VARIATION |
| 117 | Save a setup | slot 0-7; higher values start over at 8. **Overwrites the slot** | | all | `rc` |
| 118 | Load a setup | slot 0-7; higher values start over at 8 | | all | `rc` |
| 119 | Kit of programs 1 and 3 | 0-63 606, 64-127 808 | 606 | 1 3 | `bo` |
| 120-122 | nothing | | | | |
| 123 | All Notes Off | any value; does not stop the sequencer | | all | |
| 124-127 | nothing | | | | |

Keep controllers sent by other gear in mind: a stray CC 117 overwrites a setup.

## CC list: the drum channel

In programs 0 and 5 the drum channel does nothing. In program 6 the 303's channel takes CC 20-31 too, for the 808. Every default below comes back at each program change, and in programs 1 and 3 at
each change of kit.

| CC | 606 or 808 (programs 1, 3, 6) | 808 (program 2) | Max 606 (program 4) | Default |
|---|---|---|---|---|
| 0-19 | nothing | nothing | nothing | |
| 20 | kick level | kick level | kick level | 64 |
| 21 | kick tune | kick tune | kick tune | 64 |
| 22 | kick decay | kick decay | kick decay | 64 |
| 23 | nothing | kick pitch drop | nothing | 64 |
| 24 | snare level | snare level | snare level | 64 |
| 25 | snare tune | snare tune | snare tune | 64 |
| 26 | snare decay | snare decay | snare decay | 64 |
| 27 | snare noise | snare noise | snare noise | 64 |
| 28 | level of both hats | level of both hats | level of both hats | 64 |
| 29 | closed hat decay | closed hat decay | closed hat decay | 64 |
| 30 | open hat level | open hat level | nothing | 64 |
| 31 | open hat decay | open hat decay | open hat decay | 64 |
| 32-45 | nothing | nothing | nothing | |
| 46 | nothing | clap level | low tom level | 64 |
| 47 | nothing | clap tone | low tom tune | 64 |
| 48 | nothing | clap decay | low tom decay | 64 |
| 49 | nothing | cowbell level | high tom level | 64 |
| 50 | nothing | cowbell tune | high tom tune | 64 |
| 51 | nothing | cowbell decay | high tom decay | 64 |
| 52 | nothing | level of toms, claves, rim shot | nothing | 64 |
| 53 | nothing | tune of toms, claves, rim shot | nothing | 64 |
| 54 | nothing | decay of toms, claves, rim shot | nothing | 64 |
| 55 | nothing | nothing | cymbal level | 64 |
| 56 | nothing | nothing | cymbal decay | 64 |
| 57 | nothing | nothing | clap level | 64 |
| 58 | nothing | nothing | drive | 64 |
| 59 | nothing | nothing | clap decay | 64 |
| 60-69 | nothing | nothing | nothing | |
| 70 | nothing | kick pan | nothing | 64 |
| 71 | nothing | snare pan | snare pan | 52 |
| 72 | nothing | low tom pan | low tom pan | 104 |
| 73 | nothing | mid tom pan | nothing | 80 |
| 74 | nothing | high tom pan | high tom pan | 40 |
| 75 | nothing | pan of both hats | pan of both hats | 24 |
| 76 | nothing | nothing | cymbal pan | 96 |
| 77 | nothing | clap pan | clap pan | 76 |
| 78 | nothing | cowbell pan | nothing | 88 |
| 79 | nothing | claves pan | nothing | 36 |
| 80 | nothing | rim shot pan | nothing | 48 |
| 81-127 | nothing | nothing | nothing | |

CC 20-59 run from 0 to 127 with 64 as the original setting; what the ends mean is under [Drum controls](#drum-controls). CC
70-80 run from 0 (left) to 127 (right).

## SysEx monitor

For developers. The unit answers these messages on MIDI OUT, whatever the MIDI channel settings are.

> **Warning.** Poke, call and program load change the running firmware's memory, the stored settings or the DSP without
> checking whether what you ask for is sensible. A wrong value can hang the unit, make loud noise, or overwrite setups and
> settings. A hang goes away when you switch the unit off and on; bytes written to the EEPROM stay. Turn your monitors down
> first.

Request:

`F0 00 20 32 dd 07 48 op args... F7`

Reply (`op+40` is the op plus 40 hex):

`F0 00 20 32 ch 07 08 op+40 data... F7`

- `dd` is the device byte. 7F always reaches the unit. (So does any value of 20-3F or 60-7F; otherwise the low four bits
  must be the 303's channel - 1.)
- `ch` is the 303's channel - 1, or 0F when that channel is 0 (off), the same as for channel 16.
- All numbers in the messages are hexadecimal. A frame may have at most 17 bytes between F0 and F7; longer ones are ignored.
- A refused request (unknown op, missing or bad arguments) is answered with `7F op`.
- Send one request at a time and wait for its answer. Counted from the first byte of the request to the last of the reply,
  in the emulator: about 10 ms for short requests, 25 ms for op 08 (0.2 s in program 5), 45 ms for a 4-byte EEPROM poke (0.2 s if it completes a stored program), 55 ms for a 64-byte
  peek, 85 ms for a 64-byte peek of the EEPROM, and 220 ms for op 05 with a whole program (258 words). Allow some more in a
  time-out.

| Op | Request arguments | Reply | Does |
|---|---|---|---|
| 00 ping | | `40 03 03 05 0F` | version 3.03; the fourth byte is the build number, the last one [what it has](#what-the-firmware-has) |
| 01 peek | `sp a0 a1 a2 n` | `41 sp a0 a1 a2 n`, then 2n nibbles, high one first | reads n bytes, up to 40 hex (64) |
| 02 poke | `sp a0 a1 a2 hi d0..d3` | `42 sp a0 a1 a2 sum` | writes 1-4 bytes. `sum` = sum of the bytes read back, low 7 bits |
| 03 call | `a0 a1 a2 hi A B` | `43 hi A B` | calls the 8051 code at the address with registers A and B, and returns them |
| 05 program load | `a0 a1 a2 nlo nhi` | `45 a0 a1 a2` | loads nlo + 128 x nhi DSP words of three bytes from the EEPROM; returns the address after them. Then as [after 0B](#loading-a-dsp-program-by-sysex) |
| 06 note | `k n g` | `46 k n g` | writes note n's pitch to coefficient k, and gate g (0 = off) to k + 1. k is 10 (hex), the 303 voice's; any other is refused. Refused too in programs 2 and 4, which have no 303 voice |
| 08 sound reload | | `48` | loads the running program again with the whole power-on default sound: the 303's settings, second oscillator, live input, FX mode, delay sync, LFOs, tempo, patterns, the 606 kit, drum controls and pans. The program stays, and so does a running sequencer |
| 09 load begin | | `49` | begins a DSP program straight from SysEx: see [below](#loading-a-dsp-program-by-sysex) |
| 0A load data | `i hi d0..d5` | `4A i` | the next two words of it. The reply names the frame that comes next |
| 0B load end | | `4B` | ends it: the program runs |

- **Addresses** are `a0` + 128 x `a1` + 16384 x `a2`.
- **Data bytes** in a poke are sent as their low 7 bits. Their top bits go in `hi`: bit 0 for the first byte, bit 1 for the
  second, and so on. In a call, bit 0 of `hi` is A's top bit and bit 1 is B's.

| Space `sp` | Is | Addresses (hex) |
|---|---|---|
| 0 | the 8051's internal RAM | 00-FF |
| 1 | program memory, read only | 0000-7FFF |
| 2 | EEPROM | 000-3FF |
| 3 | DSP coefficients | 4 x word + byte, high byte first. A poke must write one whole word |

Examples:

| Message | Does |
|---|---|
| `F0 00 20 32 7F 07 48 00 F7` | ping. The reply on channel 1: `F0 00 20 32 00 07 08 40 03 03 05 0F F7` |
| `F0 00 20 32 7F 07 48 01 02 68 07 00 04 F7` | reads the four settings bytes at EEPROM 0x3E8 |
| `F0 00 20 32 7F 07 48 02 02 68 07 00 00 01 F7` | sets the 303's MIDI channel to 1 |

### What the firmware has

The last byte of the ping's answer, for programs on a computer that want to know. It is 15: all of these.

| Bit | Value | Means |
|---|---|---|
| 0 | 1 | [program 5](#a-program-of-your-own) and [the upload](#loading-a-dsp-program-by-sysex) exist, and only coefficients that such a program reads are written |
| 1 | 2 | the max 606 has a clap, on note 39, CC 57, 59 and 77 |
| 2 | 4 | the kit of programs 1 and 3 can be chosen: page `bo`, CC 119, setups |
| 3 | 8 | program 6, Program Changes 7 to 10, and the check of the stored settings |

What is in the EEPROM:

| Address | Holds |
|---|---|
| 0x000-0x17F | the setups, 48 bytes a slot |
| 0x180-0x3E7 | [a program of your own](#how-it-is-stored) |
| 0x3E8 | the 303's channel, 0 = off |
| 0x3EA | bit 0: receive program changes |
| 0x3EB | bit 0: receive control changes |
| 0x3F8 | a developer's start-up switch: 0xA3 loads a DSP program from EEPROM address 0 (where the setups and program 5 are, so they cannot be used together), with the start values of program 0 in the coefficients; 0x00 loads no sound program, anything else is the normal start |
| 0x3F9 | the drum channel, 1-16; anything else means 10 |
| 0x3FA, 0x3FB | `33 CC`: the settings above are this firmware's. Without it the next start [sets them right](INSTALL.md#what-the-first-start-does) |

### Loading a DSP program by SysEx

Ops 09, 0A and 0B put a TMS57002 program into the DSP without touching the EEPROM, for trying programs out and for those too
long to [store](#a-program-of-your-own). Nothing is stored: the program is gone after the next program change or power-off. Tested on a real unit.

1. `09`. Reply `49`. The sound stops.
2. 129 times `0A i hi d0 d1 d2 d3 d4 d5`, `i` = 0 to 128 (128 is sent as 0). Each frame carries two words of three bytes, high byte
   first; `hi` holds their top bits as in a poke. In all 258 words: the two setup words ST0 and ST1, then 256 instructions.
   Fill a shorter program up with zero words. Reply `4A` and the number of the frame that comes next.
3. `0B`. Reply `4B`. The program runs. It is refused until all 129 frames are in.

Waiting for each answer, this takes about 1.3 s.

- **A lost frame**: the one after it is refused (`7F 0A`), because its number is not the one due. So is a repeated frame or one
  with a byte missing. A refused frame changes nothing: go on with the right one, or start again with `09`.
- **From 09 to 0B** nothing else reaches the DSP. The sequencer, the panel and the LFOs go on, but their changes to the sound are
  lost. Ops 01 to 07 are refused.
- **If the frames stop**, the unit loads its own program again 2 s after the last good one. A program change, op 08 or
  loading a setup does the same at once.
- **Afterwards** the panel shows program 0, and notes, control changes, the LFOs and the sequencer write the coefficients they
  write in program 0, as far as the new program [reads them](#a-program-of-your-own). The
  [DSP program format](web/docs/dsp-program-format.md#what-the-firmware-does-to-your-program) lists them with their values. The unit does
  not write any start values: set the coefficients your program needs with op 02, space 3, after 0B. That may be any coefficient, since
  op 02 reads each one back at once. A program change, also to 0, brings the normal programs back, and so
  does a wheel step on the page `Pr`.
- A wrong DSP program can make loud noise. Every program should end as [SOURCE.md](SOURCE.md#the-ending) says: in one that
  does not, ops 01 and 02 are refused for space 3.

## Known limits

- **Program change**: takes about 20 ms, to program 5 up to 0.19 s. If more than 63 MIDI bytes arrive in that time, the rest are
  lost. Leave 25 ms after a program change, 0.22 s after one to program 5, before you send a burst of CCs.
- **After lost bytes** the unit ignores everything up to the next status byte, so that a number is never taken for a value or the
  other way round. A sender that uses running status (one status byte for many messages) is then not heard until it sends a
  status byte again; a note whose note-off was among them sounds on until the next note-off for it or CC 123.
- **Saving** takes about 0.3 s and **loading** 30-50 ms, longer under dense MIDI and with program 5. A CC sent in that time can end up in the
  setup, or be overwritten by it. If several requests arrive meanwhile, only the last one is done.
- **Storing a program of your own** while the sequencer runs makes its timing uneven until the transfer is over
  ([more](#a-program-of-your-own)).
- **Very dense MIDI**: while 8 or more bytes are waiting the digits pause, and from 24 the LFOs and the lights too, to leave
  more time for the notes. A MIDI line full of drum hits can still be too much for program 2. Measured in the emulator, with random hits
  over all notes of [the table](#notes) and three bytes a hit: nothing was lost at 80 % of a full line, about 1 % of the bytes at 90 %
  and about 6 % at 100 %. With only those notes that have a drum in program 2 it was 0.5 %, 5 % and 11 %. With running status
  more hits fit on the line, and losses start at about 60 %. Hits are then missing, as above. The other programs, and drum CCs in all of
  them, lost nothing with three bytes a message; with running status a few bytes, from about 90 % of a full line.
- **MIDI clock always wins** over `tE` and CC 105 while it runs.
- **Slow clocks**: below 60 BPM the sequencer follows the clock, but the tied delay and the internal tempo do not take its
  tempo over.
- **Filter**: at the very top of the envelope and accent sweep the cutoff is held back, to stop a harsh tone at high
  resonance.
- **Drum controls and pans** are not stored.
- **Velocity** does not change the loudness of the 606 and 808 kits.
- **No pattern editor**, no pitch bend, no polyphony.

## MIDI implementation chart

Behringer DSP1000P with firmware 3.03. o = yes, x = no.

| Function | Detail | Transmitted | Recognised | Remarks |
|---|---|---|---|---|
| Basic channel | Default | x | as stored | 303: page `Ch`, 0 = off. Drums: page `dC`, 10 if never set |
| | Changed | x | 1-16 | stored in the unit |
| Mode | Default | x | Mode 4 (omni off, mono) | drum channel: each note plays its own drum |
| | Messages | x | x | |
| | Altered | x | x | |
| Note number | Range | x | 0-127 | drums: only the notes in [the note table](#notes) |
| | True voice | x | 0-127 | |
| Velocity | Note on | x | o | 303: loudness, accent at 100 and up. Max 606: accent at 112 and up. 606 and 808: no effect |
| | Note off | x | x | |
| Aftertouch | Key | x | x | |
| | Channel | x | x | |
| Pitch bend | | x | x | |
| Control change | 70-90, 92, 94, 95, 102-119 | x | o | 303's channel: [list](#cc-list-the-303s-channel) |
| | 20-31, 46-59, 70-80 | x | o | drum channel: [list](#cc-list-the-drum-channel) |
| | RPN, NRPN | x | x | |
| Program change | Range | x | 0-10 | 303's channel; 5 only when a program is stored; 11-127 ignored |
| | True number | x | 0-10 | |
| System exclusive | | o | o | [monitor](#sysex-monitor); sent only as an answer |
| System common | Song position | x | x | |
| | Song select | x | x | |
| | Tune request | x | x | |
| System real time | Clock | x | o | sequencer, tempo, tied delay, synced LFOs |
| | Commands | x | o | Start, Continue, Stop |
| Aux messages | All sound off | x | x | |
| | Reset all controllers | x | x | |
| | Local on/off | x | x | |
| | All notes off | x | o | CC 123 on the 303's channel |
| | Active sensing | x | x | |
| | System reset | x | x | |

Control changes and program changes are recognised only while their stored receive switches are on: see
[Channels](#channels).
