/**
 * A way in through this machine's own router, for sessions that would otherwise go through the relay. The app asks the router to pass one
 * port on to the socket this session already uses, and tells the other machine about it as one more address to try. Nothing
 * is asked while the session runs directly, and the port is closed again with the session. Older versions on the other side
 * understand it too: to them it is an ordinary candidate.
 */
export interface OpenDoor { address: string; port: number; close(): void }
/** Asks for a port in front of one of these sockets. null: not possible here, or nobody switched it on. */
export type AskDoor = (mine: { address: string; port: number }[]) => Promise<OpenDoor | null>;

/** Looks, about one second apart, that find no direct route. ICE needs a moment to try all of them. */
const PATIENCE = 3;
/** The route before stays in use until a new search has found another. */
const OLD_MS = 20_000;

export class Door {
  private mine: { address: string; port: number }[] = [];
  private like: RTCIceCandidateInit | null = null;
  private seen = 0;
  private asked = false;
  private open: OpenDoor | null = null;
  private old: { door: OpenDoor; timer: ReturnType<typeof setTimeout> } | null = null;
  private over = false;

  constructor(private readonly ask: AskDoor | undefined, private readonly tell: (c: RTCIceCandidateInit) => void) {}

  /** Every candidate of this machine, as it is found. */
  add(c: RTCIceCandidateInit): void {
    // A new search for routes has a new name and new sockets.
    if (this.like && this.like.usernameFragment !== c.usernameFragment) this.reset();
    this.like ??= c;
    const [, , protocol = '', , address = '', port = '', , type] = (c.candidate ?? '').split(' ');
    if (protocol.toLowerCase() === 'udp' && type === 'host' && /^[\d.]+$/.test(address)) this.mine.push({ address, port: Number(port) });
  }

  /** Call about once a second. `direct`: the session runs without the relay. */
  look(direct: boolean): void {
    this.seen = direct ? 0 : this.seen + 1;
    if (this.seen < PATIENCE || this.asked || !this.ask || !this.mine.length || this.over) return;
    this.asked = true;
    const like = this.like!;
    void this.ask(this.mine).then((d) => {
      if (!d) return;
      if (this.over || this.like !== like) return d.close();
      this.open = d;
      const { sdpMid, sdpMLineIndex, usernameFragment } = like;
      // As expensive as this machine's own network, or the other side would not even try it next to a route that works.
      const cost = / network-cost \d+/.exec(like.candidate ?? '')?.[0] ?? '';
      this.tell({
        candidate: `candidate:771 1 udp 1677729535 ${d.address} ${d.port} typ srflx raddr 0.0.0.0 rport 0 generation 0 ufrag ${usernameFragment}${cost}`,
        ...(sdpMid != null ? { sdpMid } : {}), ...(sdpMLineIndex != null ? { sdpMLineIndex } : {}), ...(usernameFragment != null ? { usernameFragment } : {}),
      });
    }).catch((e: unknown) => console.warn('router:', e));
  }

  private reset(): void {
    this.closeOld();
    if (this.open) this.old = { door: this.open, timer: setTimeout(() => this.closeOld(), OLD_MS) };
    this.open = this.like = null;
    this.mine = [];
    this.seen = 0;
    this.asked = false;
  }
  private closeOld(): void {
    clearTimeout(this.old?.timer);
    this.old?.door.close();
    this.old = null;
  }
  close(): void {
    this.over = true;
    this.reset();
    this.closeOld();
  }
}
