import { join } from 'node:path';

/**
 * Never shown to people. It keeps the app's first name for now: servers up to 0.1.4 accept only this origin, and
 * the device key is stored under it. See "The old name" in docs/DEVELOPMENT.md.
 */
export const ORIGIN = 'app://noidesk';
export const DIST = import.meta.dirname;
export const preload = (name: 'ui' | 'agent' | 'prompt') => join(DIST, `preload-${name}.cjs`);
export const pageUrl = (page: string, q: Record<string, string> = {}) => `${ORIGIN}/${page}.html?${new URLSearchParams(q)}`;
