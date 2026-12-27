# virtualizer-303: bass synth and drum machine firmware for the Behringer DSP1000P

A newly written replacement firmware for the Behringer Virtualizer Pro DSP1000P (1998). It turns the effects unit into
a TB-303 style bass synth with 606 and 808 style drum kits and a small step sequencer, played over MIDI. It replaces
the original firmware completely, so the original's 32 effects and 100 presets are not available while this chip is in.
It has its own instead: drive, a delay that can follow the tempo, the 303's filter as an effect on the live input, and
8 stored setups.

Both halves are new code: the host program for the unit's 8051-family processor, and the synth and drum programs for
its TI TMS57002 audio DSP. Seven words in each DSP program are the same as in the original firmware's, and a few short byte
sequences in the host program come out the same: [SOURCE.md](SOURCE.md#what-follows-the-original-firmware) names them.

**Video:** [The VP-303](https://www.youtube.com/watch?v=FY6WVmR5HzY), a demonstration.

## Features

- **Ten programs**, and one of your own, chosen by Program Change or on the panel:

| Program Change (from 0 / from 1) | OUT L | OUT R |
|---|---|---|
| 0 / 1 | full 303 voice with drive and delay | second oscillator |
| 1 / 2 | 303 voice, saw | 606 kit |
| 2 / 3 | 808 kit, left | 808 kit, right |
| 3 / 4 | 303 voice, square | 606 kit |
| 4 / 5 | big 606 kit with clap and drive, left | the same, right |
| 5 / 6 | a program of your own | |
| 6 / 7 | 808 kit | 606 kit, played and sequenced by itself |
| 7 / 8 | 303 voice, saw | 808 kit |
| 8 / 9 | 303 voice, square | 808 kit |
| 9 / 10 | an effect: the live input through the 303's filter, drive and delay | |
| 10 / 11 | the live input in place of the 303's oscillators, gated by the notes or the sequencer | |

- **303 voice**: saw or square, resonant low-pass filter, filter envelope, accent that builds up over repeated accented
  notes, slide by overlapping notes, drive.
- **Second oscillator** with its own output and interval (program 0).
- **Delay** up to 1.5 s, free or tied to the tempo (program 0).
- **Live input** through the filter, drive and delay; an FX mode turns program 0 into a filter effect.
- **Drums** with level, tune and decay controls, and pan in the stereo kits.
- **Sequencer**: 8 bass and 8 drum patterns, plus 127 random ones of each. Follows MIDI clock, or runs by itself.
- **Two LFOs**, free or synced, with 14 targets.
- **8 setups** stored in the unit; the first is the power-on sound.
- **A program of your own**: one more DSP program can be stored in the unit over SysEx and chosen like the others (number 5).
- **Front panel**: 28 pages of settings, start and stop, random patterns, a step display on the level ladders and, when
  nobody touches the panel, on the digits.
- **SysEx monitor** for developers.
- **Web editor**: play it, change its sound and manage its setups from a browser, also without the hardware.

## Web editor

[![The web editor: a copy of the unit's front panel, the programs, the sound controls and a keyboard](docs/web-editor.png)](https://vp303.jamtronix.com)

**<https://vp303.jamtronix.com>** shows every control of the firmware on one page: the sound, the drum kits, the sequencer, the LFOs, the
setups (also as files), a live copy of the front panel, a MIDI log, [installing the firmware](https://vp303.jamtronix.com/#install) and going back, and a tab for DSP programs of your own, which can also store one in the unit.

- **With the unit** it needs Chrome or Edge on a computer, and a MIDI interface connected in both directions: the page reads the
  unit over MIDI. Allow the page to use MIDI devices when the browser asks.
- **Without the unit** press "Start the demo unit": it runs this firmware on an emulated unit in the browser, with sound. It has no
  live input and hears no other MIDI device.
- There is nothing to install, and the page sends nothing anywhere: it talks to your unit and keeps its data in your browser.

Its source is in [web/](web/), with a [README](web/README.md) of its own.

## Documents

| Document | What is in it |
|---|---|
| [MANUAL.md](MANUAL.md) | The user manual: panel, sounds, sequencer, every MIDI message, MIDI implementation chart |
| [INSTALL.md](INSTALL.md) | Burning and fitting the chip, first power-on, going back to the original |
| [SOURCE.md](SOURCE.md) | How the source is organised and how to build and test it |
| [firmware/](firmware/) | The images to burn, with their checksums ([what was tested](#status)) |
| [web/README.md](web/README.md) | The web editor: how to serve, test and change it |
| [web/docs/dsp-program-format.md](web/docs/dsp-program-format.md) | The file format of the DSP programs that the web editor's Sound code tab loads |
| [THIRD_PARTY.md](THIRD_PARTY.md) | Parts from other projects and their licences |
| [DSP1000P background](https://github.com/jonnosan/jtx-undocumented-midi-details/tree/main/dsp1000p) | The unit's hardware, original firmware and undocumented MIDI |

**Your original presets: back them up first.** Fitting this chip and playing it leaves them alone, but **every setup you
save overwrites some of them**, and so does a program of your own, because they are stored in the same memory: one setup spoils up to 24 of the 100
presets, and a full set of eight spoils them all. If you then go back to the original chip, those presets are wrong until
you load your backup or do a factory reset, which brings back the factory presets, not your own.
[INSTALL.md](INSTALL.md) explains how to make a backup and how to go back.

## Status

Version 3.03, tested on one unit, as the table says. Reports from others are welcome.

| What | How |
|---|---|
| Voices of programs 0-4 and 6, both kits of programs 1 and 3, the clap, the pans, both outputs | on the real unit: played over MIDI, recorded, and compared with a simulation of the DSP. Average levels within 1 dB, the noise of the clap within 2 dB |
| Program 5: storing, choosing, playing, removing | on the real unit, the same way: one synth program with three sets of values, levels within 1 dB |
| Tempo, MIDI clock, start, stop, a clock that disappears | on the real unit |
| Saving and loading setups 1-7 | on the real unit, over MIDI |
| Fast program changes, long dense MIDI streams | on the real unit (see [Known limits](MANUAL.md#known-limits)) |
| The web editor | on the real unit, all but a DSP program that starts at power-on, reading the presets from the original firmware and sending them back |
| The live input as an effect and gated by notes and the sequencer (programs 9 and 10) | on the real unit with a test tone. Between notes it falls by 70 dB or more |
| Keys, wheel, lights as hardware | on the real unit: every key, both wheel directions, every key light and both ladders |
| What each panel page and key does, display labels, messages | in the emulator; on the real unit only partly |
| Setup 0 coming back after a power cycle | in the emulator only |
| Likeness to a real TB-303, TR-606 or TR-808 | not compared side by side with the originals |

## Building

Building needs Python 3 and SDCC (for its 8051 assembler). Run `build.py`; [SOURCE.md](SOURCE.md) has the details. You do
not need to build anything to use the firmware: the finished images are in [firmware/](firmware/).

## Credits

The TMS57002's instruction semantics come from the TMS57002 core of the [MAME](https://www.mamedev.org/) project.

## Disclaimer

This is an independent project, not made, supported or endorsed by Behringer or Roland; their names and product names
belong to their owners and are used only to say what the firmware runs on and what it is modelled on. Use it at your own
risk.

## Licence

[MIT](LICENSE), for the firmware and the web editor. The files taken from or derived from MAME keep their BSD-3-Clause licence
([THIRD_PARTY.md](THIRD_PARTY.md), and [web/THIRD_PARTY.md](web/THIRD_PARTY.md) for the web editor).
