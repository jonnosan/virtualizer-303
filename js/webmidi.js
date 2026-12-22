/**
 * A Port from a pair of Web MIDI ports. Nothing here asks for MIDI access until requestAccess() is called. @module webmidi
 */

/**
 * What the rest of the app talks through; the demo unit makes the same thing.
 * @typedef {object} Port
 * @property {string} name
 * @property {(bytes: ArrayLike<number>) => void} send one or more complete MIDI messages, no running status
 * @property {() => void} close
 * @property {((message: Uint8Array) => void) | null} onmessage called with one complete message at a time
 * @property {(() => void) | null} [onclose] the port went away by itself (unplugged)
 */

/** Longest SysEx kept while it is being put together; a longer one is dropped. */
const MAX_SYSEX = 65536;

/**
 * Turns the data of MIDI input events into complete messages: a SysEx that arrives in pieces is put together, real-time bytes
 * inside it are passed on by themselves, and a SysEx cut off by another status byte is dropped.
 */
export class Reassembler {
  /** @param {(message: Uint8Array) => void} emit */
  constructor(emit) {
    this.emit = emit;
    /** @type {number[] | null} */
    this.sysex = null;
    /** @type {number[]} */
    this.short = [];
    this.need = 0;
  }

  /** @param {ArrayLike<number>} data */
  push(data) {
    for (let i = 0; i < data.length; i++) this.byte(data[i]);
  }

  /** @param {number} b */
  byte(b) {
    if (b >= 0xF8) {
      this.emit(Uint8Array.of(b));
    } else if (b === 0xF0) {
      this.sysex = [b];
      this.need = 0;
    } else if (b === 0xF7) {
      if (this.sysex) this.emit(Uint8Array.from([...this.sysex, b]));
      this.sysex = null;
      this.need = 0;
    } else if (b >= 0x80) {
      this.sysex = null;
      this.short = [b];
      this.need = b >= 0xF0 ? [0, 1, 2, 1, 0, 0, 0, 0][b & 7] : (b & 0xE0) === 0xC0 ? 1 : 2;
      if (!this.need) this.emit(Uint8Array.of(b));
    } else if (this.sysex) {
      if (this.sysex.length < MAX_SYSEX) this.sysex.push(b);
      else this.sysex = null;
    } else if (this.need) {
      this.short.push(b);
      if (this.short.length > this.need) {
        this.emit(Uint8Array.from(this.short));
        if (this.short[0] < 0xF0) this.short.length = 1; // running status
        else this.need = 0;
      }
    }
  }
}

/** Whether this browser has Web MIDI at all. */
export const supported = () => typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;

/** Ask for MIDI with SysEx; the browser asks the person. Call it from a click.
 *  @returns {Promise<MIDIAccess>} rejects when it is refused or missing */
export async function requestAccess() {
  if (!supported()) throw new Error('This browser has no Web MIDI. Use Chrome or Edge on a computer.');
  return navigator.requestMIDIAccess({ sysex: true });
}

/**
 * The inputs and outputs there are now, and the pairs that look like one interface (the same name).
 * @param {MIDIAccess} access
 * @returns {{inputs: MIDIInput[], outputs: MIDIOutput[], pairs: {name: string, input: MIDIInput, output: MIDIOutput}[]}}
 */
export function listPorts(access) {
  const there = (p) => p.state !== 'disconnected';
  const inputs = [...access.inputs.values()].filter(there);
  const outputs = [...access.outputs.values()].filter(there);
  const free = [...inputs];
  const pairs = [];
  for (const output of outputs) {
    const i = free.findIndex((p) => p.name === output.name);
    if (i >= 0) pairs.push({ name: output.name ?? 'MIDI', input: free.splice(i, 1)[0], output });
  }
  return { inputs, outputs, pairs };
}

/**
 * Open a pair as a Port.
 * @param {MIDIInput} input from the unit's MIDI OUT @param {MIDIOutput} output to the unit's MIDI IN
 * @param {string} [name] @returns {Promise<Port>}
 */
export async function openPort(input, output, name) {
  await Promise.all([input.open(), output.open()]);
  /** @type {Port} */
  const port = { name: name ?? output.name ?? 'MIDI', send, close, onmessage: null, onclose: null };
  const parts = new Reassembler((m) => port.onmessage?.(m));
  const heard = (e) => { if (e.data) parts.push(e.data); };
  const changed = (e) => {
    if ((e.port ?? e.target)?.state !== 'disconnected') return;
    release();
    port.onclose?.();
  };
  let open = true;
  input.addEventListener('midimessage', heard);
  input.addEventListener('statechange', changed);
  output.addEventListener('statechange', changed);

  function release() {
    open = false;
    input.removeEventListener('midimessage', heard);
    input.removeEventListener('statechange', changed);
    output.removeEventListener('statechange', changed);
  }
  function send(bytes) {
    if (!open) throw new Error('The MIDI port is closed');
    output.send(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  }
  function close() {
    if (!open) return;
    release();
    input.close();
    output.close();
  }
  return port;
}
