/**
 * One entry of RTCPeerConnection.getStats(). TypeScript's own types leave out most of what the browsers report, and
 * which fields exist depends on the browser and on `type`, so every field read here may be missing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StatsEntry = Record<string, any>;
/** Typed as the plain map it is, so that entries can be looked up by the ids they refer to. */
export type StatsReport = ReadonlyMap<string, StatsEntry>;
