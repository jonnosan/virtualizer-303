# Tests

    npm test                 # no browser, no device: about a minute. Give a slow test time: at its limit it would keep the page from going out
    npm run test:browser     # the built page in headless Chrome (needs uv and Chrome): about a quarter of an hour
    npm run walk             # the same page, held to the kit's list of what every panel must have; `-- --shots FOLDER` for pictures

No test touches a MIDI device. Where one needs a unit it uses the real firmware image on the demo unit's emulated board, on pretend time (`pretend.ts`): a minute of
the unit's life takes well under a second, and every run is the same to the byte and to the millisecond. `cable.ts` puts such a unit behind a pretend MIDI
interface that can be unplugged and that can lose or delay messages.

| File | Tests |
|---|---|
| `device/core.test.ts` | frames, controls, setups, the log's words and the `Unit`, against the firmware (`data/vectors.json`) |
| `device/dsp.test.ts` | the DSP lab: assembler, packages, upload, program 5, installing, each broken off everywhere |
| `device/demo.test.ts` | the demo unit against the reference emulators, write for write and sample for sample |
| `model.test.ts` | what the page does since version 6 and did not do before: an interface that goes and comes back, another port, a unit that is switched on later, a tab that nobody looks at |
| `breaks.test.ts` | jobs that meet each other or break off, and what the page says then: letting go while setups are written, what runs after a job, Stop at the last moment, a note whose end got lost, a second tab beside the steps for the original firmware |
| `repo.test.ts` | nothing private in the repository; the README's claims; the images |
| `workflow.test.ts` | who may publish what, and how `next` is put beside the live page |
| `code.test.ts` | the examples and the editor of the Sound code tab, the steps of the Firmware tab, old addresses |
| `browser.py` | the built page: the demo unit in its worker, its sound measured (pitch and level of both outputs), under the content policy, in a sub-folder. With `OLD_PAGE` also how fast it is beside the old page |
| `app.py` | the whole page, used as a person would on the demo unit: every tab and nearly every control, by mouse, finger and keyboard, jobs that break off, files. What the unit did is read from its memory. `python tests/app.py WORDS` runs the tests whose name has the words |
| `walkunit.ts`, `../checklist.json` | the pretend unit for the kit's walk, and what the walk has to be told |
| `golden/` | the page as it was before version 6 beside this one, see below |

The three in `device/` are the tests of version 5, in its JavaScript, on the new modules. Most of `app.py` is version 5's `test_app.py`, on the new views.

## The golden tests

    git worktree add ../v5 v3.03                     # or a clone, at 0edd945
    OLD_PAGE=.../v5/web npx vitest run tests/golden  # about a quarter of an hour

They run the old page's own files and the new ones, each on a unit of its own, and compare every message with the millisecond at which it was sent, what the unit
holds afterwards (RAM, EEPROM, the DSP's coefficients), what is kept in the browser and what the page shows or says: every control of every program and kit,
notes and slides, patterns, the sequencer, keys and wheel, program changes, channels, setups, polling, the DSP lab with program 5 and the start at power-on, and
the steps for a unit with its original firmware. Each also with answers that are lost or come late, requests that are not heard, and a line that goes
dead for good. They also let either page go on with what the other one left in the browser. Without `OLD_PAGE` they are skipped, as on GitHub.

`src/claims.ts` rests on them: a part that was tried on a real unit with version 5 counts as tried only as long as they pass. Run them before a change to `unit.ts`,
`connection.ts`, `model.ts`, `lab.ts` or `src/dsp/` goes out.

## The data

`data/vectors.json` holds what the firmware itself does: its tables, and what its image answers on the 8051 emulator of the
firmware's tests. After a change to the firmware write it again (about 90 seconds; plain Python):

    python tests/make_vectors.py

The firmware is taken from the folder above this one; `--fw` names another one. `core.test.ts` then shows what in `src/` no longer agrees, and whether the demo
unit runs the same image.

`data/dsp.json` holds what the firmware's own Python assembler makes of its DSP programs. Write it again with `python tests/make_dsp_golden.py`.

`data/demo-board.json` and `data/demo-sound.json` hold what the firmware's image does on the Python emulators of the firmware's tests, which
the demo unit must match. `python tests/make_demo_golden.py board` (half a minute) and `sound` (some minutes) write them again from
`assets/firmware-3.03-plain.bin`. They include a program stored as number 5.

`data/firmware-3.03-b3-early.bin` is an early build 3, whose ping ends in 0: the golden tests see with it that the page still works with such a unit and asks for
nothing that it lacks. Do not replace it with a newer image.
