# DSP program packages

A package is one JSON file with a program for the unit's audio DSP (a TI TMS57002), its starting values and its controls. The
DSP lab reads it, checks it and runs it on a unit with firmware 3.03. The examples are in `assets/programs/`;
`template.json` is the place to start.

- [The file](#the-file)
- [Values](#values)
- [Controls](#controls)
- [Notes](#notes)
- [The source text](#the-source-text)
- [Rules for a program](#rules-for-a-program)
- [What the firmware does to your program](#what-the-firmware-does-to-your-program)
- [Slots you do not use](#slots-you-do-not-use)
- [What an upload does](#what-an-upload-does)
- [Keeping it in the unit: program 5](#keeping-it-in-the-unit-program-5)
- [Starting at power-on](#starting-at-power-on)

## The file

```json
{
  "format": "virtualizer-303/dsp-program",
  "version": 1,
  "name": "Quiet sawtooth",
  "author": "your name, if you like",
  "notes": "What it does.",
  "source": ["st0 diri plri diro plro sel m=2", "st1 movm", "..."],
  "coefs": { "0x45": 1, "0x14": { "hz": 800 } },
  "controls": [
    { "id": "tone", "label": "Tone", "slot": "0x14", "curve": "hz", "min": 40, "max": 8000, "default": 800, "help": "Low-pass" }
  ],
  "midi": { "pitch": "0x10", "gateVelocity": "0x11" }
}
```

| Field | Needed | What it is |
|---|---|---|
| `format`, `version` | yes | exactly as above |
| `name` | yes | up to 60 characters |
| `author`, `notes` | no | text; up to 60 and 4000 characters |
| `source` | this or `words` | the program as assembler text: one string, or a list of lines |
| `words` | this or `source` | the program as 24-bit words in hex (`"0288a2"`), the two setup words first. If both are there, they must agree |
| `coefs` | no | starting values: slot -> value |
| `controls` | no | up to 64 knobs and switches |
| `midi` | no | which slots a note sets |

A **slot** is one of the DSP's 32-bit coefficients, c(00) to c(fe). Write it `"0x14"` or `"c(14)"`.

At a start every slot that the program uses gets a value: the default of its control, else the one in `coefs`, else 0. (A slot that is only
read and dropped, see [Slots you do not use](#slots-you-do-not-use), gets none.)

## Values

A coefficient is a fraction from -1 to just under 1. A plain number is that fraction. Other kinds are written as an object
with the kind and a number, and are also the curves of controls:

| Kind | Number | Becomes |
|---|---|---|
| `linear`, `exponential` | the fraction | itself. The two differ only in how a control travels |
| `hz` | frequency | coefficient of a one-pole filter, 1 - e^(-2 pi f / 46875) |
| `decayMs` | time | the factor that makes an envelope fall to 37 % in that time |
| `riseMs` | time | the rate that covers 63 % of a distance in that time: glides, smoothing. 0 = at once |
| `semitones` | interval | a frequency ratio, 2^(n / 12). Needs a `scale` to stay below 1 |
| `db` | level | 0 dB = 1 |
| `oscHz` | frequency | the phase step a sample of an oscillator that wraps, for example an LFO |
| `note` | MIDI note | the same, for a note |
| `delayMs` | time | a number of samples |
| `samples` | count | a whole number |
| `raw` | word | the 32 bits: a number or `"0x7fffffff"` |

`"scale"` multiplies the fraction. A program that reads a product 16 times too large (after `sfmo 4`) wants 1/16 of the number:
`{ "linear": 1, "scale": 0.0625 }`. `oscHz` takes a scale too, for a program that
counts its phase in other steps. The other whole numbers, `note`, `delayMs`, `samples` and `raw`, take none.

## Controls

| Field | What it is |
|---|---|
| `id` | a name of its own within the package |
| `label`, `help` | what the page shows; up to 24 and 200 characters |
| `slot` | the slot it sets. One control for each slot |
| `curve` | a kind from the table above, or `switch`. Default `linear` |
| `min`, `max`, `default` | in the unit of the curve. `linear` alone defaults to 0 to 1; `default` defaults to `min` |
| `scale` | as above |
| `off`, `on` | for a `switch`: its two values. Default 0 and 1; `default` is then `true` or `false` |

`exponential`, `hz`, `decayMs`, `riseMs`, `oscHz` and `delayMs` move by equal ratios, the others by equal steps.

## Notes

`midi` says what a note writes. Each role takes one slot or a list:

| Role | Written at a note on | At its note off | The firmware does it itself in |
|---|---|---|---|
| `pitch` | phase step of the note | - | c(10) |
| `pitchJump` | the same, unless another note is still held | - | c(1d) |
| `trigger` | 1, unless another note is still held | - | c(1b), c(1c) |
| `gateVelocity` | velocity / 127 | 0 | c(11) |
| `accent` | 1 from velocity 100 up, else 0 | 0 | c(1f) |
| `gate` | 1 | 0 | - |
| `velocity` | velocity / 127 | stays | - |

If all your roles are the slots in the last column, MIDI notes and the unit's sequencer play the program without this page.
With any other slot only the page's keyboard plays it. The unit's note reaches one voice; the last note wins.

`trigger` and `pitchJump` slots are states: the note sets an envelope to 1, and your program makes it fall.

## The source text

One line is one instruction word. `#` starts a comment. The language is that of the firmware's own `tms57002asm.py`, with
labels added: `name:` before an instruction, `@name` as the target of a branch. All other numbers are two hex digits.

    raom                        # a mode change
    lacc c(12)                  # A = c(12)
    add c(10),a                 # A = c(10) + A
    sacc c(12)
    mpy c(13),a ; saom          # an arithmetic half and a store or mode half can share a word

- `A` is the accumulator, `M` the product. A product can be read **two instructions after** its `mpy` or `mac`.
- `c(xx)` are coefficients. `d(xx)` are 24-bit sound samples, which move up one place every sample: what is written to
  `d(04)` is read from `d(05)` a sample later.
- `d*` and `c*` use the pointers set by `lirk xx` and `lcak xx`; `d*+` and `c*+` also move them on. One instruction can have one
  operand with an address, `d(xx)` or `c(xx)`, not both.
- After `raom` sums wrap round (oscillators need that), after `saom` they stop at full scale.
- `sfmo 4` makes products read 16 times larger and clip, `sfmo 0` ends that.
- `dis si0_l,d(xx)` and `dis si0_r,d(xx)` fetch the live inputs. `domh so0_l` and `domh so0_r` send `M` to the outputs.
- `wre d(xx),c*` writes the external delay memory, `rde c(xx)` asks for a word of it, `srbd d(xx)` picks up the answer.

The instruction table comes from MAME. Some instructions are known by name only; the check warns about them.

## Rules for a program

The program runs once for every sample, 46,875 times a second. **Errors** stop an upload:

| Rule | Why |
|---|---|
| It starts with `st0 diri plri diro plro sel m=2` and `st1 movm` | how the chip is wired to its surroundings. Other settings give a warning only |
| At most 256 instructions, with the repeats of `rptk` | that is all there is time for |
| It ends with the five lines below | through them the unit reads coefficients |
| Only this ending uses `bioz`, `idle`, `lpc`, `lpd` and c(ff) | the same |
| Branches go forwards, at most to the `bioz` | a loop can keep the program from ending in time |

    bioz @end                   # nobody asks: go and wait
    lacc c(ff)                  # which slot the unit wants
    lcaa
    lpc c*                      # send it
    end: idle                   # wait for the next sample

`bioz` must name the `idle`. With a wrong target the program never waits for the next sample.

**Warnings** point at likely mistakes: a product read one instruction too early, delay memory accesses less than 14
instructions apart, a value for a slot that the program never reads, slots that the firmware writes and the program reads only behind a
branch or not at all.

Read every slot that you want to set in **every** sample, before the first branch. A write lands when the program reads the slot. If the
program is to run in units with an earlier build of the firmware too, it must also read **every slot that the firmware writes**: see
[Slots you do not use](#slots-you-do-not-use).

## What the firmware does to your program

The upload sets the firmware's program number to 0, its full 303 voice. The firmware does not know that another program runs. It
goes on writing the slots of that voice, as far as [your program reads them](#slots-you-do-not-use). You choose what you respond to by what
you do with them. The same holds for [program 5](#keeping-it-in-the-unit-program-5):

| When | Slot | Value |
|---|---|---|
| Every note on: MIDI on the 303 channel, the sequencer | c(10) | phase step |
| | c(11) | velocity / 127 |
| | c(1f) | 1 from velocity 100 up, else 0 |
| ... and no other note is held | c(1d) | phase step |
| | c(1b), c(1c) | 1 |
| Note off of the last note, CC 123 | c(10) | phase step again |
| | c(11), c(1f) | 0 |
| CC 70 to 85 | c(20) to c(2f) | value / 128, the plain value |

These controllers also write a value with a curve, in the units of the 303 voice:

| CC | Slot | Value from 0 to 127 |
|---|---|---|
| 70 | c(14) | `hz` 40 to 8000 |
| 71 | c(15) | 0 to -6/16 |
| 72 | c(17) | 0 to 1 |
| 73 | c(1a) | `decayMs` 30 to 4000 |
| 74 | c(48) | `delayMs` 5 to 1500; 0 = 1 sample. Not while CC 114 ties the delay to the tempo: then the tempo writes it |
| 75 | c(49) | 0 to 0.9 |
| 76 | c(36) | 0 = 0, 1 and up = 1 |
| 77 | c(18) | `riseMs` 5 to 1000; 0 = at once |
| 78 | c(13) | 0 to 1/16 |
| 79 | c(19) | `decayMs` 30 to 4000 |
| 80 | c(3f) | 0 to 1 |
| 83 | c(33) | 0 to 1 |
| 84, 85 | c(32), c(31) | `riseMs` 5 to 1000; 0 = at once |
| 86 | c(4a) | 0 to 1 |
| 87 | c(4b) | value / 128 |
| 88 | c(4c), c(11), c(19), c(1b) | FX mode. On (64 and up): 0, 1, 1, 1. Off: c(4c) 1, c(11) 0, c(19) as CC 79 |
| 89, 90 and 94, 92, 95 | c(4e), c(4d), c(4f), c(51) | the second oscillator's wave, interval, level, level into the filter |

CC 81 (drive) and 82 (output level) have only their plain slots, c(2b) and c(2c).

- **Panel pages** write the same slots as their CCs.
- **The LFOs** write their target's slots every 8 ms while their depth is not 0.
- **Any other slot is yours**: c(00) to c(0f), c(60) to c(fe) and the gaps in between. The page can set all of them.
- **A program change**, also to 0, a step on the panel's `Pr` page and any setup load one of the unit's own programs, and yours is gone from
  the DSP. So does switching the unit off. In earlier builds Program Change 0 does nothing, as they believe that program 0 runs already,
  and a setup with program 0 only writes its values to the slots above.
- **The drum channel and drum patterns** do nothing, as in program 0.
- A program load does not clear the slots. The upload sets all that you read.

### Slots you do not use

The chip holds a write until the program reads its slot. When the program never does, the write stays held, and **the next write, to
whatever slot, is stored with the held data, wholly or in part** (measured on a real unit). A note with an accent then gives the
next note a wrong pitch, or a controller puts a full-scale value into a filter or a level, which can be loud.

**The released build 3 leaves such writes out.** While it loads a program it looks through the instructions and notes which slots they read.
It counts `c(xx)`, and `c*` after an `lcak` (with each `c*+` one on), up to the first branch, `lcac` or the `idle`. An `rptk` ends it for `c*` until the
next `lcak`, and so does an `lcaa`. What it does not count is not written: that note or controller then does nothing. The check warns
when your program reads such a slot only in a way that is not counted.

**Earlier builds write them all.** (The page says which one your unit has: "early", or build 2.) For those read each slot that the firmware
writes, also those you have no use for. A plain `lacc` is enough: put them in front of the
ending, where the value in `A` is no longer needed. The examples do that.

    lacc c(1f)                  # not used, only read
    lacc c(20)

| Needed | Slots |
|---|---|
| always | c(10), c(11), c(13) to c(15), c(17) to c(1d), c(1f) to c(2f), c(31) to c(33), c(36), c(3f), c(48) to c(4f), c(51) |
| to [start at power-on](#starting-at-power-on) | also c(0a), c(0b), c(12), c(16), c(1e), c(30), c(34), c(35), c(37) to c(3e), c(40) to c(47), c(52) to c(54) |

The check names the ones that are missing, and the button next to it adds them. They cost one instruction each, 70 in all. When you store a
program in the unit, the page leaves out the ones just before the ending, since such a unit does not need them. The page itself
writes a value again when it does not read back right, but it cannot do that for what the firmware writes. The demo unit does the same
as the chip here, always with the whole of the held data.

In program numbers 1 to 4 the firmware goes by what its own program reads, so the number must stay 0 while your program runs.

## What an upload does

Build 2 of the firmware can load a DSP program only from its EEPROM, where the 8 setups are, and behind them program 5. Build 3 can also take one straight over SysEx
([MANUAL.md](https://github.com/jonnosan/virtualizer-303/blob/main/MANUAL.md#loading-a-dsp-program-by-sysex)), but the page uses the way
that works with every build. So the upload borrows the EEPROM:

1. It checks the package and the unit's firmware.
2. It reads the 774 bytes from EEPROM 0x000 and keeps them in the browser's storage.
3. It writes the program there and reads it back. If another program was installed for power-on, it switches that start off first, and on
   again at the end: a unit left half-way starts with its own program.
4. It lets the unit load the program (up to 0.22 s without sound), sets the program number to 0 and writes the starting values.
5. It writes the 774 bytes back and compares them. Only then it drops the copy in the browser.

This takes about half a minute. Your program goes on running from the DSP's own memory. Turn your monitors down before you try a new
one: for a moment it runs with the values that the program before left.

If the cable or the page fails on the way, the page finds the kept copy the next time and offers to write it back. Do not save setups on
the unit until that is done. **Back to the firmware** loads the unit's own program again, with the panel's sound if the unit's MIDI
channel is not off.

## Keeping it in the unit: program 5

Units with the released build 3 can keep one program of your own. It is then program 5, and needs no computer: page `Pr`, Program Change 5
(counted from 0) or a setup starts it. "Store in the unit" in the DSP lab puts it there, in about 10 seconds:

1. It reads what is in that place and keeps it in the browser's storage, to put it back if something goes wrong. If the cable or the page fails on
   the way, the page offers it the next time. It reads the setups too.
2. It takes the first byte away, so that no program counts as stored, then writes the rest, and the first four bytes last. A transfer that breaks
   off leaves no program, never half of one.
3. It reads everything back, compares it, and asks the unit whether it takes the program. It compares the setups with what
   they were and puts right what a write with a lost MIDI byte has hit.
4. It starts it.

- **What it overwrites**: the program stored there before, and preset data of the original firmware (EEPROM 0x180 to 0x3E7). The setups are not
  touched. [INSTALL.md](https://github.com/jonnosan/virtualizer-303/blob/main/INSTALL.md) says how to save the unit's memory first.
- **What is stored**: the instructions, the starting values and a name of 8 characters. If the program runs from the lab at that moment, its controls
  are stored as they stand. The controls themselves, notes and texts are not in the unit: keep the file.
- **How large**: at most 200 instructions, and 600 bytes, with 3 for each instruction and 5 for each value that is not 0. It must have the two usual
  setup words. The page says how much a program takes. [MANUAL.md](https://github.com/jonnosan/virtualizer-303/blob/main/MANUAL.md#how-it-is-stored)
  has the bytes.
- **It always comes as it is stored**: the panel's values are not sent to it. What you change later is not kept.
- **Switching to it takes up to 0.19 s**, against 0.02 s for the others. MIDI that comes meanwhile waits, up to 63 bytes.
- "Open the stored one" reads it back into the editor, without comments and controls. The page gives it a keyboard if it reads the firmware's note slots. "Remove it" takes it away.
- An upload uses part of this place for half a minute and puts it back. A program that starts at power-on (below) lies over it, so you cannot have both.

## Starting at power-on

This is the older way, which also works in earlier builds and for programs that are too long for number 5. A program can stay in the EEPROM and
start by itself (marker 0xA3 at EEPROM 0x3F8). The price:

- **The 8 setups are gone from the unit** while it is installed, and so is a stored program 5. The page keeps them in this browser and offers them as a file. Removing the
  program puts them back. The file can be used later too: a program 5 that you have stored since then stays.
- **Do not save setups on the unit** meanwhile (STORE, CC 117): each would overwrite 48 bytes of the program.
- **The starting values of the package are not used at power-on.** The firmware writes the 303 voice's values instead:

| Slot | Value at power-on |
|---|---|
| c(20) to c(2f) | 50, 60, 70, 60, 70, 40, 0, 60, 100, 110, 50, 8, 127, 40, 105, 95, each / 128 |
| c(13), c(14), c(15), c(17) to c(1a), c(31) to c(33), c(3f), c(48), c(49) | what the CC table above makes of those values |
| c(0a), c(0b) | 0.28, -0.28 |
| c(37), c(45), c(4c), c(4e), c(52) | 1 |
| c(38) | `hz` 150 |
| c(3a), c(3b) | `riseMs` 2 and 8 |
| c(40) to c(43) | 0.49995, 0.34820, 0.11226, 0.03954 |
| c(46) | `decayMs` 200 |
| c(4d) | 1/32 |
| c(4f) | 26 / 128; 0 in earlier builds |
| the others of c(10) to c(4f) and c(51) to c(54) | 0, written by the firmware |
| every other slot | 0, as nothing has written it |

In earlier builds the program must read all the slots that the firmware writes then: [Slots you do not use](#slots-you-do-not-use). A program that is to
work at power-on should take its settings from these slots, as the example "Saw synth" does. The page lists the slots
that would differ, and can write the package's values when it is connected.
