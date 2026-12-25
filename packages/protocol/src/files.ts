import { parseObject } from './control.js';

/**
 * Files and long texts between two machines, on a data channel of their own, `files`, made by the controlled machine.
 * The two sides are alike: whoever sends picks the number of a transfer, and every message about it carries that number.
 * The bytes travel as binary messages: four bytes with the number, little-endian, then the data.
 */
export type FileMessage =
  /** Both sides, first. `files`: takes and gives files; long texts depend on the shared clipboard instead. */
  | { t: 'hello'; files: boolean }
  /** Sender. `text`: goes into the clipboard instead of a file. */
  | { t: 'offer'; id: number; name: string; size: number; text?: boolean }
  | { t: 'end'; id: number }
  /** Changed its mind, or cannot read the file any more. */
  | { t: 'stop'; id: number }
  /** Receiver. */
  | { t: 'go'; id: number }
  | { t: 'got'; id: number; n: number }
  | { t: 'done'; id: number }
  | { t: 'no'; id: number; why: FileProblem }
  /** Controlling side: let the person choose files over there, in a window that they see in the picture. */
  | { t: 'ask' }
  /** Nothing was chosen, or `why`. Otherwise the offers follow. */
  | { t: 'answer'; count: number; why?: FileProblem }
  /** Controlling side: open the folder with that file, which this side sent. */
  | { t: 'show'; id: number }
  /** Controlled side: bytes a second for files in both directions together, because the relay has a limit. null: none. */
  | { t: 'pace'; limit: number | null };

/**
 * off: the machine takes no files. space: its disk is full. relay-limit: the month's traffic through the relay does not
 * allow it. cancelled: a person stopped it. busy: a window for choosing is open already. unwanted: nobody asked for it.
 * kind: see isTrickyFile().
 */
export const FILE_PROBLEMS = ['off', 'space', 'relay-limit', 'cancelled', 'busy', 'unwanted', 'too-long', 'kind', 'failed'] as const;
export type FileProblem = (typeof FILE_PROBLEMS)[number];

/** In characters. Longer than MAX_CLIPBOARD goes over the `files` channel. */
export const MAX_LONG_TEXT = 2_000_000;
export const MAX_FILE_NAME = 255;

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 0xffffffff;
const isSize = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const problem = (v: unknown): FileProblem => (FILE_PROBLEMS.includes(v as FileProblem) ? (v as FileProblem) : 'failed');

export function parseFileMessage(raw: unknown): FileMessage | null {
  const m = parseObject(raw);
  if (!m) return null;
  const { t, id } = m;
  switch (t) {
    case 'hello':
      return { t, files: m['files'] === true };
    case 'ask':
      return { t };
    case 'answer':
      return isSize(m['count']) ? { t, count: m['count'], ...(m['why'] === undefined ? {} : { why: problem(m['why']) }) } : null;
    case 'pace':
      return m['limit'] === null || (isSize(m['limit']) && m['limit'] > 0) ? { t, limit: m['limit'] } : null;
  }
  if (!isId(id)) return null;
  switch (t) {
    case 'offer':
      return typeof m['name'] === 'string' && m['name'].length <= MAX_FILE_NAME && isSize(m['size']) ? { t, id, name: m['name'], size: m['size'], ...(m['text'] === true ? { text: true } : {}) } : null;
    case 'got':
      return isSize(m['n']) ? { t, id, n: m['n'] } : null;
    case 'no':
      return { t, id, why: problem(m['why']) };
    case 'end':
    case 'stop':
    case 'go':
    case 'done':
    case 'show':
      return { t, id };
    default:
      return null;
  }
}

/**
 * Files that a system acts on without anyone opening them, such as a shortcut whose icon is on another computer, or that
 * lead somewhere else than they say. They do not travel by themselves; in a zip file they can.
 */
const TRICKY = /^(desktop|autorun|folder)\.(ini|inf|htt)$|\.(lnk|url|website|scf|pif|library-ms|search-ms|searchconnector-ms|appref-ms|settingcontent-ms|theme|themepack|deskthemepack|webloc|inetloc|fileloc)$/i;
export const isTrickyFile = (name: string): boolean => TRICKY.test(safeFileName(name));

/** What Windows keeps for devices, whatever ending follows. */
const DEVICES = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)/i;
/** A name that is safe on Windows and on a Mac: no folder in it, nothing hidden, and it shows as what it is. */
export function safeFileName(name: string): string {
  // Controls, and marks that turn the direction of writing, which make "exe.txt" out of "txt.exe".
  // eslint-disable-next-line no-control-regex
  let s = name.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[<>:"/\\|?*]/g, '_');
  s = s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  if (DEVICES.test(s)) s = `_${s}`;
  const dot = s.lastIndexOf('.');
  const end = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
  // Most systems count 255 bytes, and a letter can take three. Room for a number in brackets and an ending while it is written.
  let body = s.slice(0, s.length - end.length);
  const bytes = (x: string) => new TextEncoder().encode(x).length;
  while (bytes(body + end) > 200) body = [...body].slice(0, -1).join('');
  return body + end || 'file';
}
