# virtualizer-303 in the browser

A web page that plays and controls a DSP1000P with firmware 3.03: every sound control, the drum kits, the sequencer, the LFOs and
the setups, a live copy of the front panel, and a lab for DSP programs of your own. Without the hardware it runs a demo unit: the
real firmware image on an emulated unit, with sound.

**It is live at <https://vp303.jamtronix.com>.** The firmware is in the folder above this one: [README](../README.md),
[manual](../MANUAL.md), [installing](../INSTALL.md).

It is TypeScript and Preact on [jtx-panel-kit](https://github.com/jonnosan/jtx-panel-kit), which has the parts that all our panels share. The built page is static
files, and nothing is loaded from elsewhere. It needs Chrome or Edge on a computer.

    npm ci
    npm run dev                      # at the address it prints
    npm run typecheck && npm test
    npm run build                    # into dist/
    npm run walk                     # the built page in Chrome, held to the list of what every panel on the kit has (needs uv)
    npm run test:browser             # its own browser tests

Browsers give MIDI only to `https` addresses and to the computer itself. The built page works in any folder of a web server; opened as a file it does not,
since browsers load modules only from a server.

The page's own policy (the Content-Security-Policy, in `vite.config.ts`) keeps it from loading or sending anything: it is the kit's, and a little stricter. The
firmware's image, which the page needs for the files for the chip, and the example programs are parts of its own code. The demo unit reads the image from its address
and compiles its DSP programs while it runs; it does so in a worker, which a page's policy doesn't reach, so the page itself may do neither.

## Publish it

`.github/workflows/pages.yml` tests and builds `main` and publishes it at the address, and the branch `next` at `/next/` beside it. Nothing in `next` can
stop or change the live page. Its first lines say how to start it by hand.

These addresses stay as they are, since others link to them: `assets/firmware-3.03-plain.bin`, `assets/programs/`, `docs/dsp-program-format.md`, and the tabs `#play`,
`#drums`, `#sequencer`, `#modulation`, `#setups`, `#lab` (Sound code) and `#help`. `#midi` and `#install`, which had names of their own before version 6, lead to
`#log` and `#firmware` (`src/addresses.ts`).

## Test it

[tests/README.md](tests/README.md). No test touches a MIDI device.

## What the unit can do

The page asks the unit with a ping:

- **The last byte of the answer** says what the firmware can do (`featuresOf` in `src/params.ts`): 1 program 5 and writes that never spoil
  others, 2 the max 606's clap, 4 the kit choice, 8 program 6 and Program Changes 7 to 10. The page looks at each bit by itself, never at the whole answer, so
  that a later version can add some. It shows only what the unit has.

The demo unit runs the released image: `assets/firmware-3.03-plain.bin` is `../firmware/dsp1000p-303-3.03-27c256.bin` with bits 3 and 4
of every byte exchanged, the same as the `build/plain.bin` that `../build.py` writes. After a change to the firmware replace it and write the
tests' data again ([tests/README.md](tests/README.md)).

## What has been tried on a real unit

Whatever has only run on the demo unit carries a small "untested" label in the page. The labels and this table come from `src/claims.ts`.

| Part | On a real unit | How |
|---|---|---|
| Connecting to a unit through a MIDI interface | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: connected, left and connected again |
| The MIDI interface unplugged and in again: the page goes on by itself | no | New in version 6; on a simulated unit only |
| Another MIDI port chosen while connected | no | New in version 6; on a simulated unit only |
| Changing the unit's MIDI channels | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: set to 7, read back, and set back to 9 |
| The mirrored display, lights and keys | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: four keys, and the pages that they lead to |
| Turning the wheel from the page | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: four steps up and down |
| Changing the program | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: 0 to 4 and 6 to 10 |
| The sound controls | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: 21 controls moved in program 0, and read back from the unit |
| The second oscillator's controls | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| Drive and output level | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| The delay controls | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| The live input and FX mode | yes | Version 5, December 2026: tried by hand, it worked. Version 6 sends the same (tests/golden) |
| Playing the unit from the page | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: three notes, two of them overlapping, recorded: the pitch right, silent after |
| Playing the drums from the page | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: the eleven drums, recorded |
| The drum controls | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: all controls of the 808 moved |
| The drum pans | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| Start, stop, tempo and the live position | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: started and stopped, recorded; the position moved |
| Following a MIDI clock from another device | yes | Version 5, December 2026: tried by hand, it worked. Version 6 sends the same (tests/golden) |
| Choosing built-in and random patterns | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| The LFO controls | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: every control moved and read back |
| Saving, loading and erasing setups | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: one saved in slot 7 and erased; the others the same before and after |
| Setups as files | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: all of them downloaded, four times the same |
| Uploading a DSP program | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: mono101 bass loaded, played and recorded, and the way back |
| Storing a program of your own in the unit | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden). Version 6, 28 Dec 2026: a stored program opened, and stored again |
| The 808 kit of programs 1 and 3 | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| The max 606's clap | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| Program 6, the 808 and the 606 together | yes | Version 5, December 2026: the page passed its own tests on a real unit. Version 6 sends the same (tests/golden) |
| Asking a unit whether firmware 3.03 is in it, on the Firmware tab | no | Version 5 counted it as tried, but there is no record of how; on a simulated unit only |
| Reading the presets of a unit with its original firmware | no | Not tried |
| Sending a backup to a unit with its original firmware | no | Not tried |
| A DSP program that starts at power-on | no | Not tried |

