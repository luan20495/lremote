import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ReachReader } from '../dist/index.js';
import { LinkStatsReader } from '../dist/link-stats.js';

const reach = (...lines: string[]) => {
  const r = new ReachReader();
  for (const l of lines) r.add(l);
  return r.reach;
};
const srflx = (port: number, inner = '192.168.1.5 rport 5000', f = 'a') => `candidate:${f} 1 udp 1677729535 203.0.113.7 ${port} typ srflx raddr ${inner} generation 0`;
const HOST = 'candidate:h 1 udp 2122260223 192.168.1.5 5000 typ host generation 0';

test('tells a router that keeps its port from one that changes it for every address', () => {
  assert.deepEqual(reach(HOST), { udp: 'none', ipv6: false });
  assert.deepEqual(reach(HOST, srflx(40000), srflx(40000)), { udp: 'steady', ipv6: false });
  assert.deepEqual(reach(HOST, srflx(40000), srflx(40001)), { udp: 'shifting', ipv6: false });
  assert.equal(reach(srflx(40000), srflx(40001, '10.0.0.2 rport 5001', 'b')).udp, 'steady', 'two network cards');
  assert.equal(reach(srflx(40000, '0.0.0.0 rport 0'), srflx(40001, '0.0.0.0 rport 0')).udp, 'shifting', 'a browser that hides the inner address');
});

test('sees a public address and IPv6, but not the ones of the relay or of a provider\'s own router', () => {
  assert.equal(reach('candidate:h 1 udp 1 203.0.113.9 5000 typ host').udp, 'open');
  assert.equal(reach('candidate:h 1 udp 1 100.70.1.2 5000 typ host').udp, 'none');
  assert.equal(reach('candidate:h 1 udp 1 2001:db8::1 5000 typ host').ipv6, true);
  assert.equal(reach('candidate:h 1 udp 1 fd00::1 5000 typ host').ipv6, false);
  assert.equal(reach('candidate:h 1 udp 1 2606:4700::1 5000 typ relay raddr :: rport 0').ipv6, false);
  assert.equal(reach('candidate:h 1 tcp 1 203.0.113.9 9 typ host tcptype active', '', undefined as unknown as string).udp, 'none');
});

test('says which network only when it knows the other address', () => {
  const read = (theirs: object) => new LinkStatsReader().read(new Map(Object.entries({
    t: { type: 'transport', id: 't', selectedCandidatePairId: 'p' }, p: { type: 'candidate-pair', id: 'p', localCandidateId: 'l', remoteCandidateId: 'r', currentRoundTripTime: 0.001 },
    l: { type: 'local-candidate', id: 'l', candidateType: 'host', address: '192.168.1.5' }, r: { type: 'remote-candidate', id: 'r', ...theirs },
  })) as unknown as RTCStatsReport, null).network;
  assert.equal(read({ candidateType: 'host', address: '192.168.1.7' }), 'lan');
  assert.equal(read({ candidateType: 'srflx', address: '203.0.113.9' }), 'internet');
  assert.equal(read({ candidateType: 'relay', address: '203.0.113.9' }), 'relay');
  // Its packets were here before its candidates. Browsers keep such an address to themselves.
  assert.equal(read({ candidateType: 'prflx', address: '' }), null);
});
