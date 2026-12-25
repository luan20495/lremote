import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSettings } from './server-env.js';

const AUD = 'a'.repeat(64);

test('a settings line that does not count is named, not passed over in silence', () => {
  const good = parseSettings(`\uFEFF# a comment\r\nACCESS_TEAM = my-team \r\nACCESS_AUD=${AUD}\r\n\r\n# RELAY_LIMIT_GB=900\n# ACCESS_TEAM=\n`);
  assert.deepEqual(good, { values: { ACCESS_TEAM: 'my-team', ACCESS_AUD: AUD }, unread: [] });
  for (const [line, why] of [['# ACCESS_TEAM=my-team', 'hash'], ['#ACCESS_AUD=x', 'hash'], ['ACCES_TEAM=my-team', 'unknown'], ['access_team=my-team', 'unknown'], ['ACCESS_TEAM: my-team', 'unknown'], ['ACCESS_TEAM\uFF1Dmy-team', 'unknown'], ['my-team', 'unknown']] as const) {
    assert.deepEqual(parseSettings(`SIGNUP_CODE=1\n${line}`), { values: { SIGNUP_CODE: '1' }, unread: [{ line: 2, why }] }, line);
  }
});
