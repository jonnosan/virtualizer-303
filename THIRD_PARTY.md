# Third-party material

This is the list for the firmware, its tools and tests. The web editor has [its own](web/THIRD_PARTY.md).

| File | From | Licence |
|---|---|---|
| `src/dsp/tmsinstr.lst` | [MAME](https://github.com/mamedev/mame), `src/devices/cpu/tms57002/tmsinstr.lst`, unchanged (commit `8d21d5fd13`) | BSD-3-Clause, copyright Olivier Galibert |
| `tests/tms57002sim.py` | A Python simulator that follows MAME's `tms57002.cpp`, `tms57kdec.cpp` and `tmsinstr.lst` | BSD-3-Clause, copyright Olivier Galibert for what derives from MAME |

`src/dsp/tms57002asm.py` reads `tmsinstr.lst` for the instruction set; it holds no code from MAME.

SDCC's assembler and linker (`sdas8051`, `sdld`) are needed to build and are not included.

## BSD-3-Clause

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
