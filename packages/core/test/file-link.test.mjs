import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { FileLink, FileRefusal, FileWindow, fitsOneMessage, MAX_LONG_TEXT, WantedFiles } from '../dist/index.js';

/** Two ends of a data channel. `delay` in ms each way. */
function channels(delay = 0) {
  const make = () => ({ readyState: 'open', sent: 0, close() {} });
  const [a, b] = [make(), make()];
  for (const [from, to] of [[a, b], [b, a]]) {
    from.send = (m) => {
      const data = typeof m === 'string' ? m : m.slice().buffer;
      from.sent += typeof m === 'string' ? 0 : m.length;
      setTimeout(() => to.onmessage?.({ data }), delay);
    };
  }
  return [a, b];
}
const source = (name, data) => ({ name, size: data.length, read: (at, n) => Promise.resolve(data.slice(at, at + n)) });
const bytes = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255);

/** One side that keeps what it gets. */
function side(ch, rules = {}) {
  const box = { files: [], texts: [], aborted: 0, last: [], link: null };
  box.link = new FileLink(ch, {
    files: () => true, texts: () => true,
    accept: async (name) => {
      const parts = [];
      return {
        write: async (d) => void parts.push(d.slice()),
        finish: async () => void box.files.push({ name, data: Buffer.concat(parts) }),
        abort: () => void box.aborted++,
        show: () => void (box.shown = name),
      };
    },
    ...rules,
  });
  box.link.on('text', (t) => box.texts.push(t));
  box.link.on('change', (l) => (box.last = l));
  return box;
}
async function pair(rulesA, rulesB, delay) {
  const [a, b] = channels(delay);
  const all = [side(a, rulesA), side(b, rulesB)];
  await until(() => all.every((s) => s.link.ready !== null));
  return Object.assign(all, { ch: [a, b] });
}
async function until(fn, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (fn()) return;
  assert.fail(`timed out: ${fn}`);
}

test('files go both ways at the same time and arrive as they were, one after the other', async () => {
  const [a, b] = await pair();
  const [one, two, empty] = [bytes(3_000_000), bytes(70_001), bytes(0)];
  a.link.send(source('một.bin', one), source('empty.txt', empty), source('two.bin', two));
  b.link.send(source('back.bin', two));
  await until(() => b.files.length === 3 && a.files.length === 1);
  assert.deepEqual(b.files.map((f) => f.name), ['một.bin', 'empty.txt', 'two.bin']);
  assert.ok(b.files[0].data.equals(one) && b.files[2].data.equals(two) && b.files[1].data.length === 0 && a.files[0].data.equals(two));
  await until(() => a.last.length === 4 && a.last.every((t) => t.state === 'done' && t.moved === t.size));
  assert.equal(a.link.busy || b.link.busy, false);
  a.link.show('out-1');
  await until(() => b.shown === 'một.bin');
});

test('a long text arrives whole, before a file that was already on its way, and only the newest one counts', async () => {
  const [a, b] = await pair({}, {}, 3);
  a.link.setLimit(8_000_000);
  a.link.send(source('big.bin', bytes(6_000_000)));
  await until(() => b.last[0]?.moved > 0);
  const text = 'Tiếng Việt có dấu, ế ộ ữ 👍 '.repeat(20_000);
  assert.equal(a.link.sendText('cũ'.repeat(300_000)), true);
  assert.equal(a.link.sendText(text), true);
  await until(() => b.texts.length);
  assert.ok(b.texts.length === 1 && b.texts[0] === text);
  assert.equal(b.files.length, 0);
  await until(() => b.files.length === 1);
  assert.equal(a.link.sendText('x'.repeat(MAX_LONG_TEXT + 1)), false);
});

test('either side can cancel, and the rest goes on', async () => {
  const [a, b] = await pair({}, {}, 3);
  a.link.setLimit(8_000_000);
  a.link.send(source('1', bytes(6_000_000)), source('2', bytes(6_000_000)), source('3', bytes(1000)));
  await until(() => b.last[0]?.moved > 0);
  a.link.cancel('out-1');
  await until(() => b.last[1]?.moved > 0);
  b.link.cancel('in-2');
  await until(() => b.files.length === 1);
  assert.equal(b.files[0].name, '3');
  await until(() => a.last[2].state === 'done');
  assert.equal(b.aborted, 2);
  assert.deepEqual(a.last.map((t) => [t.state, t.why]), [['failed', 'cancelled'], ['failed', 'cancelled'], ['done', undefined]]);
});

