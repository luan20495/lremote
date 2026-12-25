/**
 * WebRTC settings that only a command line switch can change, for apps on Electron: --force-fieldtrials. They matter on
 * the machine that sends the picture, the spare packets on both. Measured with `npm run bench:weak`; try a change there first (SIM_TRIALS).
 */
export const FIELD_TRIALS = [
  // Show each picture as soon as it is there.
  ['WebRTC-ForceSendPlayoutDelay', 'min_ms:0,max_ms:0'],
  // Lets HostVideo test for more room while the present room is in full use, which is exactly when it is needed.
  ['WebRTC-Bwe-ProbingConfiguration', 'probe_max_allocation_without_alr:true'],
  // Loss alone is no sign of a full network: Wi-Fi loses packets all the time. This estimator fell to a tenth of the real
  // room after a few short dropouts, and next to an upload. The one that watches the delay stays, and an older one that
  // still slows down when more than 10 % is lost.
  ['WebRTC-Bwe-LossBasedBweV2', 'Enabled:false'],
  // Spare packets, from which the viewer rebuilds a lost one without asking for it again, which would freeze the picture
  // for a round trip. Used only when both sides offer it, so an older viewer or a browser simply goes without.
  ['WebRTC-FlexFEC-03-Advertised', 'Enabled'],
  ['WebRTC-FlexFEC-03', 'Enabled'],
].map(([name, value]) => `${name}/${value}/`).join('');
