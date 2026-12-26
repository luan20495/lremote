import { APP_NAME } from '@lremote/protocol';
import { build } from 'esbuild';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'warning', legalComments: 'linked' };
const node = { ...common, platform: 'node', target: 'node24', format: 'esm', outExtension: { '.js': '.mjs' }, outdir: 'dist', external: ['electron', 'koffi'] };
// Passwords are hashed in a worker thread. Its code goes into the server as text, because a worker cannot start from a file in the app's archive.
const hashWorker = (await build({ bundle: true, write: false, minify: true, platform: 'node', target: 'node24', format: 'cjs', logLevel: 'warning', entryPoints: ['../server/src/hash-worker.ts'] })).outputFiles[0].text;
await Promise.all([
  // For tools/sign-update.mjs and e2e/net, so that they and the app agree on the formats.
  build({ ...node, entryPoints: { 'update-tools': 'src/main/update/tools.ts', 'door-tools': 'src/main/door/door.ts' } }),
  build({ ...node, entryPoints: { main: 'src/main/main.ts', 'input-process': 'src/main/input-process.ts', 'cursor-process': 'src/main/cursor-process.ts', 'mac-keys-process': 'src/main/mac-keys-process.ts', selftest: 'src/main/input/selftest.ts', 'input.test': 'src/main/input/input.test.ts', 'file-store.test': 'src/main/file-store.test.ts', 'server-env.test': 'src/main/server-env.test.ts', 'update.test': 'src/main/update/update.test.ts', 'small.test': 'src/main/small.test.ts', 'door.test': 'src/main/door/door.test.ts' } }),
  // The embedded server, so trying it on a local network takes a single app.
  build({
    ...node, entryPoints: { server: 'src/main/server-entry.ts', service: 'src/main/service-entry.ts' }, external: ['electron', '@electric-sql/pglite', 'pg-native', '@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator'],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, keepNames: true, define: { HASH_WORKER: JSON.stringify(hashWorker) },
  }),
  // Preload scripts run in the sandbox, so they must be single-file CommonJS.
  build({ ...common, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' }, outdir: 'dist', external: ['electron'], entryPoints: { 'preload-ui': 'src/preload/ui.ts', 'preload-agent': 'src/preload/agent.ts', 'preload-prompt': 'src/preload/prompt.ts' } }),
  build({
    ...common, format: 'esm', splitting: true, chunkNames: 'part-[hash]', target: 'chrome150', outdir: 'dist', jsx: 'automatic', minify: true,
    define: { 'process.env.NODE_ENV': '"production"', DEFAULT_SERVER: JSON.stringify(process.env.LREMOTE_SERVER ?? '') },
    entryPoints: { ui: 'src/renderer/ui.tsx', remote: 'src/renderer/remote.tsx', agent: 'src/renderer/agent.ts', consent: 'src/renderer/consent.ts', banner: 'src/renderer/banner.ts' },
  }),
]);
for (const f of ['ui', 'remote', 'agent', 'consent', 'banner']) writeFileSync(`dist/${f}.html`, readFileSync(`src/renderer/${f}.html`, 'utf8').replace('%APP_NAME%', APP_NAME));
copyFileSync('src/renderer/style.css', 'dist/style.css');
copyFileSync('../../brand/icon-rounded.svg', 'dist/logo.svg');
for (const f of ['tray.png', 'tray@2x.png', 'trayTemplate.png', 'trayTemplate@2x.png', 'tray-active.png', 'tray-active@2x.png', 'icon.png']) copyFileSync(`build/${f}`, `dist/${f}`);
// The bundled web app, so phones and browsers on the network can load it from the embedded server.
rmSync('dist/web', { recursive: true, force: true });
if (existsSync('../web/dist/index.html')) cpSync('../web/dist', 'dist/web', { recursive: true });