test('says why a file is not taken', async () => {
  const run = async (rules) => {
    const [a] = await pair({}, rules);
    a.link.send(source('x', bytes(10)));
    await until(() => a.last[0]?.state === 'failed');
    return a.last[0].why;
  };
  assert.equal(await run({ files: () => false }), 'off');
  const [a, b] = await pair();
  a.link.send(source('Báo cáo.pdf.lnk', bytes(10)));
  await until(() => a.last[0]?.why === 'kind');
  // The same from a sender that does not look at it itself.
  a.link.say({ t: 'offer', id: 9, name: 'desktop.ini', size: 10 });
  await sleep(30);
  assert.equal(b.files.length + b.last.length, 0);
  assert.equal(await run({ refuse: () => 'relay-limit' }), 'relay-limit');
  assert.equal(await run({ accept: async () => { throw new FileRefusal('space'); } }), 'space');
  assert.equal(await run({ accept: async () => ({ write: async () => { throw new Error('ENOSPC: no space left'); }, finish: async () => {}, abort: () => {} }) }), 'space');
});

test('a file that becomes shorter fails on both sides, and so does everything when the session ends', async () => {
  const [a, b] = await pair();
  a.link.send({ name: 'x', size: 100_000, read: (at) => Promise.resolve(at ? new Uint8Array() : bytes(50_000)) });
  await until(() => a.last[0]?.state === 'failed' && b.last[0]?.state === 'failed');
  assert.equal(b.files.length + a.link.transfers.filter((t) => t.state !== 'failed').length, 0);
  a.link.setLimit(1_000_000);
  a.link.send(source('y', bytes(9_000_000)));
  await until(() => b.last[1]?.moved > 0);
  b.link.close();
  await sleep(5);
  assert.equal(b.last[1].state, 'failed');
  assert.equal(b.aborted, 2);
});

test('a flood of data for an unknown or an overfull transfer changes nothing', async () => {
  const [a, b] = channels();
  const s = side(b);
  await sleep(5);
  a.send(new Uint8Array([9, 0, 0, 0, 1, 2, 3]));
  a.send(JSON.stringify({ t: 'offer', id: 1, name: 'x', size: 2 }));
  await sleep(5);
  a.send(new Uint8Array([1, 0, 0, 0, 1, 2, 3]));
  a.send(JSON.stringify({ t: 'end', id: 1 }));
  await until(() => s.last[0]?.state === 'failed');
  assert.deepEqual([s.files.length, s.aborted], [0, 1]);
});

test('takes what the way can carry, and makes room when somebody waits', () => {
  // A way with 40 ms of distance that carries 1 MB a second; what is beyond that waits in a queue.
  const run = (w, seconds, rate, others = 0) => {
    let [now, sent] = [0, 0];
    while (now < seconds * 1000) {
      const ms = Math.max(40, ((w.bytes / rate) * 1000)) + others;
      now += ms;
      sent += w.bytes;
      for (let left = w.bytes; left > 0; left -= w.message) w.acked(Math.min(left, w.message), ms, now);
    }
    return { rate: sent / seconds, queue: Math.max(0, (w.bytes / rate) * 1000 - 40) };
  };
  const w = new FileWindow();
  run(w, 5, 1e6);
  const calm = run(w, 20, 1e6);
  assert.ok(calm.rate > 0.8e6, `uses the way: ${calm.rate}`);
  assert.ok(calm.queue < 60, `without a long queue: ${calm.queue}`);
  const before = w.bytes;
  run(w, 5, 1e6, 120);
  assert.ok(w.bytes < before / 4, `gives way: ${before} to ${w.bytes}`);
  w.limit = 125_000;
  assert.ok(run(new FileWindow(), 1, 1e8).rate > 1e6);
  const slow = run(Object.assign(new FileWindow(), { limit: 125_000 }), 10, 1e8);
  assert.ok(slow.rate < 160_000 && slow.rate > 90_000, `keeps the limit: ${slow.rate}`);
});

test('knows which texts fit one message', () => {
  const pc = { sctp: { maxMessageSize: 262_144 } };
  assert.equal(fitsOneMessage('a'.repeat(200_000), pc), true);
  assert.equal(fitsOneMessage('ế'.repeat(87_000), pc), true);
  assert.equal(fitsOneMessage('ế'.repeat(88_000), pc), false, 'three bytes a letter');
  assert.equal(fitsOneMessage('a'.repeat(200_001), pc), false);
  assert.equal(fitsOneMessage('a'.repeat(66_000), null), false);
});

test('files come in only after a question, one answer to each, and not long afterwards', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const w = new WantedFiles();
  const sink = { write: async () => {}, finish: async () => {}, abort() {} };
  const take = () => w.take(async () => sink);
  w.answered(5);
  assert.equal(await take(), null, 'nobody asked');
  w.asked();
  w.answered(1000);
  await (await take()).finish();
  w.answered(5);
  assert.equal(await take(), null, 'a second answer to the same question takes the rest away');
  w.asked();
  w.answered(6);
  const big = await take();
  assert.equal(await take(), null, 'one after the other');
  // It takes ten minutes, and the next one may still come.
  t.mock.timers.tick(600_000);
  await big.finish();
  t.mock.timers.tick(59_000);
  (await take()).abort();
  await assert.rejects(w.take(async () => { throw new Error('disk full'); }));
  t.mock.timers.tick(61_000);
  assert.equal(await take(), null, 'the last one was not used in time');
});
