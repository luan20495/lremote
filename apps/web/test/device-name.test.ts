import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceName } from '../src/device-name.ts';

const APPLE = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';

test('an iPhone keeps its name when it asks for the desktop version of a page', () => {
  assert.equal(deviceName(`Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) ${APPLE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 5, 402), 'Chrome trên iPhone');
  const desktop = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${APPLE} CriOS/143 Version/26.1 Safari/605.1.15`;
  assert.equal(deviceName(desktop, 5, 402), 'Chrome trên iPhone');
  assert.equal(deviceName(desktop, 5, 744), 'Chrome trên iPad', 'the smallest iPad');
  assert.equal(deviceName(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${APPLE} Version/26.1 Safari/605.1.15`, 0, 900), 'Safari trên Mac');
});

test('other systems', () => {
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', 10, 1080), 'Edge trên Windows');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 5, 412), 'Chrome trên Android');
});
