import { build } from 'esbuild';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

process.chdir(import.meta.dirname);
mkdirSync('dist', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'warning', legalComments: 'linked' };
const node = { ...common, platform: 'node', target: 'node24', format: 'esm', outExtension: { '.js': '.mjs' }, outdir: 'dist', external: ['electron', 'koffi'] };
await Promise.all([
  build({ ...node, entryPoints: { main: 'src/main/main.ts', selftest: 'src/main/input/selftest.ts', 'input.test': 'src/main/input/input.test.ts' } }),
  // Máy chủ nhúng, để thử trong mạng nội bộ chỉ cần cài đúng một app.
  build({
    ...node, entryPoints: { server: 'src/main/server-entry.ts' }, external: ['electron', '@electric-sql/pglite', 'pg-native', '@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, keepNames: true,
  }),
  // Preload chạy trong sandbox nên phải là CommonJS một tệp.
  build({ ...common, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' }, outdir: 'dist', external: ['electron'], entryPoints: { 'preload-ui': 'src/preload/ui.ts', 'preload-agent': 'src/preload/agent.ts', 'preload-prompt': 'src/preload/prompt.ts' } }),
  build({
    ...common, format: 'esm', target: 'chrome150', outdir: 'dist', jsx: 'automatic', minify: true,
    define: { 'process.env.NODE_ENV': '"production"', DEFAULT_SERVER: JSON.stringify(process.env.NOIDESK_SERVER ?? '') },
    entryPoints: { ui: 'src/renderer/ui.tsx', remote: 'src/renderer/remote.tsx', agent: 'src/renderer/agent.ts', consent: 'src/renderer/consent.ts', banner: 'src/renderer/banner.ts' },
  }),
]);
for (const f of ['ui', 'remote', 'agent', 'consent', 'banner']) copyFileSync(`src/renderer/${f}.html`, `dist/${f}.html`);
copyFileSync('src/renderer/style.css', 'dist/style.css');
for (const f of ['tray.png', 'tray@2x.png', 'trayTemplate.png', 'trayTemplate@2x.png', 'tray-active.png', 'tray-active@2x.png', 'icon.png']) copyFileSync(`build/${f}`, `dist/${f}`);
// Bản web đi kèm, để điện thoại và trình duyệt trong mạng mở được từ máy chủ nhúng.
rmSync('dist/web', { recursive: true, force: true });
if (existsSync('../web/dist/index.html')) cpSync('../web/dist', 'dist/web', { recursive: true });
