import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvalMessage, deviceCode, findRoot, generateDeviceKey, isTrusted, KEYS, parseInput, parseViewerControl, passwordProblem,
  remapModifier, KeyMapper, SHORTCUTS, sign, signalMessage, SignalSigner, SignalVerifier, verify, GuardedInput, GuardTwin, packInput, vouchFor, parseFileMessage, isTrickyFile, safeFileName, checkPasskey, parsePasskey, passkeyMessage, whoChallenge, toBase64Url, type DeviceCert, type InputEvent, type Passkey,
} from './index.js';

const ACC = 'acc';
type Dev = { id: string; key: Awaited<ReturnType<typeof generateDeviceKey>> };
const dev = async (id: string): Promise<Dev> => ({ id, key: await generateDeviceKey() });
const cert = async (d: Dev, by: Dev | null): Promise<DeviceCert> => ({
  id: d.id, publicKey: d.key.publicKey, approvedBy: by?.id ?? null,
  approvalSig: by ? await sign(by.key.privateKey, approvalMessage(ACC, d.id, d.key.publicKey)) : null,
});

test('the private key cannot be exported', async () => {
  const { privateKey } = await generateDeviceKey();
  await assert.rejects(crypto.subtle.exportKey('pkcs8', privateKey));
});

test('a broken signature or junk key returns false instead of throwing', async () => {
  const a = await generateDeviceKey();
  const s = await sign(a.privateKey, 'x');
  assert.equal(await verify(a.publicKey, 'x', s), true);
  assert.equal(await verify(a.publicKey, 'y', s), false);
  assert.equal(await verify('!!', 'x', s), false);
  assert.equal(await verify(a.publicKey, 'x', '***'), false);
});

