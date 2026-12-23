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

The 8051 program is new, the routines that drive the board included. Those were written from a description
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

The tests need SDCC too, since they build the image first. There are 1,088; all pass on the released source. In one process
they take well over an hour: install `pytest-xdist` and add `-n auto` to spread them over the processor's cores.

| Files | What they run |
|---|---|
| `test_fw303.py`, `test_panel.py`, `test_ux.py`, `test_lights.py` | The image on the board emulator: start-up, monitor, MIDI parser, panel, setups, lights |
| `test_board.py` | The board's routines: exact tick, serial set-up, bouncing keys, the wheel at speed, the display's dark time, the EEPROM bus's times, MIDI bytes lost under load |
| `test_sysex_load.py` | A DSP program loaded by SysEx: lost frames, a stream that stops, what follows |
| `test_display.py` | What the digits show when the panel is left alone: the value, the steps; the divisions that replaced tables |
| `test_safe_writes.py` | No coefficient write gets stuck, in programs from outside: the map of what they read, every path that writes, dense MIDI, programs without the usual ending |
| `test_kit.py`, `test_small808_sim.py` | The kit choice of programs 1 and 3; `kit808small.py` is the reference for its values |
| `test_duo.py`, `test_picks.py` | Program 6 and its two kits, the depth of the stack; Program Changes 7-10 |
| `test_settings_signature.py` | What the first start does to the settings of another firmware, also cut short or with a bad read |
| `test_user_program.py` | Program 5: its stored form, the switch and its time, damage, setups, power-on. `user_program.py` makes the bytes; `mono101.json` is a real program |
| `test_seq.py`, `test_seq2.py`, `test_lfo.py`, `test_mode.py`, `test_pan.py`, `test_sub.py`, `test_stress.py` | Sequencer, clock, LFOs, the five programs, pans, second oscillator, random traffic |
| `test_voice_e2e.py` | Both chips: the firmware's own coefficient writes fed to the DSP simulator |
| `test_tb*_sim.py` | Each DSP program on the simulator: pitch, decay, filter, levels, clipping |
| `test_programs.py` | The assembler, rules the simulator cannot show, and the released checksum |

`tests/emu51.py` and `tests/tms57002sim.py` say at the top what they do not model. The differences that matter:

- The simulator accepts any coefficient write. The emulator follows the chip's rule instead ([below](#writes-that-get-stuck)), and `conftest.py` makes
  every test fail in which the firmware left a write stuck.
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
| `uart_isr` | high | Stores received bytes in a 64-byte ring. When that is full it drops them and puts the mark `RX_GAP` in place of the last one, at which `midi_poll` forgets the running status; handles MIDI real-time bytes at once (`rt_byte`: clock, start, continue, stop); sends from a 4-byte ring |

### Main loop

`main` calls each of these in turn, for ever. None holds up the loop for more than a few ms, apart from a program load (about
20 ms, program 5 up to 0.19 s) and a long SysEx reply.

| Routine | Does |
|---|---|
| `midi_poll` (three times) | Takes one byte from the ring: running status, channel messages (`chmsg`, `pc_msg`, `cc`), SysEx (`sysex`) |
| `seq_poll` | Counts the internal tempo, takes the steps (`seq_step`) and closes the gates |
| `dsync_poll` | Rewrites the delay time when the tempo has changed and the delay follows it |
| `lfo_poll` | Every 8 ms: both LFOs, then the lights (`led_poll`) and the digits (`show_poll`). It waits while 24 or more MIDI bytes are queued, the digits while 8 or more are |
| `auto_poll` | Once, 256 ms after power-up: loads the first DSP program |
| `load_poll` | Loads the normal program again when a program load by SysEx has stopped half way |
| `panel_poll` | Keys, wheel, pages, and the delayed write of a changed MIDI channel |
| `slot_poll` | Saves or loads a setup, one small stage at a time |

### Where things are

- **Panel:** `PAGES` and `BUTTONS` in `build_fw303.py` define the pages and keys. A page is a coefficient's panel value, an
  EEPROM setting, or a "virtual" one handled in `virt_get` / `virt_set`.
- **CC to sound:** `voice_param` looks up `VMAP` (which coefficient, which curve) and `VTAB` (the curves, 128 words each).
  Drum CCs go through `drum_cc` and `DRUMCC` / `DRUMTAB`.
- **Drum hits:** `hit_voice` writes a list of coefficients (`HITTAB`): envelopes to full, oscillator states to their start.
- **Kit of programs 1 and 3:** `SEQF` bit 7 is the kit wanted (it is saved with the drum pattern), bit 3 the one whose settings the DSP has.
  `kit_sync` brings the second to the first: the hats' highpass, then every drum CC at 64. `drum_cc` then takes the curve from
  the 808's list, in which the same CCs stand in the same order, so the kit needs no table of its own. `hit_voice` has other hat hits.
- **Sequencer:** a step plays through `note_on` and `hit_voice`, as MIDI does. Random patterns are computed step by step from
  their number (`gen_bass`, `gen_drums`), so a number always gives the same pattern.
