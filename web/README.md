# virtualizer-303 in the browser

A web page that plays and controls a DSP1000P with firmware 3.03: every sound control, the drum kits, the sequencer, the LFOs and
the setups, a live copy of the front panel, and a lab for DSP programs of your own. Without the hardware it runs a demo unit: the
real firmware image on an emulated unit, with sound.

**It is live at <https://vp303.jamtronix.com>.** The firmware is in the folder above this one: [README](../README.md),
[manual](../MANUAL.md), [installing](../INSTALL.md).

It is a static page: plain ES modules, no framework, no build step, nothing loaded from elsewhere. It needs Chrome or Edge on a
computer.

## Serve it

Any web server will do, also in a sub-folder. Browsers give MIDI only to `https` addresses and to the computer itself:

    python -m http.server 8000 --bind 127.0.0.1

Then open `http://127.0.0.1:8000/`. Opening `index.html` as a file does not work: browsers load modules only from a server.

The page's own policy (the Content-Security-Policy in `index.html`) keeps it from loading or sending anything elsewhere.

`js/ui/links.js` holds the addresses of the manual and the other documents. They point to the files on GitHub, as only this folder is on
the web server.

## Publish it

The live page is the `gh-pages` branch: the folder that `make_site.py` writes, put there by hand after the tests have passed.

## Test it

    uv run --no-project --with playwright python tests/run.py

runs everything in headless Chrome (about twelve minutes). `tests/test_app.py` uses the whole page as a person would, every view, on
the demo unit. No test touches a MIDI device. [tests/README.md](tests/README.md) has the rest.

    uv run --no-project --with playwright python tests/shots.py

takes pictures of every view into `shots/`.

## Builds of the firmware

The page works with builds 2 and 3 of firmware 3.03, and with the early ones that also call themselves build 3. It asks the unit with a ping:

- **The last byte of the answer** says what the build can do (`featuresOf` in `js/params.js`): 1 program 5 and writes that never spoil
  others, 2 the max 606's clap, 4 the kit choice. Early builds answer 0. The page looks at each bit by itself, never at the whole answer, so
  that a later build can add some. It shows only what the unit has.
- **With a 0 there** the max 606 has its compressor in place of the clap (kit `max606c`), the display shows notes and has no page `bo`, and
  the second oscillator is silent at power-on.
- **In build 2** the SysEx monitor also works in the memory that keeps some drum pans, so the page sends those again behind its requests
  (`_spoils` in `js/unit.js`).

The demo unit runs the released build 3: `assets/firmware-3.03-plain.bin` is `../firmware/dsp1000p-303-3.03-27c256.bin` with bits 3 and 4
of every byte exchanged, the same as the `build/plain.bin` that `../build.py` writes. After a change to the firmware replace it and write the
tests' data again ([tests/README.md](tests/README.md)).

## What has been tried on a real unit

**Build 3 has not been tried on a real unit yet**; the features below were tried with build 2. The page says so too: `BUILD_NOTE` in
`js/ui/status.js`.

Whatever has only run on the demo unit carries a small "untested" label in the page. The labels come from one table,
`js/ui/status.js`: after a test on the hardware set that feature's `tested` to `true`.

## How it is put together

| Folder or file | What it does |
|---|---|
| `js/wire.js`, `js/webmidi.js` | the monitor's SysEx frames; Web MIDI ports |
| `js/unit.js` | the unit: requests one at a time, notes and controls, display, keys, setups |
| `js/params.js`, `js/patterns.js`, `js/setup.js`, `js/stored.js` | every control with its range and meaning, the kits, what each build can do; the patterns; the format of a setup, and of the stored program 5 |
| `js/demo/` | the demo unit: 8051, board and DSP, in a worker |
| `js/dsp/` | the DSP lab: assembler, checks, program packages ([docs/dsp-program-format.md](docs/dsp-program-format.md)), upload, program 5 (`store.js`), locks between tabs |
| `js/ui/app.js` | the page's state: connection, values, sending controls at a bearable rate |
| `js/ui/controls.js`, `keyboard.js`, `panel.js`, `connect.js` | knobs and menus; the keyboard; the front panel; the bar at the top |
| `js/ui/views/` | one file for each view |
| `css/` | `base.css` colours and controls, `panel.css` the top of the page, `views.css` the views |

Texts from files (setups, DSP programs) only ever become text nodes, never HTML.

What the page keeps in the browser: the MIDI ports chosen last, the names of setups, the demo unit's memory, and a backup of the
unit's setups while a DSP program is being uploaded or is installed.

What the page never does, whatever happens on the line: it sends nothing but a ping before firmware 3.03 has answered, or
after a silence until it has answered again; it does not
share a unit with a second tab of itself; it does not write kept setups into a unit they do not seem to come from without asking; it does
not store a program over another one without asking.

Times it allows for: 0.22 s after a change to program 5 (the unit takes up to 0.19 s and hears nothing), 0.6 s and more for the answer to
a program load (op 05 takes 0.22 s), 0.5 s for a write near the stored program, which the unit then checks.

## Credits

The DSP emulation and the assembler rest on the TMS57002 core of [MAME](https://www.mamedev.org/): [THIRD_PARTY.md](THIRD_PARTY.md).

## Licence

[MIT](../LICENSE), as the firmware. What derives from MAME keeps its BSD-3-Clause licence.
