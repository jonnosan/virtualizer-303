// @ts-check
// license:BSD-3-Clause
// copyright-holders:Olivier Galibert
/*
The TMS57002 instruction table: category, operation code and spelling of every instruction, extracted from MAME's
src/devices/cpu/tms57002/tmsinstr.lst (https://github.com/mamedev/mame, commit 8d21d5fd13).

Copyright Olivier Galibert

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products
   derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/

/**
 * One entry a line: category, code (hex), spelling. %d and %c are memory operands, %i an 8-bit immediate.
 * Category 1 is the arithmetic half of a word, 2a / 2b the store / mode half, 3 a word of its own.
 * A trailing "?" marks an instruction MAME knows by name only (its description there is empty).
 */
const LIST = `
1 01 abs
1 03 add %d,a
1 04 add %c,a
1 05 add %d,m
1 06 add %c,m
1 07 add %d,%c
1 08 adds %d ?
1 2d amac %d,%c,a ?
1 2c ampy %d,%c,a ?
1 14 and %d,a
1 15 and %c,a
1 16 and %d,%c
3 48 b %i
3 50 bgz %i
3 70 bioz %i ?
3 58 blz %i
3 60 bnz %i
3 78 bv %i
1 13 cmpl ?
2a 14 dimh si0_l ?
2a 15 dimh si0_r ?
2a 16 dimh si1_l ?
2a 17 dimh si1_r ?
2a 18 diml si0_l ?
2a 19 diml si0_r ?
2a 1a diml si1_l ?
2a 1b diml si1_r ?
2a 10 dis si0_l,%d
2a 11 dis si0_r,%d
2a 12 dis si1_l,%d
2a 13 dis si1_r,%d
2a 20 domh so0_l
2a 21 domh so0_r
2a 22 domh so1_l
2a 23 domh so1_r
2a 24 doml so0_l ?
2a 25 doml so0_r ?
2a 26 doml so1_l ?
2a 27 doml so1_r ?
2b 1c dos so0_l,%d ?
2b 1d dos so0_r,%d ?
2b 1e dos so1_l,%d ?
2b 1f dos so1_r,%d ?
3 08 idle
2a 42 incd ?
1 12 lacc %c
1 11 lacd %d
3 28 lbrk %i ?
2a 08 lcaa
3 40 lcac %i
3 18 lcak %i
2b 44 ldpk 0
2b 45 ldpk 1
2b 0c ld0t %d ?
2a 09 lira
3 20 lirk %i
1 33 lmhc %c
1 31 lmhd %d
1 32 lmld %d
2a 31 lpc %c
2a 30 lpd %d ?
1 24 mac %d,%c
1 25 mac a,%d
1 26 mac %c,a
1 2e macs %c,a
1 29 macu %d,%c
1 2a macu a,%d
1 21 mpy %d,%c
1 22 mpy %c,a
1 23 mpy creg,%d ?
1 28 mpyu %d,%c
1 02 neg
1 17 or %d,a
1 18 or %c,a
1 19 or %d,%c
2a 38 raov ?
1 39 rde %c
2a 0e ref
2b 40 rmom
2b 3a rmov
2b 68 rnd 48
2b 69 rnd 32
2b 6a rnd 24
2b 6b rnd 20
2b 6c rnd 16
2b 6d rnd <5>
2b 6e rnd <6>
2b 6f rnd <7>
3 10 rptk %i
2a 01 sacc %c
2a 02 sacd %d
2b 48 scrm 32
2b 49 scrm 16h
2b 4a scrm 16l
2b 4b scrm <3>
2b 54 sfai 0
2b 55 sfai -1
2b 50 sfao 0
2b 51 sfao 7
2b 58 sfma 0
2b 59 sfma 2
2b 5a sfma 4
2b 5b sfma -16
1 34 sfml
2b 60 sfmo 0
2b 61 sfmo 2
2b 62 sfmo 4
2b 63 sfmo -8
1 35 sfmr
2a 06 slmh %d
2a 07 slml %d
2a 05 smhc %c
2a 03 smhd %d
2a 04 smld %d ?
2b 41 smom
2a 0f srbd %d
2a 0d std1 %d ?
1 09 sub %d,a
1 0a sub %c,a
1 0b sub %d,m
1 0c sub %c,m
1 0d sub %d,%c
1 38 wre %d,%c
1 1a xor %d,a ?
1 1b xor %c,a ?
1 1c xor %d,%c ?
1 10 zacc ?
1 30 zmac ?
2b 3c raom
2b 3d saom
`;

/**
 * @typedef {object} Op
 * @property {1|2|3} cat       word category (2a and 2b are both 2)
 * @property {boolean} late    category 2b: a mode change, done after the category-1 half of the same word
 * @property {number} op       operation code
 * @property {string} text     spelling with %d %c %i
 * @property {boolean} known   false: MAME has no description of what it does
 */

/** @type {Op[]} */
export const OPS = LIST.trim().split('\n').map((line) => {
  const m = /** @type {RegExpExecArray} */ (/^(1|2a|2b|3) ([0-9a-f]{2}) (.*?)( \?)?$/.exec(line));
  return { cat: /** @type {1|2|3} */ (parseInt(m[1], 10)), late: m[1] === '2b', op: parseInt(m[2], 16), text: m[3], known: !m[4] };
});

/** @type {Map<number, Op>} */
const BY_CODE = new Map(OPS.map((o) => [o.cat << 8 | o.op, o]));

/** @type {Map<string, Op>} */
export const BY_TEXT = new Map(OPS.map((o) => [o.text, o]));

/**
 * @param {1|2|3} cat
 * @param {number} op
 * @returns {Op|undefined}
 */
export const opByCode = (cat, op) => BY_CODE.get(cat << 8 | op);
