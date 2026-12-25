import { existsSync, readFileSync } from 'node:fs';

/** What a person may set in server.env.txt. Everything else is decided here. */
const KEYS = ['STUN_URLS', 'TURN_URLS', 'TURN_SECRET', 'CF_TURN_KEY_ID', 'CF_TURN_API_TOKEN', 'RELAY_LIMIT_GB', 'SIGNUP_CODE', 'ACCESS_TEAM', 'ACCESS_AUD', 'ALLOWED_ORIGINS'];

/** `unread`: lines that a person may believe to count, by number. Never their text, which may hold a secret. */
export function parseSettings(text: string): { values: Record<string, string>; unread: { line: number; why: 'hash' | 'unknown' }[] } {
  const values: Record<string, string> = {};
  const unread: { line: number; why: 'hash' | 'unknown' }[] = [];
  for (const [i, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && KEYS.includes(m[1]!)) {
      if (m[2]) values[m[1]!] = m[2];
    } else if (/^\s*#\s*ACCESS_\w+\s*=\s*\S/.test(line)) unread.push({ line: i + 1, why: 'hash' });
    else if (line.trim() && !/^\s*#/.test(line)) unread.push({ line: i + 1, why: 'unknown' });
  }
  return { values, unread };
}
export function readSettings(file: string): ReturnType<typeof parseSettings> {
  try {
    return parseSettings(readFileSync(file, 'utf8'));
  } catch {
    // No settings file yet.
    return { values: {}, unread: [] };
  }
}

/** The server that runs on someone's own PC, inside the app or as a Windows service: same ports, same rules. */
export function homeServerEnv(p: { settings: string; data: string; web: string }): Record<string, string> {
  return {
    ...readSettings(p.settings).values, TLS: 'self', HOST: '0.0.0.0', PORT: process.env['LREMOTE_LOCAL_PORT'] ?? '8787',
    TUNNEL_PORT: process.env['LREMOTE_TUNNEL_PORT'] ?? '8788', DATA_DIR: p.data, ...(existsSync(p.web) ? { WEB_DIR: p.web } : {}),
  };
}