- **Display:** `show_poll` draws the three digits from the present state every 8 ms, whatever changed it, and runs the label's and
  message's times. After 10 s without a key or the wheel it lets `sav_draw` show the sequencer's steps while that runs.
- **Hold-ups:** the MIDI clock's 16ths are counted in the interrupt (`rt_byte`, the high nibble of `EV`), so that `seq_step` can pass
  over those that came during a long program load. They count only while the sequencer runs, so that Stop and Continue keep the place.
  The internal clock takes them one after the other. It counts in a byte, so `seq_sync` catches up after each load that can be long.
- **Setups:** `SOUND` in `build_fw303.py` lists the RAM bytes of a setup and the largest value of each. A slot is 48 bytes: a
  marker, the values, a checksum. The marker is written last, so a save cut short leaves an empty slot.

### Memory

| EPROM address | Holds |
|---|---|
| 0x0000 | Vectors; the ID string at 0x0030 |
| 0x0044-0x241F | Code |
| 0x2420-0x2602 | Note table, boot DSP program, font, pages, keys, lights |
| 0x2603-0x34BA | The five DSP programs, 3 bytes an instruction |
| 0x34BB-0x7F18 | Tempo, LFO, pattern, start-value, drum and curve tables |
| 0x7F19-0x7FFF | Free: 231 bytes, filled with 0xFF |

| EEPROM address | Holds |
|---|---|
| 0x000-0x17F | 8 setups of 48 bytes |
| 0x180-0x3E7 | Program 5: [the format](MANUAL.md#how-it-is-stored) |
| 0x3E8, 0x3EA, 0x3EB | MIDI channel, program change on / off, CC on / off (as in the original firmware) |
| 0x3F8 | Power-on load: 0xA3 a DSP program at EEPROM 0 (for developers), 0x00 nothing, anything else normal |
| 0x3F9 | Drum channel |
| 0x3FA, 0x3FB | The signature of these settings, `SIG1` `SIG2`: `ee_init` sets them right at a start without it, and writes it last |

The CPU's 256 bytes of RAM are mapped byte by byte in `fw303.asm`'s header. The stack has 33 bytes.

## The DSP programs

| MIDI program | File | Made by | Instructions |
|---|---|---|---|
| 0 | `tb303.asm` | by hand | 237 |
| 1 | `tb303x606.asm` | `gen_lite606.py` from `tb303.asm` and `tb606.asm` | 256 |
| 2 | `tb808.asm` | `gen_808.py` | 242 |
| 3 | `tbsq606.asm` | `gen_sq606.py` from the same two | 255 |
| 4 | `tbmax606.asm` | `gen_max606.py` | 256 |
| 6 | made when it is loaded: `gen_duo606.py` | from program 1's kit, twice | 256 |
| (power-on) | `boot57.asm` | by hand | 28 |
| (not in the image) | `tb606.asm` | by hand; the source of the 606 kit in programs 1 and 3 | 122 |

Program 5 is not in the image: it is what the user has stored in the EEPROM.

**Program 6** takes no room for words. Its two kits are program 1's, so `duo_load` sends those words twice, the first time with every slot
of the kit 0x40 higher and OUT L at the end; no-operations before them put the `idle` where program 1 has it, so that the ending is
program 1's too. The build makes the same program from `gen_duo606.py` and compares. The left kit gets the 808's settings by the code
that programs 1 and 3 have for it. `SF_KITD` says which kit is in hand while a hit or a control is written, and `kit_wr` adds the 0x40.

**Program Changes 7 to 10** are programs 1, 3 and (9 and 10) 0 with a setting (`prog_pick`, and `virt_get` for the display). `PROG` and the setups know
only 0 to 6.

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
- **Reads.** Read every slot that a control should reach in every sample, before any branch, with `c(xx)` or with `c*` after an `lcak`. (Raw panel
  values, `c(20)`-`c(2f)`, only if you want them.)
- **Two operations in one word.** `lacc c(3b) ; sfmo 0` is one instruction. The store or mode change on the right belongs to the
  same word, and a store happens first.
- **Setup words.** The first two words of every program are ST0 and ST1, the same in all of these.

### How the 8051 loads and controls a program

`rom_load` sends command 0x66, 258 words of 3 bytes (short programs are filled up with zero words), then 0x6F. `vconst` then
writes a start value to every slot the program reads (`VINIT1`-`VINIT5`), and `ui_apply` writes the panel's values. All of it
takes about 20 ms.

After that the 8051 writes one coefficient at a time (`dsp_wr`): command 0xEA, the slot, 4 bytes, command 0xEF.

- **A write lands only if the running program reads that slot.** It takes effect when the program reads it. So `vwr` checks a write
  against `READS`, a bitmap that `tms57002asm.reads()` takes from the program's instructions. (The lists of start values and hits are checked
  by the build and tests, and written directly.) `tb303.asm` reads `c(20)`-`c(2f)` for no other
  reason than to let the raw panel values land.
- **States can be written too.** A new note writes the envelopes' states (`c(1b)`, `c(1c)`) to full and the oscillator's current
  increment (`c(1d)`) to the new pitch. A legato note writes only the target (`c(10)`), and the program glides to it.

