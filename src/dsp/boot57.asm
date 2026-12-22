# boot57.asm: the TMS57002 program the firmware loads at power-on (fw303.asm, dsp_boot).
# Assembled by build_fw303.py with tms57002asm.py into boot57.inc; the 8051 sends these words, then zero words up to 258.
#
# What it does: both outputs silent, and the host-read service the 8051 depends on (a DSP peek writes slot << 24 to
# c(ff) and waits for the DSP to send c(slot) to the host with `lpc`). It runs until a program is loaded over it, 256 ms after power-up.

st0 diri plri diro plro sel m=2        # = 0x0288A2, the setup word every program here has
st1 movm                               # = 0x000020
zmac                                   # 00  M = 0
nop                                    # 01  } the MAC output is read two instructions later
nop                                    # 02  }
domh so0_l                             # 03  L = 0
domh so0_r                             # 04  R = 0
# 05-16: read every slot the 8051 writes (note 0x10/0x11, CC 0x20-0x2F), once a sample: a host
# write lands only when the running program reads that slot, so what is written while this program runs is kept in the
# coefficient memory.
lacc c(10)                             # 05
lacc c(11)                             # 06
lacc c(20)                             # 07
lacc c(21)                             # 08
lacc c(22)                             # 09
lacc c(23)                             # 0a
lacc c(24)                             # 0b
lacc c(25)                             # 0c
lacc c(26)                             # 0d
lacc c(27)                             # 0e
lacc c(28)                             # 0f
lacc c(29)                             # 10
lacc c(2a)                             # 11
lacc c(2b)                             # 12
lacc c(2c)                             # 13
lacc c(2d)                             # 14
lacc c(2e)                             # 15
lacc c(2f)                             # 16
# 17-1b: the host-read tail every program ends with; `bioz` skips to the `idle` when no host read is waiting
bioz 1b                                # 17
lacc c(ff)                             # 18  A = c(ff) = slot << 24
lcaa                                   # 19  CA = A >> 24
lpc c*                                 # 1a  send c(CA) to the host
idle                                   # 1b  wait for the next sample
