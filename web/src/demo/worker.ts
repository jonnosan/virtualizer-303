/**
 * The demo unit's worker: runs the emulated unit in real time. Without sound the clock is performance.now(); with sound
 * it is the sound card, through what the player reports it has used.
 *
 * In:  ToWorker, below
 * Out: ready, midi {bytes}, display {banks}, level {left, right}, eeprom {bytes}, stats {...}, error {message}
 *
 * The emulated DSP is compiled with `new Function`. A worker has no content policy from the page that starts it, so that works here while the page itself
 * forbids it (vite.config.ts).
 */
import { Machine, freshEeprom } from './machine';

export type ToWorker =
  /** firmware: the image's address */
  | { t: 'init'; firmware: string; eeprom: Uint8Array | null }
  | Order;
type Order =
  | { t: 'midi'; bytes: Uint8Array }
  | { t: 'press'; code: number; ms: number }
  | { t: 'hold'; code: number }
  | { t: 'wheel'; n: number; gapMs: number }
  /** key: held meanwhile, 0: none; fresh: with a new EEPROM */
  | { t: 'power'; key?: number; fresh?: boolean; eeprom?: Uint8Array | null }
  | { t: 'sound'; port: MessagePort; ahead: number }
  | { t: 'silence' };

const TICK_MS = 4;
const BOOT_MS = 350;                    // run at once at the start: by then the firmware answers and its sound is loaded
const MAX_CATCH_UP_MS = 100;            // after a pause (a sleeping computer) the unit carries on, it does not rush
const SOUND_LOST_MS = 200;              // no report from the player for this long: back to the system's clock
const BLOCK = 128;

let machine: Machine | null = null;
/** messages that came before the firmware was loaded */
const early: Order[] = [];

let last = 0;                           // performance.now() at the last tick
let owed = 0;                           // ms of unit time still to run
/** The way to the player. ahead: the samples to keep between the emulator and it; heard: when it last reported */
let sound: { port: MessagePort; ahead: number; sent: number; consumed: number; gaps: number; heard: number; lost: boolean } | null = null;
let shown = '';
let eeWrites = 0, eeSeen = 0, eeSince = 0;
let peakL = 0, peakR = 0, displayAt = 0;
let busy = 0, statsAt = 0, statsCycles = 0;

const block = new Int32Array(2 * BLOCK);

function tick() {
  if (!machine) return;
  const now = performance.now();
  const passed = now - last;
  last = now;
  if (sound && now - sound.heard < SOUND_LOST_MS) {
    owed = 0;
    fill();
  } else {
    if (sound && !sound.lost) sound.lost = true;
    owed = Math.min(owed + passed, MAX_CATCH_UP_MS);
    const whole = Math.floor(owed);
    if (whole > 0) {
      machine.runMs(whole);
      owed -= whole;
    }
  }
  after(now);
  busy += performance.now() - now;
}

/** Keep `ahead` samples between the emulator and the player. */
function fill() {
  if (!machine || !sound) return;
  if (sound.lost) {
    sound.lost = false;
    machine.startSound();
  }
  while (sound.sent - sound.consumed < sound.ahead) {
    machine.render(BLOCK, block);
    const f = new Float32Array(2 * BLOCK);
    for (let i = 0; i < f.length; i += 2) {
      f[i] = block[i] / 0x800000;
      f[i + 1] = block[i + 1] / 0x800000;
      peakL = Math.max(peakL, Math.abs(f[i]));
      peakR = Math.max(peakR, Math.abs(f[i + 1]));
    }
    sound.port.postMessage(f, [f.buffer]);
    sound.sent += BLOCK;
  }
}

/** What the outside sees after a stretch of running. */
function after(now: number) {
  const { board, chip } = (machine as Machine);
  if (board.tx.length) postMessage({ t: 'midi', bytes: board.takeTx() });
  if (now >= displayAt) {
    displayAt = now + 16;
    const s = board.shown.join();
    if (s !== shown) {
      shown = s;
      postMessage({ t: 'display', banks: board.shown.slice() });
    }
    if (sound) {
      postMessage({ t: 'level', left: peakL, right: peakR });
      peakL = peakR = 0;
    }
  }
  if (board.ee.writes !== eeSeen) {
    eeSeen = board.ee.writes;
    eeSince = now;
  } else if (eeSeen !== eeWrites && now - eeSince > 100) {
    eeWrites = eeSeen;
    postMessage({ t: 'eeprom', bytes: board.ee.mem.slice() });
  }
  if (now >= statsAt) {
    const wall = now - statsAt + 1000, cycles = board.cycles - statsCycles;
    if (statsAt) {
      postMessage({ t: 'stats', load: busy / wall, speed: cycles / (wall * 1000), gaps: sound ? sound.gaps : 0,
        sound: !!sound, compiled: chip.compiled, dspError: chip.error });
    }
    statsAt = now + 1000;
    statsCycles = board.cycles;
    busy = 0;
  }
}

function restarted() {
  eeWrites = eeSeen = 0;
  statsAt = 0;                          // the measurement starts again
  if (sound) (machine as Machine).startSound();
}

function handle(m: Order) {
  const unit = (machine as Machine);
  switch (m.t) {
    case 'midi': unit.board.midiIn(m.bytes); break;
    case 'press': unit.pressKey(m.code, m.ms); break;
    case 'hold': unit.holdKey(m.code); break;
    case 'wheel': unit.turnWheel(m.n, m.gapMs); break;
    case 'power':
      unit.powerCycle({ key: m.key, eeprom: m.fresh ? freshEeprom() : m.eeprom });
      restarted();
      if (m.fresh || m.eeprom) postMessage({ t: 'eeprom', bytes: unit.board.ee.mem.slice() });
      break;
    case 'sound':
      stopSound();
      sound = { port: m.port, ahead: m.ahead, sent: 0, consumed: 0, gaps: 0, heard: performance.now(), lost: true };
      sound.port.onmessage = ({ data }: MessageEvent<{ consumed: number; gaps: number }>) => {
        if (!sound) return;
        sound.consumed = data.consumed;
        sound.gaps = data.gaps;
        sound.heard = performance.now();
        const t0 = performance.now();
        fill();
        busy += performance.now() - t0;
      };
      break;
    case 'silence': stopSound(); break;
  }
}

function stopSound() {
  if (sound) sound.port.close();
  sound = null;
}

async function init(m: ToWorker & { t: 'init' }) {
  const reply = await fetch(m.firmware);
  if (!reply.ok) throw new Error(`the demo unit's firmware did not load (${reply.status})`);
  machine = new Machine(new Uint8Array(await reply.arrayBuffer()), m.eeprom);
  machine.runMs(BOOT_MS);
  last = performance.now();
  statsCycles = machine.board.cycles;
  for (const e of early.splice(0)) handle(e);
  postMessage({ t: 'ready' });
  setInterval(tick, TICK_MS);
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.t === 'init') init(data).catch((e) => postMessage({ t: 'error', message: String(e.message || e) }));
  else if (machine) handle(data);
  else early.push(data);
};