test('the comparison code is stable and differs between keys', async () => {
  const [a, b] = [await generateDeviceKey(), await generateDeviceKey()];
  assert.match(await deviceCode(a.publicKey), /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal(await deviceCode(a.publicKey), await deviceCode(a.publicKey));
  assert.notEqual(await deviceCode(a.publicKey), await deviceCode(b.publicKey));
});

test('trust chain: a device approved through several levels is trusted', async () => {
  const [a, b, c] = [await dev('a'), await dev('b'), await dev('c')];
  const certs = [await cert(a, null), await cert(b, a), await cert(c, b)];
  const root = { a: a.key.publicKey };
  assert.equal(await isTrusted(ACC, 'c', certs, root), true);
  assert.equal(await isTrusted(ACC, 'a', certs, { ...root, c: c.key.publicKey }), true);
  assert.equal((await findRoot(ACC, 'c', certs))?.id, 'a');
});

test('trust chain: a compromised server cannot insert a strange device', async () => {
  const [a, b, evil] = [await dev('a'), await dev('b'), await dev('evil')];
  const real = [await cert(a, null), await cert(b, a)];
  const root = { a: a.key.publicKey };
  // No signature.
  assert.equal(await isTrusted(ACC, 'evil', [...real, await cert(evil, null)], root), false);
  // Signs itself, then claims that a approved it.
  const forged: DeviceCert = { ...(await cert(evil, evil)), approvedBy: 'a' };
  assert.equal(await isTrusted(ACC, 'evil', [...real, forged], root), false);
  // Swaps the key of b, which was approved.
  const swapped = real.map((c) => (c.id === 'b' ? { ...c, publicKey: evil.key.publicKey } : c));
  assert.equal(await isTrusted(ACC, 'b', swapped, root), false);
  // Swaps the key of the pinned root device itself.
  const swappedRoot = [{ ...real[0]!, publicKey: evil.key.publicKey }, await cert(b, evil)];
  assert.equal(await isTrusted(ACC, 'b', swappedRoot, root), false);
  // Two devices approving each other in a loop.
  const loop = [{ ...(await cert(b, evil)) }, { ...(await cert(evil, b)) }];
  assert.equal(await isTrusted(ACC, 'b', loop, root), false);
  // A signature that belongs to another account.
  assert.equal(await isTrusted('khac', 'b', real, root), false);
});

test('a revoked device is no longer trusted', async () => {
  const [a, b] = [await dev('a'), await dev('b')];
  const certs = [await cert(a, null), await cert(b, a)];
  assert.equal(await isTrusted(ACC, 'b', certs, { a: a.key.publicKey }, new Set(['b'])), false);
});

test('handshake: altered, replayed, wrong-session and wrong-recipient messages are rejected', async () => {
  const [a, b] = [await generateDeviceKey(), await generateDeviceKey()];
  const m = await new SignalSigner(a.privateKey, 's1', 'a', 'b').seal({ kind: 'offer', sdp: 'fingerprint:AA' });
  const v = () => new SignalVerifier(a.publicKey, 's1', 'a', 'b');
  const ok = v();
  assert.deepEqual(await ok.open(m.body, m.sig), { kind: 'offer', sdp: 'fingerprint:AA' });
  await assert.rejects(ok.open(m.body, m.sig), /replayed/);
  await assert.rejects(v().open(m.body.replace('AA', 'BB'), m.sig), /bad handshake signature/);
  await assert.rejects(new SignalVerifier(b.publicKey, 's1', 'a', 'b').open(m.body, m.sig), /bad handshake signature/);
  await assert.rejects(new SignalVerifier(a.publicKey, 's2', 'a', 'b').open(m.body, m.sig), /does not belong/);
  await assert.rejects(new SignalVerifier(a.publicKey, 's1', 'a', 'c').open(m.body, m.sig), /does not belong/);
});

test('parseInput accepts valid events and blocks bad data', () => {
  const p = (v: unknown) => parseInput(JSON.stringify(v));
  assert.deepEqual(p({ t: 'm', n: 1, x: 0.5, y: 1 }), { t: 'm', n: 1, x: 0.5, y: 1 });
  assert.deepEqual(p({ t: 'k', n: 2, c: 'KeyA', d: true, extra: 1 }), { t: 'k', n: 2, c: 'KeyA', d: true });
  assert.deepEqual(p({ t: 'b', n: 3, b: 4, d: true, x: 0, y: 0 }), { t: 'b', n: 3, b: 4, d: true, x: 0, y: 0 });
  assert.deepEqual(p({ t: 'w', n: 4, dx: 0, dy: 100, s: true }), { t: 'w', n: 4, dx: 0, dy: 100, s: true });
  assert.deepEqual(p({ t: 'w', n: 4, dx: 0, dy: 100, s: 'x' }), { t: 'w', n: 4, dx: 0, dy: 100 });
  assert.deepEqual(p({ t: 'z', n: 5, d: -3.5 }), { t: 'z', n: 5, d: -3.5 });
  for (const bad of [
    { t: 'z', n: 1, d: 1e9 }, { t: 'm', n: 1, x: 1.1, y: 0 }, { t: 'm', x: 0, y: 0 }, { t: 'b', n: 1, b: 7, d: true, x: 0, y: 0 },
    { t: 'k', n: 1, c: 'constructor', d: true }, { t: 'k', n: 1, c: 'Power', d: true },
    { t: 'x', n: 1, s: 'a'.repeat(1001) }, { t: 'w', n: 1, dx: 1e9, dy: 0 }, { t: 'zzz', n: 1 }, [], null,
  ]) assert.equal(p(bad), null, JSON.stringify(bad));
  assert.equal(parseInput('{'), null);
  assert.equal(parseInput(new ArrayBuffer(4)), null);
});

test('the key table has no duplicate codes within a system', () => {
  for (const os of ['mac', 'win', 'x11'] as const) {
    // PC keys without a Mac counterpart share a code with the key in their place, F13 to F15.
    const codes = Object.entries(KEYS).filter(([name, v]) => v[os] >= 0 && !(os === 'mac' && ['PrintScreen', 'ScrollLock', 'Pause'].includes(name))).map(([, v]) => v[os]);
    assert.equal(new Set(codes).size, codes.length, os);
  }
});

test('swaps Cmd and Ctrl between Mac and Windows', () => {
  assert.equal(remapModifier('MetaLeft', true, false), 'ControlLeft');
  assert.equal(remapModifier('ControlLeft', false, true), 'MetaLeft');
  assert.equal(remapModifier('ControlLeft', false, false), 'ControlLeft');
  assert.equal(remapModifier('KeyC', true, false), 'KeyC');
});

test('parseViewerControl', () => {
  assert.deepEqual(parseViewerControl('{"t":"quality","mode":"sharp"}'), { t: 'quality', mode: 'sharp' });
  assert.equal(parseViewerControl('{"t":"quality","mode":"x"}'), null);
  assert.deepEqual(parseViewerControl('{"t":"view","hz":144,"cursor":true,"new":1}'), { t: 'view', hz: 144, cursor: true });
  assert.deepEqual(parseViewerControl('{"t":"view","hz":"fast"}'), { t: 'view' });
  assert.deepEqual(parseViewerControl('{"t":"view","relay":true}'), { t: 'view', relay: true });
  assert.equal(parseViewerControl(JSON.stringify({ t: 'clip', text: 'a'.repeat(200_001) })), null);
});

test('new passwords: 6 characters or more, easy guesses refused', () => {
  for (const bad of ['', 'ab12x', '123456', '654321', '1234567890', '111111', 'ababab', 'Password', 'qwerty', 'MatKhau123', 'abcdef', 'x'.repeat(201)]) assert.ok(passwordProblem(bad), bad);
  for (const ok of ['cat9ka', 'Cab-in', '204961', 'bánhmì', 'a rather long one']) assert.equal(passwordProblem(ok), null, ok);
});

test('every shortcut button can be sent', () => {
  for (const os of ['mac', 'windows'] as const) for (const s of SHORTCUTS[os]) for (const c of s.codes) assert.ok(KEYS[c], `${os} ${s.label} ${c}`);
});

test('switching apps across systems: Alt+Tab becomes Cmd+Tab and back', () => {
  const run = (viewerIsMac: boolean, hostIsMac: boolean, keys: string) => {
    const m = new KeyMapper();
    return keys.split(' ').flatMap((k) => m.map(k.slice(1), k[0] === '+', viewerIsMac, hostIsMac)).map((k) => (k.down ? '+' : '-') + k.code).join(' ');
  };
  assert.equal(run(false, true, '+AltLeft +Tab -Tab +Tab -Tab -AltLeft'), '+AltLeft -AltLeft +MetaLeft +Tab -Tab +Tab -Tab -MetaLeft');
  assert.equal(run(true, false, '+MetaLeft +Tab -Tab -MetaLeft'), '+ControlLeft -ControlLeft +AltLeft +Tab -Tab -AltLeft');
  assert.equal(run(false, true, '+AltLeft +KeyA -KeyA -AltLeft +ControlLeft +KeyC -KeyC -ControlLeft'), '+AltLeft +KeyA -KeyA -AltLeft +MetaLeft +KeyC -KeyC -MetaLeft');
  assert.equal(run(false, false, '+AltLeft +Tab -Tab -AltLeft'), '+AltLeft +Tab -Tab -AltLeft');
});

test('a device keeps its code across versions, so old and new apps show the same one', async () => {
  assert.equal(await deviceCode('BExampleKeyForTheCodeTest_0123456789'), 'GCVY-3XWK-RDVB');
});

test('approvals and handshakes signed under either name are accepted, other names are not', async () => {
  const [root, a, b, c] = [await dev('root'), await dev('a'), await dev('b'), await dev('c')];
  const under = async (d: Dev, by: Dev, name: string): Promise<DeviceCert> => ({
    ...(await cert(d, by)), approvalSig: await sign(by.key.privateKey, approvalMessage(ACC, d.id, d.key.publicKey, name as 'lremote')),
  });
  const certs = [await cert(root, null), await under(a, root, 'noidesk'), await under(b, a, 'lremote'), await under(c, a, 'other')];
  const anchors = { root: root.key.publicKey };
  assert.equal(await isTrusted(ACC, 'b', certs, anchors), true);
  assert.equal(await isTrusted(ACC, 'c', certs, anchors), false);
  assert.equal((await findRoot(ACC, 'b', certs))?.id, 'root');
  const { body } = await new SignalSigner(a.key.privateKey, 's', 'a', 'b').seal({ kind: 'request', name: 'A' });
  const open = () => new SignalVerifier(a.key.publicKey, 's', 'a', 'b');
  for (const name of ['lremote', 'noidesk'] as const) assert.equal((await open().open(body, await sign(a.key.privateKey, signalMessage(body, name)))).kind, 'request');
  await assert.rejects(open().open(body, await sign(a.key.privateKey, `other-signal-v1\n${body}`)));
});

test('guarded input: only a listed device with its own key, for this machine and this connection, is accepted', async () => {
  const [pc, mac, other] = await Promise.all([generateDeviceKey(), generateDeviceKey(), generateDeviceKey()]);
  const helper = () => GuardTwin.create(pc.publicKey, [mac.publicKey]);
  const one = await helper();
  const good = await GuardedInput.create(mac.privateKey, pc.publicKey, one.helperKey);
  assert.equal(await one.accept(other.publicKey, good.grant), false, 'not listed');
  assert.equal(await one.accept(mac.publicKey, (await GuardedInput.create(other.privateKey, pc.publicKey, one.helperKey)).grant), false, 'signed by another device');
  assert.equal(await one.accept(mac.publicKey, (await GuardedInput.create(mac.privateKey, other.publicKey, one.helperKey)).grant), false, 'meant for another machine');
  assert.equal(await (await helper()).accept(mac.publicKey, good.grant), false, 'meant for another connection');
  const move = await good.seal({ t: 'm', n: 7, x: 0.5, y: 1 });
  assert.equal(await one.open(move!), null, 'nothing before the grant');
  assert.equal(await one.accept(mac.publicKey, good.grant), true);
  assert.deepEqual(await one.open(move!), { n: 7, event: new Uint8Array([109, 0, 128, 255, 255]) });
  const bent = new Uint8Array(move!.slice(0));
  bent[0] = 8;
  assert.equal(await one.open(bent.buffer), null, 'the number is protected too');
});

test('guarded input: a device that one on the list approved is accepted too, but not one that only this machine approved', async () => {
  const [pc, mac, phone, tablet, thief] = [await generateDeviceKey(), await generateDeviceKey(), await generateDeviceKey(), await generateDeviceKey(), await generateDeviceKey()];
  const cert = async (id: string, key: { publicKey: string }, by: string | null, signer: { privateKey: CryptoKey } | null, account = 'acc'): Promise<DeviceCert> => ({ id, publicKey: key.publicKey, approvedBy: by, approvalSig: signer && (await sign(signer.privateKey, approvalMessage(account, id, key.publicKey))) });
  const [PC, MAC, PHONE, TABLET] = [await cert('pc', pc, null, null), await cert('mac', mac, 'pc', pc), await cert('phone', phone, 'mac', mac), await cert('tablet', tablet, 'phone', phone)];
  const certs = [PC, MAC, PHONE, TABLET];
  const attempt = async (device: { privateKey: CryptoKey; publicKey: string }, vouch: string | null) => {
    const h = await GuardTwin.create(pc.publicKey, [mac.publicKey]);
    if (vouch) await h.vouch(vouch);
    return h.accept(device.publicKey, (await GuardedInput.create(device.privateKey, pc.publicKey, h.helperKey)).grant);
  };
  const way = (id: string, all = certs, listed = [mac.publicKey]) => vouchFor('acc', id, all, listed, pc.publicKey);
  assert.equal(way('mac'), null, 'on the list already');
  assert.equal(await attempt(phone, way('phone')), true);
  assert.equal(way('tablet'), null, 'only a device on the list itself brings one in');
  assert.equal(await attempt(tablet, ['acc', mac.publicKey, 'phone', phone.publicKey, PHONE.approvalSig, 'tablet', tablet.publicKey, TABLET.approvalSig].join('\n')), false, 'said by force');
  assert.equal(vouchFor('acc', 'phone', [PC, { ...MAC, status: 'revoked' }, { ...PHONE, status: 'approved' }], [mac.publicKey], pc.publicKey), null, 'by a device that was taken out');
  assert.equal(await attempt(phone, null), false);
  assert.equal(await attempt(thief, way('phone')), false, 'somebody else with those approvals');
  assert.equal(way('phone', [PC, MAC, await cert('phone', phone, 'pc', pc)]), null, 'approved on the machine itself');
  // The same said by force: a program on the machine signs with the key of the machine.
  assert.equal(await attempt(thief, ['acc', pc.publicKey, 'x', thief.publicKey, (await cert('x', thief, 'pc', pc)).approvalSig].join('\n')), false);
  assert.equal(await attempt(thief, ['acc', mac.publicKey, 'pc', pc.publicKey, (await cert('pc', pc, 'mac', mac)).approvalSig, 'x', thief.publicKey, (await cert('x', thief, 'pc', pc)).approvalSig].join('\n')), false, 'with the machine as a link');
  assert.equal(await attempt(thief, way('x', [PC, MAC, await cert('x', thief, 'mac', thief)])), false, 'a made-up approval');
  assert.equal(await attempt(phone, way('phone', [PC, MAC, await cert('phone', phone, 'mac', mac, 'other')])), false, 'an approval for another account');
});
test('files: names that are safe on every system', () => {
  for (const [from, to] of [['báo cáo.pdf', 'báo cáo.pdf'], ['..\\..\\Startup\\x.bat', '_.._Startup_x.bat'], ['/etc/passwd', '_etc_passwd'], ['CON.txt', '_CON.txt'], ['nul', '_nul'], ['a\u202Etxt.exe', 'atxt.exe'], ['  .bashrc', 'bashrc'], ['x. . ', 'x'], ['', 'file'], ['a:b?.txt', 'a_b_.txt'], ['...', 'file'], ['CONIN$', '_CONIN$'], ['NUL .txt', '_NUL .txt']] as const) assert.equal(safeFileName(from), to, JSON.stringify(from));
  const long = safeFileName(`${'ế'.repeat(300)}.docx`);
  assert.ok(new TextEncoder().encode(long).length <= 200 && long.endsWith('ế.docx'));
});
test('files: kinds that a system acts on by itself', () => {
  for (const name of ['x.lnk', 'X.URL', 'desktop.ini', 'a.library-ms', 'b.scf', 'c.lnk. ', 'autorun.inf', 'd.webloc']) assert.equal(isTrickyFile(name), true, name);
  for (const name of ['x.pdf', 'settings.ini', 'lnk', 'link.txt', 'setup.exe', 'a.url.txt', 'ảnh.png']) assert.equal(isTrickyFile(name), false, name);
});
test('files: messages from the other side are checked', () => {
  const parse = (m: unknown) => parseFileMessage(JSON.stringify(m));
  assert.deepEqual(parse({ t: 'offer', id: 1, name: 'x', size: 5, junk: 1 }), { t: 'offer', id: 1, name: 'x', size: 5 });
  assert.deepEqual(parse({ t: 'no', id: 1, why: 'constructor' }), { t: 'no', id: 1, why: 'failed' });
  for (const bad of [{ t: 'offer', id: 0, name: 'x', size: 5 }, { t: 'offer', id: 1, name: 'x', size: -1 }, { t: 'offer', id: 1, name: 'x'.repeat(300), size: 1 }, { t: 'got', id: 1, n: 1.5 }, { t: 'pace', limit: 0 }, { t: 'go' }, { t: 'other', id: 1 }, null, 5]) assert.equal(parse(bad), null, JSON.stringify(bad));
});
test('guarded input: the layout that input.c reads', () => {
  const hex = (e: InputEvent) => { const b = packInput(e); return b && Buffer.from(b).toString('hex'); };
  assert.equal(hex({ t: 'b', n: 1, b: 2, d: true, x: 0, y: 1 }), '6202010000ffff');
  assert.equal(hex({ t: 'w', n: 1, dx: 0, dy: -100, s: true }), '77000000006079feff01');
  assert.equal(hex({ t: 'k', n: 1, c: 'ArrowUp', d: false }), '6b48e000');
  assert.equal(hex({ t: 'x', n: 1, s: 'ế' }), '78bf1e');
  assert.equal(hex({ t: 'r', n: 1 }), '72');
});

test('a passkey answer counts only for this question, from this device, and with the person checked', async () => {
  const device = await generateDeviceKey();
  const other = await generateDeviceKey();
  const b64 = (b: ArrayBuffer | Uint8Array) => toBase64Url(b);
  const text = (s: string) => new TextEncoder().encode(s);
  const pairs = {
    [-7]: { ...(await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])), how: { name: 'ECDSA', hash: 'SHA-256' } },
    [-257]: { ...(await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign'])), how: { name: 'RSASSA-PKCS1-v1_5' } },
  };
  /** As authenticators write ECDSA signatures. */
  const der = (raw: Uint8Array) => {
    const int = (n: Uint8Array) => {
      while (n.length > 1 && n[0] === 0 && n[1]! < 128) n = n.subarray(1);
      return n[0]! > 127 ? [2, n.length + 1, 0, ...n] : [2, n.length, ...n];
    };
    const both = [...int(raw.subarray(0, 32)), ...int(raw.subarray(32))];
    return new Uint8Array([0x30, both.length, ...both]);
  };
  for (const alg of [-7, -257] as const) {
    const pair = pairs[alg];
    const plain = { id: 'cred', rp: 'lremote.example.com', alg, key: b64(await crypto.subtle.exportKey('spki', pair.publicKey)) };
    const key: Passkey = { ...plain, sig: await sign(device.privateKey, passkeyMessage('phone', plain)) };
    const answer = async (o: { nonce?: string; type?: string; flags?: number; rp?: string } = {}) => {
      const client = text(JSON.stringify({ type: o.type ?? 'webauthn.get', challenge: o.nonce ?? 'nonce-1', origin: 'https://lremote.example.com' }));
      const data = new Uint8Array(37);
      data.set(new Uint8Array(await crypto.subtle.digest('SHA-256', text(o.rp ?? plain.rp))));
      data[32] = o.flags ?? 5;
      const raw = new Uint8Array(await crypto.subtle.sign(pair.how, pair.privateKey, new Uint8Array([...data, ...new Uint8Array(await crypto.subtle.digest('SHA-256', client))])));
      return { by: 'passkey' as const, data: b64(data), client: b64(client), sig: b64(alg === -7 ? der(raw) : raw) };
    };
    const good = await answer();
    for (let i = 0; i < 20; i++) assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', await answer()), true, String(alg));
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-2', good), false, 'an old answer');
    assert.equal(await checkPasskey('phone', other.publicKey, key, 'nonce-1', good), false, 'a passkey that the device did not sign');
    assert.equal(await checkPasskey('tablet', device.publicKey, key, 'nonce-1', good), false);
    assert.equal(await checkPasskey('phone', device.publicKey, null, 'nonce-1', good), false);
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', await answer({ flags: 1 })), false, 'touched, but nobody was recognised');
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', await answer({ type: 'webauthn.create' })), false);
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', await answer({ rp: 'example.org' })), false);
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', { ...good, sig: `${good.sig.slice(0, -4)}AAAA` }), false);
    assert.equal(await checkPasskey('phone', device.publicKey, key, 'nonce-1', { ...good, data: 'x', client: '{', sig: '' }), false);
  }
  const asked = await whoChallenge('n', 's', 'host');
  assert.match(asked, /^[\w-]{43}$/);
  for (const [n, s, host] of [['m', 's', 'host'], ['n', 't', 'host'], ['n', 's', 'another host']]) assert.notEqual(await whoChallenge(n!, s!, host!), asked, 'an answer for one machine is none for another');
  assert.equal(parsePasskey({ id: 'a', rp: 'b', alg: -8, key: 'c', sig: 'd' }), null);
  assert.equal(parsePasskey(null), null);
});
