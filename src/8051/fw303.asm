; fw303.asm: firmware 3.03 for the Behringer DSP1000P, the 8051 host program. It turns the effects unit into a MIDI bass
; synth and drum machine with a sequencer. New code; SOURCE.md says what the DSP programs keep from the original firmware.
; Assembled with sdas8051; build_fw303.py makes the 32 KB image and generates the include files (phinc.inc, boot57.inc,
; font303.inc, ui303.inc, voice303.inc). SOURCE.md is the guide to the whole source tree.
;
; ---- What it does --------------------------------------------------------------------------------------------------
; Reset, port / timer / UART init; the DSP start-up (coefficient memory cleared, the boot program boot57.asm loaded);
; MIDI in on an interrupt-driven ring, parsed in the main loop (3-byte channel messages, running status, SysEx; real-time
; bytes F8-FF are taken in the interrupt, so they may sit anywhere); notes, CCs and program changes -> DSP programs and
; coefficients; a 16-step bass and drum sequencer on the internal tempo or MIDI clock; two LFOs; eight setups saved in
; the EEPROM; the front panel (display multiplex, key scan, wheel, pages, lights); a SysEx monitor for developers.
; 256 ms after power-up the DSP program of setup 0 (or program 0 with the default sound) is loaded.
;
; Panel drivers:
;   Display   8 banks 0x44-0x4B, one per 1 ms tick (each lit 1 ms in 8): 0x44 the half digit (blank, 1, -, -1),
;             0x45 0x46 the two digits, 0x47-0x49 the key LEDs (0x47 lights nothing), 0x4A 0x4B the level ladders. A 0 bit
;             lights a segment / LED. While the sequencer runs the right digit's point flashes for ~64 ms on each beat
;             (every 4th step; BEATT).
;   Lights    led_poll, every 8 ms: the key LEDs (IN/OUT the beat, EFFECT / VARIATION a random bass / drum pattern, STORE a
;             used slot on show, ENGINE L / EQ LO / EQ HI the Pr / cutoff / resonance page on show), and the sequencer's
;             step on the ladders: one LED, steps 1-8 up the left one, 9-16 up the right one; dark when stopped.
;   Power-on  " 3." from reset until T256 = 3 (768 ms), then " 03" until T256 = 6 (1536 ms): "3.03" in two frames,
;             since the half digit cannot show a 3. Then the idle display (disp_poll, whenever the UI is idle): the
;             number of the held note (0-127) while the gate is on, " --" with none. Redrawn only on a change.
;   Keys      KEYCODE = the code the last scan read (every 8 ms; 0 = none; two keys of a row = the OR of their codes,
;             build_fw303.KEYCODES). KEYNEW = a new press: set once, when a key has been down for the whole 6-scan
;             settle window (48-56 ms after first contact; a press of 48 ms or less never counts), to the code then
;             held; key_get returns and clears it.
;   Wheel     WHEEL = signed steps since the last wheel_get (which returns and clears them); one detent = one step,
;             clockwise = +1.
;
; Panel UI. It is fixed in the EPROM: a change is a change to build_fw303.PAGES / BUTTONS and a rebuild. The code reads two
; ROM tables made from them (ui303.inc):
;   PAGES     6 bytes a page: label 1, label 2, slot, max, programs (bit n: program n uses it; EDIT A / B pass over the
;             others), flags (bit 7: a settings byte in the EEPROM, not a coefficient; bit 6: virtual, virt_get / virt_set;
;             bit 5: signed; bit 4: marks). Settings pages: Ch = EEPROM 0x3E8, 0-16 (0 = MIDI off); dC = the drum
;             channel, EEPROM 0x3F9, 1-16 (slot 1 stands for it).
;   BUTTONS   3 bytes a key: code, action (ACT_*), argument (a page index); a 0 code ends it. EDIT A = page down, EDIT B =
;             page up (both wrap round), EQ LO / EQ HI / ENGINE L = the cutoff / resonance / program page, ENGINE R = the
;             waveform toggled (with a setup slot on show: load it), STORE = the setups page (with a slot on show: save to
;             it), IN/OUT = start / stop, VARIATION / EFFECT = a random drum / bass pattern. A combination of keys only
;             wakes the display. A key whose page the loaded program does not use shows "no" and does nothing. A program
;             change under a page that the new program does not use goes to the Pr page (panel_poll).
;   Messages  a word (or a random pattern's number) for 1 s, then what was there before: the page's label and value, or the
;             idle display. "Go" / "St" (IN/OUT), the number with the left digit's point lit (EFFECT, VARIATION), "SA" saved
;             and read back, "Ld" loaded, "no". A save or load asked for at the panel always shows its result.
;   Wake      with the display idle (or a message on it that came while idle), the first wheel movement (all steps within
;             0.3 s) only shows the page. Pr, woken so or after a program change took the page away: until a rest of 0.5 s.
;   Setups    STORE saves and ENGINE R loads only while a slot number is on show (on_rc); any other STORE shows slot 0.
;   Display   a key press: the current page's label (half digit blank, two letters) for 0.8 s, then its value; the
;             toggle key selects its page and shows the new value at once. A wheel step: the value, until 2 s after
;             the last step (8 s on the setups page). Then the idle display. Values are plain numbers (the half digit's 1
;             for 100-127). A CC that changes the shown value redraws it.
;   Wheel     a step moves the current page's value by 1, by 4 (ACC_K) when the step before was less than
;             ~120 ms ago (ACCT, 15 scans: 112-120 ms), clamped to 0..max. Steps that arrive within one main-loop pass
;             (wheel_get sums them) count as one move of their sum.
;   Values    VALS[17]: the value of panel slot 0x20 + i (the 17th, DLVL, is CC 86's delay level), set by a wheel step or
;             the toggle and by CC 70 + i, so display and MIDI agree.
;   Settings  a Ch / dC page starts from the setting in force (CHAN / DCH, the copies of the EEPROM bytes). A step changes
;             only EEVAL; 1 s after the last step (EET), or at once when the page changes, the byte is written to the
;             EEPROM (unless it holds that value already) and ld_settings re-reads the settings.
;   Timing    UIT (label / value), ACCT (acceleration) and EET (settings write) count key scans (8 ms) down to 0 in the
;             tick's ISR; a timer set between two scans runs out after N - 1 to N of them.
;
; SysEx monitor (host side for the tests: tests/mon.py):
;   request  F0 00 20 32 dd 07 48 op args... F7   dd: any value 0x20-0x7F, or the channel - 1 (low nibble).
;                                                  Answered whatever the MIDI channel setting (even off).
;   reply    F0 00 20 32 ch 07 08 op|40 ... F7    ch = channel - 1, low nibble. 7F op = refused (unknown op, too few
;                                                  arguments, or arguments out of range)
;   00 ping                          -> 40 03 03 03 00          version 3.3, build 3, flags 0
;   01 peek sp a0 a1 a2 n (n <= 64)  -> 41 sp a0 a1 a2 n <2n nibbles, high first>
;   02 poke sp a0 a1 a2 hi d0..d3    -> 42 sp a0 a1 a2 sum7     (1-4 bytes; bit n of hi = bit 7 of dn; the sum of the
;                                                               bytes read back, & 0x7F)
;   03 call a0 a1 a2 hi A B          -> 43 hi A B               (A, B after the call)
;   05 eeload a0 a1 a2 nlo nhi       -> 45 a0' a1' a2'          stream n = nlo | nhi << 7 3-byte words from
;                                                               EEPROM[a] to the DSP as a program load (command 0x66,
;                                                               3n bytes, command 0x6F); a' = the address after them
;   06 note k n g                    -> 46 k n g                coefficient k <- phase increment of note n,
;                                                               k + 1 <- 0x7FFFFFFF (g != 0) or 0; refused in
;                                                               the programs without a 303 voice, 2 and 4
;   08 romload                       -> 48                      reload the current DSP program with the whole power-on
;                                                               sound (LFOs, delay sync, tempo and patterns too)
;   A DSP program straight from SysEx, 258 words (ST0, ST1, 256 instructions; fill up with 0):
;   09 load begin                    -> 49                      command 0x66
;   0A load data i hi d0..d5         -> 4A i'                   frame i (0-128, sent & 0x7F): two words, MSB first, as the
;                                                               bytes of a poke; i' = the next frame's number
;   0B load end                      -> 4B                      command 0x6F; refused before all 129 frames are in
;   A data frame that is not the next one, or not of this length, is refused and changes nothing: send the right one. From 09
;   to 0B nothing else reaches the DSP (notes, CCs, LFOs, steps are lost there), and ops 01-07 are refused. 2 s without a good
;   frame (LD_T), a program change, op 08 or a setup load: the unit's own program again. After 0B: PROG = 0 and LDIX = 0xFF.
;   Notes and CCs write the slots program 0 has them in, whether this program reads them or not; its start values are the
;   host's to write (02 poke, space 3). Cn, also C0, or a wheel step on page Pr, loads a normal program again.
;   Addresses: a0 | a1 << 7 | a2 << 14. Spaces: 0 IRAM 00-FF, 1 code (read only), 2 EEPROM 000-3FF, 3 DSP coefficients
;   (byte address = 4 x slot + byte, MSB first; a poke writes one whole word). An EEPROM poke re-reads the MIDI settings.
;   A poke or call with wrong arguments can stop the firmware until the next power-on.
;
; MIDI:
;   notes on the 303's channel    note_on / note_off, or key_on / key_off while the sequencer runs (a held key transposes)
;   Bn 70..85 v      VALS, slot 0x20 + (cc - 70) <- v << 24 (the raw copy) and the voice coefficient VMAP names for it
;   Bn 86 v          the delay level; 87 the live input's level, 88 FX mode
;   Bn 89 90 92 94 95 v   the second oscillator (o2_cc): wave, semitones, level on OUT R, detune, level into the filter
;   Bn 102-105       bass pattern, drum pattern, run / stop, tempo; 106-113 the LFOs; 114-118 delay sync, random bass,
;                    random drums, save, load; 123 all notes off
;   Cn p             (PCMODE bit 0) program p = 0-4: 303 + second oscillator, 303-lite saw + 606, 808, 303-lite square +
;                    606, max 606
;   the drum channel (programs 1-4): notes (DRUMMAP), CC 20-59 (DRUMCC, HITCC), CC 70-80 the pans
;   anything else    dropped (other CCs, pressure, bend, system common)
;
; Settings (EEPROM 0x3E8-0x3EB and 0x3F9; read at boot and after an EEPROM poke). The first four bytes mean what they
; mean to the original firmware, so a unit's MIDI channel survives the change of chip:
;   0x3E8 channel: 0 = MIDI off (notes and CCs ignored; the monitor still answers), 1-16 = channel
;   0x3E9 omni in the original firmware: ignored (there is no omni mode)
;   0x3EA program-change mode: bit 0 = receive (picks the program); bit 1 unused
;   0x3EB controller mode: bit 0 = CC receive; bit 1 unused
;   0x3F9 drum channel 1-16: notes and CCs on it go to the drums in programs 1-4, whatever 0x3E8 is (they win when the
;                  two are the same); anything else (never written) = 10
;   0x000-0x17F: the 8 saved setups, 48 bytes each: SLOT_MARK, SNDTAB's values, a checksum (slot_scan). Setup 0 is the
;                  power-on sound (boot_sound). (A developer's autoload program, 0x3F8 = 0xA3, lies over them.)
;   0x3F8 = 0xA3:  load the program at EEPROM 0 (258 words) 256 ms after power-up (T256 >= 1); 0x00: load nothing;
;                  anything else: a program from the EPROM with setup 0, or with the default sound without one or
;                  with a key held at power-on
;   A program loaded with eeload must read c(4D)-c(4F) and c(51) as tb303.asm does before a second-oscillator CC or page is
;   used; one autoloaded at boot (0xA3) must read every slot tb303.asm reads (rom_consts writes them all).
;
; ---- Memory map ----------------------------------------------------------------------------------------------------
; Code: 0x0000 vectors, 0x0030 ID string, then the code and tables; the rest of the 32 KB is 0xFF. No XDATA RAM on the
; board: every MOVX is I/O, P2 = 0x80 always:
;   XDATA 0x8000 DSP status (bit 1 = write ready, bit 0 = read busy)   0x8010 DSP data   0x8020 DSP command
;   XDATA 0x8030 display strobe (bit n = bank n; 0 = all off)   0x8031 display segments
;
; IRAM (0x80 and up: indirect addressing only):
;   | Addr      | Name                | Use                                                                       |
;   |-----------|---------------------|---------------------------------------------------------------------------|
;   | 00-07     | bank 0              | main loop scratch (R0-R7)                                                 |
;   | 08-09     | bank 1 R0 R1        | UART ISR                                                                  |
;   | 0A-0F     | SEQSP SEQF CLKN CLKAGE EV MSCD | the sequencer (bank 1 R2-R7, which the UART ISR does not use)  |
;   | 10-11     | bank 2 R0 R1        | scratch of the tick and wheel ISRs                                        |
;   | 12        | STEPMS              | ms per 16th step                                                          |
;   | 13        | bank 2 R3           | scratch of the tick ISR                                                   |
;   | 14-16     | KWIN MSCNT DELAY    | the tick ISR (bank 2 R4-R6): key settle window, ms ticks (wraps), a count |
;   |           |                     | down to 0, one per tick                                                   |
;   | 17        | LASTMS              | MSCNT at the last seq_poll                                                |
;   | 18        | T256                | +1 every 256 ticks, stops at 0xFF                                         |
;   | 19-1C     | RXHEAD RXTAIL TXHEAD TXTAIL | ring pointers (the IRAM address of the slot)                      |
;   | 1D-1F     | UIT ACCT EET        | the UI's timers, key scans to 0                                           |
;   | 20        | bits 00-07          | TXBUSY GATEF INSX SXBAD HAVE1 ALDONE LDOPEN SNDOK                         |
;   | 21        | KEYCODE             | key code read by the last scan, 0 = none                                  |
;   | 22        | KEYNEW              | a new press: its code, set once per press, cleared by key_get             |
;   | 23        | SHOWN               | what disp_poll last drew (0 " 3.", 1 " 03", 2 " --", 0x80 + n note n;     |
;   |           |                     | 3 and up: the UI's, so disp_poll redraws when it gets the display back)   |
;   | 24-33     | VALS                | the panel's values of slots 0x20-0x2F (CC 70-85)                          |
;   | 34        | DLVL                | VALS + 16: the delay level (CC 86)                                        |
;   | 35        | RXOVF               | bytes dropped because the receive ring was full (stops at 0xFF)           |
;   | 36-38     | RS D1 D2            | running status (0 = none), the two data bytes                             |
;   | 39-3C     | CHAN DCH PCMODE CCMODE | EEPROM 0x3E8, 0x3F9 (the drum channel), 0x3EA, 0x3EB                   |
;   | 3D        | CURNOTE             | the note last switched on                                                 |
;   | 3E        | SXLEN               | bytes in SXBUF                                                            |
;   | 3F        | UIMODE              | 0 idle (disp_poll draws), 1 2 message, 3 label, 4 value, 5 6 wake         |
;   | 40-43     | W0-W3               | one DSP word, MSB first (coefficient write / host read)                   |
;   | 44-4B     | DISP                | the display banks (0x44 + n shown on strobe bit n), 0xFF = blank          |
;   | 4C        | PAGE                | the current UI page                                                       |
;   | 4D-50     | JOB JREQ JSUM JTRY  | saving / loading a setup (slot_poll)                                      |
;   | 51        | BEATT               | the beat light: visits of the right digit left with its point lit         |
;   | 52        | STEPL               | the step the level ladders show, 0xFF = dark                              |
;   | 53        | LDIX                | a program load by SysEx: 0 none, 1 + the frames taken, 0xFF: its program |
;   |           |                     | is in the DSP                                                             |
;   | 54        | WHEEL               | wheel steps, signed, since the last wheel_get (INT0 ISR)                  |
;   | 55        | LDT                 | that load's time-out, -1 every key scan                                   |
;   | 56        | EEVAL               | a settings page's value while edited; on the rc page the slot             |
;   | 57        | EEPEND              | 0x80 + offset from 0x3E8: EEVAL waits to be written there; 0 = none       |
;   | 58-5A     | ADRL ADRH CNT       | monitor scratch (the rest of it lies in SXBUF)                            |
;   | 5B-61     | SNLVL SNPAN PANT    | max 606's snare level and pan, the pans of the 808's tuned voice (5)      |
;   | 62-64     | PN_K PN_N PN_G      | put_note's arguments                                                      |
;   | 65-66     | KEYSEQ WHEELTOT     | key presses and wheel steps since power-up, for the monitor               |
;   | 67        | SHOWV               | the value the UI last drew                                                |
;   | 68-78     | SXBUF               | the SysEx frame after F0, up to 17 bytes (longer frames are dropped)      |
;   | 79        | PROG                | the loaded program 0-4                                                    |
;   | 7A-7E     | O2WAVE .. O2MIX     | the second oscillator: wave, semitones, cents, level R, level into filter |
;   | 7F        | INLEV               | the live input's level (CC 87)                                            |
;   | 80-BF     | RX ring             | 64 bytes, filled by the UART ISR                                          |
;   | C0-C3     | TX ring             | 4 bytes, drained by the UART ISR                                          |
;   | C4-C7     | BSEED DSEED DSYNC TRANS | random pattern numbers, delay sync, the transposing key               |
;   | C8-CB     | KNOBS               | the drum knobs that act on the next hit (CC 30, 52, 53, 54)               |
;   | CC-CF     | LFOT LFOC CLKT DSTEP | LFO tick, clocks at it, MIDI clock timing, delay sync's STEPMS           |
;   | D0        | KEYLAST             | the code of the last key press, for the monitor                           |
;   | D1-DE     | LFO1 LFO2           | 7 bytes each                                                              |
;   | DF-FF     | stack               | 33 bytes                                                                  |
;
; ---- The board ------------------------------------------------------------------------------------------------------
; What the code relies on. Build 2 ran with all of it but Timer 2 on a real unit; notes say what was measured there.
;   CPU        an 8052-class part (256 B IRAM), 12 MHz: one machine cycle is 1 us. Program in a 27C256 EPROM whose data
;              lines D3 and D4 are crossed on the board (build_fw303.py exchanges the two bits for burning).
;   Tick       Timer 2, auto-reload from 0xFC18: 1000 cycles whatever the interrupt's latency. (That the CPU has a Timer 2 was
;              tested on a unit.) Timer 0 is not used.
;   UART       mode 1 with the stop bit checked (SM2), Timer 1 mode 2 with TH1 = 0xFF, SMOD off: 12 MHz / 12 / 32 = 31250 baud.
;              Serial interrupt at high priority, Timer 2 and INT0 at low. The send side starts by setting TI in software.
;   DSP port   Command 0x62 loads coefficients (256 x 4 bytes), 0x66 a program (3 bytes a word: ST0, ST1, 256
;              instructions), 0x6F or 0xEF ends; 0xEA + slot + 4 bytes, then 0xEF, writes one coefficient while the program
;              runs. The host read: 0xEA, slot 0xFF, slot << 24 (no 0xEF), 0xFE, wait for status bit 0 = 0, 4 bytes, 0xEF;
;              the DSP side of it is the tail every program ends with (lacc c(ff) / lcaa / lpc c* / idle). Command 0x7F
;              comes first at reset; what it does in the chip is not known. The status waits give up after ~1.5 ms.
;   Slots      A coefficient write lands when the running program READS that slot; written to a slot nothing reads it is
;              held, and the next write is stored with its data (measured). So the 8051 writes only slots the loaded program reads
;              (vwr, READS), and boot57.asm reads the note and panel slots.
;   EEPROM     24C08 on P3.4 SDA / P3.5 SCL, device 0xA0 | A9 A8 << 1; acks are not checked. A byte write is followed by a
;              wait of 5-6 ms. Reads are sequential (one address, many bytes).
;   Display    0x30 is the strobe, one bit per bank, 0x31 the segment latch: strobe 0, segments, strobe 1 << n, one
;              bank a tick, with 13 and 14 us between the writes (faster might ghost). Common anode: a 0 bit lights;
;              bit 0-6 = segments a-g, bit 7 = the point.
;   Keys       a 3 x 4 matrix on P1, read by driving 0x0F then 0xF0; a pressed key pulls its line low: one row bit + one column bit
;              (build_fw303.KEYCODES; all ten confirmed on a real unit, as is the map of the LEDs, LED_BITS).
;   Wheel      INT0 falling edge on P3.2, which stays low while the step is real; P3.3 high = clockwise.

        .module fw303
        .area   FW303 (ABS,CODE)

VMAJOR  = 3
VMINOR  = 3
VBUILD  = 3

; ---- board -------------------------------------------------------------------------------------------------------
DSP_ST  = 0x00                          ; XDATA low bytes (P2 = 0x80)
DSP_DAT = 0x10
DSP_CMD = 0x20
DISP_ST = 0x30                          ; strobe; the segments are DISP_ST + 1
SDA     = 0xB4                          ; P3.4
SCL     = 0xB5                          ; P3.5

; ---- IRAM (table above) --------------------------------------------------------------------------------------------
KWIN    = 0x14                          ; bank 2 R4: the key settle window
MSCNT   = 0x15                          ; bank 2 R5
DELAY   = 0x16                          ; bank 2 R6
TXBUSY  = 0x00                          ; bits of 0x20
GATEF   = 0x01
INSX    = 0x02
SXBAD   = 0x03
HAVE1   = 0x04
ALDONE  = 0x05
LDOPEN  = 0x06                          ; a program load by SysEx is open (ops 09-0B): no other DSP writes
SNDOK   = 0x07                          ; the sound's RAM (VALS, O2WAVE ...) holds the defaults or a setup
KEYCODE = 0x21                          ; the key code read by the last scan, 0 = none
KEYNEW  = 0x22                          ; a new press, set once per press, cleared by key_get
SHOWN   = 0x23                          ; what disp_poll last drew
T256    = 0x18                          ; bank 3 R0 (bank 3 is never selected)
RXHEAD  = 0x19
RXTAIL  = 0x1A
TXHEAD  = 0x1B
TXTAIL  = 0x1C
UIT     = 0x1D                          ; the UI's three timers, -1 every key scan (8 ms) down to 0, in this order
ACCT    = 0x1E
EET     = 0x1F
VALS    = 0x24                          ; 0x24-0x33: the panel's value of slots 0x20-0x2F
DLVL    = 0x34                          ; VALS + 16: the delay level (CC 86), page dL
N_VALS  = 17
PAGE    = 0x4C                          ; the current page, 0 .. PAGES_N - 1
JOB     = 0x4D                          ; slot_poll: stage << 4 | slot; 0 = nothing to do
JREQ    = 0x4E                          ; the next JOB (the latest request wins), 0 = none
JSUM    = 0x4F                          ; saving: the checksum so far; loading: the setup's program
JTRY    = 0x50                          ; saving: the byte to write next; loading: passes waited for a quiet moment
BEATT   = 0x51                          ; the beat light: visits of the right digit (8 ms) left
STEPL   = 0x52                          ; the step the level ladders show, 0-15; 0xFF: dark (stopped, or no step yet)
RXOVF   = 0x35
RS      = 0x36
D1      = 0x37
D2      = 0x38
CHAN    = 0x39
DCH     = 0x3A                          ; the drum channel 1-16 (EEPROM 0x3F9)
DCH_DEF = 10
EE_DCH  = 0x3F9                         ; 0x3EC-0x3F1 are left alone
; what a program load sets from PANDEF, 7 bytes
SNLVL   = 0x5B                          ; max 606: the snare level, CC 24
SNPAN   = 0x5C                          ; max 606: the snare's pan
PANT    = 0x5D                          ; the pans of the 808's tuned voice: lt mt ht claves rim
PCMODE  = 0x3B
CCMODE  = 0x3C
CURNOTE = 0x3D
SXLEN   = 0x3E
UIMODE  = 0x3F                          ; what the UI shows: UI_IDLE (disp_poll draws), UI_LBL, UI_VAL
W0      = 0x40
W1      = 0x41
W2      = 0x42
W3      = 0x43
DISP    = 0x44                          ; the display banks 0x44-0x4B
WHEEL   = 0x54                          ; wheel steps since the last wheel_get, signed
LDIX    = 0x53                          ; the program in the DSP: 0 = the one PROG names; 1-130 = 1 + the frames taken of the
                                        ; load by SysEx that is open; LD_DONE = the one such a load brought
LDT     = 0x55                          ; that load's time-out, -1 every key scan
LD_DONE = 0xFF
LD_N    = 129                           ; its data frames, 2 words each: 258 words
LD_T    = 250                           ; 2 s from one to the next
EEVAL   = 0x56                          ; the value of a settings page (Ch, on) while it is edited
EEPEND  = 0x57                          ; 0x80 + offset from 0x3E8: EEVAL waits to be written there; 0 = nothing
ADRL    = 0x58                          ; the monitor's address and count
ADRH    = 0x59
CNT     = 0x5A
PN_K    = 0x62                          ; put_note: slot, note, gate
PN_N    = 0x63
PN_G    = 0x64
KEYSEQ  = 0x65                          ; key presses since power-up (wraps): +1 each time KEYNEW is set (for the SysEx monitor)
WHEELTOT = 0x66                         ; wheel steps since power-up, signed (wraps): the running total of WHEEL
KEYLAST = 0xD0                          ; the code of the last key press (KEYNEW is cleared by the UI); INDIRECT access only
SHOWV   = 0x67                          ; the value the UI last drew (UI_VAL)
SXBUF   = 0x68
SXMAX   = 17                            ; the longest frame answered is 17 bytes (poke with one byte too many)
PROG    = 0x79                          ; the loaded program, the MIDI program number 0-4
O2WAVE  = 0x7A                          ; the second oscillator (program 0): 0 saw, 1 square
O2SEMI  = 0x7B                          ; 0-48 = -24..+24 semitones
O2FINE  = 0x7C                          ; 0-100 = -50..+50 cents
O2LVL   = 0x7D                          ; level on OUT R 0-127
O2MIX   = 0x7E                          ; level into the filter 0-127
NPROG   = 5
P_808   = 2                             ; the drum-only programs: no 303 voice
P_MAX   = 4
KIT_MAX = 3                             ; get_kit: 0 none, 1 606, 2 808, 3 max 606
MAX_ACC = 112                           ; max 606: a velocity of this or more plays the accented hit
ACC_STEP = 7                            ; ... whose HITTAB number is the normal one + this
CC_O2WAVE = 89
CC_O2SEMI = 90
CC_O2LVL = 92
CC_O2FINE = 94
CC_O2MIX = 95
K_O2RATIO = 0x4D
K_O2SHAPE = 0x4E
K_O2LEV = 0x4F
K_O2MIX = 0x51
INLEV   = 0x7F                          ; the live input's level 0-127 (CC 87)
RXRING  = 0x80                          ; 64 bytes
TXRING  = 0xC0                          ; 4 bytes
BSEED   = 0xC4                          ; random bass pattern number, 0 = the built-in one (0xC4-0xC7, 0xCE, 0xCF: INDIRECT)
DSEED   = 0xC5                          ; the same for the drums
DSYNC   = 0xC6                          ; delay tied to tempo: 0 = free, 1-8 = SYNCK
TRANS   = 0xC7                          ; the key held while the sequencer runs (it transposes), 0 = none
CLKT    = 0xCE                          ; MSCNT at the last 16th of the MIDI clock
DSTEP   = 0xCF                          ; STEPMS the synced delay time was written for
CLK_GAP = 48                            ; ms between MIDI clocks: more, and the 16th is not timed
SLOT_SZ = 48                            ; 8 saved setups from EEPROM 0, 3 pages each: SLOT_MARK, SND_N values, the checksum
SLOT_N  = SND_N + 2                     ; the bytes used
SLOT_MARK = 0xD5
SUM0    = 0x5A                          ; the checksum starts here: sum <- (sum rotated left) + byte
J_SAVE  = 0x10                          ; JOB stages: 1 a byte a time (the marker 0), 2 the marker, 3 read back
J_LOAD  = 0x40                          ; 4 check, 5 park the LFOs, 6 take the values, 7 the program
STEP_MIN = 50                           ; STEPMS is 50-250; saved less this
STEP_DEF = 120                          ; 125 BPM
BEAT_T  = 8                             ; the beat light: 8 visits x 8 ms
CC_INLEV = 87
CC_FX   = 88
CC_DSYNC = 114                          ; 114 delay sync, 115 random bass, 116 random drums, 117 save, 118 recall
STACK   = 0xDE                          ; the stack: 0xDF-0xFF, 33 bytes (the deepest path, an LFO moving a drum decay with
                                        ; both interrupts on top, needs 29: up to 0xFB)
KNOBS   = 0xC8                          ; CC 30, 52, 53, 54 of the drum channel (0-127, 64 = fitted); 0xC8-0xDE: INDIRECT only
LFO_BUSY = 24                           ; lfo_poll waits while this many MIDI bytes do
LFOT    = 0xCC                          ; MSCNT & 0xF8 of the last LFO tick
LFOC    = 0xCD                          ; CLKN at the last tick
LFO1    = 0xD1                          ; per LFO: target << 4 | shape, rate ^ 48, depth, phase lo, hi, random value, base
LFO2    = 0xD8
L_RATE  = 1
L_DEPTH = 2
L_PHL   = 3
L_PHH   = 4
L_HOLD  = 5
L_BASE  = 6
CC_LFO  = 106                           ; 106-109 LFO 1: shape, rate, depth, target; 110-113 LFO 2
; the sequencer's eight bytes: bank 1 R2-R7 (the UART ISR uses only R0, R1) and bank 2 R2, R7 (not used by the tick's ISR)
SEQSP   = 0x0A                          ; high nibble: bass pattern 0-7; low: the step last played
SEQF    = 0x0B                          ; SF_* flags
CLKN    = 0x0C                          ; MIDI clocks into the current 16th, 0-5 (UART ISR)
CLKAGE  = 0x0D                          ; ms since the last MIDI clock, stops at 0xFF
EV      = 0x0E                          ; EV_* events for seq_poll
MSCD    = 0x0F                          ; internal clock: ms left in the current step
STEPMS  = 0x12                          ; internal clock: ms per 16th (15000 / BPM)
LASTMS  = 0x17                          ; MSCNT at the last seq_poll
SF_RUN  = 0x01
                                        ; (SEQF bits 4-6: the drum pattern; the program is PROG)
CC_DRUM = 103                           ; drum pattern, 0-7
SF_SLIDE = 0x02                         ; the step that sounds slides into the next one (no gate off)
SF_OWN  = 0x04                          ; the open gate is the sequencer's (a MIDI note's is left alone)
EV_STEP = 0x01
EV_OFF  = 0x02                          ; half a step: the gate closes
EV_STOP = 0x04
CC_PAT  = 102                           ; bass pattern, 0-7
CC_RUN  = 104                           ; >= 64 starts from step 1, below stops
CC_TEMPO = 105                          ; internal tempo (STEPTAB)
EXT_AGE = 250                           ; a MIDI clock within this many ms: the external clock drives, not the internal

; SXBUF layout: 00 20 32 dd 07 48 op args...
SX_DD   = SXBUF + 3
SX_MOD  = SXBUF + 4
SX_CMD  = SXBUF + 5
SX_OP   = SXBUF + 6
ARG0    = SXBUF + 7
; the monitor's other variables lie in the frame, where they came or where a good one has nothing (left)
OP      = SX_OP
SPACE   = ARG0                          ; peek, poke
HIB     = ARG0 + 4                      ; poke, call
IDX     = SXBUF + 15                    ; (a poke's last data byte: in W0-W3 by then)
SUM     = SXBUF + 16

; ---- tuning -------------------------------------------------------------------------------------------------------
K_INC   = 0x10                          ; note -> this coefficient; the gate is the next one
K_INCCUR = 0x1D                         ; the gliding increment (state); a new note writes it, a held one glides to K_INC
K_ENVA  = 0x1B                          ; amplitude envelope state (0x7FFFFFFF = trigger)
K_ACCG  = 0x1F                          ; the accent gate
ACC_VEL = 100                           ; a note-on velocity of this or more is accented
K_ENVF  = 0x1C                          ; filter envelope state
K_CC    = 0x20                          ; CC 70.. -> 0x20..
CC_LO   = 70
CC_N    = 32                            ; CC 70-85 = the panel's 16 (raw copy at 0x20 + n, VALS), CC 86-101 = 16 more (voice parameters only)
AL_T256 = 1                               ; the program loads 256 ms after power-up
AL_MARK = 0xA3
KEY_WIN = 6                             ; key settle window, in scans of 8 ticks
TICK_US = 1000                          ; the tick, in machine cycles of 1 us
TICK_RL = 0x10000 - TICK_US
SPL_T1  = 3                             ; power-on display: "3." until T256 = 3, "03" until T256 = 6, ~0.77 s each
SPL_T2  = 6
EE_SET  = 0x3E8                         ; settings
EE_MARK = 0x3F8
EE_WAIT = 6                             ; ticks after an EEPROM byte write
BOOTLEN = 258                           ; words in a TMS57002 program load (ST0, ST1, 256 instructions)
; the panel UI; times in key scans of 8 ms (a timer set between two scans runs out after N - 1 to N scans)
LBL_T   = 100                           ; a page label shown 0.8 s, then its value
VAL_T   = 250                           ; a value shown until 2 s after the last step, then the idle display
EE_T    = 125                           ; a settings page written to the EEPROM 1 s after the last step
ACC_T   = 15                            ; a wheel step within 120 ms of the one before ...
ACC_K   = 4                             ; ... moves this many steps
PG_L1   = 0                             ; a PAGES entry (build_fw303.PAGES): label 1, label 2, slot, max, programs, flags
PG_L2   = 1
PG_SLOT = 2
PG_MAX  = 3
PG_PROGS = 4                            ; bit n: program n uses this page
PG_FLAGS = 5                            ; bit 7: the slot is an offset from EE_SET (a settings byte), not a coefficient;
                                        ; bit 6: virtual (virt_get / virt_set); bit 5: shown signed, value - max / 2;
                                        ; bit 4: 0-7 and marks (a random pattern's number, a setup slot's state)
ACT_DOWN = 1                            ; a BUTTONS entry: key code, action, argument (build_fw303.ACTIONS)
ACT_UP  = 2
ACT_JUMP = 3
ACT_TOGGLE = 4
ACT_RUN = 5
ACT_RBASS = 6
ACT_RDRUM = 7
ACT_STORE = 8
UI_IDLE = 0                             ; UIMODE. The order matters: 0-1 count as idle (the wheel only wakes), 3 up: a page is on show
UI_MSGI = 1                             ; a message that came while idle: idle again after it
UI_MSG  = 2                             ; a message over a page, then the page's label
UI_LBL  = 3
UI_VAL  = 4
UI_WAKE = 5                             ; the label, after a wheel movement that woke the display
UI_HOLD = 6                             ; the Pr label, woken by the wheel or come by itself: the wheel must rest first
MSG_T   = 125                           ; a message is shown for 1 s
WAKE_N  = 37                            ; the wheel is ignored for this long (0.3 s) after it woke the display
HOLD_N  = 62                            ; UI_HOLD: ... until it has rested this long (0.5 s)
SH_UI   = 3                             ; SHOWN while the UI has the display: disp_poll redraws when it gets it back
RC_N    = 3                             ; the setups page's value stays this many times VAL_T longer (8 s in all): SHOWN = SH_UI
                                        ; + the times left
J_PANEL = 0x08                          ; JOB / JREQ bit 3: asked for at the panel: its result is shown whatever is on show

; =====================================================================================================================
; vectors
        .org    0x0000
        ljmp    reset
        .org    0x0003
        ljmp    wheel_isr               ; INT0: the data wheel
        .org    0x000B
        reti                            ; Timer0: not used
        .org    0x0013
        reti                            ; INT1: never enabled
        .org    0x001B
        reti                            ; Timer1: the baud clock, interrupt never enabled
        .org    0x0023
        ljmp    uart_isr
        .org    0x002B
        ljmp    tick_isr                ; Timer2: the 1 ms tick
        .org    0x0030
        .ascii  "DSP1000P fw 3.03 b3 "      ; for whoever reads the chip

; =====================================================================================================================
; reset
reset:  mov     ie,#0
        mov     sp,#STACK
        mov     dptr,#1$                ; two RETIs: no interrupt level left "in progress" after a jump to 0
        push    dpl
        push    dph
        reti
1$:     mov     dptr,#2$
        push    dpl
        push    dph
        reti
2$:     mov     p2,#0x80
        mov     a,#0x7F                 ; the DSP's first command, before anything else
        lcall   dsp_cmd
        mov     r0,#0
3$:     mov     @r0,#0                  ; IRAM 0x00, 0xFF .. 0x01 <- 0
        djnz    r0,3$
        mov     r0,#DISP_ST
        clr     a
        movx    @r0,a                   ; display strobe: no digit
        lcall   disp_clear              ; banks blank, then the first power-on frame: "3."
        mov     dptr,#TXT_V1
        lcall   disp_ctext
        lcall   tick_init
        lcall   wheel_init
        lcall   uart_init
        lcall   dsp_boot
        lcall   ld_settings
        lcall   seq_init
        lcall   o2_defaults
        lcall   boot_sound
main:   lcall   midi_poll
        lcall   midi_poll               ; up to three bytes a round
        lcall   midi_poll
        lcall   seq_poll
        lcall   dsync_poll
        lcall   lfo_poll
        lcall   auto_poll
        lcall   load_poll
        lcall   disp_poll
        lcall   panel_poll
        lcall   slot_poll
        sjmp    main

; ---- init ---------------------------------------------------------------------------
; the tick: Timer 2 reloads itself from RCAP2 at each overflow, so a period is TICK_US machine cycles whatever the
; interrupt's latency. (Its pins T2 and T2EX are P1.0 and P1.1, key columns: T2CON = 0x04 uses neither.)
tick_init:
        mov     t2con,#0                ; stopped; a timer (not a counter, not a baud clock), auto-reload
        mov     a,#<TICK_RL
        mov     rcap2l,a
        mov     tl2,a
        mov     a,#>TICK_RL
        mov     rcap2h,a
        mov     th2,a
        setb    tr2
        setb    et2
        setb    ea
        ret

; the wheel: a falling edge on P3.2
wheel_init:
        orl     p3,#0x0C                ; both pins inputs
        setb    it0
        clr     ie0
        setb    ex0
        ret

; MIDI: 8 bits, no parity, 12 MHz / 12 / 32 / (256 - 0xFF) = 31250 baud from Timer 1; the ring pointers; the only
; high-priority interrupt
uart_init:
        clr     tr1
        mov     tmod,#0x20              ; Timer 1: mode 2, 8 bits with auto-reload
        mov     a,#0xFF
        mov     th1,a
        mov     tl1,a
        anl     pcon,#0x7F              ; SMOD = 0: no doubling
        setb    tr1
        mov     RXHEAD,#RXRING
        mov     RXTAIL,#RXRING
        mov     TXHEAD,#TXRING
        mov     TXTAIL,#TXRING
        mov     scon,#0x70              ; mode 1, SM2 (a byte without a stop bit is dropped), REN; RI = TI = 0
        mov     ip,#0x10
        setb    es
        ret

; =====================================================================================================================
; interrupts

; Timer 2, low priority: the 1 ms tick. In bank 2: R0 R1 R3 scratch, R4 KWIN, R5 MSCNT, R6 DELAY (R2, R7: the sequencer's).
; The display goes first. From strobe 0 on the path is the same in every tick, so that all banks are lit equally long. Other
; work fills the gaps between its three writes: they are the time the old bank's driver has to turn off (13 us) and the
; segment lines have to settle (14 us). Do not shorten them: a unit might show ghosts, and the emulator cannot.
tick_isr:
        push    psw
        push    acc
        clr     tf2                     ; (the hardware leaves it set)
        mov     psw,#0x10
        mov     a,r5                    ; the bank to show: MSCNT & 7
        anl     a,#0x07
        mov     r3,a
        mov     r1,#0xFF
        cjne    r3,#2,1$
        mov     a,BEATT                 ; the right digit: with the point while the beat light is on
        jz      1$
        dec     BEATT
        mov     r1,#0x7F
1$:     mov     r0,#DISP_ST
        clr     a
        movx    @r0,a                   ; dark while the segments change
        mov     a,r6                    ; DELAY counts down to 0
        add     a,#0xFF
        cpl     c
        addc    a,#0
        mov     r6,a
        mov     a,r3
        add     a,#DISP
        mov     r0,a
        mov     a,@r0
        anl     a,r1
        mov     r0,#DISP_ST + 1
        movx    @r0,a                   ; the new bank's segments
        dec     r0
        inc     r5
        mov     a,#2
3$:     djnz    acc,3$
        nop
        mov     a,r3
        add     a,#STROBES - 2$         ; (MOVC adds the address of the instruction after it)
        movc    a,@a+pc
2$:     movx    @r0,a                   ; and its strobe bit
; the counters
        mov     a,r5
        jnz     4$
        mov     a,T256                  ; every 256 ticks
        inc     a
        jz      4$
        mov     T256,a
4$:     mov     a,r5
        anl     a,#0x07
        jnz     tick_end
; every 8 ticks: the keys. Rows (P1 bits 4-6) low, a key shows on its column (bits 0-3), then the other way round. XOR with
; what was driven leaves a 1 for each line that a key pulls down.
        mov     p1,#0x0F
        nop
        nop
        mov     a,p1
        xrl     a,#0x0F
        mov     p1,#0xF0                ; (and P1 rests so until the next scan)
        mov     r1,a
        nop
        mov     a,p1
        xrl     a,#0xF0
        orl     a,r1
        anl     a,#0x7F                 ; (no key is on bit 7)
        mov     r1,a                    ; the code, 0 = none
        xch     a,KEYCODE
        jnz     5$
        mov     a,r1
        jz      5$
        mov     r4,#KEY_WIN             ; up, now down: a contact; the settle window starts, or starts again
        sjmp    6$
5$:     mov     a,r4
        jz      6$                      ; no window open
        djnz    r4,6$
        mov     a,r1                    ; its last scan: down now is a press
        jz      6$
        mov     KEYNEW,a
        mov     r0,#KEYLAST
        mov     @r0,a
        inc     KEYSEQ
6$:     mov     a,UIT                   ; the timers that count key scans
        jz      7$
        dec     UIT
7$:     mov     a,ACCT
        jz      8$
        dec     ACCT
8$:     mov     a,EET
        jz      9$
        dec     EET
9$:     mov     a,LDT
        jz      tick_end
        dec     LDT
tick_end:
        pop     acc
        pop     psw
        reti
STROBES:
        .db     1,2,4,8,16,32,64,128

; INT0, low priority: the data wheel. A step holds P3.2 low; four looks in 12 us must all find it so, or it was a bounce.
wheel_isr:
        push    psw
        push    acc
        mov     psw,#0x10               ; bank 2: R0 scratch
        mov     r0,#4
1$:     jb      p3.2,9$
        djnz    r0,1$
        mov     a,#1                    ; P3.3 high: clockwise
        jb      p3.3,2$
        mov     a,#0xFF
2$:     mov     r0,a
        add     a,WHEEL
        mov     WHEEL,a
        mov     a,r0
        add     a,WHEELTOT
        mov     WHEELTOT,a
        clr     ie0                     ; an edge since then was this step's bounce
9$:     pop     acc
        pop     psw
        reti

; UART, high priority, bank 1. Receive: every byte but real-time (F8-FF) into the ring. Send: the next ring byte.
uart_isr:
        push    psw
        push    acc
        mov     psw,#0x08               ; bank 1
        jnb     ri,5$
        clr     ri
        mov     a,sbuf
        cjne    a,#0xF8,1$
1$:     jc      2$
        lcall   rt_byte                 ; real-time: handled here, so it can sit anywhere in a message; never queued
        sjmp    5$
2$:
        mov     r1,a
        mov     r0,RXHEAD
        mov     a,r0
        inc     a
        anl     a,#0x3F
        orl     a,#RXRING
        cjne    a,RXTAIL,3$
        mov     a,RXOVF                 ; full: drop, count
        inc     a
        jz      5$
        mov     RXOVF,a
        sjmp    5$
3$:     xch     a,r1
        mov     @r0,a
        mov     RXHEAD,r1
5$:     jnb     ti,9$
        clr     ti
        mov     a,TXTAIL
        cjne    a,TXHEAD,6$
        clr     TXBUSY                  ; nothing left: idle
        sjmp    9$
6$:     mov     r0,a
        mov     sbuf,@r0
        inc     a
        anl     a,#0x03
        orl     a,#TXRING
        mov     TXTAIL,a
        setb    TXBUSY
9$:     pop     acc
        pop     psw
        reti

; =====================================================================================================================
; main-loop services

; ---- the panel UI (fixed in the EPROM: the tables PAGES and BUTTONS come from build_fw303.py). Main loop.
; Called once per main-loop pass: a new key press, then the wheel steps, then the settings write when due, then the
; display timers. A pass with nothing to do costs about 25 cycles (about 80 while a value is shown: it is compared
; with SHOWV, so a CC's change is redrawn).
panel_poll:
        mov     a,PAGE
        lcall   page_vis
        jnz     0$
        mov     a,#PAGE_PR              ; the program changed and has no such page
        lcall   ui_page
        mov     a,UIMODE
        anl     a,#0xFE
        jz      0$                      ; idle, or a message that goes back to idle
        lcall   ui_showl
        mov     UIMODE,#UI_HOLD         ; a wheel movement under way must not turn into program changes
0$:     lcall   key_get
        jz      1$
        lcall   ui_key
1$:     lcall   wheel_get
        jz      2$
        lcall   ui_wheel
2$:     mov     a,EEPEND                ; a settings byte waits: written 1 s after the last step
        jz      3$
        mov     a,EET
        jnz     3$
        lcall   ee_flush
3$:     mov     a,UIMODE
        jz      9$                      ; idle: disp_poll has the display
        mov     a,UIT
        jnz     5$
        mov     a,UIMODE
        cjne    a,#UI_VAL,4$
        mov     a,SHOWN
        cjne    a,#SH_UI,32$
31$:    mov     UIMODE,#UI_IDLE         ; the value's 2 s are up: disp_poll redraws (SHOWN = SH_UI)
        ret
32$:    dec     SHOWN                   ; the setups page: another 2 s
        mov     UIT,#VAL_T
        ret
4$:     cjne    a,#UI_MSGI,40$
        sjmp    31$
40$:    cjne    a,#UI_MSG,41$
        ljmp    ui_showl                ; after a message: the page's label
41$:    ljmp    ui_showv                ; the label's 0.8 s are up: the value
5$:     mov     a,UIMODE
        cjne    a,#UI_VAL,9$
        lcall   ui_val
        cjne    a,SHOWV,8$              ; changed under it (a CC): redrawn
9$:     ret
8$:     ljmp    ui_drawv

; A = a page's index: A != 0 when the loaded program uses that page. Uses B, DPTR.
page_vis:
        mov     b,#6
        mul     ab
        add     a,#PG_PROGS
        mov     dptr,#PAGES
        movc    a,@a+dptr
        mov     b,a
        mov     a,PROG
        mov     dptr,#BITS
        movc    a,@a+dptr
        anl     a,b
        ret

; C = 1 while the rc page's slot number is on show (not its label, nor a message). Uses A.
on_rc:  mov     a,UIMODE
        cjne    a,#UI_VAL,8$
        mov     a,PAGE
        cjne    a,#PAGE_RC,8$
        setb    c
        ret
8$:     clr     c
        ret

; A = a key code. Its BUTTONS entry's action; a key that is not in the table shows the page's label. A key whose
; page (the argument) the loaded program does not use: "no", nothing done.
ui_key: mov     r7,a
        mov     dptr,#BUTTONS
1$:     clr     a
        movc    a,@a+dptr
        jnz     11$
        ljmp    ui_showl                ; not in the table: wake only
11$:    xrl     a,r7
        jz      2$
        inc     dptr
        inc     dptr
        inc     dptr
        sjmp    1$
2$:     mov     a,#2
        movc    a,@a+dptr
        mov     r6,a                    ; argument
        mov     a,#1
        movc    a,@a+dptr
        mov     r7,a                    ; action
        cjne    a,#ACT_TOGGLE,20$
        mov     a,PAGE                  ; on the rc page this key loads the slot shown, in every program
        cjne    a,#PAGE_RC,20$
        mov     a,UIMODE
        anl     a,#0xFE
        jz      20$                     ; (idle: the page is not on show)
        lcall   on_rc
        mov     b,#J_LOAD + J_PANEL
        jnc     24$
        ljmp    9$
24$:    ljmp    ui_showv                ; its label or a message is: the slot number first
20$:    mov     a,r6
        lcall   page_vis
        jnz     22$
        mov     dptr,#TXT_NO
        ljmp    ui_msg
22$:    mov     a,r7
        cjne    a,#ACT_DOWN,3$
        mov     a,PAGE                  ; previous page the program uses, 0 -> the last
21$:    jnz     23$
        mov     a,#PAGES_N
23$:    dec     a
        mov     r6,a
        lcall   page_vis
        jnz     6$
        mov     a,r6
        sjmp    21$
3$:     cjne    a,#ACT_UP,4$
        mov     a,PAGE                  ; next page the program uses, the last -> 0
31$:    inc     a
        cjne    a,#PAGES_N,32$
        clr     a
32$:    mov     r6,a
        lcall   page_vis
        jnz     6$
        mov     a,r6
        sjmp    31$
4$:     cjne    a,#ACT_JUMP,5$
        sjmp    6$
5$:     cjne    a,#ACT_TOGGLE,7$
        mov     a,r6                    ; toggle: that page selected, 0 <-> max
        lcall   ui_page
        lcall   ui_val
        jz      51$
        clr     a
        sjmp    52$
51$:    mov     a,#PG_MAX
        lcall   pgf
52$:    lcall   ui_set
        ljmp    ui_showv
7$:     cjne    a,#ACT_RUN,8$
        mov     D2,#127                 ; start <-> stop, as CC 104
        mov     a,SEQF
        jnb     acc.0,71$
        mov     D2,#0
71$:    lcall   seq_cc_run
        mov     dptr,#TXT_GO
        mov     a,D2
        jnz     ui_msg
        mov     dptr,#TXT_ST
        sjmp    ui_msg
8$:     mov     r0,#BSEED
        cjne    a,#ACT_RBASS,81$
        sjmp    83$
81$:    cjne    a,#ACT_RDRUM,82$
        mov     r0,#DSEED
83$:    lcall   roll
        lcall   rnd_draw                ; the new pattern's number
        sjmp    ui_msgt
82$:    lcall   on_rc                   ; STORE: with the slot number on show, save to it; otherwise show slot 0
        mov     b,#J_SAVE + J_PANEL
        jc      9$
        mov     a,r6
        lcall   ui_page
        sjmp    ui_showv
6$:     mov     a,r6
        lcall   ui_page
        sjmp    ui_showl
9$:     mov     a,EEVAL                 ; B = J_SAVE or J_LOAD, for the slot shown: slot_poll does it and shows how it went
        anl     a,#0x07
        orl     a,b
        mov     JREQ,a
        sjmp    ui_showv                ; (the slot stays on show for its time from here)

; DPTR -> three characters shown for 1 s; then the page's label and value, or the idle display if that (or a label the
; wheel must not act on yet) was there before
ui_msg: lcall   disp_ctext
ui_msgt:
        mov     a,UIMODE
        add     a,#256 - UI_MSG
        add     a,#256 - 3              ; C = 0: UI_MSG UI_LBL UI_VAL
        mov     UIMODE,#UI_MSGI
        jc      1$
        mov     UIMODE,#UI_MSG
1$:     mov     UIT,#MSG_T
        mov     SHOWN,#SH_UI
        ret

; A = a random pattern's number 1-127: drawn with the left digit's point lit
rnd_draw:
        clr     c
        lcall   disp_number
        anl     DISP + 1,#0x7F
        ret

; the current page's label for 0.8 s: the half digit blank, the two label characters
ui_showl:
        mov     UIMODE,#UI_LBL
        mov     UIT,#LBL_T
        mov     SHOWN,#SH_UI
        mov     a,#PG_L1
        lcall   pgf
        mov     r3,a
        mov     a,#PG_L2
        lcall   pgf
        mov     r4,a
        mov     r2,#0x20
        ljmp    disp_text3
; the current page's value until 2 s from now, 8 s on the setups page
ui_showv:
        mov     UIMODE,#UI_VAL
        mov     UIT,#VAL_T
        mov     SHOWN,#SH_UI
        mov     a,PAGE
        cjne    a,#PAGE_RC,1$
        mov     SHOWN,#SH_UI + RC_N
1$:     lcall   ui_val
; A = the value: drawn as a plain number 0-199 (0-127 in practice: the half digit shows the 1 of 100-127)
ui_drawv:
        mov     SHOWV,a
        mov     r7,a
        mov     a,#PG_FLAGS
        lcall   pgf
        jb      acc.5,1$
        jnb     acc.4,3$
        mov     a,PAGE
        cjne    a,#PAGE_RC,2$
        mov     r3,#0x50                ; a setup slot: "P3" holds one, "-3" is empty, " 3" not looked at yet
        mov     a,r7
        jb      acc.7,4$
        mov     r3,#0x2D
        jb      acc.6,4$
        mov     r3,#0x20
4$:     anl     a,#0x07
        add     a,#0x30
        mov     r4,a
        mov     r2,#0x20
        ljmp    disp_text3
2$:     mov     a,r7                    ; a pattern: bit 7 = a random one, its number
        jnb     acc.7,3$
        anl     a,#0x7F
        sjmp    rnd_draw
3$:     mov     a,r7
        clr     c
        ljmp    disp_number
1$:     mov     a,#PG_MAX               ; a signed page: shown as value - max / 2
        lcall   pgf
        clr     c
        rrc     a
        mov     b,a
        mov     a,r7
        clr     c
        subb    a,b
        ljmp    disp_snum

; A = the wheel steps (signed): the current page's value moves by that many (x ACC_K when the step before was
; less than ~120 ms ago), clamped to 0..max, is set (ui_set) and shown. With the display idle (or a message on it that came
; while idle): only the page is shown, and steps in the next 0.3 s are part of that movement. The Pr page, woken so or come
; by itself (panel_poll): every step until the wheel has rested for 0.5 s is.
ui_wheel:
        mov     r6,a                    ; n, signed
        mov     a,UIMODE
        anl     a,#0xFE
        jnz     10$
        lcall   ui_showl
        mov     UIMODE,#UI_WAKE
        mov     a,PAGE
        cjne    a,#PAGE_PR,9$
        mov     UIMODE,#UI_HOLD
9$:     ret
10$:    mov     a,UIMODE
        cjne    a,#UI_HOLD,12$
        mov     a,UIT
        add     a,#256 - (LBL_T - HOLD_N)
        jnc     11$
        mov     UIT,#LBL_T              ; still turning: the rest starts again
        ret
12$:    cjne    a,#UI_WAKE,11$
        mov     a,UIT
        add     a,#256 - (LBL_T - WAKE_N)
        jnc     11$
        ret
11$:    mov     a,r6
        jnb     acc.7,1$
        cpl     a
        inc     a                       ; |n|
1$:     mov     r7,a
        mov     a,ACCT
        mov     ACCT,#ACC_T
        jz      2$
        mov     a,r7
        mov     b,#ACC_K                ; the step before was < 120 ms ago
        lcall   mulsat
        mov     r7,a
2$:     lcall   ui_val                  ; (R7: the change, 0..255)
        mov     r5,a
        mov     a,#PG_FLAGS
        lcall   pgf
        mov     c,acc.4
        mov     a,r5
        jnc     23$
        jnb     acc.7,22$               ; marks: from the slot or pattern number under them; from a random pattern: 0
        mov     a,PAGE
        cjne    a,#PAGE_RC,21$
        mov     a,r5
        sjmp    22$
21$:    clr     a
22$:    anl     a,#0x07
23$:    xch     a,r6                    ; R6 = the value, A = n
        jb      acc.7,3$
        mov     a,r6
        add     a,r7
        jnc     4$
        mov     a,#0xFF                 ; past 255 (then max, below)
        sjmp    4$
3$:     mov     a,r6
        clr     c
        subb    a,r7
        jnc     4$
        clr     a                       ; below 0: 0
4$:     mov     r6,a
        mov     a,#PG_MAX
        lcall   pgf
        mov     r5,a
        clr     c
        subb    a,r6
        mov     a,r6
        jnc     5$
        mov     a,r5                    ; above max: max
5$:     lcall   ui_set
        ljmp    ui_showv

; A = A x B, 255 when that is more
mulsat: mul     ab
        jnb     ov,1$
        mov     a,#0xFF
1$:     ret

; A = page index: it becomes the current page. A settings byte still waiting is written first; a settings page
; starts from the setting now in force (its IRAM copy of the EEPROM byte; above max: max).
ui_page:
        push    acc
        lcall   ee_flush
        pop     acc
        cjne    a,#PAGE_RC,11$
        mov     EEVAL,#0                ; the rc page starts at slot 0
11$:    mov     PAGE,a
        mov     a,#PG_FLAGS
        lcall   pgf
        jnb     acc.7,9$
        mov     a,#PG_SLOT
        lcall   pgf
        add     a,#CHAN
        mov     r0,a
        mov     a,#PG_MAX
        lcall   pgf
        mov     r5,a
        clr     c
        subb    a,@r0
        mov     a,@r0
        jnc     1$
        mov     a,r5
1$:     mov     EEVAL,a
9$:     ret

; A = the current page's value: VALS[slot - 0x20], or EEVAL on a settings page. Uses R0, B, DPTR.
ui_val: mov     a,#PG_FLAGS
        lcall   pgf
        jnb     acc.6,0$
        ljmp    virt_get
0$:     mov     a,#PG_FLAGS
        lcall   pgf
        jb      acc.7,1$
        mov     a,#PG_SLOT
        lcall   pgf
        add     a,#VALS - K_CC
        mov     r0,a
        mov     a,@r0
        ret
1$:     mov     a,EEVAL
        ret

; A = the current page's new value. A coefficient page: VALS and the coefficient (value << 24, as the CC path does)
; at once. A settings page: EEVAL, written to the EEPROM by panel_poll when EET runs out (1 s after the last step).
ui_set: mov     r6,a
        mov     a,#PG_FLAGS
        lcall   pgf
        jnb     acc.6,0$
        ljmp    virt_set
0$:     mov     a,#PG_SLOT
        lcall   pgf
        mov     r5,a
        mov     a,#PG_FLAGS
        lcall   pgf
        jb      acc.7,1$
        mov     a,r5
        add     a,#VALS - K_CC
        mov     r0,a
        mov     a,r6
        mov     @r0,a
        mov     b,r5
        ljmp    voice_param
1$:     mov     a,r6
        jnz     2$
        cjne    r5,#1,2$
        mov     r6,#1                   ; dC, the drum channel: 1-16
2$:     mov     EEVAL,r6
        mov     EET,#EE_T
        mov     a,r5
        orl     a,#0x80
        mov     EEPEND,a
        ret

; the settings byte waiting in EEVAL (EEPEND) written to the EEPROM, unless it holds that value already, and the
; settings re-read (the channel filter follows at once)
ee_flush:
        mov     a,EEPEND
        jz      9$
        mov     EEPEND,#0
        anl     a,#0x7F
        mov     r7,a
        add     a,#CHAN
        mov     r0,a
        mov     a,@r0
        cjne    a,EEVAL,1$
        ret
1$:     mov     a,r7
        cjne    a,#1,2$
        mov     a,#EE_DCH - EE_SET      ; offset 1 is the drum channel (0x3E9 is not used)
2$:     add     a,#<EE_SET
        mov     dpl,a
        mov     dph,#>EE_SET            ; offsets 0-3 and 0x11: no carry
        mov     a,EEVAL
        lcall   ee_wr
        mov     r0,#TRANS
        mov     @r0,#0
        ljmp    ld_settings
9$:     ret

; A = a field of the current page's PAGES entry (PG_L1 .. PG_FLAGS) -> A = that byte. Uses B, DPTR.
pgf:    mov     b,a
        mov     a,PAGE
        rl      a
        add     a,PAGE
        rl      a                       ; PAGE x 6 (40 pages at most)
        add     a,b
        mov     dptr,#PAGES
        movc    a,@a+dptr
        ret

; ---- panel drivers for the UI. Main loop only. -----------------------------------------------------------------
; A = the code of a new key press (0 = none), and clears it
key_get:
        clr     a
        xch     a,KEYNEW
        ret

; A = the wheel steps since the last call, signed (+ = P3.3 high), and clears them
wheel_get:
        clr     a
        xch     a,WHEEL
        ret

; every bank blank (0xFF). Uses R0.
disp_clear:
        mov     r0,#DISP
1$:     mov     @r0,#0xFF
        inc     r0
        cjne    r0,#DISP + 8,1$
        ret

; A = a signed byte, -128..127: the number on the 2 1/2 digits
disp_snum:
        clr     c
        jnb     acc.7,disp_number
        dec     a                       ; -A
        cpl     a
        setb    c
; A = 0..199 (above: 199), C = 1 for a minus sign: the number on banks 0x44-0x46: the half
; digit "1", "-" or "-1", the tens blank when it and the hundreds are 0, the units always. No
; decimal point. Uses A, B, DPTR, F0, F1.
disp_number:
        mov     psw.5,c                 ; F0: minus
        cjne    a,#200,1$
1$:     jc      2$
        mov     a,#199
2$:     clr     psw.1                   ; F1: 100 or more
        cjne    a,#100,3$
3$:     jc      4$
        subb    a,#100                  ; (C = 0)
        setb    psw.1
4$:     mov     b,#10
        div     ab                      ; A = tens, B = units
        push    acc                     ; (chseg uses B)
        mov     a,b
        add     a,#0x30                 ; '0'
        lcall   chseg
        mov     DISP + 2,a
        pop     acc
        jnz     5$
        jb      psw.1,5$
        mov     a,#0x20 - 0x30          ; leading zero: blank
5$:     add     a,#0x30
        lcall   chseg
        mov     DISP + 1,a
        clr     a                       ; the half digit: minus x 2 + hundreds
        mov     c,psw.5
        rlc     a
        mov     c,psw.1
        rlc     a
        mov     dptr,#HALF
        movc    a,@a+dptr
        mov     DISP,a
        ret

; DPTR -> three characters in code: disp_text3
disp_ctext:
        clr     a
        movc    a,@a+dptr
        mov     r2,a
        mov     a,#1
        movc    a,@a+dptr
        mov     r3,a
        mov     a,#2
        movc    a,@a+dptr
        mov     r4,a
; R2 R3 R4 = three characters for banks 0x44 0x45 0x46. R2 goes to the half digit: '1', '-' or anything else = blank.
; R3, R4: ASCII 0x20-0x7F (build_fw303.SEGS; a character it does not list is blank), bit 7 = the decimal point.
; Uses A, B, DPTR.
disp_text3:
        mov     a,r3
        lcall   chseg
        mov     DISP + 1,a
        mov     a,r4
        lcall   chseg
        mov     DISP + 2,a
        mov     a,r2
        mov     b,#1
        cjne    a,#0x31,1$              ; '1'
        sjmp    3$
1$:     mov     b,#2
        cjne    a,#0x2D,2$              ; '-'
        sjmp    3$
2$:     mov     b,#0
3$:     mov     a,b
        mov     dptr,#HALF
        movc    a,@a+dptr
        mov     DISP,a
        ret

; A = an ASCII character, bit 7 = the decimal point -> A = its segment byte (0 = lit). Below 0x20: blank. Uses B, DPTR.
chseg:  mov     b,a
        anl     a,#0x7F
        clr     c
        subb    a,#0x20
        jnc     1$
        clr     a                       ; a control code: blank
1$:     mov     dptr,#CHARS
        movc    a,@a+dptr
        jnb     b.7,2$
        anl     a,#0x7F                 ; the decimal point
2$:     ret

; ---- the key LEDs and the level ladders ------------------------------------------------------------------------------
; Every 8 ms from lfo_poll (about 0.2 ms): banks 0x48, 0x49 (LEDTAB: a mask of each per light, from the map measured on the
; unit, build_fw303.LED_BITS) and 0x4A, 0x4B (LADTAB: per step). A 0 bit lights. Each bank is written once, with its new
; value: no flicker. r6 = the lights that are on, bit n = the n-th of LEDTAB (build_fw303.LIGHTS):
;   0 IN/OUT the beat   1 EFFECT a random bass pattern   2 VARIATION a random drum pattern   3 STORE a used slot on show
;   4 ENGINE L the Pr page on show   5 EQ LO the cutoff page   6 EQ HI the resonance page
; Uses A, B, R0, R2, R3, R6, R7, DPTR.
led_poll:
        mov     r6,#0
        mov     a,BEATT
        jz      1$
        mov     r6,#0x01                ; as long as the decimal point
1$:     mov     r0,#BSEED
        mov     a,@r0
        jz      2$
        mov     a,#PAGE_BP
        lcall   page_vis                ; (a program with the bass)
        jz      2$
        mov     a,r6
        setb    acc.1
        mov     r6,a
2$:     mov     r0,#DSEED
        mov     a,@r0
        jz      3$
        mov     a,PROG
        jz      3$                      ; (program 0 has no drums)
        mov     a,r6
        setb    acc.2
        mov     r6,a
3$:     lcall   on_rc
        jnc     4$
        mov     a,EEVAL
        jnb     acc.7,4$
        mov     a,r6
        setb    acc.3
        mov     r6,a
4$:     mov     a,UIMODE
        add     a,#256 - UI_LBL
        jnc     7$                      ; no page on show
        mov     a,PAGE
        cjne    a,#PAGE_PR,5$
        mov     a,#0x10
        sjmp    62$
5$:     cjne    a,#PAGE_CU,6$
        mov     a,#0x20
        sjmp    62$
6$:     cjne    a,#PAGE_RE,7$
        mov     a,#0x40
62$:    orl     a,r6
        mov     r6,a
7$:     mov     r2,#0xFF
        mov     r3,#0xFF
        mov     r7,#LEDTAB_N
        mov     dptr,#LEDTAB
8$:     mov     a,r6
        rrc     a
        mov     r6,a
        jnc     9$
        clr     a
        movc    a,@a+dptr
        anl     a,r2
        mov     r2,a
        mov     a,#1
        movc    a,@a+dptr
        anl     a,r3
        mov     r3,a
9$:     inc     dptr
        inc     dptr
        djnz    r7,8$
        mov     DISP + 4,r2
        mov     DISP + 5,r3
        mov     r2,#0xFF                ; the ladders
        mov     r3,#0xFF
        mov     a,STEPL
        jb      acc.7,10$
        rl      a
        mov     r3,a
        mov     dptr,#LADTAB
        movc    a,@a+dptr
        mov     r2,a
        mov     a,r3
        inc     a
        movc    a,@a+dptr
        mov     r3,a
10$:    mov     DISP + 6,r2
        mov     DISP + 7,r3
        ret

; The power-on display, then the idle display, redrawn only when it changes; nothing while the UI has the display:
; "3." (drawn at reset) until T256 = SPL_T1, "03" until T256 = SPL_T2 (together "3.03": the half digit cannot show a
; 3, so 3.03 does not fit in one frame), then the number of the held note (0-127) while the gate is on, "--" with none.
; SHOWN: 0 "3.", 1 "03", 2 "--", 0x80 + n note n; the UI sets 3 (SH_UI) when it draws, so idle is redrawn after it.
disp_poll:
        mov     a,UIMODE
        jnz     9$                      ; the UI has the display
        mov     a,T256
        clr     c
        subb    a,#SPL_T1
        jc      9$
        mov     a,T256
        clr     c
        subb    a,#SPL_T2
        mov     a,#1
        jc      1$
        mov     a,#2
        jnb     GATEF,1$
        mov     a,CURNOTE
        orl     a,#0x80
1$:     cjne    a,SHOWN,2$
9$:     ret
2$:     mov     SHOWN,a
        jnb     acc.7,3$
        anl     a,#0x7F
        clr     c
        ljmp    disp_number
3$:     mov     dptr,#TXT_V2
        cjne    a,#1,4$
        sjmp    5$
4$:     mov     dptr,#TXT_IDLE
5$:     ljmp    disp_ctext

TXT_V1: .db     0x20,0x33 + 0x80,0x20   ; " 3. "
TXT_V2: .db     0x20,0x30,0x33          ; " 03"
TXT_GO: .ascii  " Go"                   ; the sequencer runs
TXT_ST: .ascii  " St"                   ; ... is stopped
TXT_SA: .ascii  " SA"                   ; saved
TXT_LD: .ascii  " Ld"                   ; loaded
TXT_NO: .ascii  " no"                   ; nothing done: an empty slot, or a key the program has no use for
TXT_IDLE:
        .db     0x20,0x2D,0x2D          ; " --"

; A = ticks: wait until that many 1 ms ticks have passed (the last one partly). Main loop only.
delay:  mov     DELAY,a
1$:     mov     a,DELAY
        jnz     1$
        ret

; send A (raw MIDI byte); waits while the ring is full. Keeps R0, R1. Main loop only.
tx:     push    0x00
        push    0x01
        mov     r1,a
        mov     r0,TXHEAD
1$:     mov     a,r0
        inc     a
        anl     a,#0x03
        orl     a,#TXRING
        cjne    a,TXTAIL,2$
        sjmp    1$                      ; full: the ISR is sending
2$:     xch     a,r1
        mov     @r0,a
        mov     TXHEAD,r1
        jb      TXBUSY,3$
        setb    ti                      ; idle: start the ISR
3$:     pop     0x01
        pop     0x00
        ret

; load at boot: once, AL_T256 x 256 ms after power-up, if EEPROM[0x3F8] is the marker
auto_poll:
        jb      ALDONE,9$
        mov     a,T256
        clr     c
        subb    a,#AL_T256
        jc      9$
        setb    ALDONE
        mov     dptr,#EE_MARK
        lcall   ee_rd
        cjne    a,#AL_MARK,1$           ; 0xA3: the EEPROM program; 0: no program at all (a dev setting); else the ROM voice
        mov     dptr,#0
        mov     r2,#<BOOTLEN
        mov     r3,#>BOOTLEN
        lcall   ee_stream
        ljmp    rom_consts              ; an EEPROM program of the 303 family reads the same constants and panel values
1$:     jz      9$
        ljmp    mode_go                 ; with the values boot_sound found
9$:     ret

rom_default:
        lcall   rom_load
rom_consts:
        lcall   vconst
        ljmp    ui_defaults

; every slot the 8051 may write that the program reads: its start value (0 for states, the constants, the kit's settings),
; written once after a program load (build_fw303.vinit: VINIT1-5)
vconst: mov     r0,#KNOBS               ; the hit knobs back to the middle
        mov     r6,#4
1$:     mov     @r0,#64
        inc     r0
        djnz    r6,1$
        mov     r0,#SNLVL               ; ... and the pans and the max 606 snare level (PANDEF)
        mov     dptr,#PANDEF
7$:     mov     a,r0
        clr     c
        subb    a,#SNLVL
        movc    a,@a+dptr
        mov     @r0,a
        inc     r0
        cjne    r0,#SNLVL + 7,7$
        anl     SEQSP,#0x7F             ; a new program: no FX mode
        mov     r0,#DSTEP               ; a new program: the synced delay time is written again
        mov     @r0,#0
        lcall   progtab
        mov     a,#5                    ; then the start-value list: hi lo, count
        movc    a,@a+dptr
        push    acc
        mov     a,#6
        movc    a,@a+dptr
        push    acc
        mov     a,#7
        movc    a,@a+dptr
        mov     r7,a
        pop     dpl
        pop     dph
        ljmp    wr_list

; A = 0-4: the loaded program
get_mode:
        mov     a,PROG
        ret
; A = the loaded program's drum kit: 0 none, 1 606, 2 808, 3 max 606 (build_fw303.KIT_OF). Keeps DPTR.
get_kit:
        mov     a,PROG
        cjne    a,#3,1$
        mov     a,#1
        ret
1$:     cjne    a,#P_MAX,2$
        mov     a,#KIT_MAX
2$:     ret
; DPTR <- PROGTAB + 8 x mode; A = 0 on return
progtab:
        lcall   get_mode
        swap    a
        rr      a                       ; x 8
        mov     dptr,#PROGTAB
        add     a,dpl
        mov     dpl,a
        clr     a
        addc    a,dph
        mov     dph,a
        clr     a
        ret

; ---- a DSP program from the EPROM: the one PROG names (PROGTAB, build_fw303.voice_inc), loaded at boot when the EEPROM
; holds no autoload program, by a program change, or by 08 romload.
rom_load:
        setb    ALDONE                  ; a program is in: no automatic load any more, writes go through
        lcall   load_cmd
        lcall   progtab                 ; words hi lo, their number lo, blocks of 256 begun, zero words to add
        movc    a,@a+dptr
        mov     r2,a
        mov     a,#1
        movc    a,@a+dptr
        mov     r3,a
        mov     a,#2
        movc    a,@a+dptr
        mov     r6,a
        mov     a,#3
        movc    a,@a+dptr
        mov     r7,a
        mov     a,#4
        movc    a,@a+dptr
        mov     r4,a
        mov     dph,r2
        mov     dpl,r3
        lcall   dsp_words
        mov     a,r4
        jz      1$
        mov     r7,a
        mov     r5,#3
        lcall   dsp_fill
1$:     mov     a,#0x6F
        ljmp    dsp_cmd

; write one coefficient (W0-W3) to slot B, unless the loaded program never reads it (a write lands only when
; the program reads the slot). Keeps R0-R7 but what dsp_wr uses (R0, R6).
vwr:    jb      ALDONE,7$
        ret                             ; boot57 still runs: writes wait for a program
7$:     mov     a,PROG
        jz      9$                      ; program 0 reads everything the 8051 writes
        push    dpl
        push    dph
        dec     a                       ; READS: 32 bytes each for programs 1-4
        swap    a
        rl      a                       ; x 32
        add     a,#<READS
        mov     dpl,a
        clr     a
        addc    a,#>READS
        mov     dph,a
1$:     mov     a,b
        swap    a
        rl      a
        anl     a,#0x1F                 ; slot >> 3
        movc    a,@a+dptr
        mov     r6,a
        mov     a,b
        anl     a,#0x07
        mov     dptr,#BITS
        movc    a,@a+dptr
        anl     a,r6
        pop     dph
        pop     dpl
        jnz     9$
        ret
9$:     ljmp    dsp_wr
BITS:   .db     1,2,4,8,16,32,64,128

; write a list of R7 records (slot, 4 bytes MSB first) at DPTR: start values or a hit, whose slots the loaded program all reads
; (build_fw303.py checks it), so not through vwr. Uses A, B, R0, R6; DPTR = the end of the list.
wr_list:
        jb      ALDONE,1$
        ret
1$:     clr     a
        movc    a,@a+dptr
        mov     b,a
        inc     dptr
        mov     r0,#W0
        mov     r6,#4
2$:     clr     a
        movc    a,@a+dptr
        mov     @r0,a
        inc     dptr
        inc     r0
        djnz    r6,2$
        lcall   dsp_wr
        djnz    r7,1$
        ret

; A = the program asked for (Cn, page Pr): loaded, unless it runs already. After a load by SysEx the DSP's is another one
; whatever PROG says.
prog_set:
        cjne    a,PROG,1$
        mov     a,LDIX
        jnz     2$
        ret
1$:     mov     PROG,a
2$:
; load the program of the current mode, its slots' start values, then the panel's values
mode_load:
        mov     INLEV,#0                ; a new program: no live input, and a drum decay that an LFO moves back to 64, as
        mov     r0,#LFO1 + L_BASE       ; the other drum controls (a saved setup sets its own: mode_go)
        mov     @r0,#64
        mov     r0,#LFO2 + L_BASE
        mov     @r0,#64
mode_go:
        lcall   gate_free
        jb      ALDONE,1$
        jb      SNDOK,1$
        ljmp    rom_default             ; before the auto load (which this load replaces): the panel defaults too, or
                                        ; VALS would be applied as the cleared zeros (no level: silence)
1$:     lcall   rom_load
        lcall   vconst
        ljmp    ui_apply

; no note sounds, no gate is the sequencer's
gate_free:
        clr     GATEF
        anl     SEQF,#~(SF_OWN | SF_SLIDE)
        ret

; a program load by SysEx whose frames have stopped coming: the program PROG names again
load_poll:
        jnb     LDOPEN,9$
        mov     a,LDT
        jz      mode_go
9$:     ret
; command 0x66, a program load begins; one that was open is ended first. The next words are the program PROG names.
load_cmd:
        jbc     LDOPEN,1$
        sjmp    2$
1$:     mov     a,#0x6F
        lcall   dsp_cmd
2$:     mov     LDIX,#0
        mov     a,#0x66
        ljmp    dsp_cmd

; the panel's values <- UI_DEFAULTS, then applied
ui_defaults:
        lcall   ram_defaults
        sjmp    ui_apply
ram_defaults:
        setb    SNDOK
        lcall   o2_defaults
        mov     r1,#0
1$:     mov     a,r1
        mov     dptr,#UI_DEFAULTS
        movc    a,@a+dptr
        mov     r2,a
        mov     a,r1
        add     a,#VALS
        mov     r0,a
        mov     a,r2
        mov     @r0,a
        inc     r1
        cjne    r1,#N_VALS,1$
        ret
; every value through voice_param: the panel's (VALS), then CC 87-101's defaults
ui_apply:
        mov     r1,#0
1$:     cjne    r1,#N_VALS,2$
2$:     jnc     3$
        mov     a,r1
        add     a,#VALS
        mov     r0,a
        mov     a,@r0
        sjmp    4$
3$:     mov     a,r1
        mov     dptr,#UI_DEFAULTS
        movc    a,@a+dptr
4$:     mov     r2,a
        mov     a,r1
        add     a,#K_CC
        mov     b,a
        mov     a,r2
        push    0x01
        lcall   voice_param
        pop     0x01
        inc     r1
        cjne    r1,#CC_N,1$
        ljmp    o2_apply                ; the second oscillator (program 0)

; A = value 0-127, B = slot 0x20-0x2F (the panel's / CC 70 + n): slot <- value << 24 (the raw copy), then the
; voice coefficient VMAP names for it <- VTAB[table][value] (a Q31 word from a 128-word table; table 0x80: a switch). Uses R2-R7, R0, DPTR.
voice_param:
        mov     r2,a
        mov     r3,b
        mov     a,b
        clr     c
        subb    a,#0x30                 ; slots 0x30-0x3F (CC 86-101) have no raw copy: they are voice state
        jnc     5$
        mov     W0,r2
        clr     a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     b,r3
        lcall   vwr
5$:     mov     a,r3
        clr     c
        subb    a,#K_CC
        rl      a
        mov     r4,a
        mov     dptr,#VMAP
        movc    a,@a+dptr               ; the voice coefficient, 0 = none
        jz      9$
        mov     r5,a
        cjne    r5,#0x48,11$
        mov     r0,#DSYNC
        mov     a,@r0
        jnz     9$                      ; the delay time follows the tempo (dsync_poll)
11$:    mov     a,r4
        inc     a
        movc    a,@a+dptr               ; the table
        jnb     acc.7,12$
        lcall   w_zero                  ; a switch: 0, else full scale
        mov     a,r2
        jz      13$
        lcall   w_full
13$:    mov     b,r5
        ljmp    vwr
12$:
        rl      a                       ; x 2 = its 512 bytes in high bytes
        mov     r7,a
        mov     a,r2
        mov     b,#4
        mul     ab                      ; B:A = value x 4
        add     a,#<VTAB
        mov     dpl,a
        mov     a,b
        addc    a,#>VTAB
        add     a,r7
        mov     dph,a
        mov     r0,#W0
        mov     r6,#4
1$:     clr     a
        movc    a,@a+dptr
        mov     @r0,a
        inc     dptr
        inc     r0
        djnz    r6,1$
        mov     b,r5
        ljmp    vwr
9$:     ret

; EEPROM 0x3E8-0x3EB -> CHAN - PCMODE CCMODE, then 0x3F9 -> DCH (the drum channel; not 1-16, as never written: 10).
; 0x3E9 (the original firmware's omni byte) is read into DCH's place and overwritten.
ld_settings:
        mov     dptr,#EE_SET
        mov     r0,#CHAN
1$:     push    0x00
        lcall   ee_rd
        pop     0x00
        mov     @r0,a
        inc     dptr
        inc     r0
        cjne    r0,#CCMODE + 1,1$
        mov     dptr,#EE_DCH
        lcall   ee_rd
        dec     a
        cjne    a,#16,2$
2$:     jc      3$
        mov     a,#DCH_DEF - 1
3$:     inc     a
        mov     DCH,a
        ret

; =====================================================================================================================
; MIDI in: one ring byte per call
midi_poll:
        mov     a,RXTAIL
        cjne    a,RXHEAD,1$
        ret
1$:     mov     r0,a
        mov     a,@r0
        mov     r7,a
        mov     a,r0
        inc     a
        anl     a,#0x3F
        orl     a,#RXRING
        mov     RXTAIL,a
        mov     a,r7
        jb      acc.7,st                ; status byte
; data byte
        jb      INSX,sxdata
        mov     a,RS
        jz      9$                      ; no running status: a stray data byte, dropped
        jbc     HAVE1,2$
        mov     D1,r7                   ; the first data byte
        anl     a,#0xF0
        cjne    a,#0xC0,8$
        ljmp    pc_msg
8$:     cjne    a,#0xD0,3$
9$:     ret                             ; Dn: one data byte, not used
3$:     setb    HAVE1
        ret
2$:     mov     D2,r7                   ; the second: a whole message (RS stays: running status)
        ljmp    chmsg
sxdata: mov     a,SXLEN
        cjne    a,#SXMAX,1$
        setb    SXBAD                   ; too long: dropped at the F7
        ret
1$:     add     a,#SXBUF
        mov     r0,a
        mov     a,r7
        mov     @r0,a
        inc     SXLEN
        ret
; status byte (F8-FF never get here: the ISR drops them)
st:     cjne    a,#0xF7,1$
        jbc     INSX,2$
        ret                             ; F7 without F0
2$:     jb      SXBAD,3$
        ljmp    sysex
3$:     ret
1$:     clr     INSX                    ; any other status ends a SysEx frame unfinished: dropped
        clr     HAVE1
        cjne    a,#0xF0,4$
        setb    INSX
        clr     SXBAD
        mov     SXLEN,#0
        mov     RS,#0
        ret
4$:     jnc     5$
        mov     RS,a                    ; 80-EF: a channel message starts
        ret
5$:     mov     RS,#0                   ; F1-F6: system common, its data bytes dropped
        ret

; Cn: programs 0-4 (build_fw303.PROGRAMS)
pc_msg: mov     a,PCMODE
        jnb     acc.0,9$
        mov     a,CHAN
        jz      9$
        dec     a
        xrl     a,RS
        anl     a,#0x0F
        jnz     9$
        mov     a,D1
        clr     c
        subb    a,#NPROG
        jnc     9$                      ; there are five programs
        mov     a,D1
        ljmp    prog_set
9$:     ret

; a whole channel message: RS, D1, D2
chmsg:  mov     a,PROG
        jz      7$
        mov     a,DCH                   ; a program with drums: the drum channel is theirs, whatever the 303's channel is
        dec     a
        xrl     a,RS
        anl     a,#0x0F
        jnz     7$
        mov     a,RS
        anl     a,#0xF0
        cjne    a,#0x90,6$
        mov     a,D2
        jz      8$
        ljmp    drum_note
6$:     cjne    a,#0xB0,65$
        mov     a,D1
        orl     a,#0x80
        lcall   lfo_base
        ljmp    drum_cc
65$:    cjne    a,#0x80,7$
8$:     ret
7$:     mov     a,CHAN
        jz      9$                      ; MIDI off
        dec     a
        xrl     a,RS
        anl     a,#0x0F
        jnz     9$                      ; another channel
        mov     a,RS
        anl     a,#0xF0
        cjne    a,#0x90,2$
        mov     a,D2
        jz      29$
        ljmp    key_on
29$:    ljmp    key_off
2$:     cjne    a,#0x80,3$
        ljmp    key_off
3$:     cjne    a,#0xB0,9$
        ljmp    cc
9$:     ret

note_on:
        anl     SEQF,#~SF_OWN
        mov     CURNOTE,D1
        mov     a,D2                    ; velocity 1-127; bit 7 = a new note (the gate was off): jump the pitch, trigger
        jb      GATEF,1$                ; the envelopes. Held: legato, the glide
        orl     a,#0x80                 ; coefficient makes the slide
1$:     mov     PN_G,a
        setb    GATEF
        lcall   note_put
        mov     a,D2                    ; the accent gate c(1F): a velocity of ACC_VEL or more
        clr     c
        subb    a,#ACC_VEL
        sjmp    acc_gate
note_off:
        jnb     GATEF,1$
        mov     a,D1
        cjne    a,CURNOTE,1$
        sjmp    gate_off
1$:     ret
gate_off:
        clr     GATEF
        mov     PN_G,#0
        lcall   note_put
        mov     a,SEQSP
        jnb     acc.7,1$
        lcall   fx_open                 ; FX mode: the note ends, the VCA stays open for the input
1$:     setb    c                       ; the accent gate closes with the note
        sjmp    acc_gate
; C = 1: c(1F) <- 0, C = 0: c(1F) <- 0x7FFFFFFF (the voice's accent "capacitor" charges while it is high)
acc_gate:
        clr     a
        mov     W0,a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        jc      1$
        mov     a,#0xFF
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     W0,#0x7F
1$:     mov     b,#K_ACCG
        ljmp    vwr                     ; (not every program reads it)
note_put:
        mov     PN_K,#K_INC
        mov     PN_N,CURNOTE
        ljmp    put_note

cc:     mov     a,CCMODE
        jb      acc.0,40$
        ret                             ; CC receive off
40$:    mov     a,D1
        clr     c
        subb    a,#CC_LFO
        jc      43$
        cjne    a,#8,42$
42$:    jnc     43$
        ljmp    lfo_cc
43$:    mov     a,D1
        clr     c
        subb    a,#CC_DSYNC
        jc      46$
        cjne    a,#5,45$
45$:    jnc     46$
        ljmp    cc_more
46$:    mov     a,D1
        cjne    a,#CC_INLEV,47$
        mov     a,D2
        ljmp    inlev_set
47$:    cjne    a,#CC_FX,48$
        mov     a,D2
        rl      a
        rl      a
        anl     a,#0x01                 ; bit 6: 64 and up
        ljmp    fx_set
48$:    lcall   o2_cc                   ; 89 90 92 94 95: the second oscillator (C = 1: it was one)
        jc      9$
        mov     a,D1
        lcall   lfo_base
        mov     a,D1
        cjne    a,#CC_DRUM,44$
        ljmp    seq_cc_drum
44$:
        cjne    a,#CC_PAT,5$
        ljmp    seq_cc_pat
5$:     cjne    a,#CC_RUN,6$
        ljmp    seq_cc_run
6$:     cjne    a,#CC_TEMPO,7$
        ljmp    seq_cc_tempo
7$:
        cjne    a,#123,1$
        mov     r0,#TRANS
        mov     @r0,#0
        jnb     GATEF,9$
        ljmp    gate_off
1$:     clr     c
        subb    a,#CC_LO
        jc      9$
        cjne    a,#CC_N,2$
2$:     jnc     9$
        mov     b,a
        cjne    a,#N_VALS,3$
3$:     jnc     4$                      ; CC 87 up: no panel value
        add     a,#VALS
        mov     r0,a
        mov     @r0,D2                  ; the panel's copy: the display follows the CC
4$:     mov     a,b
        add     a,#K_CC
        mov     b,a
        mov     a,D2
        ljmp    voice_param
9$:     ret

; ---- keys while the sequencer runs, random and saved patterns, tempo-tied delay -------------------------------
key_on: mov     a,SEQF
        jb      acc.0,1$
        ljmp    note_on
1$:     mov     r0,#TRANS
        mov     @r0,D1
        ret
key_off:
        mov     r0,#TRANS
        mov     a,@r0
        cjne    a,D1,1$
        mov     @r0,#0
        ret
1$:     mov     a,SEQF
        jnb     acc.0,2$
        jnb     acc.2,2$
        ret                             ; the gate is the sequencer's
2$:     ljmp    note_off

; @R0 = a pattern number: another one, 1-127 (what CC 115 / 116 can set again); A = it. Uses R2, B.
roll:   mov     a,@r0
        mov     r2,a
        mov     b,#5
        mul     ab
        add     a,MSCNT
        anl     a,#0x7F
        jnz     1$
        inc     a
1$:     cjne    a,0x02,2$
        inc     a
        jnb     acc.7,2$
        mov     a,#1
2$:     mov     @r0,a
        ret

; A = a byte -> A = a well mixed one
hash:   mov     b,#181
        mul     ab
        xrl     a,b
        add     a,#29
        mov     b,#117
        mul     ab
        xrl     a,b
        ret

; A = the pattern number: r2 = the step 0-15, r6 = the step's own number
gen_seed:
        mov     r6,a
        mov     a,SEQSP
        anl     a,#0x0F
        mov     r2,a
        mov     b,#37
        mul     ab
        add     a,r6
        lcall   hash
        mov     r6,a
        ret

BASSTAB:                                ; rests, the root A1, and A minor pentatonic around it
        .db     0,0,0, 33,33,33,33, 45,45, 36,38,40,43, 48,31,28

; A = BSEED: r4 = note (0 = rest), r5 = flags (accent, slide); the first step is an accented root
gen_bass:
        lcall   gen_seed
        mov     r5,#1
        mov     r4,#33
        mov     a,r2
        jz      9$
        mov     a,r6
        lcall   hash
        anl     a,#0x0F
        mov     dptr,#BASSTAB
        movc    a,@a+dptr
        mov     r4,a
        mov     r5,#0
        mov     a,r6
        add     a,#101
        lcall   hash
        mov     r7,a
        anl     a,#0x03
        jnz     1$
        mov     r5,#1
1$:     mov     a,r7
        anl     a,#0x30
        jnz     9$
        mov     a,r5
        orl     a,#0x02
        mov     r5,a
9$:     ret

; A = DSEED: A = the step's mask (kick, snare, closed, open); a kick on step 1
gen_drums:
        lcall   gen_seed
        mov     r7,#0
        mov     a,r6                    ; kick: most beats, a few off them
        lcall   hash
        mov     r5,a
        mov     a,r2
        anl     a,#0x03
        jnz     1$
        mov     a,r5
        anl     a,#0x03
        jnz     2$
        sjmp    3$
1$:     mov     a,r5
        anl     a,#0x07
        jnz     3$
2$:     mov     r7,#0x01
3$:     mov     a,r2
        jnz     4$
        mov     r7,#0x01
4$:     mov     a,r6                    ; snare: the backbeat mostly, now and then elsewhere
        add     a,#101
        lcall   hash
        mov     r5,a
        mov     a,r2
        anl     a,#0x07
        cjne    a,#4,5$
        mov     a,r5
        anl     a,#0x07
        jz      7$
        sjmp    6$
5$:     mov     a,r5
        anl     a,#0x0F
        jnz     7$
6$:     mov     a,r7
        orl     a,#0x02
        mov     r7,a
7$:     mov     a,r6                    ; hats: closed 5 in 8; an open one on some off-beats instead
        add     a,#202
        lcall   hash
        mov     r5,a
        mov     a,r2
        anl     a,#0x03
        cjne    a,#2,8$
        mov     a,r5
        anl     a,#0x18
        jnz     8$
        mov     a,r7
        orl     a,#0x08
        sjmp    9$
8$:     mov     a,r5
        anl     a,#0x07
        clr     c
        subb    a,#5
        mov     a,r7
        jnc     9$
        orl     a,#0x04
9$:     ret

; CC 114-118 (A = 0-4), D2 = value
cc_more:
        jz      1$
        ljmp    cc_115
1$:
        mov     a,D2                    ; 114: 0-14 free, then 8 divisions
        mov     b,#18
        mul     ab
; B = 0 (free) or 1-8 (SYNCK)
dsync_set:
        mov     r0,#DSTEP
        mov     @r0,#0
        mov     r0,#DSYNC
        mov     a,@r0
        mov     r2,a
        mov     @r0,b
        mov     a,b
        jnz     8$
        mov     a,r2
        jz      8$
        mov     r0,#VALS + 4            ; free again: the delay time back to CC 74's
        mov     a,@r0
        mov     b,#K_CC + 4
        ljmp    voice_param
8$:     ret
cc_115: dec     a
        jnz     3$
        mov     r0,#BSEED               ; 115: the pattern of that number, 0 = built in
        mov     a,D2
        mov     @r0,a
        ret
3$:     dec     a
        jnz     4$
        mov     r0,#DSEED
        mov     a,D2
        mov     @r0,a
9$:     ret
4$:     dec     a                       ; 0 = 117 save, else 118 recall
        mov     b,#J_SAVE
        jz      5$
        mov     b,#J_LOAD
5$:     mov     a,D2
        anl     a,#0x07
        orl     a,b
        mov     JREQ,a
        ret

; ---- saved setups: 8 in the EEPROM. slot_poll does one stage a main-loop pass, none while an EEPROM write is going
; on (DELAY) or 8 or more MIDI bytes wait. Save: every byte (single-byte writes: about 0.3 s
; in all), first a 0 for the marker, last the checksum; then the marker; then read back: a save cut short by a power loss
; leaves an empty slot. Load: checked whole first (marker, checksum, every value in its
; range), then the values taken, then the program loaded, or only the values written when it is the one that runs.
slot_poll:
        jnb     ALDONE,9$
        mov     a,DELAY
        jnz     9$
        mov     a,RXHEAD                ; a pass over a slot takes about 11 ms: 35 bytes of the 63
        clr     c
        subb    a,RXTAIL
        anl     a,#0x3F
        mov     r7,a                    ; the bytes waiting
        anl     a,#0x38
        jnz     9$
        mov     a,JOB
        jnz     2$
        xch     a,JREQ
        jz      1$
        mov     JOB,a
        mov     JTRY,#0
        sjmp    2$
1$:     mov     a,PAGE                  ; the rc page: does the slot shown hold a setup
        cjne    a,#PAGE_RC,9$
        mov     a,EEVAL
        anl     a,#0xC0
        jnz     9$
        mov     a,EEVAL
        lcall   slot_check
        mov     a,#0x40
        jnc     11$
        mov     a,#0x80
11$:    orl     EEVAL,a
9$:     ret
2$:     swap    a
        anl     a,#0x0F                 ; the stage
        clr     c
        subb    a,#2
        jnc     22$
        ljmp    sl_byte
22$:    jz      sl_mark
        dec     a
        jz      sl_back
        dec     a
        jz      sl_chk
        dec     a
        jz      sl_park
        dec     a
        jz      sl_take
; stage 7: the program. A load of 20 ms: wait for no MIDI bytes, 256 passes at most
        mov     a,JSUM
        cjne    a,PROG,3$
        mov     a,LDIX
        jnz     3$                      ; (the DSP has another one, loaded by SysEx)
        clr     a                       ; the program that runs: FX mode off, then only the values
        lcall   fx_set
        mov     r0,#DSTEP
        mov     @r0,#0
        lcall   ui_apply
        sjmp    5$
3$:     mov     a,r7
        jz      4$
        inc     JTRY
        mov     a,JTRY
        jnz     9$
4$:     mov     PROG,JSUM
        lcall   mode_go
5$:     mov     dptr,#TXT_LD
; the job is done; DPTR = the word for it: shown always when it was asked for at the panel, else if the rc page is on show
sl_done:
        mov     r7,JOB
        mov     JOB,#0
        mov     a,PAGE
        cjne    a,#PAGE_RC,6$
        anl     EEVAL,#0x07             ; looked at again
        mov     a,UIMODE
        anl     a,#0xFE
        jnz     7$
6$:     mov     a,r7
        jb      acc.3,7$                ; J_PANEL
        ret
7$:     ljmp    ui_msg

sl_next:
        mov     a,JOB
        add     a,#0x10
        mov     JOB,a
        ret
sl_mark:
        mov     a,JOB
        lcall   slot_dptr
        mov     a,#SLOT_MARK
        lcall   ee_wr
        sjmp    sl_next
sl_back:
        mov     a,JOB
        lcall   slot_check
        mov     dptr,#TXT_SA
        jc      sl_done
        mov     dptr,#TXT_NO
        sjmp    sl_done
sl_chk: mov     a,JOB
        lcall   slot_check
        jc      sl_next
        mov     dptr,#TXT_NO            ; an empty slot: nothing changes
        sjmp    sl_done
sl_park:                                ; what the LFOs move goes back to its base first: up to 4 ms, so not in the pass
        lcall   lfo_parks               ; that reads the slot (11 ms)
        sjmp    sl_next
sl_take:
        lcall   lfo_parks               ; (nothing to do, unless a CC has just set a depth again)
        mov     a,JOB
        lcall   slot_take
        sjmp    sl_next

; the byte at offset JTRY: 0 (the marker, until all the rest is in), the values, the checksum
sl_byte:
        mov     a,JTRY
        jnz     1$
        mov     JSUM,#SUM0
        sjmp    3$
1$:     cjne    a,#SLOT_N - 1,2$
        mov     a,JSUM
        sjmp    3$
2$:     dec     a
        mov     r7,a
        lcall   snd_get
        mov     r2,a
        mov     r6,JSUM
        lcall   slot_sum
        mov     JSUM,r6
        mov     a,r2
3$:     mov     r2,a
        mov     a,JOB
        lcall   slot_dptr
        mov     a,JTRY
        add     a,dpl
        mov     dpl,a
        jnc     4$
        inc     dph
4$:     mov     a,r2
        lcall   ee_wr
        inc     JTRY
        mov     a,JTRY
        cjne    a,#SLOT_N,5$
        sjmp    sl_next
5$:     ret

; both LFOs off (depth 0: a load sets its own), their targets at their bases
lfo_parks:
        mov     r1,#LFO1
        lcall   lfo_park
        mov     r1,#LFO2
lfo_park:
        mov     a,r1
        add     a,#L_DEPTH
        mov     r0,a
        mov     a,@r0
        jz      1$
        mov     @r0,#0
        lcall   lfo_value
        ljmp    lfo_write
1$:     ret

; DPTR <- EEPROM address of setup A & 7
slot_dptr:
        anl     a,#0x07
        mov     b,#SLOT_SZ
        mul     ab
        mov     dpl,a
        mov     dph,b
        ret

; at reset: the sound's RAM. The defaults, then setup 0 over them if it is good. Not with EEPROM 0x3F8 = 0 (nothing is
; loaded) or 0xA3 (a developer's program lies there), nor with any key held down (the way back from a setup 0 one does not
; want: the defaults, which can then be saved over it). That press does nothing else: its settle window (KWIN) is closed, and
; the scan opens a new one only after the key has been up.
boot_sound:
        mov     r7,KEYCODE              ; (kept by what follows)
        cjne    r7,#0,1$
        sjmp    2$
1$:     mov     KWIN,#0
        mov     KEYNEW,#0
2$:     mov     dptr,#EE_MARK
        lcall   ee_rd
        jz      9$
        xrl     a,#AL_MARK
        push    acc
        lcall   ram_defaults
        pop     acc
        jz      9$
        mov     a,r7
        jnz     9$
        lcall   slot_check
        jnc     9$
        clr     a
        lcall   slot_take
        mov     PROG,JSUM
9$:     ret

; setup A & 7: C = 1 when it is good. slot_take also puts its values in place, its program number in JSUM.
; Uses R0-R7, B, DPTR.
slot_take:
        mov     JSUM,PROG
        mov     r4,#1
        sjmp    slot_scan
slot_check:
        mov     r4,#0
slot_scan:
        lcall   slot_dptr
        lcall   ee_seq
        clr     c
        lcall   i2c_rd
        xrl     a,#SLOT_MARK
        mov     r1,a                    ; 0 as long as all is well
        mov     r6,#SUM0
        mov     r7,#0
1$:     clr     c
        lcall   i2c_rd
        mov     r2,a
        lcall   slot_sum
        lcall   snd_ent
        mov     a,r3
        clr     c
        subb    a,r2
        jnc     2$
        mov     r1,#1                   ; out of its range: never used
        sjmp    3$
2$:     mov     a,r4
        jz      3$
        lcall   snd_set
3$:     inc     r7
        cjne    r7,#SND_N,1$
        setb    c
        lcall   i2c_rd                  ; the checksum
        xrl     a,r6
        orl     a,r1
        push    acc
        lcall   i2c_stop
        pop     acc
        clr     c
        jnz     4$
        setb    c
4$:     ret

; r6 = the checksum <- with byte A
slot_sum:
        xch     a,r6
        rl      a
        add     a,r6
        mov     r6,a
        ret

; r7 = a value's index: r0 = its IRAM address, r3 = its largest value (SNDTAB, build_fw303.SOUND)
snd_ent:
        mov     dptr,#SNDTAB
        mov     a,r7
        rl      a
        mov     r3,a
        movc    a,@a+dptr
        mov     r0,a
        mov     a,r3
        inc     a
        movc    a,@a+dptr
        mov     r3,a
        ret

; r7 = a value's index: A = the value to save (of SEQSP and SEQF only the pattern: not the step, FX mode or running)
snd_get:
        lcall   snd_ent
        mov     a,@r0
        cjne    r0,#STEPMS,1$
        clr     c
        subb    a,#STEP_MIN
        ret
1$:     cjne    r3,#0x70,2$
        anl     a,#0x70
2$:     ret

; r2 = a value (at most r3) for IRAM address r0. The UART ISR changes SEQSP and SEQF too: single instructions on them.
snd_set:
        mov     a,r2
        cjne    r0,#STEPMS,1$
        add     a,#STEP_MIN
        sjmp    4$
1$:     cjne    r0,#PROG,2$
        mov     JSUM,a                  ; not yet: the old program still runs
        ret
2$:     cjne    r3,#0x70,4$
        anl     a,#0x70
        cjne    r0,#SEQSP,3$
        anl     SEQSP,#0x8F
        orl     SEQSP,a
        ret
3$:     anl     SEQF,#0x8F
        orl     SEQF,a
        ret
4$:     mov     @r0,a
        ret

; the panel's pages that are not coefficients (flags bit 6; the slot is the id): 0 program, 1 bass pattern, 2 drum
; pattern, 3 delay sync, 4 tempo in BPM, 5 the setup slot (bit 7 used, bit 6 empty), 6 live input, 7 FX mode, 8-12 the second oscillator
virt_get:
        mov     a,#PG_SLOT
        lcall   pgf
        jnz     11$
        ljmp    get_mode
11$:    cjne    a,#8,12$
12$:    jc      1$
        add     a,#O2WAVE - 8
        mov     r0,a
        mov     a,@r0
        ret
1$:     dec     a
        jnz     2$
        mov     r0,#BSEED
        mov     a,@r0
        jnz     13$
        mov     a,SEQSP
        sjmp    14$
2$:     dec     a
        jnz     3$
        mov     r0,#DSEED
        mov     a,@r0
        jnz     13$
        mov     a,SEQF
14$:    swap    a
        anl     a,#0x07
        ret
13$:    orl     a,#0x80                 ; a random pattern: its number, marked
        ret
3$:     dec     a
        jnz     4$
        mov     r0,#DSYNC
        mov     a,@r0
        ret
4$:     dec     a
        jnz     5$
        mov     a,STEPMS
        mov     dptr,#MSBPM
        movc    a,@a+dptr
        ret
5$:     dec     a
        jnz     6$
        mov     a,EEVAL
        ret
6$:     dec     a
        jnz     7$
        mov     r0,#INLEV
        mov     a,@r0
        ret
7$:     mov     a,SEQSP
        rl      a
        anl     a,#0x01
        ret

; R6 = the new value
virt_set:
        mov     a,#PG_SLOT
        lcall   pgf
        jnz     11$
        mov     a,r6
        ljmp    prog_set
11$:    cjne    a,#8,12$
12$:    jc      1$
        add     a,#O2WAVE - 8
        mov     r0,a
        mov     a,r6
        mov     @r0,a
        mov     a,r0
        clr     c
        subb    a,#O2WAVE
        ljmp    o2_one
1$:     dec     a
        jnz     2$
        mov     D2,r6
        ljmp    seq_cc_pat
2$:     dec     a
        jnz     3$
        mov     D2,r6
        ljmp    seq_cc_drum
3$:     dec     a
        jnz     4$
        mov     b,r6
        ljmp    dsync_set
4$:     dec     a
        jnz     5$
        mov     a,r6
        clr     c
        subb    a,#60
        jnc     41$
        mov     r6,#60                  ; under the range: 60
        clr     a
41$:    mov     r5,a
        mov     a,STEPMS
        mov     dptr,#MSBPM
        movc    a,@a+dptr
        clr     c
        subb    a,r6                    ; shown - new
        jz      9$                      ; at an end of the range, which the tempo may lie beyond: as it is
        mov     F0,c                    ; 1: faster
        mov     a,r5
        mov     dptr,#BPMMS
        movc    a,@a+dptr
        cjne    a,STEPMS,44$
        mov     a,STEPMS                ; the same ms a 16th: move one, the way the wheel turned
        jb      F0,42$
        inc     a                       ; slower
        sjmp    44$
42$:    dec     a
44$:    mov     STEPMS,a
9$:     ret
5$:     dec     a
        jnz     6$
        mov     EEVAL,r6                ; rc: the slot (slot_poll looks at it); ENGINE R loads it, STORE saves to it
        ret
6$:     dec     a
        jnz     7$
        mov     a,r6
        ljmp    inlev_set
7$:     mov     a,r6
        ljmp    fx_set

; A = 0-127: the live input's level into the filter (only program 0 reads it)
inlev_set:
        mov     INLEV,a
inlev_wr:
        mov     W0,a
        clr     a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     b,#0x4B
        ljmp    vwr

; A = 1: FX mode (the VCA held open, the oscillator muted: the input through filter, drive and delay); 0: back to the bass
fx_set: jz      1$
        mov     r2,a                    ; program 0 only: the others cannot mute the oscillator
        mov     a,PROG
        jnz     9$
        orl     SEQSP,#0x80
        ljmp    fx_open
1$:     mov     a,SEQSP
        jnb     acc.7,9$
        anl     SEQSP,#0x7F
        clr     GATEF
        lcall   w_zero
        mov     b,#0x11
        lcall   vwr
        lcall   w_full
        mov     b,#0x4C
        lcall   vwr
        mov     r0,#VALS + 9            ; the amplitude decay back (CC 79)
        mov     a,@r0
        mov     b,#K_CC + 9
        ljmp    voice_param
9$:     ret
fx_open:
        lcall   w_zero
        mov     b,#0x4C
        lcall   vwr
        lcall   w_full
        mov     b,#0x19                 ; no amplitude decay, the envelope up, the gate open
        lcall   vwr
        mov     b,#0x1B
        lcall   vwr
        mov     b,#0x11
        ljmp    vwr
w_zero: clr     a
        mov     W0,a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        ret
w_full: mov     a,#0xFF
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     W0,#0x7F
        ret

; ---- the second oscillator (program 0, tb303.asm oscillator 2) ------------------------------------------------------
o2_defaults:                            ; silent: square, an octave down, in tune, both levels 0; the live input 0
        mov     r0,#O2WAVE
        mov     @r0,#1
        inc     r0
        mov     @r0,#12                 ; O2SEMI: -12
        inc     r0
        mov     @r0,#50                 ; O2FINE: 0 cents
        clr     a
        inc     r0
        mov     @r0,a                   ; O2LVL
        inc     r0
        mov     @r0,a                   ; O2MIX
        inc     r0
        mov     @r0,a                   ; INLEV
        ret

; D1 = a CC, D2 = its value: C = 1 when it was one of the second oscillator's (stored, and written in program 0).
; 89 wave (64 up: square), 90 semitones (64 = 0, one a step, -24..+24), 94 detune (64 = 0, one cent a step, -50..+50),
; 92 level on OUT R, 95 level into the filter
o2_cc:  mov     a,D1
        cjne    a,#CC_O2WAVE,1$
        mov     a,D2
        rl      a
        rl      a
        anl     a,#0x01
        mov     r0,#O2WAVE
        sjmp    8$
1$:     cjne    a,#CC_O2SEMI,2$
        mov     r0,#O2SEMI
        mov     b,#64 - 24
        mov     r2,#48
        sjmp    6$
2$:     cjne    a,#CC_O2FINE,3$
        mov     r0,#O2FINE
        mov     b,#64 - 50
        mov     r2,#100
        sjmp    6$
3$:     mov     r0,#O2LVL
        cjne    a,#CC_O2LVL,4$
        sjmp    7$
4$:     mov     r0,#O2MIX
        cjne    a,#CC_O2MIX,5$
        sjmp    7$
5$:     clr     c                       ; none of them
        ret
6$:     mov     a,D2                    ; value - B, held to 0..R2
        clr     c
        subb    a,b
        jnc     61$
        clr     a
61$:    mov     b,a
        mov     a,r2
        clr     c
        subb    a,b
        mov     a,b
        jnc     8$
        mov     a,r2
        sjmp    8$
7$:     mov     a,D2
8$:     mov     @r0,a
        mov     a,r0
        clr     c
        subb    a,#O2WAVE
        lcall   o2_one                  ; only what changed: a flood of CCs must not outrun the wire
        setb    c
        ret

; program 0: c(4D) ratio, c(4E) shape, c(4F) level, c(51) mix from the five values (vwr: nothing before a program is in).
; Other programs do not get these writes: the 808 reads 0x51 for something else.
o2_apply:                               ; all four, and the live input's level
        mov     a,PROG
        jz      1$
        ret
1$:     mov     a,INLEV
        lcall   inlev_wr
        lcall   o2_wr_ratio
        lcall   o2_wr_shape
        lcall   o2_wr_level
        ljmp    o2_wr_mix
; A = which value changed: 0 wave, 1 semitones, 2 cents, 3 level, 4 mix
o2_one: mov     r2,a
        mov     a,PROG
        jz      1$
        ret
1$:     mov     a,r2
        jnz     2$
        ljmp    o2_wr_shape
2$:     cjne    a,#3,3$
        ljmp    o2_wr_level
3$:     jc      o2_wr_ratio
        ljmp    o2_wr_mix

o2_wr_ratio:
        mov     r0,#O2SEMI
        mov     a,@r0
        mov     b,#12
        div     ab                      ; A = octave 0-4, B = semitone
        mov     r5,a
        mov     a,b
        rl      a
        rl      a
        mov     r7,a
        mov     dptr,#O2TAB
        mov     r0,#W0
        mov     r6,#4
2$:     mov     a,r7
        movc    a,@a+dptr
        mov     @r0,a
        inc     r0
        inc     r7
        djnz    r6,2$
; detune: ratio +- (ratio >> 16) x (|cents| x 38 or 37), 37.86 / 65536 = ln 2 / 1200
        clr     F0
        mov     r0,#O2FINE
        mov     a,@r0
        clr     c
        subb    a,#50
        jnc     3$
        cpl     a
        inc     a
        setb    F0
3$:     mov     b,#38                   ; up; down 37 (the curve is not quite a line: under 0.6 cent either way)
        jnb     F0,31$
        mov     b,#37
31$:    mul     ab
        mov     r2,a                    ; m lo
        mov     r3,b                    ; m hi
        mov     a,W1                    ; (W0:W1) x (r3:r2) -> r1:r7:r6:r4
        mov     b,r2
        mul     ab
        mov     r4,a
        mov     r6,b
        mov     r1,#0
        mov     a,W0
        mov     b,r2
        mul     ab
        add     a,r6
        mov     r6,a
        clr     a
        addc    a,b
        mov     r7,a
        mov     a,W1
        mov     b,r3
        mul     ab
        add     a,r6
        mov     r6,a
        mov     a,b
        addc    a,r7
        mov     r7,a
        clr     a
        addc    a,r1
        mov     r1,a
        mov     a,W0
        mov     b,r3
        mul     ab
        add     a,r7
        mov     r7,a
        mov     a,b
        addc    a,r1
        mov     r1,a
        jnb     F0,4$
        clr     c
        mov     a,W3
        subb    a,r4
        mov     W3,a
        mov     a,W2
        subb    a,r6
        mov     W2,a
        mov     a,W1
        subb    a,r7
        mov     W1,a
        mov     a,W0
        subb    a,r1
        mov     W0,a
        sjmp    5$
4$:     mov     a,W3
        add     a,r4
        mov     W3,a
        mov     a,W2
        addc    a,r6
        mov     W2,a
        mov     a,W1
        addc    a,r7
        mov     W1,a
        mov     a,W0
        addc    a,r1
        mov     W0,a
5$:     mov     a,#4                    ; >> 4 - octave
        clr     c
        subb    a,r5
        jz      7$
        mov     r7,a
6$:     lcall   shr32
        djnz    r7,6$
7$:     mov     b,#K_O2RATIO
        ljmp    vwr

o2_wr_shape:
        lcall   w_full                  ; square
        mov     r0,#O2WAVE
        mov     a,@r0
        jnz     8$
        lcall   w_zero
        mov     W0,#0x08                ; saw
8$:     mov     b,#K_O2SHAPE
        ljmp    vwr

o2_wr_level:
        lcall   w_zero
        mov     r0,#O2LVL
        mov     a,@r0
        mov     W0,a
        mov     b,#K_O2LEV
        ljmp    vwr

o2_wr_mix:
        mov     r0,#O2MIX               ; into the filter: the level page's curve (AMP's units)
        mov     a,@r0
        mov     b,#4
        mul     ab
        add     a,#<VTAB
        mov     dpl,a
        mov     a,b
        addc    a,#>VTAB
        add     a,#10                   ; curve 5 (512 bytes each)
        mov     dph,a
        mov     r0,#W0
        mov     r6,#4
9$:     clr     a
        movc    a,@a+dptr
        mov     @r0,a
        inc     dptr
        inc     r0
        djnz    r6,9$
        mov     b,#K_O2MIX
        ljmp    vwr

SYNCK:  .db     3,6,8,9,12,16,18,24     ; sixths of a 16th: 1/32, 1/16, 1/8T, 1/16., 1/8, 1/4T, 1/8., 1/4

; the delay time in samples = STEPMS x SYNCK x 125 / 16 (46.875 samples a ms), written when the tempo or CC 114 changes
dsync_poll:
        mov     r0,#DSYNC
        mov     a,@r0
        jz      9$
        dec     a
        mov     r2,a
        mov     r0,#DSTEP
        mov     a,@r0
        cjne    a,STEPMS,1$
9$:     ret
1$:     mov     @r0,STEPMS
        mov     dptr,#SYNCK
        mov     a,r2
        movc    a,@a+dptr
        mov     b,STEPMS
        mul     ab
        mov     r7,b
        mov     b,#125
        mul     ab
        mov     r2,a
        mov     r3,b
        mov     a,r7
        mov     b,#125
        mul     ab
        add     a,r3
        mov     r3,a
        mov     a,b
        addc    a,#0
        mov     r4,a
        mov     r6,#4
2$:     clr     c
        mov     a,r4
        rrc     a
        mov     r4,a
        mov     a,r3
        rrc     a
        mov     r3,a
        mov     a,r2
        rrc     a
        mov     r2,a
        djnz    r6,2$
        mov     W0,#0
        mov     W1,r4
        mov     W2,r3
        mov     W3,r2
        mov     b,#0x48
        ljmp    vwr

; ---- LFOs ----------------------------------------------------------------------------------------------------
; target: CC number (bit 7: on the drum channel, a drum decay), index of the panel value (0xFF: none, the base is kept in the LFO)
LFOTGT: .db     70,0, 71,1, 72,2, 73,3          ; cutoff, resonance, env mod, decay
        .db     81,11, 74,4, 86,16              ; drive, delay time, delay mix
        .db     0x96,0xFF, 0x9A,0xFF, 0x9D,0xFF, 0x9F,0xFF     ; decay of kick, snare, closed hat, open hat
        .db     0xB0,0xFF, 0xB3,0xFF, 0xB6,0xFF ; clap, cowbell, toms/claves/rim (808)

; A = 0-7 (CC 106-113), D2 = value
lfo_cc: mov     b,a
        mov     r1,#LFO1
        jnb     acc.2,1$
        mov     r1,#LFO2
1$:     anl     a,#0x03
        jnz     2$
        mov     a,D2                    ; shape: 0-4
        mov     b,#10
        mul     ab
        mov     a,@r1
        anl     a,#0xF0
        orl     a,b
        mov     @r1,a
        ret
2$:     dec     a
        jnz     3$
        inc     r1
        mov     a,D2
        xrl     a,#48                   ; so that the cleared RAM means value 48 (about 1 Hz)
        mov     @r1,a
        ret
3$:     dec     a
        jnz     4$
        mov     a,r1                    ; depth; 0 puts the target back where it was
        add     a,#L_DEPTH
        mov     r0,a
        mov     a,D2
        mov     @r0,a
        jnz     9$
        lcall   lfo_value
        ljmp    lfo_write
4$:     mov     a,D2                    ; target: 0-13
        mov     b,#28
        mul     ab
        mov     a,b
        swap    a
        mov     r2,a
        mov     a,@r1
        anl     a,#0xF0
        xrl     a,r2
        jz      9$                      ; the same one
        mov     a,r1
        add     a,#L_DEPTH
        mov     r0,a
        mov     a,@r0
        jz      5$
        push    0x02
        lcall   lfo_value               ; leave the old target at its base
        lcall   lfo_write
        pop     0x02
5$:     mov     a,@r1
        anl     a,#0x0F
        orl     a,r2
        mov     @r1,a
        lcall   lfo_tgt                 ; B = the CC key
        mov     a,r1
        add     a,#L_BASE
        mov     r0,a
        mov     a,b
        jb      acc.7,6$
        mov     @r0,#0                  ; (a panel value: its base is in VALS, this is not used)
        ret
6$:     mov     @r0,#64                 ; a drum decay: the fitted setting
9$:     ret

; r1 = an LFO: B = its target's CC key, A = its panel index
lfo_tgt:
        mov     a,@r1
        swap    a
        anl     a,#0x0F
        rl      a
        mov     b,a
        mov     dptr,#LFOTGT
        movc    a,@a+dptr
        xch     a,b
        inc     a
        movc    a,@a+dptr
        ret

; r1 = an LFO: A = its target's unmodulated value
lfo_value:
        lcall   lfo_tgt
        cjne    a,#0xFF,1$
        mov     a,r1
        add     a,#L_BASE
        mov     r0,a
        mov     a,@r0
        ret
1$:     add     a,#VALS
        mov     r0,a
        mov     a,@r0
        ret

; r1 = an LFO, A = 0-127: set its target to that (r1 kept)
lfo_write:
        mov     r7,a
        push    0x01
        lcall   lfo_tgt
        mov     r6,a
        mov     a,b
        jnb     acc.7,1$
        push    D1                      ; a drum decay: as its drum-channel CC (a half-received message keeps D1, D2)
        push    D2
        anl     a,#0x7F
        mov     D1,a
        mov     D2,r7
        lcall   drum_cc
        pop     D2
        pop     D1
        sjmp    3$
1$:     clr     c
        subb    a,#CC_LO
        add     a,#K_CC
        mov     b,a
        mov     a,r7
        lcall   voice_param             ; not the panel's copy: the display shows the base
3$:     pop     0x01
        ret

; A = a CC key: an LFO that moves it takes D2 as its new base
lfo_base:
        mov     r2,a
        mov     r1,#LFO1
        lcall   1$
        mov     r1,#LFO2
1$:     lcall   lfo_tgt
        mov     a,b
        xrl     a,r2
        jnz     2$
        mov     a,r1
        add     a,#L_BASE
        mov     r0,a
        mov     a,D2
        mov     @r0,a
2$:     ret

; every 8 ms: advance both phases, then write the targets of those with a depth (up to 5 ms of work with two drum decays).
; With many MIDI bytes waiting they go first and the tick comes late: the ring (63) must not overflow.
lfo_poll:
        mov     a,RXHEAD
        clr     c
        subb    a,RXTAIL
        anl     a,#0x3F
        add     a,#256 - LFO_BUSY
        jc      9$
        mov     a,MSCNT
        anl     a,#0xF8
        mov     r0,#LFOT
        mov     r2,a
        xrl     a,@r0
        jz      9$
        mov     a,r2
        mov     @r0,a
        inc     r0                      ; LFOC: the MIDI clocks since the last tick, 0-5
        mov     a,CLKN
        clr     c
        subb    a,@r0
        jnc     1$
        add     a,#6
1$:     mov     r5,a
        mov     a,CLKN
        mov     @r0,a
        mov     r1,#LFO1
        lcall   lfo_step
        mov     r1,#LFO2
        lcall   lfo_step
        mov     r1,#LFO1
        lcall   lfo_out
        mov     r1,#LFO2
        lcall   lfo_out
        ljmp    led_poll                ; the lights, on the same 8 ms
9$:     ret

; r1 = an LFO, r5 = MIDI clocks: add the tick's increment (r3:r4) to its phase
lfo_step:
        mov     a,r1
        inc     a
        mov     r0,a
        mov     a,@r0
        xrl     a,#48
        clr     c
        subb    a,#96
        jnc     2$
        add     a,#96                   ; free running: LFORATE[rate]
        rl      a
        mov     dptr,#LFORATE
        mov     r6,a
        movc    a,@a+dptr
        mov     r3,a
        mov     a,r6
        inc     a
        movc    a,@a+dptr
        mov     r4,a
        sjmp    6$
2$:     rr      a                       ; synced: a cycle of 2^k 16ths, k = 7 (8 bars) down to 0
        rr      a
        anl     a,#0x07
        cpl     a
        anl     a,#0x07
        mov     r7,a                    ; k
        mov     a,CLKAGE
        clr     c
        subb    a,#EXT_AGE
        jnc     3$
        clr     a                       ; MIDI clock: 65536 / 6 a clock at k = 0
        mov     r3,a
        mov     r4,a
        mov     a,r5
        jz      4$
        mov     r6,a
21$:    mov     a,r4
        add     a,#0xAB
        mov     r4,a
        mov     a,r3
        addc    a,#0x2A
        mov     r3,a
        djnz    r6,21$
        sjmp    4$
3$:     mov     a,STEPMS                ; internal: 524288 / STEPMS a tick at k = 0 (LFOSYNC)
        mov     b,#2
        mul     ab
        add     a,#<LFOSYNC
        mov     dpl,a
        mov     a,b
        addc    a,#>LFOSYNC
        mov     dph,a
        clr     a
        movc    a,@a+dptr
        mov     r3,a
        mov     a,#1
        movc    a,@a+dptr
        mov     r4,a
4$:     mov     a,r7
        jz      6$
5$:     clr     c
        mov     a,r3
        rrc     a
        mov     r3,a
        mov     a,r4
        rrc     a
        mov     r4,a
        djnz    r7,5$
6$:     mov     a,r1
        add     a,#L_PHL
        mov     r0,a
        mov     a,@r0
        add     a,r4
        mov     @r0,a
        inc     r0
        mov     a,@r0
        addc    a,r3
        mov     @r0,a
        jnc     9$
        inc     r0                      ; a new cycle: a new random value
        mov     a,@r0
        mov     b,#5
        mul     ab
        add     a,MSCNT
        add     a,#0x35
        mov     @r0,a
9$:     ret

; r1 = an LFO: base + (wave - 128) x depth / 128, clamped, to its target
lfo_out:
        mov     a,r1
        add     a,#L_DEPTH
        mov     r0,a
        mov     a,@r0
        jz      9$
        mov     r4,a
        mov     a,r1
        add     a,#L_PHH
        mov     r0,a
        mov     a,@r0
        mov     r3,a                    ; phase
        mov     a,@r1
        anl     a,#0x0F
        jnz     1$
        mov     a,r3                    ; 0 triangle
        jnb     acc.7,11$
        cpl     a
11$:    add     a,acc
        sjmp    5$
1$:     dec     a
        jnz     2$
        mov     a,r3                    ; 1 saw up
        sjmp    5$
2$:     dec     a
        jnz     3$
        mov     a,r3                    ; 2 saw down
        cpl     a
        sjmp    5$
3$:     dec     a
        jnz     4$
        mov     a,r3                    ; 3 square
        rlc     a
        mov     a,#0xFF
        jnc     5$
        clr     a
        sjmp    5$
4$:     inc     r0                      ; 4 random: L_HOLD
        mov     a,@r0
5$:     clr     F0
        clr     c
        subb    a,#128
        jnc     6$
        setb    F0                      ; below the middle
        cpl     a
        inc     a
6$:     mov     b,r4
        mul     ab                      ; |wave - 128| x depth
        rlc     a                       ; / 128: B x 2 + the top bit of A
        mov     a,b
        rlc     a
        mov     r4,a
        lcall   lfo_value
        jb      F0,7$
        add     a,r4
        jc      61$
        jnb     acc.7,8$
61$:    mov     a,#127
        sjmp    8$
7$:     clr     c
        subb    a,r4
        jnc     8$
        clr     a
8$:     ljmp    lfo_write
9$:     ret

; ---- clock and sequencer. Clock: MIDI clock when one arrived in the last EXT_AGE ms (a step every 6 clocks, the gate
; closes after 3), else the internal one (STEPMS per step, half for the gate). Start / stop: MIDI FA FB FC, or CC_RUN.
; A step plays a note through note_on as MIDI does: accent = velocity 127 (>= ACC_VEL), slide = the gate stays open into the
; next note (voice glides), a rest closes it. Patterns: PATTERNS (build_fw303), 16 steps of (note, flags), 0 = rest.

; a real-time byte (in the UART ISR, bank 1; A, PSW free)
rt_byte:
        cjne    a,#0xF8,1$
        mov     a,CLKAGE
        clr     c
        subb    a,#CLK_GAP
        jc      11$
        mov     r0,#CLKT                ; a silence, or too slow to time in a byte (under ~52 BPM): nothing to measure
        mov     @r0,#0
        mov     a,CLKAGE                ; stopped, and clocks begin: the first is the start of a 16th
        clr     c
        subb    a,#EXT_AGE
        jc      11$
        mov     a,SEQF
        jb      acc.0,11$
        mov     CLKN,#5
11$:    mov     CLKAGE,#0
        inc     CLKN
        mov     a,CLKN
        cjne    a,#3,2$
        orl     EV,#EV_OFF
        ret
2$:     cjne    a,#6,9$
        mov     CLKN,#0
        orl     EV,#EV_STEP
        mov     r0,#CLKT                ; a 16th of MIDI clock: its length becomes the tempo (STEPMS), when it is 50-250 ms
        mov     a,MSCNT                 ; and 2 ms or more from what we have (no jitter in the synced delay)
        jnz     12$
        inc     a                       ; (0 = no start yet)
12$:    mov     r1,a
        clr     c
        subb    a,@r0
        xch     a,r1                    ; r1 = the length, a = now
        xch     a,@r0                   ; CLKT = now, a = the last one
        jz      9$
        mov     a,r1
        clr     c
        subb    a,#50
        jc      9$
        mov     a,r1
        clr     c
        subb    a,#251
        jnc     9$
        mov     a,r1
        clr     c
        subb    a,STEPMS
        jnc     8$
        cpl     a
        inc     a
8$:     clr     c
        subb    a,#2
        jc      9$
        mov     STEPMS,r1
        ret
1$:     cjne    a,#0xFA,3$
        mov     CLKN,#5                 ; the first clock after Start is step 1
        orl     SEQSP,#0x0F
        mov     MSCD,#1
        mov     STEPL,#0xFF             ; the ladders dark until then
31$:    mov     CLKAGE,#0               ; a master that sends no clock while stopped: wait for it, don't free-run
        mov     r0,#CLKT                ; and don't time a 16th across the silence
        mov     @r0,#0
        orl     SEQF,#SF_RUN
        ret
3$:     cjne    a,#0xFB,4$              ; Continue: the same, from the place it stopped at
        sjmp    31$
4$:     cjne    a,#0xFC,9$
        anl     SEQF,#~SF_RUN
        orl     EV,#EV_STOP
9$:     ret

seq_init:
        mov     SEQSP,#0x0F
        mov     SEQF,#0
        mov     CLKN,#0
        mov     CLKAGE,#0xFF
        mov     EV,#0
        mov     MSCD,#1
        mov     STEPMS,#STEP_DEF
        mov     STEPL,#0xFF
        mov     LASTMS,MSCNT
        ret

; the main loop: count the milliseconds that passed, then act on the events
seq_poll:
        mov     a,MSCNT
        cjne    a,LASTMS,1$
        sjmp    4$
1$:     inc     LASTMS
        mov     a,CLKAGE
        cjne    a,#0xFF,2$
        sjmp    3$
2$:     inc     CLKAGE
3$:     mov     a,SEQF
        jnb     acc.0,seq_poll          ; stopped: keep up with the ms count
        mov     a,CLKAGE
        clr     c
        subb    a,#EXT_AGE
        jc      seq_poll                ; the MIDI clock drives
        dec     MSCD
        mov     a,MSCD
        jnz     31$
        mov     MSCD,STEPMS
        orl     EV,#EV_STEP
        sjmp    seq_poll
31$:    mov     a,STEPMS
        clr     c
        rrc     a
        cjne    a,MSCD,32$
        orl     EV,#EV_OFF
32$:    sjmp    seq_poll
4$:     mov     a,EV
        jz      10$
        jb      acc.2,7$
        jb      acc.0,6$
        anl     EV,#~EV_OFF             ; half a step
        mov     a,SEQF
        jb      acc.1,10$               ; a slide: the gate stays open
        sjmp    seq_off
6$:     anl     EV,#~EV_STEP
        mov     a,SEQF
        jb      acc.0,seq_step
10$:    ret
7$:     mov     EV,#0                   ; stop
        mov     BEATT,#0
        mov     STEPL,#0xFF
        anl     SEQF,#~SF_SLIDE
seq_off:
        mov     a,SEQF
        jnb     acc.2,9$                ; not ours
        anl     SEQF,#~SF_OWN
        jb      GATEF,8$
9$:     ret
8$:     ljmp    gate_off

seq_step:
        mov     a,SEQSP
        inc     a
        anl     a,#0x0F
        mov     r2,a
        mov     a,r2
        anl     SEQSP,#0xF0
        orl     SEQSP,a
        mov     STEPL,a                 ; the ladders
        mov     a,r2
        anl     a,#0x03
        jnz     2$
        mov     BEATT,#BEAT_T           ; a beat: the light
2$:     lcall   seq_drums
        mov     r0,#BSEED
        mov     a,@r0
        jz      60$
        lcall   gen_bass                ; r4 = note, r5 = flags
        sjmp    61$
60$:    mov     a,SEQSP
        mov     r2,a                    ; pattern * 32 + step * 2
        anl     a,#0x70
        rl      a
        mov     r3,a                    ; (pattern & 7) * 32
        mov     a,r2
        anl     a,#0x0F
        rl      a
        add     a,r3
        mov     r3,a
        mov     dptr,#PATTERNS
        movc    a,@a+dptr
        mov     r4,a                    ; the note, 0 = rest
        mov     a,r3
        inc     a
        movc    a,@a+dptr
        mov     r5,a                    ; flags: bit 0 accent, bit 1 slide
61$:    anl     SEQF,#~SF_SLIDE
        mov     a,r4
        jnz     62$
        ljmp    seq_off
62$:    mov     r0,#TRANS               ; a held key: the pattern's A1 moves to it
        mov     a,@r0
        jz      65$
        clr     c
        subb    a,#33
        jc      63$
        add     a,r4
        jnb     acc.7,64$
        mov     a,#127
        sjmp    64$
63$:    add     a,r4                    ; downwards: a carry means still above 0
        jc      64$
        mov     a,#1
64$:    mov     r4,a
65$:
        push    D1
        push    D2
        mov     D1,r4
        mov     D2,#90
        mov     a,r5
        jnb     acc.0,1$
        mov     D2,#127
1$:     jnb     acc.1,3$
        orl     SEQF,#SF_SLIDE
3$:     lcall   note_on
        orl     SEQF,#SF_OWN
        pop     D2
        pop     D1
        ret

seq_cc_pat:
        mov     r0,#BSEED
        mov     @r0,#0
        mov     a,D2
        anl     a,#0x07
        swap    a
        mov     r2,a
        mov     a,r2
        anl     SEQSP,#0x8F             ; (bit 7: FX mode, kept)
        orl     SEQSP,a
        ret
seq_cc_drum:
        mov     r0,#DSEED
        mov     @r0,#0
        mov     a,D2
        anl     a,#0x07
        swap    a
        mov     r2,a
        mov     a,r2
        anl     SEQF,#0x8F
        orl     SEQF,a
        ret

; a note on the drum channel (D1, velocity D2): DRUMMAP lists (note, the 606 voice, the 808's, max 606's), 0xFF = that kit
; has none. Max 606: a velocity of MAX_ACC or more plays the accented record.
drum_note:
        mov     dptr,#DRUMMAP
1$:     clr     a
        movc    a,@a+dptr
        cjne    a,#0xFF,2$
        ret
2$:     cjne    a,D1,4$
        lcall   get_kit                 ; 1 = 606, 2 = 808, 3 = max: the entry's byte of that number
        movc    a,@a+dptr
        cjne    a,#0xFF,3$
        ret
3$:     mov     r4,a
        lcall   get_kit
        cjne    a,#KIT_MAX,5$
        mov     a,D2
        clr     c
        subb    a,#MAX_ACC
        jc      5$
        mov     a,r4
        add     a,#ACC_STEP
        ljmp    hit_voice
5$:     mov     a,r4
        ljmp    hit_voice
4$:     inc     dptr
        inc     dptr
        inc     dptr
        inc     dptr
        sjmp    1$

; A = a voice of HITTAB (writes hi lo, count): its hit, then the voice's knobs (HITCC: voice, knob 0-3, slot, table, by rising
; voice; 0xFF ends), which the hit's own values would otherwise override
hit_voice:
        push    acc
        clr     c
        subb    a,#HIT_TOM
        jc      6$
        cjne    a,#5,61$
61$:    jnc     6$
        add     a,#PANT                 ; the 808's tuned voice (lt mt ht claves rim): this one's pan, before the hit
        mov     r0,a
        mov     r5,#SLOT_PTL
        mov     r4,#SLOT_PTR
        mov     a,@r0
        lcall   pan_wr
6$:     pop     acc
        push    acc
        mov     b,#3
        mul     ab
        mov     dptr,#HITTAB
        add     a,dpl
        mov     dpl,a
        clr     a
        addc    a,dph
        mov     dph,a
        clr     a
        movc    a,@a+dptr
        push    acc
        mov     a,#1
        movc    a,@a+dptr
        push    acc
        mov     a,#2
        movc    a,@a+dptr
        mov     r7,a
        pop     dpl
        pop     dph
        lcall   wr_list
        pop     acc
        mov     r2,a
        cjne    r2,#HITCC_TOP + 1,7$
7$:     jnc     9$                      ; (max 606's voices have no such knobs)
        mov     dptr,#HITCC             ; sorted by voice
1$:     clr     a
        movc    a,@a+dptr
        clr     c
        subb    a,r2
        jz      2$
        jc      5$
9$:     ret                             ; past it, or the end
2$:     mov     a,#1
        movc    a,@a+dptr
        add     a,#KNOBS
        mov     r0,a
        mov     a,@r0
        cjne    a,#64,3$
        sjmp    5$                      ; in the middle: the hit's value stands
3$:     mov     r1,a
        mov     a,#2
        movc    a,@a+dptr
        mov     r5,a
        mov     a,#3
        movc    a,@a+dptr
        mov     r4,a
        mov     a,r1
        lcall   tab_wr
5$:     inc     dptr
        inc     dptr
        inc     dptr
        inc     dptr
        sjmp    1$

; write slot R5 from table R4 (DRUMTAB + 192 R4, 64 words of 3 bytes) at knob position A (0-127); DPTR kept
tab_wr: push    dpl
        push    dph
        lcall   tab_rd
        mov     b,r5
        lcall   vwr
        pop     dph
        pop     dpl
        ret
; W0-W3 <- table R4 at knob position A. Uses A, B, R0, R6, DPTR.
tab_rd: anl     a,#0x7E                 ; 2 i
        mov     r6,a
        rr      a                       ; i
        add     a,r6                    ; 3 i
        mov     r6,a
        mov     a,r4
        mov     b,#192
        mul     ab
        add     a,r6
        mov     dpl,a
        clr     a
        addc    a,b
        mov     dph,a
        mov     a,dpl
        add     a,#<DRUMTAB
        mov     dpl,a
        mov     a,dph
        addc    a,#>DRUMTAB
        mov     dph,a
        mov     r0,#W0
        mov     r6,#3
1$:     clr     a
        movc    a,@a+dptr
        mov     @r0,a
        inc     dptr
        inc     r0
        djnz    r6,1$
        mov     W3,#0
        ret

; ---- drum panning (pans.py): CC_PAN + n on the drum channel, 0 left, 64 centre, 127 right ----------------------
; A = n, D2 = the value. PANCC: per n the 808's (left, right) slots and max 606's. Left 0: right is the IRAM byte that
; keeps the pan for the next hit (0 = none in this kit). Left 1: max 606's snare, whose gain is level x pan.
pan_cc: rl      a
        rl      a
        mov     r2,a
        lcall   get_kit
        cjne    a,#2,1$
        sjmp    2$
1$:     cjne    a,#KIT_MAX,9$           ; the 606's kits are not panned
        inc     r2
        inc     r2
2$:     mov     dptr,#PANCC
        mov     a,r2
        movc    a,@a+dptr
        mov     r5,a
        mov     a,r2
        inc     a
        movc    a,@a+dptr
        mov     r4,a
        mov     a,r5
        jnz     3$
        mov     a,r4
        jz      9$
        mov     r0,a
        mov     @r0,D2
9$:     ret
3$:     dec     a
        jnz     4$
        mov     r0,#SNPAN
        mov     @r0,D2
        ljmp    snare_wr
4$:     mov     a,D2
; A = the pan, R5 = the left slot, R4 = the right. Uses R0, R2, R6, B, W0-W3. (An IRAM poke can leave any byte in
; the kept pans: bit 7 is dropped.)
pan_wr: anl     a,#0x7F
        mov     r2,a
        xrl     a,#0x7F                 ; 127 - pan
        mov     b,r5
        lcall   pan_one
        mov     a,r2
        mov     b,r4
; A = x, B = a slot: slot <- the gain at x
pan_one:
        lcall   pan_gain
        jc      1$
        clr     c
        rrc     a                       ; x << 1: the high byte of x / 64
        mov     W0,a
        clr     a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        ljmp    vwr
1$:     lcall   w_full
        ljmp    vwr
; A = x (the pan for the right side, 127 - it for the left): C = 1: full gain (x >= 63); else C = 0, A = 4 x = the gain
; in 1/256
pan_gain:
        cjne    a,#63,1$
1$:     jc      2$
        setb    c
        ret
2$:     rl      a
        rl      a
        clr     c
        ret

; max 606's snare: SLV (left) and SDR (right) <- the level table at SNLVL (CC 24), times each side's pan gain (SNPAN)
snare_wr:
        mov     r0,#SNPAN
        mov     a,@r0
        anl     a,#0x7F
        xrl     a,#0x7F
        mov     r5,#SLOT_SDL
        lcall   snare_side
        mov     r0,#SNPAN
        mov     a,@r0
        anl     a,#0x7F
        mov     r5,#SLOT_SDR
snare_side:
        mov     r2,a
        mov     r0,#SNLVL
        mov     a,@r0
        mov     r4,#SNTAB
        lcall   tab_rd
        mov     a,r2
        lcall   pan_gain
        jc      9$
        mov     r7,a                    ; (W0:W1 x g) >> 8
        mov     b,W0
        mul     ab
        mov     W0,b
        mov     r6,a
        mov     a,W1
        mov     b,r7
        mul     ab
        mov     a,b
        add     a,r6
        mov     W1,a
        clr     a
        addc    a,W0
        mov     W0,a
        clr     a
        mov     W2,a
9$:     mov     b,r5
        ljmp    vwr

; A = a pattern step's mask: bit 0 kick, 1 snare, 2 closed hat, 3 open hat
drum_hits:
        mov     r5,a
        mov     r3,#0
1$:     mov     a,r5
        clr     c
        rrc     a
        mov     r5,a
        jnc     3$
        lcall   get_kit                 ; the pattern's four voices in the loaded kit
        dec     a
        rl      a
        rl      a
        add     a,r3
        mov     dptr,#STEPVOICES
        movc    a,@a+dptr
        mov     r4,a
        lcall   get_kit                 ; max 606: the hits on the beats are the accented ones
        cjne    a,#KIT_MAX,2$
        mov     a,SEQSP
        anl     a,#0x03
        jnz     2$
        mov     a,r4
        add     a,#ACC_STEP
        mov     r4,a
2$:     mov     a,r4
        push    0x03
        push    0x05
        lcall   hit_voice
        pop     0x05
        pop     0x03
3$:     inc     r3
        cjne    r3,#4,1$
        ret

; a CC on the drum channel (D1 = number, D2 = value): the pans (CC_PAN..), max 606's snare level, the knobs that act on the
; next hit (KNOBS); else every entry (number, slot, table) of the kit's list (DRUMCC: hi lo a kit; by rising number) writes its slot from its table (64 entries of 3 bytes, indexed by value / 2; value 64 = the fitted setting)
drum_cc:
        mov     a,CCMODE
        jnb     acc.0,9$
        mov     a,D1
        clr     c
        subb    a,#CC_PAN
        jc      101$
        cjne    a,#N_PAN,100$
100$:   jnc     101$
        ljmp    pan_cc
101$:   mov     a,D1
        cjne    a,#24,103$              ; CC 24 in max 606: the snare level, which its pan scales
        lcall   get_kit
        cjne    a,#KIT_MAX,103$
        mov     r0,#SNLVL
        mov     @r0,D2
        ljmp    snare_wr
103$:   mov     a,D1                    ; a knob of the hits: kept for the next hit
        mov     r2,#0
        cjne    a,#30,11$
        sjmp    14$
11$:    clr     c
        subb    a,#52
        jc      12$
        cjne    a,#3,13$
13$:    jnc     12$
        inc     a
        mov     r2,a
14$:    mov     a,r2
        add     a,#KNOBS
        mov     r0,a
        mov     a,D2
        mov     @r0,a
        ret
12$:    lcall   get_kit
        jz      9$
        dec     a                       ; the kit's list
        rl      a
        mov     r4,a
        mov     dptr,#DRUMCC
        movc    a,@a+dptr
        mov     r5,a
        mov     a,r4
        inc     a
        movc    a,@a+dptr
        mov     dpl,a
        mov     dph,r5
1$:     clr     a
        movc    a,@a+dptr               ; the CC number, 0 ends
        jz      9$
        cjne    a,D1,5$
        mov     a,#1
        movc    a,@a+dptr
        mov     r5,a                    ; slot
        mov     a,#2
        movc    a,@a+dptr               ; table number
        mov     r4,a
        mov     a,D2
        lcall   tab_wr
        setb    c                       ; (some numbers have two entries)
5$:     jnc     9$                      ; the list rises: past it
        inc     dptr
        inc     dptr
        inc     dptr
        sjmp    1$
9$:     ret

; the drum programs: the drum pattern's hits of the step just taken
seq_drums:
        mov     a,PROG
        jz      9$
        mov     r0,#DSEED
        mov     a,@r0
        jz      1$
        lcall   gen_drums
        jz      9$
        ljmp    drum_hits
1$:     mov     a,SEQF
        swap    a
        anl     a,#0x07
        swap    a                       ; pattern * 16
        mov     r2,a
        mov     a,SEQSP
        anl     a,#0x0F
        add     a,r2
        mov     dptr,#DRUMS
        movc    a,@a+dptr
        jz      9$
        ljmp    drum_hits
9$:     ret

seq_cc_run:
        mov     a,D2
        jb      acc.6,1$
        anl     SEQF,#~SF_RUN
        orl     EV,#EV_STOP
        ret
1$:     orl     SEQSP,#0x0F
        mov     STEPL,#0xFF
        mov     MSCD,#1
        mov     a,CLKAGE                ; with MIDI clock: step 1 on its next 16th; without: at once
        clr     c
        subb    a,#EXT_AGE
        jc      2$
        mov     CLKN,#5
2$:
        orl     SEQF,#SF_RUN
        ret
seq_cc_tempo:
        mov     a,D2
        mov     dptr,#STEPTAB
        movc    a,@a+dptr
        mov     STEPMS,a
        ret

; PN_K = slot, PN_N = note 0-127, PN_G = gate: slot <- PHINC[n mod 12] shifted by the octave, slot + 1 <- gate
put_note:
        jnb     ALDONE,66$              ; no program yet (as vwr)
        lcall   has_303
        jnz     8$                      ; the drum-only programs have no 303 voice: nothing to write
66$:    ret
8$:     mov     a,PN_N
        mov     b,#12
        div     ab                      ; A = octave, B = semitone
        mov     r5,a
        mov     a,b
        rl      a
        rl      a
        mov     r7,a                    ; table offset
        mov     dptr,#PHINC
        mov     r0,#W0
        mov     r6,#4
1$:     mov     a,r7
        movc    a,@a+dptr
        mov     @r0,a
        inc     r0
        inc     r7
        djnz    r6,1$
        mov     a,r5
        clr     c
        subb    a,#8
        jz      5$                      ; octave 8: the table as is
        jc      3$
        mov     r6,a                    ; 9, 10: left
2$:     lcall   shl32
        djnz    r6,2$
        sjmp    5$
3$:     cpl     a                       ; below 8: right by 8 - octave
        inc     a
        mov     r6,a
4$:     lcall   shr32
        djnz    r6,4$
5$:     mov     b,PN_K
        lcall   dsp_wr
        mov     a,PN_G
        jnb     acc.7,7$                ; a new note: INC_CUR <- the increment (no glide), both envelopes <- 0x7FFFFFFF
        mov     b,#K_INCCUR
        lcall   dsp_wr
        mov     a,#0xFF
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     W0,#0x7F
        mov     b,#K_ENVA
        lcall   dsp_wr
        mov     b,#K_ENVF
        lcall   dsp_wr
7$:     clr     a
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     W0,a
        mov     a,PN_G
        anl     a,#0x7F
        jz      6$                      ; the gate: velocity << 24 | 0xFFFFFF (127 = 0x7FFFFFFF)
        mov     a,#0xFF
        mov     W1,a
        mov     W2,a
        mov     W3,a
        mov     W0,PN_G
        anl     W0,#0x7F
6$:     mov     a,PN_K
        inc     a
        mov     b,a
        ljmp    dsp_wr

; A = 0 when the loaded program has no 303 voice
has_303:
        mov     a,PROG
        xrl     a,#P_808
        jz      1$
        xrl     a,#P_808 ^ P_MAX
1$:     ret

shr32:  clr     c
        mov     a,W0
        rrc     a
        mov     W0,a
        mov     a,W1
        rrc     a
        mov     W1,a
        mov     a,W2
        rrc     a
        mov     W2,a
        mov     a,W3
        rrc     a
        mov     W3,a
        ret
shl32:  clr     c
        mov     a,W3
        rlc     a
        mov     W3,a
        mov     a,W2
        rlc     a
        mov     W2,a
        mov     a,W1
        rlc     a
        mov     W1,a
        mov     a,W0
        rlc     a
        mov     W0,a
        ret

; =====================================================================================================================
; the SysEx monitor: SXBUF holds SXLEN bytes after F0, the F7 seen
sysex:  mov     a,SXLEN
        clr     c
        subb    a,#7
        jc      9$                      ; shorter than 00 20 32 dd 07 48 op
        mov     CNT,a                   ; arguments
        mov     a,SXBUF
        jnz     9$
        mov     a,SXBUF + 1
        cjne    a,#0x20,9$
        mov     a,SXBUF + 2
        cjne    a,#0x32,9$
        mov     a,SX_MOD
        cjne    a,#0x07,9$
        mov     a,SX_CMD
        cjne    a,#0x48,9$
        mov     a,SX_DD                 ; device: 20-7F = anyone; else the 303's channel
        jb      acc.5,1$
        mov     a,CHAN
        dec     a
        xrl     a,SX_DD
        anl     a,#0x0F
        jnz     9$
1$:     jnb     LDOPEN,10$
        mov     a,OP                    ; while a program load by SysEx is open: not ops 01-07, which may touch the DSP
        dec     a
        cjne    a,#7,11$
11$:    jnc     10$
        ljmp    refuse
10$:    mov     a,OP
        jnz     0$
        ljmp    do_ping
0$:     cjne    a,#0x01,2$
        ljmp    do_peek
2$:     cjne    a,#0x02,3$
        ljmp    do_poke
3$:     cjne    a,#0x03,4$
        ljmp    do_call
4$:     cjne    a,#0x05,5$
        ljmp    do_eeload
5$:     cjne    a,#0x06,6$
        ljmp    do_note
6$:     cjne    a,#0x08,7$
        ljmp    do_romload
7$:     cjne    a,#0x09,8$
        ljmp    do_ldbegin
8$:     cjne    a,#0x0A,12$
        ljmp    do_lddata
12$:    cjne    a,#0x0B,refuse
        ljmp    do_ldend
9$:     ret

; C = 1 when fewer than A arguments came: the caller refuses
need:   mov     b,a
        mov     a,CNT
        clr     c
        subb    a,b
        ret

refuse: mov     a,#0x7F
        lcall   txhead
        mov     a,OP
        lcall   tx
        ljmp    txend

; A = reply code: F0 00 20 32 ch 07 08 code
txhead: push    acc
        mov     a,#0xF0
        lcall   tx
        clr     a
        lcall   tx
        mov     a,#0x20
        lcall   tx
        mov     a,#0x32
        lcall   tx
        mov     a,CHAN
        dec     a
        anl     a,#0x0F
        lcall   tx
        mov     a,#0x07
        lcall   tx
        mov     a,#0x08
        lcall   tx
        pop     acc
        ljmp    tx

; reply code for OP
txop:   mov     a,OP
        orl     a,#0x40
        sjmp    txhead

txend:  mov     a,#0xF7
        ljmp    tx

; R0 -> a0 a1 a2 in SXBUF: ADRH:ADRL = a0 | a1 << 7 | a2 << 14
getaddr:
        mov     a,@r0
        mov     ADRL,a
        inc     r0
        mov     a,@r0
        clr     c
        rrc     a
        mov     ADRH,a
        mov     a,ADRL
        mov     acc.7,c
        mov     ADRL,a
        inc     r0
        mov     a,@r0
        rr      a
        rr      a
        anl     a,#0xC0
        orl     ADRH,a
        ret

; ADRH:ADRL as a0 a1 a2
txaddr: mov     a,ADRL
        anl     a,#0x7F
        lcall   tx
        mov     a,ADRL
        rlc     a
        mov     a,ADRH
        rlc     a
        anl     a,#0x7F
        lcall   tx
        mov     a,ADRH
        rl      a
        rl      a
        anl     a,#0x03
        ljmp    tx

incaddr:
        inc     ADRL
        mov     a,ADRL
        jnz     1$
        inc     ADRH
1$:     ret

; ---- 00 ping -------------------------------------------------------------------------------------------------------
do_ping:
        lcall   txop
        mov     a,#VMAJOR
        lcall   tx
        mov     a,#VMINOR
        lcall   tx
        mov     a,#VBUILD
        lcall   tx
        clr     a                       ; flags: none
        lcall   tx
        ljmp    txend

; ---- read one byte of SPACE at ADRH:ADRL -> A ------------------------------------------------------------------------
rdbyte: mov     a,SPACE
        cjne    a,#0,1$
        mov     r0,ADRL                 ; IRAM
        mov     a,@r0
        ret
1$:     mov     dpl,ADRL
        mov     dph,ADRH
        cjne    a,#1,2$
        clr     a                       ; code
        movc    a,@a+dptr
        ret
2$:     cjne    a,#2,3$
        ljmp    ee_rd                   ; EEPROM
3$:     lcall   dspword                 ; DSP: the byte of word address >> 2
        lcall   dsp_rd
        mov     a,ADRL
        anl     a,#0x03
        add     a,#W0
        mov     r0,a
        mov     a,@r0
        ret

; B = DSP word index of ADRH:ADRL
dspword:
        mov     a,ADRH
        mov     b,ADRL
        mov     r7,#2
1$:     clr     c
        rrc     a
        xch     a,b
        rrc     a
        xch     a,b
        djnz    r7,1$
        ret

; ---- 01 peek sp a0 a1 a2 n -----------------------------------------------------------------------------------------
do_peek:
        mov     a,#5
        lcall   need
        jc      8$
        mov     r0,#ARG0 + 1
        lcall   getaddr
        mov     a,SPACE
        clr     c
        subb    a,#4
        jnc     8$                      ; no such space
        mov     a,ARG0 + 4
        mov     CNT,a
        clr     c
        subb    a,#65
        jc      1$
8$:     ljmp    refuse
1$:     lcall   txop
        mov     a,SPACE
        lcall   tx
        lcall   txaddr
        mov     a,CNT
        lcall   tx
        mov     IDX,CNT
        mov     a,IDX
        jz      3$
2$:     lcall   rdbyte
        mov     SUM,a
        swap    a
        anl     a,#0x0F
        lcall   tx
        mov     a,SUM
        anl     a,#0x0F
        lcall   tx
        lcall   incaddr
        djnz    IDX,2$
3$:     ljmp    txend

; ---- 02 poke sp a0 a1 a2 hi d0..d3 ---------------------------------------------------------------------------------
do_poke:
        mov     a,CNT
        clr     c
        subb    a,#6
        jc      8$                      ; no data byte
        inc     a
        mov     CNT,a                   ; data bytes
        clr     c
        subb    a,#5
        jnc     8$                      ; more than 4
        mov     r0,#ARG0 + 1
        lcall   getaddr
        mov     a,SPACE
        jz      2$                      ; IRAM
        cjne    a,#2,1$
        sjmp    2$                      ; EEPROM
1$:     cjne    a,#3,8$                 ; code (1) or no such space: refused
        mov     a,CNT                   ; DSP: one whole word
        cjne    a,#4,8$
        mov     a,ADRL
        anl     a,#0x03
        jz      2$
8$:     ljmp    refuse
; data bytes (7 bits + their high bit from HIB) -> W0..
2$:     mov     r0,#ARG0 + 5
        mov     r1,#W0
        mov     r7,CNT
3$:     mov     a,HIB
        rrc     a
        mov     HIB,a
        mov     a,@r0
        mov     acc.7,c
        mov     @r1,a
        inc     r0
        inc     r1
        djnz    r7,3$
; write
        mov     a,SPACE
        cjne    a,#3,4$
        lcall   dspword
        lcall   dsp_wr
        sjmp    7$
4$:     push    ADRL
        push    ADRH
        mov     IDX,#W0
5$:     mov     r0,IDX
        mov     a,@r0
        mov     r7,a
        mov     a,SPACE
        jnz     6$
        mov     r0,ADRL                 ; IRAM
        mov     a,r7
        mov     @r0,a
        sjmp    61$
6$:     mov     dpl,ADRL                ; EEPROM
        mov     dph,ADRH
        mov     a,r7
        lcall   ee_wr
61$:    lcall   incaddr
        inc     IDX
        mov     a,IDX
        clr     c
        subb    a,#W0
        cjne    a,CNT,5$
        pop     ADRH
        pop     ADRL
        mov     a,SPACE
        jz      7$
        lcall   ld_settings             ; an EEPROM write may have changed the MIDI settings
; read back, reply with the 7-bit sum
7$:     lcall   txop
        mov     a,SPACE
        lcall   tx
        lcall   txaddr
        mov     SUM,#0
        mov     IDX,CNT
9$:     lcall   rdbyte
        add     a,SUM
        mov     SUM,a
        lcall   incaddr
        djnz    IDX,9$
        mov     a,SUM
        anl     a,#0x7F
        lcall   tx
        ljmp    txend

; ---- 03 call a0 a1 a2 hi A B ---------------------------------------------------------------------------------------
do_call:
        mov     a,#6
        lcall   need
        jnc     1$
        ljmp    refuse
1$:     mov     r0,#ARG0
        lcall   getaddr
        mov     a,ARG0 + 3              ; hi: bit 0 = A.7, bit 1 = B.7
        rrc     a
        mov     a,ARG0 + 4
        mov     acc.7,c
        mov     SUM,a                   ; A
        mov     a,ARG0 + 3
        rr      a
        rrc     a
        mov     a,ARG0 + 5
        mov     acc.7,c
        mov     IDX,a                   ; B
        mov     a,#<2$                  ; return address
        push    acc
        mov     a,#>2$
        push    acc
        push    ADRL                    ; the target
        push    ADRH
        mov     a,SUM
        mov     b,IDX
        ret
2$:     mov     SUM,a
        mov     IDX,b
        lcall   txop
        mov     a,IDX
        rlc     a                       ; CY = B.7
        clr     a
        mov     acc.1,c
        mov     HIB,a
        mov     a,SUM
        rlc     a                       ; CY = A.7
        mov     a,HIB
        mov     acc.0,c
        lcall   tx
        mov     a,SUM
        anl     a,#0x7F
        lcall   tx
        mov     a,IDX
        anl     a,#0x7F
        lcall   tx
        ljmp    txend

; ---- 05 eeload a0 a1 a2 nlo nhi ------------------------------------------------------------------------------------
do_eeload:
        mov     a,#5
        lcall   need
        jnc     1$
        ljmp    refuse
1$:     mov     r0,#ARG0
        lcall   getaddr
        mov     dpl,ADRL
        mov     dph,ADRH
        mov     a,ARG0 + 4              ; n = nlo | nhi << 7
        clr     c
        rrc     a
        mov     r3,a
        mov     a,ARG0 + 3
        mov     acc.7,c
        mov     r2,a
        lcall   ee_stream
        mov     ADRL,dpl
        mov     ADRH,dph
        lcall   txop
        lcall   txaddr                  ; the EEPROM address after the last word
        ljmp    txend

; ---- 08 romload -> 48: the running program loaded again, with the whole power-on sound: LFOs off, delay free, 125 BPM, the first
; built-in patterns, the panel's defaults (rom_default) -------------------------------------------------------------------
do_romload:
        clr     a
        mov     r0,#BSEED               ; BSEED DSEED DSYNC
        mov     r7,#3
1$:     mov     @r0,a
        inc     r0
        djnz    r7,1$
        mov     r0,#LFO1                ; LFO1 LFO2
        mov     r7,#14
2$:     mov     @r0,a
        inc     r0
        djnz    r7,2$
        anl     SEQSP,#0x8F
        anl     SEQF,#0x8F
        mov     STEPMS,#STEP_DEF
        lcall   gate_free
        lcall   rom_default
        sjmp    tx_done

; ---- 09 load begin -> 49; 0A load data i hi d0..d5 -> 4A i'; 0B load end -> 4B: a program straight from SysEx ----------------
; Between begin and end nothing else reaches the DSP (LDOPEN: dsp_wr). A frame that is not the next one (its number, its length) is
; refused and changes nothing; the end is refused before the last of the LD_N frames.
do_ldbegin:
        setb    ALDONE                  ; (before the automatic load: it is not wanted any more)
        lcall   load_cmd
        mov     LDT,#LD_T
        mov     LDIX,#1
        setb    LDOPEN
tx_done:
        lcall   txop
        ljmp    txend

do_lddata:
        jnb     LDOPEN,8$
        mov     a,CNT
        cjne    a,#8,8$
        mov     a,LDIX
        dec     a                       ; the frames taken
        cjne    a,#LD_N,1$
8$:     ljmp    refuse
1$:     anl     a,#0x7F
        cjne    a,ARG0,8$
        mov     r0,#DSP_DAT             ; two words: 7 bits + their high bit from the second argument, as in a poke
        mov     r1,#ARG0 + 2
        mov     r7,#6
2$:     mov     a,ARG0 + 1
        rrc     a
        mov     ARG0 + 1,a
        mov     a,@r1
        mov     acc.7,c
        movx    @r0,a
        inc     r1
        djnz    r7,2$
        inc     LDIX
        mov     LDT,#LD_T
        lcall   txop
        mov     a,LDIX
        dec     a
        anl     a,#0x7F
        lcall   tx                      ; the next frame's number
        ljmp    txend

do_ldend:
        jnb     LDOPEN,8$
        mov     a,LDIX
        cjne    a,#LD_N + 1,8$
        mov     a,#0x6F
        lcall   dsp_cmd
        clr     LDOPEN
        mov     LDIX,#LD_DONE
        mov     PROG,#0                 ; from here on all that is written goes where program 0 has it
        anl     SEQSP,#0x7F             ; (no FX mode)
        lcall   gate_free
        sjmp    tx_done
8$:     ljmp    refuse

; ---- 06 note k n g -------------------------------------------------------------------------------------------------
do_note:
        mov     a,#3
        lcall   need
        jc      8$
        lcall   has_303
        jnz     1$
8$:     ljmp    refuse
1$:     mov     PN_K,ARG0
        mov     PN_N,ARG0 + 1
        mov     PN_G,#0
        mov     a,ARG0 + 2
        jz      2$
        mov     PN_G,#0x7F              ; g != 0: the full gate, no trigger
2$:     lcall   put_note
        lcall   txop
        mov     a,PN_K
        lcall   tx
        mov     a,PN_N
        lcall   tx
        mov     a,ARG0 + 2
        lcall   tx
        ljmp    txend

; =====================================================================================================================
; DSP host port

; wait for write-ready (status bit 1), at most ~1.5 ms. Uses R0, R6.
dsp_wwait:
        mov     r0,#DSP_ST
        mov     r6,#0
1$:     movx    a,@r0
        jb      acc.1,2$
        djnz    r6,1$
2$:     ret

; coefficient B <- W0..W3; lost while a program load by SysEx is open
dsp_wr: jnb     LDOPEN,1$
        ret
1$:     lcall   dsp_wwait
        mov     r0,#DSP_CMD
        mov     a,#0xEA
        movx    @r0,a
        mov     r0,#DSP_DAT
        mov     a,b
        movx    @r0,a
        mov     a,W0
        movx    @r0,a
        mov     a,W1
        movx    @r0,a
        mov     a,W2
        movx    @r0,a
        mov     a,W3
        movx    @r0,a
        mov     r0,#DSP_CMD
        mov     a,#0xEF
        movx    @r0,a
        ret

; W0..W3 <- coefficient B, through the program's host-read tail (the wait has a limit)
dsp_rd: lcall   dsp_wwait
        mov     r0,#DSP_CMD
        mov     a,#0xEA
        movx    @r0,a
        mov     r0,#DSP_DAT
        mov     a,#0xFF
        movx    @r0,a                   ; c(ff) <-
        mov     a,b
        movx    @r0,a                   ;   slot << 24
        clr     a
        movx    @r0,a
        movx    @r0,a
        movx    @r0,a
        mov     r0,#DSP_CMD
        mov     a,#0xFE
        movx    @r0,a                   ; host read
        mov     r0,#DSP_ST
        mov     r6,#0
1$:     movx    a,@r0
        jnb     acc.0,2$                ; read no longer busy
        djnz    r6,1$
2$:     mov     r0,#DSP_DAT
        movx    a,@r0
        mov     W0,a
        movx    a,@r0
        mov     W1,a
        movx    a,@r0
        mov     W2,a
        movx    a,@r0
        mov     W3,a
        mov     r0,#DSP_CMD
        mov     a,#0xEF
        movx    @r0,a
        ret

; command A. Uses R0.
dsp_cmd:
        mov     r0,#DSP_CMD
        movx    @r0,a
        ret

; program words from the EPROM at DPTR: R6 = their number, low byte (0: 256), R7 = blocks of 256 begun. 24 us a word.
dsp_words:
        mov     r0,#DSP_DAT
1$:     clr     a
        movc    a,@a+dptr
        movx    @r0,a
        inc     dptr
        clr     a
        movc    a,@a+dptr
        movx    @r0,a
        inc     dptr
        clr     a
        movc    a,@a+dptr
        movx    @r0,a
        inc     dptr
        djnz    r6,1$
        djnz    r7,1$
        ret

; R7 (0: 256) words of R5 zero bytes each. Uses A, R0, R6.
dsp_fill:
        mov     r0,#DSP_DAT
1$:     mov     a,r5
        mov     r6,a
        clr     a
2$:     movx    @r0,a
        djnz    r6,2$
        djnz    r7,1$
        ret

; power-on: coefficient memory cleared, the boot program, 12 ms for it to run
dsp_boot:
        mov     a,#0x62
        lcall   dsp_cmd
        mov     r7,#0
        mov     r5,#4
        lcall   dsp_fill
        mov     a,#0x66
        lcall   dsp_cmd
        mov     dptr,#BOOT57
        mov     r6,#BOOT57_N
        mov     r7,#1
        lcall   dsp_words
        mov     r7,#BOOTLEN - BOOT57_N
        mov     r5,#3
        lcall   dsp_fill
        mov     a,#0xEF
        lcall   dsp_cmd
        mov     a,#12
        ljmp    delay

; program load from the EEPROM: DPTR = address, R3:R2 = the number of words (0-16383). Returns DPTR = the address after them.
ee_stream:
        mov     a,#0x66
        lcall   dsp_cmd
        clr     c                       ; R7:R6 = 3 x words, the bytes
        mov     a,r2
        rlc     a
        xch     a,r3
        mov     r7,a
        rlc     a
        xch     a,r3                    ; R3:A = 2 x words
        add     a,r2
        mov     r6,a
        mov     a,r3
        addc    a,r7
        mov     r7,a
        orl     a,r6
        jz      9$
        lcall   ee_seq
1$:     inc     dptr
        mov     a,r6
        jnz     2$
        dec     r7
2$:     dec     r6
        mov     a,r6
        orl     a,r7
        add     a,#0xFF
        cpl     c                       ; C = 1 for the last byte: not acknowledged
        lcall   i2c_rd
        mov     r0,#DSP_DAT
        movx    @r0,a
        mov     a,r6
        orl     a,r7
        jnz     1$
        lcall   i2c_stop
9$:     mov     a,#0x6F
        ljmp    dsp_cmd

; =====================================================================================================================
; EEPROM, 24C08. The I2C routines use A, C and R5 only. SCL is high for 8 us and low for
; 12 us or more, SDA is read 18 us after SCL has fallen, start and stop conditions are held for 7 us: the part's 100 kHz limits
; (4 to 4.7 us) with room for slow edges. A byte takes about 200 us.

; A = byte at DPTR (0-0x3FF)
ee_rd:  lcall   ee_seq
        setb    c                       ; one byte: no ack
        lcall   i2c_rd
        push    acc
        lcall   i2c_stop
        pop     acc
        ret

; byte at DPTR <- A. The write goes on for 5-6 ticks after the return: DELAY runs, and ee_adr waits for it.
ee_wr:  push    acc
        lcall   ee_adr
        pop     acc
        lcall   i2c_wr
        lcall   i2c_stop
        mov     DELAY,#EE_WAIT
        ret

; start a write at DPTR: (the last write over,) device, address
ee_adr: mov     a,DELAY
        jnz     ee_adr
        lcall   i2c_start
        lcall   ee_dev
        lcall   i2c_wr
        mov     a,dpl
        ljmp    i2c_wr

; start a read at DPTR: device + address, repeated start, device + read
ee_seq: lcall   ee_adr
        lcall   i2c_start
        lcall   ee_dev
        orl     a,#0x01
        ljmp    i2c_wr

; A = the device byte for DPTR (write): 1010, A9 A8, 0
ee_dev: mov     a,dph
        anl     a,#0x03
        rl      a
        orl     a,#0xA0
        ret

; 6 us with the call; no effect on anything
i2c_dly:
        nop
        nop
        ret

; START, also repeated; SCL is left low
i2c_start:
        setb    SDA                     ; (first, while SCL is low: else the part sees a STOP)
        lcall   i2c_dly
        setb    SCL
        lcall   i2c_dly
        clr     SDA
        lcall   i2c_dly
        clr     SCL
        ret

; STOP; both lines are left high
i2c_stop:
        clr     SDA
        lcall   i2c_dly
        setb    SCL
        lcall   i2c_dly
        setb    SDA
        ret

; A = a byte read; C = the ack to give (0 = more to come, 1 = the last)
i2c_rd: mov     a,#0xFF                 ; ones: the line is released for the part's bits
        sjmp    i2c_x
; send the byte A; C = the ack, A = the byte as it was on the line
i2c_wr: setb    c                       ; released for the part's ack
; nine clocks: A (high bit first) then C go out, what is on the line at each comes back in their place. Uses R5.
i2c_x:  mov     r5,#9
1$:     rlc     a
        mov     SDA,c
        lcall   i2c_dly
        setb    SCL
        lcall   i2c_dly
        mov     c,SDA
        clr     SCL
        djnz    r5,1$
        ret

; =====================================================================================================================
; tables (generated by build_fw303.py)
        .include "phinc.inc"
        .include "boot57.inc"
        .include "font303.inc"
        .include "ui303.inc"
        .include "voice303.inc"
fw_end:
