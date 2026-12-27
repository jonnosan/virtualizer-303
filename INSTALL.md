# Installing firmware 3.03

The DSP1000P cannot be updated over MIDI. Its program is in a socketed 28-pin EPROM on the board behind the front panel, and
new firmware means a new chip. Nothing in the unit is modified: put the original chip back and it is a DSP1000P again.

The [web editor](https://vp303.jamtronix.com/#install) takes you through the same steps, one at a time: it saves your presets over MIDI, offers the files with their
checksums and asks the unit afterwards what is in it. A make-believe unit lets you try that first.

**You do this at your own risk.** The unit runs on mains voltage inside. Switch it off, unplug the mains lead and wait a few
minutes before you open it, and do not touch the power supply. If you are not used to working inside mains equipment, ask
someone who is.

What follows was done on one unit ([what was tested](README.md#status)). Yours may differ in details.

## What you need

- A blank 28-pin EPROM or EEPROM: a 27C512-class chip such as the Winbond **W27C512** (used on the tested unit;
  electrically erasable), or a 27C256. The 27C256 image has not been tried on a unit.
- An EPROM programmer that supports the chip.
- A screwdriver, a chip puller or a small flat blade, and protection against static.
- A computer with a MIDI interface, for the backup.

## 1. Back up the unit

Do this with the original chip still in.

### Why

3.03 keeps its data in the same 1 KB memory (EEPROM) that holds the original firmware's 100 presets and its settings:

| EEPROM address | Original firmware | 3.03 |
|---|---|---|
| 0x000-0x17F | the effect and variation numbers of all 100 presets, and the parameters of presets 1-23 | the eight setups |
| 0x180-0x3E7 | the parameters of the other presets | [a program of your own](MANUAL.md#a-program-of-your-own), if you store one |
| 0x3E8 | MIDI channel | MIDI channel of the 303 |
| 0x3EA, 0x3EB | program change and controller switches | the same; turned on at the first start |
| 0x3F8-0x3FB | not used | start-up switch, MIDI channel of the drums, two bytes that mark the settings as 3.03's |

The first start writes a few of the settings ([which](#what-the-first-start-does)), no presets. Playing writes nothing. **Saving a setup does**, and because of how the presets are laid out,
even one saved setup spoils several of them. The saves start only when you press STORE twice or send CC 117. Changing a
channel on the pages `Ch` and `dC` writes those settings. A program of your own is written only by a computer that sends it.

### How

1. Send the original firmware this SysEx message and record the reply as a `.syx` file:

   `F0 00 20 32 7F 07 4F F7`

   The reply is a dump of the whole memory, 1,184 bytes long. The
   [background page](https://github.com/jonnosan/jtx-undocumented-midi-details/tree/main/dsp1000p) describes the command, the
   format, and how to load a dump back. The unit does not answer if its MIDI channel is set to `-` (off).
2. While you are there, set the original firmware's MIDI menu (hold IN/OUT and STORE) for 3.03, which takes these settings
   over: channel `c` = the channel you want for the 303. (You can also set it later, on 3.03's page `Ch`.)

## 2. Take the original chip out and read it

1. With the mains lead out, take the top panel off to reach the board behind the front panel. The chip is the large
   socketed 28-pin one with a DSP1000P revision label. It may be held in the socket with a dab of glue.
2. Note which way round it sits: which end has the notch. On the tested unit **the notch points toward the top panel**, and a
   small white mark on the board shows the notch end.
3. Lift it out evenly, a little at each end, so that no pins bend.
4. Read it in the programmer as a 27C256, read it a second time, and check that the two are the same. Keep the file.
5. Put the original chip somewhere safe, pins in conductive foam. **Never erase or program it.**

## 3. Burn the new chip

| Chip | File in [firmware/](firmware/) | Size | Checksum (sum of all bytes) |
|---|---|---|---|
| 27C512, W27C512 | `dsp1000p-303-3.03-27c512.bin` | 65,536 bytes | `0063C14E` |
| 27C256 | `dsp1000p-303-3.03-27c256.bin` | 32,768 bytes | `0031E0A7` |

SHA-256:

```
4dc6475bd4301b8ebdfdb27ad8c332fbb49814d043bb2f5cdba94b07a9a4bc21  dsp1000p-303-3.03-27c512.bin
b84f9379b4d34b33d237cb58746c8da765cb58a9d602f1023fe000437c18e1a6  dsp1000p-303-3.03-27c256.bin
```

**Burn the files as they are.** The unit's board crosses data lines D3 and D4 on the way to the EPROM. These images are
already swapped to match, so do not swap anything again. The 64 KB file is the same 32 KB image twice, because the socket is
wired for a 32 KB chip.

1. Select the exact chip type in the programmer and let it read the chip's ID. (A W27C512 reads `DA 08`.) **An ID that is
   wrong by a single bit usually means a bent pin or a bad contact**, not a wrong chip: check the pins and the seating
   before you go on.
2. Blank check. If the chip is not blank, erase it.
3. Load the file as plain binary at address 0 and compare the checksum with the table.
4. Program and verify.
5. Clear the programmer's buffer, read the chip back, and compare the checksum again.

## 4. Fit it

1. Check that all 28 pins are straight and at the right width for the socket.
2. Put the chip in **the same way round as the original**: on the tested unit, notch toward the top panel, at the white mark.
   A chip fitted the wrong way round is usually destroyed at power-on.
3. Press it home evenly and look along both sides for a pin that is folded under or outside the socket.
4. Close the unit before you connect the mains.

## 5. First power-on

The display shows ` 3.` for about 0.8 s, then ` 03` for about 0.8 s (3.03 in two halves), then ` --`: ready.

Turn your monitors down, play a note on the 303's channel, and turn up slowly. OUT L plays the bass voice.

The [quick start](MANUAL.md#quick-start) goes on from here.

### What the first start does

3.03 looks for two bytes of its own beside the settings (0x3FA, 0x3FB). If they are not there, the settings are another firmware's, and it
sets them right once: the 303's channel stays if it is 1 to 16, else it becomes 1; the drum channel stays if it is 1 to 16, else 10;
program changes and control changes are received; the start-up switch is off. Then it writes the two bytes. The presets are not touched.
It happens again after you load a memory dump that was made with the original firmware.

### Nothing happens

| What you see | What to try |
|---|---|
| Display dark or stuck | Power off, unplug. Check the chip's direction and its pins, then read it back in the programmer |
| ` --`, but no sound when you play | Wrong MIDI channel, most likely (the display does not show notes). Press ENGINE L, then EDIT B until `Ch` shows, and set it. 0 means off |
| Notes work, control changes do nothing | The stored controller switch is off. Send `F0 00 20 32 7F 07 48 02 02 6B 07 00 00 01 F7` |
| Notes work, program changes do nothing | The stored program change switch is off. Send `F0 00 20 32 7F 07 48 02 02 6A 07 00 00 01 F7` |
| The channel is right, but there is no sound | Program 2 or 4 (drums only) is loaded: press ENGINE L and choose 0. Check OUT L and the operating level switches at the back |
| Still no sound in program 0 | EEPROM byte 0x3F8 may be 0, a developer setting that loads no sound program. Send `F0 00 20 32 7F 07 48 02 02 78 07 00 00 66 F7`, then switch off and on |

The SysEx messages write one settings byte each; they take effect at once, except the last one.

## Going back to the original firmware

1. Mains lead out. Swap the chips, with the same care about the direction.
2. If you have never saved a setup, your presets are untouched. Only check the channel in the MIDI menu, in case you changed
   it on the page `Ch`.
3. If you have saved a setup, the original firmware finds changed data where its presets were. Do one of these:
   - **Load your dump back**: MIDI menu, page `d` = 1, STORE, then send the `.syx` file to the unit. This brings back your
     own presets and MIDI settings. (This way of loading was read from the original firmware's code and has not been tried on a
     unit. The background page has the details.)
   - **Factory reset**: hold EFFECT and STORE while switching on, for about 2 s. All 100 presets go back to the factory ones;
     your own are lost. Then check the MIDI menu.
