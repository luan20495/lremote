import { join } from 'node:path';

export const ORIGIN = 'app://noidesk';
export const DIST = import.meta.dirname;
export const preload = (name: 'ui' | 'agent' | 'prompt') => join(DIST, `preload-${name}.cjs`);
export const pageUrl = (page: string, q: Record<string, string> = {}) => `${ORIGIN}/${page}.html?${new URLSearchParams(q)}`;
