# tb303.asm: the full 303 bass voice (MIDI program 0): OUT L the voice, OUT R the second oscillator. A saw / square oscillator with
# glide, a clipping 4-pole ladder with the 303's 18 dB/oct output tap (y3, mixed with y4) and a highpass in its feedback path (the
# resonance thins at low cutoffs), a cutoff that is EXPONENTIAL in the envelope and accent (the 303 adds to a control voltage;
# frequency = base x 2^(4 x (ENVMOD ENV_F + ACCMOD ACC))), a gate that attacks and releases smoothly (the VCA, no clicks), the
# accent "capacitor", drive and a delay. The constants are in tb303.py, the curves of the controls in build_fw303.voice_curves.
# The slots (the 8051 writes them; "state": the program does, and the 8051 may set it):
#   c(10) INC   the note's phase increment      c(11) GATE  0 .. 0x7FFFFFFF, the velocity      c(12) state: the phase
#   c(13) AMP   level into the filter           c(14) G     the poles' base gain, 1 - exp(-2 pi f/fs)
#   c(15) KNEG  -k / 16, k = the feedback       c(16) 0     c(17) ENVMOD   c(18) GLIDE rate
#   c(19) DEC_A, c(1A) DEC_F  the envelopes' decay factors      c(1B) ENV_A, c(1C) ENV_F  state: 0x7FFFFFFF triggers them
#   c(1D) INC_CUR  state: the gliding increment (a new note writes it, a held one glides to INC)      c(1E) state: G_EFF
#   c(1F) ACCG  the accent gate                 c(30) ACC   state: the accent capacitor     c(31) CHG, c(32) DISCH  its rates
#   c(33) ACCMOD  accent -> cutoff              c(34), c(35) temps      c(2B) DRV  drive (1/16 = unity)      c(2C) OUT level
#   c(20)-c(2F) the raw panel values, read only so that a write to them lands
#   c(36) WAVE  0 = saw, 0x7FFFFFFF = square (crossfade)      c(37) TAP   0 = y4 (24 dB), 0x7FFFFFFF = y3 (18 dB, the 303)
#   c(38) FBHP  rate (1 - exp(-2 pi f/fs)) of the feedback highpass, 150 Hz         c(39) state: the smoothed gate
#   c(3A) ATT, c(3B) REL   gate attack / release rates                                c(3C) temp, c(3D) state (the highpass's lowpass), c(3E) temp
#   c(3F) ACCLEV  accent level boost: the output x (1 + ACCLEV x ACC)     c(46) ACCDEC  the filter decay factor of a fully accented note
#                 (the filter envelope decays at DEC_F + ACC x (ACCDEC - DEC_F)), a constant     c(47) temp
#   c(0A) GOFF = 1 - GMAX, c(0B) = -GOFF: the pole gain stops at GMAX = 0.72. Above about 0.78 the ladder with its
#   one-sample feedback rings at half the sample rate at high resonance (constants)
#   c(4B) INLEV the live input's level into the filter (IN L)
#   c(4C) OSCLEV the oscillator's level: 0x7FFFFFFF, or 0 (FX mode: the input alone)
#   Oscillator 2 (OUT R; a sub or an interval under oscillator 1; all 0 in c(4F) and c(51) = OUT L as without it, OUT R silent):
#   c(4D) O2RATIO frequency / (16 x oscillator 1's): 2^((semitones + cents/100)/12) / 16 (-24..+24 semitones = 1/64..1/4)
#   c(4E) O2SHAPE 0x08000000 = saw, 0x7FFFFFFF = square      c(4F) O2LEV level on OUT R (not through drive, level c(2C) or delay)
#   c(51) O2MIX level into the filter, in AMP's units (equal to c(13) = as loud as oscillator 1)
#   c(52) O2LP  OUT R's one-pole lowpass rate 1 - exp(-2 pi f/fs); 0x7FFFFFFF = open (0 would hold it: never write 0)
#   c(53) state: oscillator 2's phase                         c(54) state: the lowpass
#   It follows the envelope, gate and accent boost; c(4C) = 0 (FX mode) silences it too.
#   "#new / #was / #end" blocks: gen_lite606.py rebuilds the text without them (the #was lines) for the lite voice.
#   c(48) DT  delay time in samples (an integer, the echo returns DT + 1 samples later)   c(49) DFB feedback   c(4A) DMIX wet level
#   (the delay follows the drive: x -> echo; d(10) = x, d(12) = the echo, d(14) = what is written)
#   constants the 8051 writes at a program load (build_fw303.vinit): c(40)..c(43) the cubic of 2^y / 2 on y = 0..1, c(44) SQOFS the
#   square's offset (its duty), c(45) = 0x7FFFFFFF (a pass-through multiplier)
# Data memory: d(00) d(02) d(04) d(06) = y1..y4;  d(0a) = u;  d(0c) = saw, then the feedback highpass;  d(0e) = the oscillator, d(18) = oscillator 2, d(1a) its pre-lowpass value.

