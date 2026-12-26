import { isPrivate } from './network.js';
import type { StatsEntry, StatsReport } from './rtc-stats.js';

/**
 * Does this candidate pair go through TURN? A machine always knows its own relay, but may see the other one's as an
 * unknown address (prflx) when the message about it was late or lost. `told` is what the other machine says about the
 * route. null: nobody knows.
 */
export function isRelayed(all: StatsReport, pair: StatsEntry, told: boolean | null): boolean | null {
  const [mine, theirs] = [all.get(pair.localCandidateId)?.candidateType, all.get(pair.remoteCandidateId)?.candidateType];
  if (mine === 'relay' || theirs === 'relay') return true;
  return theirs === 'prflx' ? told : false;
}

/** The route in use, if there is one. */
export function chosenPair(all: StatsReport): StatsEntry | null {
  for (const s of all.values()) if (s.type === 'transport' && s.selectedCandidatePairId) return all.get(s.selectedCandidatePairId) ?? null;
  return null;
}
/** false: through a relay, or no route at all. A route that nobody can name counts as direct. */
export async function goesDirectly(pc: RTCPeerConnection, told: boolean | null): Promise<boolean> {
  const all = await pc.getStats() as unknown as StatsReport;
  const pair = pc.connectionState === 'connected' ? chosenPair(all) : null;
  return !!pair && isRelayed(all, pair, told) !== true;
}

export const hasRelay = (servers: RTCIceServer[] | undefined): boolean => !!servers?.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(u)));

/** How a machine looks from the internet, as far as its candidates tell. */
export interface Reach {
  /**
   * What its router does to UDP. open: nothing in between. steady: one outside port, whoever is called, so others can find
   * it. shifting: another port for each address called, so the port STUN saw is of no use to the other machine.
   * none: no answer from STUN.
   */
  udp: 'open' | 'steady' | 'shifting' | 'none';
  /** It has a public IPv6 address. */
  ipv6: boolean;
}

/** Collects the candidates of one machine, given as in SDP: "candidate:foundation 1 udp priority address port typ srflx ...". */
export class ReachReader {
  private open = false;
  private ipv6 = false;
  /** Outside ports by the socket they belong to. */
  private readonly ports = new Map<string, Set<string>>();

  add(candidate: string | undefined): void {
    const [head = '', , protocol = '', , address = '', port = '', , type = '', ...rest] = (candidate ?? '').split(' ');
    if (protocol.toLowerCase() !== 'udp') return;
    if (address.includes(':')) {
      if (/^[23]/.test(address) && type !== 'relay') this.ipv6 = true;
      return;
    }
    if (type === 'host') this.open ||= /^\d/.test(address) && !isPrivate(address) && !shared(address);
    if (type !== 'srflx') return;
    const own = rest.join(' ').match(/raddr (\S+) rport (\d+)/);
    // Browsers that hide the inner address write 0 there; the foundation still differs from network to network.
    const socket = own && own[2] !== '0' ? `${own[1]} ${own[2]}` : head;
    this.ports.set(socket, (this.ports.get(socket) ?? new Set()).add(`${address} ${port}`));
  }

  /** Forgets everything, for a new search. */
  clear(): void {
    this.open = this.ipv6 = false;
    this.ports.clear();
  }

  get reach(): Reach {
    const seen = [...this.ports.values()];
    return { udp: this.open ? 'open' : !seen.length ? 'none' : seen.some((s) => s.size > 1) ? 'shifting' : 'steady', ipv6: this.ipv6 };
  }
}

/** 100.64.0.0/10: addresses a provider shares out behind its own router. */
const shared = (a: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);
