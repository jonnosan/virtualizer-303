/**
 * The sound card's end: takes blocks of samples from the emulator's worker over a MessagePort, converts their rate and
 * plays them. It reports how much it has used; the worker keeps just ahead of that, so the sound card is the clock.
 */
import { Resampler } from './resampler';

/** What a worklet has around it; the DOM's types don't name it. */
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const REPORT_EVERY = 3;                 // blocks of 128

class Player extends AudioWorkletProcessor {
  resampler: Resampler;
  prebuffer: number;
  playing: boolean;
  gaps: number;
  blocks: number;
  source: MessagePort | null;
  stopped: boolean;

  constructor(options: { processorOptions: { rate: number; prebuffer: number }; }) {
    super();
    const { rate, prebuffer } = options.processorOptions;
    this.resampler = new Resampler(rate, sampleRate);
    this.prebuffer = prebuffer;         // input frames to wait for before starting, and again after running dry
    this.playing = false;
    this.gaps = 0;
    this.blocks = 0;
    this.source = null;
    this.stopped = false;
    this.port.onmessage = ({ data }: MessageEvent<{ port?: MessagePort; stop?: boolean }>) => {
      if (data.port) {
        this.source = data.port;
        this.source.onmessage = (e: MessageEvent<Float32Array>) => this.resampler.push(e.data);
        this._report();
      } else if (data.stop) {
        this.stopped = true;
      }
    };
  }

  _report() {
    if (this.source) this.source.postMessage({ consumed: this.resampler.consumed, gaps: this.gaps });
  }

  process(_inputs: unknown, outputs: Float32Array[][]) {
    const [left, right] = outputs[0];
    if (!this.playing && this.resampler.available >= this.prebuffer) this.playing = true;
    if (this.playing && !this.resampler.pull(left, right || new Float32Array(left.length))) {
      this.playing = false;
      this.gaps++;
    }
    if (this.blocks++ % REPORT_EVERY === 0) this._report();
    return !this.stopped;
  }
}

registerProcessor('demo-unit-player', Player);