## How it is put together

| Folder or file | What it does |
|---|---|
| `src/wire.ts` | the monitor's SysEx frames |
| `src/unit.ts` | the unit: requests one at a time, notes and controls that never wait for them, display, keys, setups |
| `src/connection.ts` | the unit under the kit's Session: whether it answers, long jobs, other tabs. It adds no message |
| `src/model.ts` | the page's state, without its looks: connection, values, sending controls at a bearable rate, long jobs |
| `src/lab.ts`, `src/slots.ts`, `src/stockside.ts` | the jobs of the DSP lab; the eight setups; the unit with its original firmware |
| `src/code.ts`, `src/fitting.ts` | what the Sound code tab knows (the kit's SoundCode on top of the lab: examples, the editor, what is asked first); the steps to a new chip and back |
| `src/midilog.ts`, `src/stock.ts` | each message in words, for the kit's log; the original firmware: backup, files for the chip, a make-believe unit |
| `src/params.ts`, `src/patterns.ts`, `src/setup.ts`, `src/stored.ts` | every control with its range and meaning, the kits, what each build can do; the patterns; the format of a setup, and of the stored program 5 |
| `src/setupfiles.ts` | names and files of setups |
| `src/demo/` | the demo unit: 8051, board and DSP, in a worker, and its sound |
| `src/dsp/` | the DSP lab: program packages ([docs/dsp-program-format.md](docs/dsp-program-format.md)), upload, program 5 (`store.ts`), locks between tabs. The assembler and its checks are the kit's |
| `src/claims.ts`, `src/links.ts`, `src/served.ts` | what was tried on a unit; addresses out of the page; files beside the page |
| `src/main.tsx`, `src/app.tsx`, `src/addresses.ts` | where the page begins; the kit's frame with this unit's tabs; the tabs' addresses |
| `src/views/` | one file for each tab, and what they share: `controls.tsx` (knob, choice, menu, and the ones that belong to a control of the unit), `Keys.tsx` (the keyboard), `Front.tsx` (the unit's panel), `Notices.tsx`, `bits.tsx` |
| `src/style.css` | this page's own look, on top of the kit's |
| `checklist.json` | what the kit's walk can't know by itself, and the two rows that this page is excused from |

Texts from files (setups, DSP programs) only ever become text nodes, never HTML.

What the page keeps in the browser, under the same names and in the same form as before version 6: the MIDI ports chosen last, the names of setups, the demo unit's memory, and a backup of the
unit's setups while a DSP program is being uploaded or is installed, what storing a program 5 displaces, and the name of the DSP program that runs with the number of the one to go back to
(`virtualizer-303.dsp.running`). New: what was in a slot while another setup is written into it (`virtualizer-303.setups.before`, which the older page leaves alone); and, for one tab
until it is closed, how far its owner has got on the Firmware tab.

What the page never does, whatever happens on the line: it sends nothing but a ping before firmware 3.03 has answered, or
after a silence until it has answered again; it does not
share a unit with a second tab of itself, nor with a tab that has the page as it was before version 6; it does not write kept setups into a unit they do not seem to come from without asking; it does
not store a program over another one without asking.

Times it allows for: 0.22 s after a change to program 5 (the unit takes up to 0.19 s and hears nothing), 0.6 s and more for the answer to
a program load (op 05 takes 0.22 s), 0.5 s for a write near the stored program, which the unit then checks.

## Credits

The DSP emulation and the assembler rest on the TMS57002 core of [MAME](https://www.mamedev.org/): [THIRD_PARTY.md](THIRD_PARTY.md), which the built page has as `THIRD-PARTY.txt` too.

## Licence

[MIT](../LICENSE), as the firmware. What derives from MAME keeps its BSD-3-Clause licence.
