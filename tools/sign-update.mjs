/**
 * Writes update.json for a release: node tools/sign-update.mjs <key file> <notes file> <folder with the packages>
 * The folder holds LRemote-<version>-Setup.exe and, for the Mac, LRemote-<version>-Mac-AppleSilicon.zip. It
 * checks its own work with the app's code before it writes anything. Needs `npm run build` first. See docs/UPDATES.md.
 */
import { createDecipheriv, createPrivateKey, scryptSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { UPDATE_KEYS, isVersion, readManifest, sha256, signedBytes } from '../apps/desktop/dist/update-tools.mjs';
import { askSecret } from './ask-secret.mjs';

const stop = (text) => { console.error(text); process.exit(1); };
const [keyFile, notesFile, folder] = process.argv.slice(2);
if (!folder) stop('Cách dùng: node tools/sign-update.mjs <file khoá> <file ghi chú> <thư mục có các gói>');
const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../apps/desktop/package.json'), 'utf8'));
if (!isVersion(version)) stop(`${version} không phải số bản hợp lệ.`);

const files = {};
for (const [platform, name] of Object.entries({ 'win32-x64': `LRemote-${version}-Setup.exe`, 'darwin-arm64': `LRemote-${version}-Mac-AppleSilicon.zip`, 'darwin-x64': `LRemote-${version}-Mac-Intel.zip` })) {
  if (!existsSync(join(folder, name))) continue;
  const data = readFileSync(join(folder, name));
  if (data.subarray(0, 2).toString('latin1') !== (name.endsWith('.exe') ? 'MZ' : 'PK')) stop(`${name} không phải tệp cài hay tệp zip.`);
  files[platform] = { name, size: data.length, sha256: sha256(data) };
}
if (!Object.keys(files).length) stop(`Không thấy gói nào của bản ${version} trong thư mục này.`);

const box = JSON.parse(readFileSync(keyFile, 'utf8'));
const part = (name) => Buffer.from(box[name], 'base64url');
const key = await (async () => {
  try {
    const sealed = part('key');
    const open = createDecipheriv('aes-256-gcm', scryptSync(await askSecret('Mật khẩu của khoá: '), part('salt'), 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 }), part('iv'));
    open.setAuthTag(sealed.subarray(-16));
    return createPrivateKey({ key: Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]), format: 'der', type: 'pkcs8' });
  } catch {
    return stop('Sai mật khẩu, hoặc file khoá đã hỏng.');
  }
})();

const body = JSON.stringify({ version, date: new Date().toISOString().slice(0, 10), notes: readFileSync(notesFile, 'utf8').trim(), files });
const text = `${JSON.stringify({ body, signatures: [sign(null, signedBytes(body), key).toString('base64url')] })}\n`;
readManifest(text, [box.public]);
if (!UPDATE_KEYS.includes(box.public)) stop('Khoá này chưa có trong apps/desktop/src/main/update/keys.ts, nên không app nào nhận. Chưa ghi gì.');
writeFileSync(join(folder, 'update.json'), text);
console.log(`Đã ghi update.json cho bản ${version}: ${Object.entries(files).map(([p, f]) => `${p} (${f.name}, ${(f.size / 1e6).toFixed(1)} MB)`).join(', ')}`);
