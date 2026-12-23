import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvalMessage, deviceCode, findRoot, generateDeviceKey, isTrusted, KEYS, parseInput, parseViewerControl, passwordProblem,
  remapModifier, KeyMapper, SHORTCUTS, sign, SignalSigner, SignalVerifier, verify, type DeviceCert,
} from './index.js';

const ACC = 'acc';
type Dev = { id: string; key: Awaited<ReturnType<typeof generateDeviceKey>> };
const dev = async (id: string): Promise<Dev> => ({ id, key: await generateDeviceKey() });
const cert = async (d: Dev, by: Dev | null): Promise<DeviceCert> => ({
  id: d.id, publicKey: d.key.publicKey, approvedBy: by?.id ?? null,
  approvalSig: by ? await sign(by.key.privateKey, approvalMessage(ACC, d.id, d.key.publicKey)) : null,
});

test('khoá riêng không xuất ra được', async () => {
  const { privateKey } = await generateDeviceKey();
  await assert.rejects(crypto.subtle.exportKey('pkcs8', privateKey));
});

test('chữ ký hỏng hoặc khoá rác trả về false, không ném lỗi', async () => {
  const a = await generateDeviceKey();
  const s = await sign(a.privateKey, 'x');
  assert.equal(await verify(a.publicKey, 'x', s), true);
  assert.equal(await verify(a.publicKey, 'y', s), false);
  assert.equal(await verify('!!', 'x', s), false);
  assert.equal(await verify(a.publicKey, 'x', '***'), false);
});

