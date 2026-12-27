/**
 * Stereo sample-rate conversion from the DSP's 46875 Hz to the sound card's rate: a windowed-sinc filter (48 taps,
 * Kaiser window, about 70 dB of rejection), with its table read at the exact fractional position.
 */
const TAPS = 48, PHASES = 256, BETA = 7, SIZE = 1 << 15, MASK = SIZE - 1;

function bessel0(x: number) {
  let sum = 1, term = 1;
  for (let k = 1; term > 1e-10 * sum; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

export class Resampler {
  step: number;
  table: Float32Array<ArrayBuffer>;
  ring: Float32Array<ArrayBuffer>;
  written = 0;
  read = 0;
  frac = 0;
  /** Input frames used up since the start. */
  consumed = 0;

  /** @param from Hz @param to Hz */
  constructor(from: number, to: number) {
    this.step = from / to;
    const cut = 0.92 * Math.min(1, to / from);          // of the input's Nyquist frequency
    this.table = new Float32Array((PHASES + 1) * TAPS);
    for (let p = 0; p <= PHASES; p++) {
      let sum = 0;
      for (let i = 0; i < TAPS; i++) {
        const t = i - (TAPS / 2 - 1) - p / PHASES, w = t / (TAPS / 2);
        const sinc = t === 0 ? cut : Math.sin(Math.PI * cut * t) / (Math.PI * t);
        const v = Math.abs(w) >= 1 ? 0 : sinc * bessel0(BETA * Math.sqrt(1 - w * w)) / bessel0(BETA);
        this.table[p * TAPS + i] = v;
        sum += v;
      }
      for (let i = 0; i < TAPS; i++) this.table[p * TAPS + i] /= sum;
    }
    this.ring = new Float32Array(2 * SIZE);
    this.reset();
  }

  reset() {
    this.ring.fill(0);
    this.written = TAPS;                // frames written, counting the silence before the first
    this.read = 0;                      // the first frame under the filter
    this.frac = 0;
    this.consumed = 0;
  }

  /** Input frames waiting. */
  get available() {
    return this.written - this.read - TAPS;
  }

  /** @param frames left and right in turn */
  push(frames: Float32Array) {
    const n = Math.min(frames.length >> 1, SIZE - TAPS - (this.written - this.read));
    for (let i = 0; i < n; i++) {
      const w = 2 * ((this.written + i) & MASK);
      this.ring[w] = frames[2 * i];
      this.ring[w + 1] = frames[2 * i + 1];
    }
    this.written += n;
  }

  /**
   * Fill two blocks.
   * @returns false, and nothing done, if too little input is waiting
   */
  pull(left: Float32Array, right: Float32Array): boolean {
    const n = left.length;
    if (this.available < Math.ceil(n * this.step) + 1) return false;
    const { ring, table } = this;
    for (let i = 0; i < n; i++) {
      const p = this.frac * PHASES, p0 = p | 0, f = p - p0, base = p0 * TAPS;
      let l = 0, r = 0;
      for (let k = 0; k < TAPS; k++) {
        const h = table[base + k] + f * (table[base + TAPS + k] - table[base + k]);
        const at = 2 * ((this.read + k) & MASK);
        l += h * ring[at];
        r += h * ring[at + 1];
      }
      left[i] = l;
      right[i] = r;
      this.frac += this.step;
      const whole = this.frac | 0;
      this.frac -= whole;
      this.read += whole;
      this.consumed += whole;
    }
    return true;
  }
}
