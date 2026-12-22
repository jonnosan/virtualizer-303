# Tests

    uv run --no-project --with playwright python tests/run.py

runs every `test_*.py` here in headless Chrome. Each can also be run by itself, with words from a test's name to pick tests.
None of them uses a MIDI device.

| File | Tests |
|---|---|
| `test_app.py` | the whole page as a person uses it, every view, on the demo unit; connecting through a stand-in for Web MIDI |
| `test_core.py` | frames, controls, setups and the `Unit`, against the firmware |
| `test_demo.py` | the demo unit, against the reference emulators |
| `test_dsp.py` | the DSP lab's assembler, packages and upload |
| `test_site.py` | the published files by themselves: every view, no missing file, no other host, no dead link into the repository |

`shots.py` is no test: it takes pictures of every view into `shots/`. `app_page.py` is what it shares with `test_app.py`.

`core/vectors.json` holds what the firmware itself does: its tables, and what its image answers on the 8051 emulator of the
firmware's tests. After a change to the firmware write it again (about 90 seconds; plain Python):

    python tests/core/make_vectors.py

The firmware is taken from the folder above this app; `--fw` names another one. `test_core.py` then shows what in `js/params.js`, `js/setup.js` or
`js/unit.js` no longer agrees, and whether the demo unit runs the same image.

`data/dsp.json` holds what the firmware's own Python assembler makes of its DSP programs. Write it again with
`python tests/make_dsp_golden.py`. `test_dsp.py` also plays three of the example programs of `assets/programs/` in the firmware's DSP
simulator (`../tests/tms57002sim.py`); without it, it says that it skips them.

`data/demo-board.json` and `data/demo-sound.json` hold what the firmware's image does on the Python emulators of the firmware's tests, which
the demo unit must match write for write and sample for sample. `python tests/make_demo_golden.py board` (half a minute) and `sound` (some
minutes) write them again from `assets/firmware-3.03-plain.bin`. They include a program stored as number 5.

`data/firmware-3.03-b3-early.bin` is an early build 3, whose ping ends in 0. `test_app.py` gives it to the demo unit in one test, to see that the
page still works with it and offers nothing that it lacks. Do not replace it with a newer image.

On GitHub (`CI` is set) `run.py` gives a file that fails a second try, because many tests run against the clock. The sound goes to
no device (`--disable-audio-output`).

`test_app.py` also looks for private paths and e-mail addresses in the whole repository. Set `PRIVATE_WORDS` (separated by commas) to have it look
for words of your own too.

`real_unit.py` is no part of this: it runs `test_app.py`'s tests on a real unit, and it writes to the unit.
