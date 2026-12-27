/** What went over the MIDI line, each message in words, for the kit's Log. No I/O. @module midilog */
import type { Meaning } from 'jtx-panel-kit/core/log';
import { type Kit, DRUM_NOTES, DUO_PROGRAM, PICKS, PROGRAMS, VOICES, noteName, paramByCC } from './params';
import { isDump, isIdentity } from './stock';
import { isReply, parse } from './wire';

/** what the unit is set to */
export interface Context {
  ch303: number;
  drum: number;
  program: number;
  kit: Kit | null;
}

const SPACES = ['RAM', 'code', 'EEPROM', 'DSP'];
const REQUESTS = { 0: 'ping', 1: 'read', 2: 'write', 3: 'call', 5: 'load from EEPROM', 6: 'note', 8: 'reload the program', 9: 'DSP program: begin', 10: 'DSP program: words', 11: 'DSP program: end' };
const REAL_TIME = { 0xF8: 'Clock', 0xFA: 'Start', 0xFB: 'Continue', 0xFC: 'Stop', 0xFE: 'Active sensing', 0xFF: 'System reset' };

export const hex = (bytes: ArrayLike<number>) => Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

const at = (space: number, address: number) => `${SPACES[space] ?? `space ${space}`} ${space === 3 ? `c(${(address >> 2).toString(16).padStart(2, '0')})` : address.toString(16).toUpperCase().padStart(3, '0')}`;
const isRequest = (m: ArrayLike<number>) => m.length >= 9 && m[0] === 0xF0 && m[1] === 0 && m[2] === 0x20 && m[3] === 0x32 && m[5] === 7 && m[6] === 0x48;

/** Traffic in bulk, which would push everything else out: the page's reads of the unit's memory, many a second, and the blocks of a transfer
 *  (a DSP program, setups), with their answers. */
export function isBulk(m: ArrayLike<number>) {
  const reply = isReply(m);
  if (!reply && !isRequest(m)) return false;
  const op = m[7] & (reply ? 0x3F : 0x7F);
  return op === 1 || op === 10 || (op === 2 && m[8] === 2 && (m[9] | m[10] << 7 | m[11] << 14) < 0x3E8);
}
function sysex(m: ArrayLike<number>) {
  if (isRequest(m)) {
    const op = m[7];
    const address = m[9] | m[10] << 7 | m[11] << 14;
    if (op === 2 && m[8] === 0 && address === 0x22) return 'Monitor: press a key of the panel';
    if (op === 2 && m[8] === 0 && address === 0x54) return `Monitor: turn the wheel by ${((m[13] | (m[12] & 1) << 7) ^ 0x80) - 0x80}`;
    const what = REQUESTS[(op as keyof typeof REQUESTS)] ?? `op ${op}`;
    if (op === 1 && m.length >= 14) return `Monitor: read ${m[12]} from ${at(m[8], address)}`;
    if (op === 2 && m.length >= 15) {
      return `Monitor: write ${hex(Array.from(m).slice(13, -1).map((b, i) => b | (m[12] >> i & 1) << 7))} to ${at(m[8], address)}`;
    }
    return `Monitor: ${what}${op === 10 ? ` ${m[8]}` : ''}`;
  }
  const r = parse(m);
  if (m.length === 8 && m[1] === 0 && m[2] === 0x20 && m[3] === 0x32 && m[6] === 0x40) return 'Original firmware: who is there?';
  if (m.length === 8 && m[1] === 0 && m[2] === 0x20 && m[3] === 0x32 && m[6] === 0x4F) return 'Original firmware: send the memory';
  if (isIdentity(m)) return 'Original firmware: here';
  if (isDump(m)) return `Original firmware: memory dump, ${m.length} bytes`;
  if (!r) return isReply(m) ? `Monitor: answer ${m[7] & 0x3F}` : 'Unknown SysEx';
  switch (r.op) {
    case 'ping': return `Monitor: firmware ${r.version} build ${r.build}, flags ${r.flags}`;
    case 'peek': return `Monitor: ${at(r.space, r.addr)} holds ${hex(r.data)}`;
    case 'poke': return `Monitor: written to ${at(r.space, r.addr)}`;
    case 'refused': return `Monitor: refused (${r.refused})`;
    default: return `Monitor: ${r.op} done`;
  }
}

/** A message in words. */
export function describe(m: ArrayLike<number>, { ch303, drum, program, kit }: Context): string {
  const status = m[0];
  if (status === 0xF0) return sysex(m);
  if (status >= 0xF0) return REAL_TIME[(status as keyof typeof REAL_TIME)] ?? 'Unknown system message';
  const channel = (status & 15) + 1;
  const drums = channel === drum && !!PROGRAMS[program]?.kit;
  const part = drums ? 'drums' : channel === ch303 ? '303' : '';
  const head = `Ch ${channel}${part && ` (${part})`}: `;
  const left = part === '303' && program === DUO_PROGRAM;
  switch (status >> 4) {
    case 8: case 9: {
      const theirs = drums ? kit : left ? '808l' : null;
      const voice = theirs && Object.keys(VOICES).find((v) => DRUM_NOTES[theirs]?.[v]?.includes(m[1]));
      const on = status >> 4 === 9 && m[2] > 0;
      return `${head}note ${on ? 'on' : 'off'} ${noteName(m[1])}${voice ? `, ${VOICES[voice].toLowerCase()}` : ''}${on ? `, velocity ${m[2]}` : ''}`;
    }
    case 11: {
      const p = part ? paramByCC(drums ? 'drum' : '303', m[1], drums ? kit : left && m[1] >= 20 && m[1] < 60 ? '808l' : null) : undefined;
      const name = p && (p.voice ? `${p.group}, ${p.label.toLowerCase()}` : p.group === p.label ? p.label : `${p.group}, ${p.label.toLowerCase()}`);
      const value = p && p.kind !== 'action' ? p.format(m[2]) : '';
      return `${head}CC ${m[1]} = ${m[2]}${name ? `  ${name}${value && value !== String(m[2]) ? `: ${value}` : ''}` : ''}`;
    }
    case 12: {
      const p = [...PROGRAMS, ...PICKS].find((x) => x.number === m[1]);
      return `${head}program ${m[1]}${p && part !== 'drums' ? `  ${p.name}` : ''}`;
    }
    case 10: return `${head}key pressure ${noteName(m[1])} = ${m[2]}`;
    case 13: return `${head}channel pressure ${m[1]}`;
    default: return `${head}pitch bend ${(m[2] << 7 | m[1]) - 8192}`;
  }
}

/** A message for the kit's Log. The bulk counts as polling there: it is left out and counted, unless the owner wants to see all of it. */
export const meaning = (m: ArrayLike<number>, context: Context): Meaning => ({ text: describe(m, context), poll: isBulk(m) });
/** The bytes that the log keeps; older messages go. */
export const LOG_BYTES = 2048;