test('mã so khớp ổn định và khác nhau giữa hai khoá', async () => {
  const [a, b] = [await generateDeviceKey(), await generateDeviceKey()];
  assert.match(await deviceCode(a.publicKey), /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal(await deviceCode(a.publicKey), await deviceCode(a.publicKey));
  assert.notEqual(await deviceCode(a.publicKey), await deviceCode(b.publicKey));
});

test('chuỗi tin cậy: thiết bị được duyệt nhiều tầng thì tin', async () => {
  const [a, b, c] = [await dev('a'), await dev('b'), await dev('c')];
  const certs = [await cert(a, null), await cert(b, a), await cert(c, b)];
  const root = { a: a.key.publicKey };
  assert.equal(await isTrusted(ACC, 'c', certs, root), true);
  assert.equal(await isTrusted(ACC, 'a', certs, { ...root, c: c.key.publicKey }), true);
  assert.equal((await findRoot(ACC, 'c', certs))?.id, 'a');
});

test('chuỗi tin cậy: máy chủ bị chiếm không chèn được thiết bị lạ', async () => {
  const [a, b, evil] = [await dev('a'), await dev('b'), await dev('evil')];
  const real = [await cert(a, null), await cert(b, a)];
  const root = { a: a.key.publicKey };
  // Không có chữ ký.
  assert.equal(await isTrusted(ACC, 'evil', [...real, await cert(evil, null)], root), false);
  // Tự ký rồi khai là do a duyệt.
  const forged: DeviceCert = { ...(await cert(evil, evil)), approvedBy: 'a' };
  assert.equal(await isTrusted(ACC, 'evil', [...real, forged], root), false);
  // Tráo khoá của b đã được duyệt.
  const swapped = real.map((c) => (c.id === 'b' ? { ...c, publicKey: evil.key.publicKey } : c));
  assert.equal(await isTrusted(ACC, 'b', swapped, root), false);
  // Tráo khoá của chính thiết bị gốc đã ghim.
  const swappedRoot = [{ ...real[0]!, publicKey: evil.key.publicKey }, await cert(b, evil)];
  assert.equal(await isTrusted(ACC, 'b', swappedRoot, root), false);
  // Vòng lặp duyệt lẫn nhau.
  const loop = [{ ...(await cert(b, evil)) }, { ...(await cert(evil, b)) }];
  assert.equal(await isTrusted(ACC, 'b', loop, root), false);
  // Chữ ký của tài khoản khác.
  assert.equal(await isTrusted('khac', 'b', real, root), false);
});

test('thiết bị bị thu hồi thì không tin nữa', async () => {
  const [a, b] = [await dev('a'), await dev('b')];
  const certs = [await cert(a, null), await cert(b, a)];
  assert.equal(await isTrusted(ACC, 'b', certs, { a: a.key.publicKey }, new Set(['b'])), false);
});

test('tin bắt tay: sửa nội dung, phát lại, sai phiên, sai người nhận đều bị từ chối', async () => {
  const [a, b] = [await generateDeviceKey(), await generateDeviceKey()];
  const m = await new SignalSigner(a.privateKey, 's1', 'a', 'b').seal({ kind: 'offer', sdp: 'fingerprint:AA' });
  const v = () => new SignalVerifier(a.publicKey, 's1', 'a', 'b');
  const ok = v();
  assert.deepEqual(await ok.open(m.body, m.sig), { kind: 'offer', sdp: 'fingerprint:AA' });
  await assert.rejects(ok.open(m.body, m.sig), /phát lại/);
  await assert.rejects(v().open(m.body.replace('AA', 'BB'), m.sig), /Chữ ký/);
  await assert.rejects(new SignalVerifier(b.publicKey, 's1', 'a', 'b').open(m.body, m.sig), /Chữ ký/);
  await assert.rejects(new SignalVerifier(a.publicKey, 's2', 'a', 'b').open(m.body, m.sig), /không thuộc/);
  await assert.rejects(new SignalVerifier(a.publicKey, 's1', 'a', 'c').open(m.body, m.sig), /không thuộc/);
});

test('parseInput nhận sự kiện đúng và chặn dữ liệu xấu', () => {
  const p = (v: unknown) => parseInput(JSON.stringify(v));
  assert.deepEqual(p({ t: 'm', n: 1, x: 0.5, y: 1 }), { t: 'm', n: 1, x: 0.5, y: 1 });
  assert.deepEqual(p({ t: 'k', n: 2, c: 'KeyA', d: true, extra: 1 }), { t: 'k', n: 2, c: 'KeyA', d: true });
  for (const bad of [
    { t: 'm', n: 1, x: 1.1, y: 0 }, { t: 'm', x: 0, y: 0 }, { t: 'b', n: 1, b: 7, d: true, x: 0, y: 0 },
    { t: 'k', n: 1, c: 'constructor', d: true }, { t: 'k', n: 1, c: 'Power', d: true },
    { t: 'x', n: 1, s: 'a'.repeat(1001) }, { t: 'w', n: 1, dx: 1e9, dy: 0 }, { t: 'zzz', n: 1 }, [], null,
  ]) assert.equal(p(bad), null, JSON.stringify(bad));
  assert.equal(parseInput('{'), null);
  assert.equal(parseInput(new ArrayBuffer(4)), null);
});

test('bảng phím không có mã trùng trong từng hệ điều hành', () => {
  for (const os of ['mac', 'win', 'x11'] as const) {
    const codes = Object.values(KEYS).map((v) => v[os]);
    assert.equal(new Set(codes).size, codes.length, os);
  }
});

test('đổi Cmd và Ctrl giữa Mac và Windows', () => {
  assert.equal(remapModifier('MetaLeft', true, false), 'ControlLeft');
  assert.equal(remapModifier('ControlLeft', false, true), 'MetaLeft');
  assert.equal(remapModifier('ControlLeft', false, false), 'ControlLeft');
  assert.equal(remapModifier('KeyC', true, false), 'KeyC');
});

test('parseViewerControl', () => {
  assert.deepEqual(parseViewerControl('{"t":"quality","mode":"sharp"}'), { t: 'quality', mode: 'sharp' });
  assert.equal(parseViewerControl('{"t":"quality","mode":"x"}'), null);
  assert.equal(parseViewerControl(JSON.stringify({ t: 'clip', text: 'a'.repeat(200_001) })), null);
});

test('mật khẩu mới: từ 6 ký tự, chặn loại ai cũng đoán', () => {
  for (const bad of ['', 'ab12x', '123456', '654321', '1234567890', '111111', 'ababab', 'Password', 'qwerty', 'MatKhau123', 'abcdef', 'x'.repeat(201)]) assert.ok(passwordProblem(bad), bad);
  for (const ok of ['meo9ka', 'Xe-hoi', '204961', 'bánhmì', 'mat khau rat dai']) assert.equal(passwordProblem(ok), null, ok);
});

test('phím tắt đưa thành nút đều gửi được', () => {
  for (const os of ['mac', 'windows'] as const) for (const s of SHORTCUTS[os]) for (const c of s.codes) assert.ok(KEYS[c], `${os} ${s.label} ${c}`);
});

test('đổi ứng dụng giữa hai hệ: Alt+Tab thành ⌘Tab và ngược lại', () => {
  const run = (viewerIsMac: boolean, hostIsMac: boolean, keys: string) => {
    const m = new KeyMapper();
    return keys.split(' ').flatMap((k) => m.map(k.slice(1), k[0] === '+', viewerIsMac, hostIsMac)).map((k) => (k.down ? '+' : '-') + k.code).join(' ');
  };
  assert.equal(run(false, true, '+AltLeft +Tab -Tab +Tab -Tab -AltLeft'), '+AltLeft -AltLeft +MetaLeft +Tab -Tab +Tab -Tab -MetaLeft');
  assert.equal(run(true, false, '+MetaLeft +Tab -Tab -MetaLeft'), '+ControlLeft -ControlLeft +AltLeft +Tab -Tab -AltLeft');
  assert.equal(run(false, true, '+AltLeft +KeyA -KeyA -AltLeft +ControlLeft +KeyC -KeyC -ControlLeft'), '+AltLeft +KeyA -KeyA -AltLeft +MetaLeft +KeyC -KeyC -MetaLeft');
  assert.equal(run(false, false, '+AltLeft +Tab -Tab -AltLeft'), '+AltLeft +Tab -Tab -AltLeft');
});
