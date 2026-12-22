# tb606.asm: a 606-style drum kit for the DSP1000P: kick, snare, closed + open hat, summed to both outputs.
# It is the source of the kit in tb303x606.asm and tbsq606.asm (gen_lite606.py moves its slots); on its own it is not in the
# image. Settings: tb606.py.
# kick  : a sine (the 'magic circle' s += k c, c -= k s) times an amplitude envelope. 50.2 Hz, tau 65 ms, no pitch sweep
# snare : a sine tone x its envelope + highpassed noise x its envelope      hats : highpassed noise x (closed env + open env)
# noise : the map x' = 1 - 2 x^2 (chaotic, flat spectrum)
# slots (the 8051 writes): c(10) KK kick k  c(18) KAD amp-env decay  c(19) KLV level
#   c(1E) SK tone k  c(1F) STD tone decay  c(30) SND noise decay  c(31) SLV level  c(32) SMX noise mix
#   c(37) HCD closed decay  c(38) HOD open decay  c(39) HLV level  c(3A) HHP noise highpass rate  c(45) = 0x7FFFFFFF  c(16) = 0
#   states (a hit writes them): c(1B) kick amp env, c(1C)/c(1D) kick s/c, c(33) snare tone env, c(34) snare noise env,
#   c(35)/c(36) snare s/c, c(3B) closed-hat env, c(3C) open-hat env, c(3D) highpass state, c(3E) noise x, c(40..42) temps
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
lacc c(2a)
lacc c(2b)
lacc c(2c)
lacc c(2d)
lacc c(2e)
lacc c(2f)
saom
# ---- noise: x' = 1 - 2 x^2
lacc c(3e)
mpy c(3e),a
nop
sub c(45),m
sacc c(41)
sub c(41),m
sacc c(3e)
# its highpass: hp = x - LP ; LP += HHP hp
lacc c(3d)
sub c(3e),a
sacc c(42)
mpy c(3a),a
nop
add c(3d),m
sacc c(3d)
# ---- kick: a sine at the fixed k = c(10) (no pitch sweep)
lacc c(1d)
mpy c(10),a
nop
add c(1c),m
sacc c(1c)
lacc c(1c)
mpy c(10),a
nop
sub c(1d),m
sacc c(1d)
lacc c(1c)
mpy c(1b),a
nop
add c(16),m
mpy c(19),a
nop
add c(16),m
sacc c(40)
lacc c(1b)
mpy c(18),a
nop
add c(16),m
sacc c(1b)
# ---- snare: tone
lacc c(36)
mpy c(1e),a
nop
add c(35),m
sacc c(35)
lacc c(35)
mpy c(1e),a
nop
sub c(36),m
sacc c(36)
lacc c(35)
mpy c(33),a
nop
add c(16),m
sacc c(41)
lacc c(42)
mpy c(34),a
nop
add c(16),m
mpy c(32),a
nop
add c(41),m
mpy c(31),a
nop
add c(40),m
sacc c(40)
lacc c(33)
mpy c(1f),a
nop
add c(16),m
sacc c(33)
lacc c(34)
mpy c(30),a
nop
add c(16),m
sacc c(34)
# ---- hats: hp noise x (closed env + open env) x level
lacc c(3b)
add c(3c),a
sacc c(41)
lacc c(42)
mpy c(41),a
nop
add c(16),m
mpy c(39),a
nop
add c(40),m
sacc c(40)
lacc c(3b)
mpy c(37),a
nop
add c(16),m
sacc c(3b)
lacc c(3c)
mpy c(38),a
nop
add c(16),m
sacc c(3c)
lacc c(40)
mpy c(45),a
nop
domh so0_l
nop
domh so0_r
bioz 79
lacc c(ff)
lcaa
lpc c*
idle
