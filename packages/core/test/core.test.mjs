import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWheel } from '../dist/keyboard-mouse.js';
import { RelayBudget, RelayCount } from '../dist/relay-count.js';
import { RestingScreen } from '../dist/resting-screen.js';
import { relayAllowance, videoPlan } from '../dist/video-plan.js';
import { mayReconnect, reasonText } from '../dist/reasons.js';

test('a wheel step counts the same at any zoom or display scaling, and a trackpad keeps its pixels', () => {
  const at = (deltaY, wheelDeltaY, deltaX = 0, wheelDeltaX = 0) => readWheel({ deltaX, deltaY, deltaMode: 0, wheelDeltaX, wheelDeltaY });
  for (const px of [100, 80, 66.67, 53, 120]) assert.deepEqual(at(px, -120), { dx: 0, dy: 100, steps: true }, String(px));
  assert.deepEqual(at(-200, 240), { dx: 0, dy: -200, steps: true });
  assert.deepEqual(at(0, 0, 100, -120), { dx: 100, dy: 0, steps: true });
  assert.deepEqual(at(7, -21), { dx: 0, dy: 7, steps: false });
  assert.deepEqual(at(40, -120), { dx: 0, dy: 40, steps: false }, 'a trackpad that happens to land on 120');
  assert.deepEqual(readWheel({ deltaX: 0, deltaY: 3, deltaMode: 1 }), { dx: 0, dy: 120, steps: false });
});

test('more than 60 pictures or 1440 lines only with a hardware encoder that has the time, on one network', () => {
  const good = { hostHz: 144, viewerHz: 165, hardware: true, encodeMs: 2, encodedHeight: 1080, lan: true };
  assert.deepEqual([videoPlan('auto', {}).fps, videoPlan('auto', {}).maxHeight], [60, 1440]);
  assert.equal(videoPlan('smooth', good).fps, 120);
  assert.equal(videoPlan('smooth', { ...good, viewerHz: 60 }).fps, 60);
  assert.equal(videoPlan('smooth', { ...good, viewerHz: undefined }).fps, 60, 'older viewers do not say');
  assert.equal(videoPlan('smooth', { ...good, hostHz: 75 }).fps, 75);
  for (const bad of [{ hardware: false }, { lan: false }, { encodeMs: 6 }, { encodeMs: null }]) assert.deepEqual(videoPlan('smooth', { ...good, ...bad }), videoPlan('smooth', {}), JSON.stringify(bad));
  assert.equal(videoPlan('sharp', good).fps, 60);
  assert.equal(videoPlan('auto', { ...good, viewerHz: 60 }).maxHeight, 2160);
  assert.equal(videoPlan('auto', { ...good, viewerHz: 60, encodeMs: 4 }).maxHeight, 1440, 'four times the pixels would not fit');
});

test('a plan does not go back and forth around its limit', () => {
  const f = { hostHz: 120, viewerHz: 120, hardware: true, encodedHeight: 1080, lan: true };
  const fast = videoPlan('smooth', { ...f, encodeMs: 4 });
  assert.equal(fast.fps, 120);
  assert.equal(videoPlan('smooth', { ...f, encodeMs: 6 }, fast).fps, 120, 'stays');
  assert.equal(videoPlan('smooth', { ...f, encodeMs: 6 }).fps, 60, 'would not start');
  assert.equal(videoPlan('smooth', { ...f, encodeMs: 8 }, fast).fps, 60, 'gives up when it no longer fits');
});

test('relayed traffic is counted on every relayed route, both ways, with its headers, and the limit holds without the server', () => {
  const all = new RelayBudget();
  const c = new RelayCount(all);
  const stats = (bytes, packets, type = 'relay') => new Map([
    ['L', { type: 'local-candidate', candidateType: 'host' }], ['R', { type: 'remote-candidate', candidateType: type }],
    ['P', { type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', bytesSent: bytes, bytesReceived: 100, packetsSent: packets, packetsReceived: 0 }],
  ]);
  all.left = 0;
  c.read(stats(5e6, 5000, 'host'), null);
  assert.deepEqual([c.take(true), c.spent], [0, false], 'a direct route costs nothing, even at the limit');
  all.left = 10_000;
  c.read(stats(1000, 10), null);
  assert.equal(c.take(), 1000 + 100 + 600);
  c.read(stats(2000, 20), null);
  assert.equal(c.take(), 0, 'not more often than every 10 seconds');
  assert.equal(c.spent, false);
  c.read(stats(9000, 20), null);
  assert.equal(c.spent, true, 'also while the server cannot be reached');
  const second = new RelayCount(all);
  assert.equal(second.spent, false, 'a session that uses no relay goes on');
  assert.equal(c.take(true), 8600);
  all.left = 3000;
  c.read(stats(10_000, 20), null);
  second.read(stats(1950, 0), null);
  assert.deepEqual([c.spent, second.spent], [true, true], 'two sessions share what is left');
});

test('an address nobody announced counts as relayed until the other machine says it is not', () => {
  const stats = new Map([
    ['L', { type: 'local-candidate', candidateType: 'host' }], ['R', { type: 'remote-candidate', candidateType: 'prflx' }],
    ['P', { type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', bytesSent: 1000 }],
  ]);
  for (const [told, bytes] of [[null, 1000], [true, 1000], [false, 0]]) {
    const c = new RelayCount();
    c.read(stats, told);
    assert.equal(c.take(true), bytes, `told ${told}`);
  }
});

test('through TURN the bitrate is lower in every mode', () => {
  for (const mode of ['auto', 'sharp', 'smooth']) {
    const [direct, relayed] = [videoPlan(mode, {}), videoPlan(mode, { relayed: true })];
    assert.ok(relayed.bitrate <= 12_000_000 && relayed.bitrate < direct.bitrate, mode);
    assert.equal(relayed.fps, direct.fps);
  }
});

test('an encoder that pads a still screen is held down until something moves', () => {
  const r = new RestingScreen();
  assert.equal(r.sample(3_000_000, 2000), true, '12 Mb/s with nothing to show');
  assert.equal(r.capped, true);
  assert.equal(r.picture(0), false, 'a blinking cursor is not movement');
  assert.equal(r.picture(500), false);
  assert.equal(r.picture(1000), false);
  assert.equal(r.picture(1016), false);
  assert.equal(r.picture(1032), true);
  assert.equal(r.capped, false);
  for (let t = 0; t < 2000; t += 16) r.picture(5000 + t);
  assert.equal(r.sample(3_000_000, 2000), false, 'a moving screen needs its bits');
  assert.equal(r.sample(1000, 2000), true, 'known to pad, so held down as soon as it rests');
  const good = new RestingScreen();
  assert.equal(good.sample(20_000, 2000), false);
  assert.equal(good.capped, false);
});

test('why a session ended, in words, and which ends are worth another try', () => {
  for (const r of ['disconnected', 'offline', 'link-failed', 'host_offline']) assert.equal(mayReconnect(r), true, r);
  for (const r of ['viewer-ended', 'host-stopped', 'denied', 'revoked', 'relay-limit', undefined]) assert.equal(mayReconnect(r), false, String(r));
  for (const r of ['lost', 'offline', 'no-relay', 'relay-limit']) assert.notEqual(reasonText(r), reasonText('nonsense'), r);
});

test('the relay takes less when the month runs low, and never nothing', () => {
  assert.deepEqual([Infinity, 900e9, 200e9, 100e9, 1e9].map(relayAllowance), [Infinity, Infinity, 5e6, 3.5e6, 2.5e6]);
});
