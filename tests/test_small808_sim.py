"""The small kit's 808 settings (kit808small.py) in programs 1 and 3, against the 808 program's voices."""
import numpy as np
import pytest

import build_fw303 as B
import fastsim
import gen_808
import kit808small as S
import tb606
import tb808
import tms57002asm as H
import tms57002sim as sim
from common import RATE, bands, db, hit, loud, take

EDGES = {'snare': [100 * 2 ** (k / 2) for k in range(16)]}
HATS = [640 * 2 ** (k / 2) for k in range(11)]
SECONDS = {'snare': 0.12, 'closed': 0.035, 'open': 0.35}


def small(mode, kit8=True):
    c = {**B.vinit(mode), **(S.settings() if kit8 else {})}
    s = fastsim.Fast(B.source(mode), c)
    s.run(300)
    return s


def hits(s, writes, n, times=1, quiet=()):
    out = []
    for _ in range(times):
        hit(s, writes)
        out.append(loud(take(s, n)))
        for slot in quiet:
            s.poke(slot, 0)
        s.run(777)
    return out


def mine(voice, mode=1, n=None, times=6):
    return hits(small(mode), S.hit(voice), n or int(RATE * 0.4), times, (0x5B, 0x73, 0x74, 0x7B, 0x7C))


def theirs(voice, n=None, times=6):
    s = fastsim.Fast(gen_808.build()[0], tb808.settings())
    s.run(300)
    return hits(s, tb808.hit(voice), n or int(RATE * 0.4), times,
                [gen_808.SLOTS[k] for k in ('KAE', 'STE', 'SNE', 'HCE', 'HOE')])


def test_every_slot_is_read_and_every_value_is_in_an_existing_table():
    tables = [B.drum_table(law, mid) for _, _, _, law, mid in B.drum_ccs()]
    for mode in (1, 3):
        assert set(S.settings()) | {s for v in S.VOICES for s, _ in S.hit(v)} <= B.program_reads(mode)
    for _, slot, law, mid in S.ccs():
        assert B.drum_table(law, mid) in tables
        assert S.settings()[slot] in B.drum_table(law, mid)
    assert set(S.settings()) == {slot for _, slot, _, _ in S.ccs()} | {S.HHP}


def test_the_two_lists_run_in_step():
    """Kit 1's and kit 2's DRUMCC lists as the firmware has them: the same CCs in the same order, once CC 23 and those from
    46 up are passed over, so the kit can be loaded from them without a list of its own."""
    lists = {k: [cc for kit, cc, *_ in sorted(B.drum_ccs(), key=lambda x: x[1]) if kit == k] for k in (1, 2)}
    assert lists[1] == [cc for cc in lists[2] if cc != 23 and cc < 46]


def test_kick_and_snare_hits_are_the_606s():
    for v in ('kick', 'snare'):
        assert S.hit(v) == B.hits(v)


@pytest.mark.parametrize('voice', S.VOICES)
@pytest.mark.parametrize('mode', [1, 3])
def test_levels_are_the_808_programs(voice, mode):
    a, b = mine(voice, mode, 3000), theirs(voice, 3000)
    assert np.mean([db(abs(y).max()) for y in a]) == pytest.approx(np.mean([db(abs(y).max()) for y in b]), abs=0.5)


def test_kick_pitch_is_the_best_steady_one_for_the_slide():
    target = theirs('kick', times=1)[0]

    def fit(entry):
        s = small(1)
        s.poke(S.KK, B.drum_table('tune', tb808.settings()[gen_808.SLOTS['KB']])[entry])
        y = hits(s, S.hit('kick'), len(target))[0]
        return np.dot(y, target) / np.sqrt(np.dot(y, y) * np.dot(target, target))
    score = {e: fit(e) for e in range(32, 39)}
    assert max(score, key=score.get) == S.KK_ENTRY and score[S.KK_ENTRY] > 0.75


@pytest.mark.parametrize('voice', ['snare', 'closed', 'open'])
def test_spectra_are_the_808_programs(voice):
    a, b = (10 * np.log10(np.mean([bands(y, SECONDS[voice], EDGES.get(voice, HATS)) for y in x], axis=0) + 1e-9)
            for x in (mine(voice), theirs(voice)))
    m = b > -25
    assert abs(a - b)[m].max() < 2


@pytest.mark.parametrize('voice,tau', [('kick', 0.17), ('open', 0.13), ('closed', 0.006)])
def test_decays(voice, tau):
    a, b = int(RATE * tau * 0.5), int(RATE * tau * 2)
    w = int(RATE * (0.0211 if voice == 'kick' else tau / 6))
    ys = mine(voice, n=b + w)
    rms = lambda i: np.sqrt(np.mean([(y[i:i + w] ** 2).mean() for y in ys]))
    assert (b - a) / RATE / np.log(rms(a) / rms(b)) == pytest.approx(tau, rel=0.1)


def test_kick_peak_is_the_606_kits_so_the_balance_with_the_303_stays():
    old = small(1, kit8=False)
    a, b = (abs(hits(s, w, 3000)[0]).max() for s, w in ((small(1), S.hit('kick')), (old, B.hits('kick'))))
    assert db(a / b) == pytest.approx(0, abs=0.3)


def test_all_four_at_once_do_not_reach_full_scale():
    s = small(1)
    for v in ('kick', 'snare', 'open', 'closed'):
        hit(s, S.hit(v))
    assert abs(take(s, 4000)).max() < 0.99


def test_reference_simulator_agrees_and_the_303_side_is_untouched():
    words = H.words(B.source(1))
    a, b = sim.Sim(words, {**B.vinit(1), **S.settings()}), sim.Sim(words, B.vinit(1))
    f = fastsim.Fast(B.source(1), {**B.vinit(1), **S.settings()})
    for s in (a, b, f):
        for slot, v in ((0x18, 0x7FFFFFFF), (0x10, 0x00A00000), (0x11, 0x7FFFFFFF), (0x14, 0x10000000), (0x1B, 0x7FFFFFFF), (0x2B, 0x08000000),
                        (0x2C, 0x40000000), (0x13, 0x08000000), (0x19, 0x7FFFFFFF), (0x1A, 0x7FFFFFFF)):
            s.poke(slot, v)
    for v in S.VOICES:
        for s, writes in ((a, S.hit(v)), (b, B.hits(v)), (f, S.hit(v))):
            hit(s, writes)
        x, y, z = a.run(400), b.run(400), f.run(400)
        assert x == z and [p[0] for p in x] == [p[0] for p in y]
    assert max(abs(p[0]) for p in x) > 1000
