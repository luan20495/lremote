import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
await build({ entryPoints: ['src/sim.ts', 'src/viewer.ts'], bundle: true, format: 'esm', outdir: 'dist', target: 'chrome140', sourcemap: 'inline' });
await build({ entryPoints: { main: 'src/main.ts' }, bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, outdir: 'dist', external: ['electron'] });
for (const f of ['sim.html', 'viewer.html']) copyFileSync(`src/${f}`, `dist/${f}`);
