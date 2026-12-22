"""Drum panning, programs 2 (808) and 4 (max 606): the CC numbers on the drum channel, the default positions
(the drummer's view) and the law, shared by gen_808 / tb808, gen_max606, build_fw303 and the tests.

CC value 0 = hard left, 64 = centre, 127 = hard right. A balance law: in the centre both sides are at full gain (the
level of a kit without panning); towards one side the other side's gain falls linearly to 0. fw303.asm pan_wr."""
CC_PAN = 70                             # CC_PAN + the index in PANS
PANS = (('kick', 64), ('snare', 52), ('lt', 104), ('mt', 80), ('ht', 40), ('hats', 24), ('cymbal', 96),
        ('clap', 76), ('cowbell', 88), ('claves', 36), ('rim', 48))
CC = {name: CC_PAN + i for i, (name, _) in enumerate(PANS)}
DEFAULT = dict(PANS)
FULL = 0x7FFFFFFF


def word(x: int) -> int:
    """The gain coefficient for one side: x = the pan value (right), 127 - the pan value (left)."""
    return FULL if x >= 63 else x << 25


def words(pan: int) -> tuple[int, int]:
    """(left, right) gain coefficients at pan 0-127."""
    return word(127 - pan), word(pan)
