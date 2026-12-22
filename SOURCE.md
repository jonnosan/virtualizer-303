# A guide to the source

The DSP1000P has two processors. An 8052-type microcontroller (12 MHz, 256 bytes of RAM, no external RAM, a 32 KB program
EPROM) handles MIDI, the panel and a 1 KB EEPROM. A TI TMS57002 makes the sound: it runs one program of up to 256
instructions for every audio sample, 46,875 times a second, and the 8051 loads that program and changes its coefficients.
Everything for both chips is in the EPROM image and is built from this tree. The hardware itself is described on the
[DSP1000P background page](https://github.com/jonnosan/jtx-undocumented-midi-details/tree/main/dsp1000p).

## Contents

| Path | What it is |
|---|---|
| `build.py` | Builds the images and compares them with the released ones |
| `firmware/` | The released images and `SHA256SUMS` |
| `src/8051/fw303.asm` | The 8051 program (sdas8051 syntax). Its header holds the memory map, the SysEx monitor and the board's rules |
| `src/8051/build_fw303.py` | Makes the tables `fw303.asm` includes: pages, keys, lights, font, curves, patterns, tempo and LFO tables, and the DSP programs. Assembles the image |
| `src/dsp/*.asm` | The TMS57002 programs |
| `src/dsp/gen_*.py`, `tb*.py`, `pans.py`, `coefs.py`, `tables.py` | Generators of three kits and two reduced voices, the settings of each program, the coefficient maths |
| `src/dsp/tms57002asm.py` | The TMS57002 assembler and disassembler. Its instruction table, `tmsinstr.lst`, comes from MAME ([THIRD_PARTY.md](THIRD_PARTY.md)) |
| `tests/` | An 8051 board emulator, a TMS57002 simulator and the tests that use them |
| `web/` | The web editor and its tests, by themselves: [web/README.md](web/README.md). Its demo unit runs the released image |

## What follows the original firmware

The 8051 program is new, the routines that drive the board included. In build 3 those were written again from a description
of the hardware: the ports, the EEPROM's and the DSP's bus signals, the key codes and the times each part needs. What the
hardware fixes is of course the same as in the original: port addresses, the DSP's command bytes and their order, key codes, the
baud rate.

A comparison of the two images byte by byte finds no long stretch in common. The runs of 8 to 12 equal bytes in the 8051's part
are the start of a coefficient write and the end of a read (`dsp_wr`, `dsp_rd`), the loop that sends program words
(`dsp_words`), the usual way to add A to DPTR, the bit masks 1 to 128 and the seven-segment shapes of the digits. A few more,
mostly zeros, are chance matches in number tables.

One thing in the DSP programs does follow the original's: every program starts with the same two setup words (ST0, ST1) and ends
with the same five instructions ([the ending](#the-ending)). They set the chip up for this board and answer the 8051's reads.

## Build

You need Python 3.9 or later and [SDCC](https://sdcc.sourceforge.net), of which only `sdas8051` and `sdld` are used. Put
SDCC's `bin` folder on the PATH, or name it in the environment variable `SDCC_BIN`.

    python build.py

This writes the images, the listing and the symbols to `build/`, and fails if the images are not byte for byte those in
`firmware/`. For a changed source use `python build.py --no-check`.

| File in `build/` | Use |
|---|---|
| `dsp1000p-303-3.03-27c512.bin` | 64 KB for a W27C512 or 27C512: the 32 KB image twice, so the level on the extra address pin does not matter |
| `dsp1000p-303-3.03-27c256.bin` | 32 KB for a 27C256 |
| `plain.bin` | The image as the CPU sees it, for the emulator or a disassembler. Do not burn it |

The board crosses data lines D3 and D4 between the EPROM and the CPU. The two images to burn already have those two bits
exchanged in every byte.

## Tests

    pip install pytest numpy
    python -m pytest tests

The tests need SDCC too, since they build the image first. There are 781; all pass on the released source. In one process
they take well over an hour: install `pytest-xdist` and add `-n auto` to spread them over the processor's cores.

| Files | What they run |
|---|---|
| `test_fw303.py`, `test_panel.py`, `test_ux.py`, `test_lights.py` | The image on the board emulator: start-up, monitor, MIDI parser, panel, setups, lights |
| `test_board.py` | The board's routines: exact tick, serial set-up, bouncing keys, the wheel at speed, the display's dark time, the EEPROM bus's times, MIDI bytes lost under load |
| `test_sysex_load.py` | A DSP program loaded by SysEx: lost frames, a stream that stops, what follows |
| `test_seq.py`, `test_seq2.py`, `test_lfo.py`, `test_mode.py`, `test_pan.py`, `test_sub.py`, `test_stress.py` | Sequencer, clock, LFOs, the five programs, pans, second oscillator, random traffic |
| `test_voice_e2e.py` | Both chips: the firmware's own coefficient writes fed to the DSP simulator |
| `test_tb*_sim.py` | Each DSP program on the simulator: pitch, decay, filter, levels, clipping |
| `test_programs.py` | The assembler, rules the simulator cannot show, and the released checksum |

`tests/emu51.py` and `tests/tms57002sim.py` say at the top what they do not model. The differences that matter:

- The simulator accepts any coefficient write. In the chip a write to a slot the program does not read spoils the next one
  ([Coefficients](#how-the-8051-loads-and-controls-a-program)).
- The simulator ignores `bioz`. The chip branches.
- The simulator's delay memory answers after 2 instructions. The chip needs about 14.
- The emulator checks the order and spacing of the display's writes. It cannot show a bank's segments glowing faintly on the
  one before (ghosts).
- The emulator models the interrupts' latency and the serial port's set-up after the data sheet, not the rise times of the
  board's lines.

## The 8051 program

### Interrupts

| Handler | Priority | Does |
|---|---|---|
| `tick_isr`, every 1 ms (Timer 2, which reloads itself: exactly 1000 machine cycles) | low | Shows the next of 8 display banks; counts milliseconds; every 8th tick scans the keys and runs the panel's timers |
| `wheel_isr` | low | One wheel step, with a bounce check |
| `uart_isr` | high | Stores received bytes in a 64-byte ring; handles MIDI real-time bytes at once (`rt_byte`: clock, start, continue, stop); sends from a 4-byte ring |

### Main loop

`main` calls each of these in turn, for ever. None holds up the loop for more than a few ms, apart from a program load (about
20 ms) and a long SysEx reply.

| Routine | Does |
|---|---|
| `midi_poll` (three times) | Takes one byte from the ring: running status, channel messages (`chmsg`, `pc_msg`, `cc`), SysEx (`sysex`) |
| `seq_poll` | Counts the internal tempo, takes the steps (`seq_step`) and closes the gates |
| `dsync_poll` | Rewrites the delay time when the tempo has changed and the delay follows it |
| `lfo_poll` | Every 8 ms: both LFOs, then the lights (`led_poll`). It waits while 24 or more MIDI bytes are queued |
| `auto_poll` | Once, 256 ms after power-up: loads the first DSP program |
| `load_poll` | Loads the normal program again when a program load by SysEx has stopped half way |
| `disp_poll` | The power-on display and the idle display |
| `panel_poll` | Keys, wheel, pages, and the delayed write of a changed MIDI channel |
| `slot_poll` | Saves or loads a setup, one small stage at a time |

### Where things are

- **Panel:** `PAGES` and `BUTTONS` in `build_fw303.py` define the pages and keys. A page is a coefficient's panel value, an
  EEPROM setting, or a "virtual" one handled in `virt_get` / `virt_set`.
- **CC to sound:** `voice_param` looks up `VMAP` (which coefficient, which curve) and `VTAB` (the curves, 128 words each).
  Drum CCs go through `drum_cc` and `DRUMCC` / `DRUMTAB`.
- **Drum hits:** `hit_voice` writes a list of coefficients (`HITTAB`): envelopes to full, oscillator states to their start.
- **Sequencer:** a step plays through `note_on` and `hit_voice`, as MIDI does. Random patterns are computed step by step from
  their number (`gen_bass`, `gen_drums`), so a number always gives the same pattern.
- **Setups:** `SOUND` in `build_fw303.py` lists the RAM bytes of a setup and the largest value of each. A slot is 48 bytes: a
  marker, the values, a checksum. The marker is written last, so a save cut short leaves an empty slot.

### Memory

| EPROM address | Holds |
|---|---|
| 0x0000 | Vectors; the ID string at 0x0030 |
| 0x0044-0x1D3E | Code |
| 0x1D3F-0x1F1B | Note table, boot DSP program, font, pages, keys, lights |
| 0x1F1C-0x2DD3 | The five DSP programs, 3 bytes an instruction |
| 0x2DD4-0x7E62 | Tempo, LFO, pattern, start-value, drum and curve tables |
| 0x7E63-0x7FFF | Free: 413 bytes, filled with 0xFF |

| EEPROM address | Holds |
|---|---|
| 0x000-0x17F | 8 setups of 48 bytes |
| 0x3E8, 0x3EA, 0x3EB | MIDI channel, program change on / off, CC on / off (as in the original firmware) |
| 0x3F8 | Power-on load: 0xA3 a DSP program at EEPROM 0 (for developers), 0x00 nothing, anything else normal |
| 0x3F9 | Drum channel |

The CPU's 256 bytes of RAM are mapped byte by byte in `fw303.asm`'s header. The stack has 33 bytes.

## The DSP programs

| MIDI program | File | Made by | Instructions |
|---|---|---|---|
| 0 | `tb303.asm` | by hand | 237 |
| 1 | `tb303x606.asm` | `gen_lite606.py` from `tb303.asm` and `tb606.asm` | 256 |
| 2 | `tb808.asm` | `gen_808.py` | 242 |
| 3 | `tbsq606.asm` | `gen_sq606.py` from the same two | 255 |
| 4 | `tbmax606.asm` | `gen_max606.py` | 256 |
| (power-on) | `boot57.asm` | by hand | 28 |
| (not in the image) | `tb606.asm` | by hand; the source of the 606 kit in programs 1 and 3 | 122 |

The limit is 256 instructions. The build calls the generators itself; the generated `.asm` files are there to be read. After
a change run the generator (`python src/dsp/gen_808.py`), or a test will say that the file is out of date.

`#new ... #was ... #end` in `tb303.asm` marks where the second oscillator went in. `gen_lite606.py` builds the reduced voice
from the `#was` lines.

### Writing for the TMS57002

`tms57002asm.py` describes the syntax. What these programs rely on:

- **Memories.** `c(00)`-`c(ff)` are 32-bit coefficients, which the 8051 can write and read. `d(00)`-`d(ff)` are 24-bit data words
  that turn by one place each sample: what is written to `d(04)` is read from `d(05)` a sample later.
- **Multiply.** `mpy` and `mac` results can be read two instructions later, hence the `nop` after most of them, or some other
  useful instruction in its place. `sfmo 4` makes the read shift left by 4 (times 16) and clip.
- **Overflow.** Between `raom` and `saom` sums wrap (oscillator phases); after `saom` they saturate.
- **Two operations in one word.** `lacc c(3b) ; sfmo 0` is one instruction. The store or mode change on the right belongs to the
  same word, and a store happens first.
- **Setup words.** The first two words of every program are ST0 and ST1, the same in all of these.

### How the 8051 loads and controls a program

`rom_load` sends command 0x66, 258 words of 3 bytes (short programs are filled up with zero words), then 0x6F. `vconst` then
writes a start value to every slot the program reads (`VINIT1`-`VINIT5`), and `ui_apply` writes the panel's values. All of it
takes about 20 ms.

After that the 8051 writes one coefficient at a time (`dsp_wr`): command 0xEA, the slot, 4 bytes, command 0xEF.

- **A write lands only if the running program reads that slot.** It takes effect when the program reads it. A write to a slot
  that nothing reads is held in the chip and spoils the next one, which is stored wholly or partly with the held data (measured on a
  real unit). Reading the held slot back through the host port clears it, so the monitor's pokes do not show it. So `vwr` checks a
  write against `READS`, a bitmap that `build_fw303.reads()` takes from the program's source. (The lists of start values and hits are checked
  by the build and tests, and written directly.) `tb303.asm` reads `c(20)`-`c(2f)` for no other
  reason than to let the raw panel values land.
- **States can be written too.** A new note writes the envelopes' states (`c(1b)`, `c(1c)`) to full and the oscillator's current
  increment (`c(1d)`) to the new pitch. A legato note writes only the target (`c(10)`), and the program glides to it.

### The ending

Every program ends with the same five instructions:

    bioz NN        # no host read waiting: go to the idle
    lacc c(ff)     # the slot the 8051 asks for, in the top byte
    lcaa
    lpc c*         # send that coefficient to the 8051
    idle           # NN: wait for the next sample

The original firmware's DSP programs end the same way. The five let the 8051 read any coefficient back (`dsp_rd`), which the SysEx monitor uses. `NN` must be the address of the `idle`. On
the chip `bioz` really branches: with a wrong address the program loops without waiting for the next sample, and runs many
times too fast. The generators fill in the address, and `test_programs.py` checks all the files.

### The delay memory

`wre` writes a 16-bit word to the external memory and `rde` asks for one. `srbd` picks up the answer. The memory is 512K words
long and turns by one place each sample, like the data memory. An access runs in the background for about **14 instruction
slots**: leave that many between a `wre` and the next `rde`, and between the `rde` and its `srbd`. Other instructions can run
meanwhile. `tb303.asm` writes the delay line, does the envelopes, asks with `rde` at the very end, and picks the answer up
in the next sample after reading the panel slots.

## How to change things

**A pattern, a page, a curve, a CC's target:** change the table in `build_fw303.py` (`PATTERNS`, `DRUMS`, `PAGES`, `voice_curves`,
`VMAP`), then build with `--no-check`.

**A sound:** change the settings in `tb303.py`, `tb606.py`, `tb808.py` or `gen_max606.py`. For the DSP code itself change the
`.asm`, or the generator where there is one. The start values and `READS` follow by themselves, but every new slot that is a
setting needs a value in the settings file.

**Another program:**

1. Write `src/dsp/NAME.asm`. Keep to 256 instructions, start with the two setup words, end with the ending above.
2. In `build_fw303.py` add it to `PROGRAMS`, `KIT_OF` and `source()`, give its start values in `vinit()`, and raise the largest
   value of the `Pr` page and of `PROG` in `SOUND`.
3. In `fw303.asm` raise `NPROG`. If it has no 303 voice, add it to the check at the top of `put_note`. If it has drums, look at
   `get_kit`, `DRUMMAP` and `STEPVOICES`.
4. Free some room: a full program takes 774 bytes and its start values 5 bytes each, and 413 bytes are free. The largest
   tables are the drum curves (`DRUMTAB`) and the voice curves (`VTAB`).

**To try a DSP program on a unit without burning a chip** load it by SysEx: ops 09, 0A and 0B
([MANUAL.md](MANUAL.md#loading-a-dsp-program-by-sysex) and `fw303.asm`'s header have the frames, `load_program` in
`tests/mon.py` makes them), then set its coefficients with `02 poke` in space 3. Nothing is stored. While such a program is in
(`LDIX` = 0xFF, `PROG` = 0) the firmware writes what it writes in program 0, and a program change loads a normal program.

The older way, by the EEPROM, still works: write the 774 bytes to address 0 with `02 poke`, load them with `05 eeload`. It
overwrites setups 0-7 and the preset data the original firmware keeps there.
