import { existsSync, readFileSync } from 'node:fs';

/** What a person may set in server.env.txt. Everything else is decided here. */
const KEYS = ['STUN_URLS', 'TURN_URLS', 'TURN_SECRET', 'CF_TURN_KEY_ID', 'CF_TURN_API_TOKEN', 'RELAY_LIMIT_GB', 'SIGNUP_CODE', 'ALLOWED_ORIGINS'];

function readSettings(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[2] && KEYS.includes(m[1]!)) out[m[1]!] = m[2];
    }
  } catch {
    // No settings file yet.
  }
  return out;
}

/** The server that runs on someone's own PC, inside the app or as a Windows service: same ports, same rules. */
export function homeServerEnv(p: { settings: string; data: string; web: string }): Record<string, string> {
  return {
    ...readSettings(p.settings), TLS: 'self', HOST: '0.0.0.0', PORT: process.env['LREMOTE_LOCAL_PORT'] ?? '8787',
    TUNNEL_PORT: process.env['LREMOTE_TUNNEL_PORT'] ?? '8788', DATA_DIR: p.data, ...(existsSync(p.web) ? { WEB_DIR: p.web } : {}),
  };
}