### Writes that get stuck

Measured on a real unit: a write to a slot that the program never reads stays in the host port, and the **next** write, to whatever slot, is
stored with the stuck one's data, whole or in part. A host read of the stuck slot frees it (60 times of 60), but the
value is lost: slots that no program read kept their old value, whatever was written to them.

The built-in programs are known, so the firmware never makes such a write. For a program from outside (program 5, ops 09-0B, op 05, the
autoload) it works out what the program reads while the instructions pass through: `rm_word` looks at each one and keeps a bit for every slot
the 8051 can write, in `RMAP`. Those 7 bytes of RAM hold pans in the drum programs and are free in these. `vwr` and `cwr` then skip
what is not read. Reading back after each write was the other way. Skipping was chosen because it

- costs less: a write takes 48 us in program 0, 84 us with the look into `RMAP`, and 46 us when it is skipped; a read back would add
  about 60 us and the wait for the DSP to every write;
- never has a stuck write at all, so it does not depend on how fast a read must follow, which was not measured;
- needs nothing of the program. A host read works only in a program with [the usual ending](#the-ending).

`rm_word` counts only what is read in every sample for certain: `c(xx)`, and `c*` after an `lcak`, up to the first branch or the `idle`.
An `rptk` ends it for `c*` until the next `lcak`, since the repeated instruction may move the pointer many times. One slot too few leaves a control without effect, one too many could spoil a write.

What is not known to be read must be written all the same when a program is loaded: 0 to every slot, a stored program's coefficients. `all_reads`
does that while a helper program runs that has a `lacc` for each slot, so that every write lands; the real program is
loaded after it. This relies on the coefficient memory keeping its contents through a program load (command 0x66). Checked on a real
unit: two sets of values in ten slots that no built-in program reads stayed as they were through five short loads and one long one (0.18 s)
each. Programs 0-4 do not depend on it: they get all their values after the load.

Op 02 of the monitor may write any slot. It reads the slot back before anything else is written, which frees it. Without the usual ending
that is not possible, so ops 01 and 02 are refused then (`RM_HOST`).

### Program 5, from the EEPROM

[MANUAL.md](MANUAL.md#how-it-is-stored) has the format, a worked example and the order to send it in; `tests/user_program.py` makes it.
`p5_check` reads the whole at reset and after a poke to the region and keeps the result in `P5OK`. A switch reads it only once:
`p5_load` runs `all_reads`, writes the listed coefficients as they come from the EEPROM's bus, then streams the instructions into
the DSP, and compares the sums at the end. They run over the instructions first, so it works out what the coefficients add. If they are wrong
after all, program 0 is loaded over it. `vconst` and `ui_apply` are left out.

The main loop stands still meanwhile: 182 ms for `mono101` (155 instructions, 26 coefficients), 190 ms at most, in the emulator. Most
of it is the EEPROM's bus, about 0.23 ms a byte. The interrupts
go on, so 63 MIDI bytes can wait in the ring (20 ms of a full line, much longer in ordinary use), and the clock is counted.

`is_p0` is the test for "takes what program 0 takes", used for the CCs, the pages, FX mode and "no drums".

### The ending

Every program ends with the same five instructions:

    bioz NN        # no host read waiting: go to the idle
    lacc c(ff)     # the slot the 8051 asks for, in the top byte
    lcaa
    lpc c*         # send that coefficient to the 8051
    idle           # NN: wait for the next sample

The original firmware's DSP programs end the same way. The five let the 8051 read any coefficient back (`dsp_rd`), which the SysEx monitor uses. In a program
from outside that lacks them, ops 01 and 02 on the DSP are refused. `NN` must be the address of the `idle`. On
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
   value of the `Pr` page and of `PROG` in `SOUND`. (Numbers 5 to 10 are taken: `prog_pick` decides what a number means.)
3. In `fw303.asm` let `prog_pick` choose it. If it has no 303 voice, add it to the check at the top of `put_note`. If it has drums, look at
   `get_kit`, `DRUMMAP` and `STEPVOICES`.
4. Free some room: a full program takes 774 bytes and its start values 5 bytes each, and 231 bytes are free. (A program made of parts of another one, as number 6, needs far less.) The largest
   tables are the drum curves (`DRUMTAB`) and the voice curves (`VTAB`).

**To try a DSP program on a unit without burning a chip** load it by SysEx: ops 09, 0A and 0B
([MANUAL.md](MANUAL.md#loading-a-dsp-program-by-sysex) and `fw303.asm`'s header have the frames, `load_program` in
`tests/mon.py` makes them), then set its coefficients with `02 poke` in space 3. Nothing is stored. While such a program is in
(`LDIX` = 0xFF, `PROG` = 0) the firmware writes what it writes in program 0, as far as the program reads it, and a program change loads one of the unit's own. One of
up to 200 instructions can also be stored as [program 5](#program-5-from-the-eeprom).

The older way, by the EEPROM, still works: write the 774 bytes to address 0 with `02 poke`, load them with `05 eeload`. It
overwrites setups 0-7, program 5 and the preset data the original firmware keeps there.