st0 diri plri diro plro sel m=2
st1 movm
lacc c(20)
lacc c(21)
lacc c(22)
lacc c(23)
lacc c(24)
lacc c(25)
lacc c(26)
lacc c(27)
lacc c(28)
lacc c(29)
#new
lacc c(2a)                             # c(2b), c(2c) are read by the drive and output multiplies
lacc c(2d)
#was lacc c(2a)
#was lacc c(2b)
#was lacc c(2c)
#was lacc c(2d)
#end
lacc c(2e)
#new
lacc c(2f) ; raom
srbd d(12)                             # the echo that last sample's rde asked for (the DRAM needs ~14 slots: the reads above)
#was lacc c(2f)
#was srbd d(12)                            # the echo that last sample's rde asked for (the DRAM needs ~14 slots: the 16 reads above)
#was raom
#end
dis si0_l,d(16)                       # the live input (IN L)
# pitch glide: INC_CUR += GLIDE (INC - INC_CUR)
lacc c(1d)
sub c(10),a
mpy c(18),a
nop
add c(1d),m
sacc c(1d)
#new
# ---- oscillator 2: its increment is INC_CUR (A still holds it: it glides with oscillator 1) x c(4D) x 16; the phase wraps (raom)
mpy c(4d),a ; sfmo 4
nop
add c(53),m
sacc c(53)
# its wave: clip(16 x c(4E) x saw): c(4E) = 1/16 the saw itself, 1 a square. Then x OSCLEV (FX mode: silent)
mpy c(4e),a
nop
add c(16),m
mpy c(4c),a ; sfmo 0
nop
add c(16),m
sacd d(18)
#end
# phase (wraps); then everything saturates
lacc c(12)
add c(1d),a
sacc c(12)
saom
sacd d(0c)                             # the saw, -1 .. 1
# square = clip(16 x (saw + SQOFS)); osc = saw + WAVE x (square - saw)
add c(44),a
#new
mpy c(45),a ; sfmo 4
nop
add c(16),m
sub d(0c),a ; sfmo 0                   # A = saw - square
#was mpy c(45),a
#was sfmo 4
#was nop
#was add c(16),m
#was sfmo 0
#was sub d(0c),a                            # A = saw - square
#end
mpy c(36),a
nop
sub d(0c),m                            # A = saw - WAVE x (saw - square)
sacd d(0e)
# the live input joins the oscillator ahead of the filter: x INLEV (c(4B), 0 = off) + osc x OSCLEV (c(4C), 0 in FX mode)
lacd d(16)
mpy c(4b),a
nop
add c(16),m
sacd d(0c)
lacd d(0e)
mpy c(4c),a
nop
add d(0c),m
sacd d(0e)
# the feedback highpass: hp = y4(last sample) - LP; LP += FBHP x hp
lacc c(3d)
sub d(07),a
sacd d(0c)
mpy c(38),a
nop
add c(3d),m
sacc c(3d)
# u = clip(16 x (AMP x osc + KNEG x hp))
lacd d(0e)
mpy c(13),a
lcak 15
#new
mac d(0c),c*
lacd d(18)                             # + oscillator 2 x c(51), in the same sum (same units as AMP; 48 bits, no clip before u)
mac c(51),a ; sfmo 4
nop
add c(16),m
sacd d(0a)
#was mac d(0c),c*
#was sfmo 4
#was nop
#was add c(16),m
#was sfmo 0
#was sacd d(0a)
#end
# the accent capacitor
#new
lacc c(32) ; sfmo 0
#was lacc c(32)
#end
sub c(31),a
mpy c(1f),a
nop
add c(32),m
sacc c(34)
lacc c(30)
sub c(1f),a
mpy c(34),a
nop
add c(30),m
sacc c(30)
# y = ACCMOD x ACC + ENVMOD x ENV_F  (0 .. 1)
lacc c(30)
mpy c(33),a
nop
#new
smhc c(35)
#was add c(16),m
#was sacc c(35)
#end
lacc c(1c)
mpy c(17),a
nop
add c(35),m
sacc c(35)
# h = 2^y / 2 by the cubic (Horner), G_EFF = sat(16 x G x h^4) = G x 2^(4y)
lacc c(43)
mpy c(35),a
nop
add c(42),m
mpy c(35),a
nop
add c(41),m
mpy c(35),a
nop
add c(40),m
sacc c(3e)
mpy c(3e),a
nop
add c(16),m
sacc c(3e)
mpy c(3e),a
nop
add c(16),m
sacc c(3e)
lacc c(14)
#new
mpy c(3e),a ; sfmo 4
nop
add c(0a),m                            # G_EFF clamped at GMAX: sat(G_EFF + 1 - GMAX) ...
add c(0b),a ; sfmo 0                   # ... - (1 - GMAX) (saom is on)
sacc c(1e)
# the four poles
lacd d(0a)
#was mpy c(3e),a
#was sfmo 4
#was nop
#was add c(0a),m
#was add c(0b),a ; sfmo 0
#was sacc c(1e)
#was # the four poles
#was lacd d(0a)
#end
sub d(01),a
mpy c(1e),a
nop
sub d(01),m
sacd d(00)
sub d(03),a
mpy c(1e),a
nop
sub d(03),m
sacd d(02)
sub d(05),a
mpy c(1e),a
nop
sub d(05),m
sacd d(04)
sub d(07),a
mpy c(1e),a
nop
sub d(07),m
sacd d(06)
# the output tap: y4 - TAP x (y4 - y3)
lacd d(04)
sub d(06),a
mpy c(37),a
nop
sub d(06),m
# the smoothed gate: rate = REL + clip(4 x GATE) x (ATT - REL); GS += (GATE - GS) x rate
sacd d(0c)
lacc c(11)
#new
mpy c(45),a ; sfmo 2
nop
smhc c(3c)
lacc c(3b) ; sfmo 0
#was mpy c(45),a
#was sfmo 2
#was nop
#was add c(16),m
#was sfmo 0
#was sacc c(3c)
#was lacc c(3b)
#end
sub c(3a),a
mpy c(3c),a
nop
add c(3b),m
sacc c(3c)
lacc c(39)
sub c(11),a
mpy c(3c),a
nop
add c(39),m
sacc c(39)
# amplitude envelope, smoothed gate, accent level boost: x (1 + ACCLEV x ACC)
lacd d(0c)
mpy c(1b),a
nop
add c(16),m
mpy c(39),a
nop
add c(16),m
sacd d(0c)
lacc c(30)
mpy c(3f),a
nop
#new
smhc c(47)
#was add c(16),m
#was sacc c(47)
#end
#new
# ---- oscillator 2 to OUT R: x level c(4F), the amplitude envelope, the gate, the accent boost; one-pole lowpass c(52) (state c(54))
lacd d(18)
mpy c(4f),a
nop
add c(16),m
mpy c(1b),a
nop
add c(16),m
mpy c(39),a
nop
add c(16),m
mpy c(47),a
sacd d(1a)                             # (A is still x: fills the multiply's slot)
add d(1a),m
sub c(54),a                            # A = LP - x
mpy c(52),a
nop
sub c(54),m                            # A = LP - c(52) x (LP - x)
sacc c(54)
#end
lacd d(0c)
mpy c(47),a
nop
add d(0c),m
# drive and output level
#new
mpy c(2b),a ; sfmo 4
nop
add c(16),m
sacd d(10)                             # x: the voice after the drive
lacd d(12) ; sfmo 0
#was mpy c(2b),a
#was sfmo 4
#was nop
#was add c(16),m
#was sfmo 0
#was sacd d(10)                             # x: the voice after the drive
#was lacd d(12)
#end
mpy c(49),a
nop
add d(10),m                            # A = x + DFB x echo
sacd d(14)
lcak 16
wre d(14),c*                           # the delay line takes it (the echo comes back DT + 1 samples later); the DRAM needs ~14 slots before the rde: the envelopes
lacd d(12)
mpy c(4a),a
nop
add d(10),m                            # A = x + DMIX x echo
mpy c(2c),a
nop
#new
# envelopes decay for the next sample
lacc c(1b) ; domh so0_l
#was domh so0_l
#was # envelopes decay for the next sample
#was lacc c(1b)
#end
mpy c(19),a
nop
#new
smhc c(1b)
#was add c(16),m
#was sacc c(1b)
#end
lacc c(1a)
sub c(46),a
mpy c(30),a
nop
add c(1a),m
sacc c(47)
lacc c(1c)
mpy c(47),a
nop
#new
smhc c(1c)
#was add c(16),m
#was sacc c(1c)
#end
#new
lacc c(54)                             # oscillator 2 out (c(45) = 1)
mpy c(45),a
nop
domh so0_r
#was zmac
#was nop
#was nop
#was domh so0_r
#end
rde c(48)                             # asks for the sample DT back (read at the start of the next sample)
#new
bioz ec
#was bioz df
#end
lacc c(ff)
lcaa
lpc c*
idle
