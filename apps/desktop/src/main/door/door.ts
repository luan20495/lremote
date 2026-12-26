/**
 * Asks the router for a port while a session needs one: off until someone switches it on, one port for one session, open only as
 * long as that session, and only to the socket that session uses. What answers behind it is WebRTC, which ignores everybody
 * who does not know the session's secret. Free of Electron, for the tests.
 */
import { randomInt } from 'node:crypto';
import { gateway, isPublic } from './gateway.js';
import { natPmp } from './nat-pmp.js';
import { upnp } from './upnp.js';

/** One way of talking to a router. */
export interface RouterWay {
  name: string;
  address(): Promise<string | null>;
  open(inner: number, outer: number, seconds: number): Promise<{ port: number; seconds: number } | null>;
  /** Whether the port is closed now. */
  close(inner: number, outer: number): Promise<boolean>;
}
/**
 * no-router: goes out without a router at home, or through a VPN. silent: the router knows neither way, or has it switched off.
 * shared: another router, often the provider's, stands in front, so a port in this one is of no use.
 */
export type DoorState = { is: 'off' | 'looking' | 'no-router' | 'silent' | 'shared' } | { is: 'ready'; by: string };
export interface Opened { address: string; port: number; inner: number }

/** The router forgets the port by itself after this long if this app dies. */
const LEASE_S = 3600;
const MOST = 8;

export interface Way { router: string; own: string; way: RouterWay }
/** A port that the router may keep for good if nobody closes it. */
export interface Kept { router: string; outer: number }
export interface Memory { read(): Kept[]; write(all: Kept[]): void }

export class RouterDoor {
  state: DoorState = { is: 'off' };
  /** Someone switched it on. It can go off again while the router still thinks. */
  private wanted = false;
  private known: Way | null = null;
  private readonly ports = new Map<number, { outer: number; way: Way; timer?: NodeJS.Timeout }>();

  constructor(private readonly o: { changed(): void; memory: Memory; /** For the tests, whose internet has home addresses. */ anyAddress?: boolean }) {}

  private set(s: DoorState): void {
    if (JSON.stringify(s) === JSON.stringify(this.state)) return;
    this.state = s;
    this.o.changed();
  }
  /** Another one in the tests. */
  protected async find(): Promise<Way | DoorState> {
    const g = await gateway().catch(() => null);
    if (!g) return { is: 'no-router' };
    // Asking around takes seconds, so the answer counts until the machine is in another network or the router no longer replies.
    const { known } = this;
    if (known?.router === g.router && known.own === g.own && (await known.way.address().catch(() => null))) return known;
    this.known = null;
    const all = await Promise.all([natPmp(g.router).catch(() => null), upnp(g.router, g.own).catch(() => null)]);
    for (const way of all) if (way && (await way.address().catch(() => null))) return (this.known = { ...g, way });
    return { is: 'silent' };
  }
  private async usable(): Promise<{ w: Way; address: string } | null> {
    const w = await this.find();
    if (!this.wanted) return null;
    if ('is' in w) return void this.set(w), null;
    const address = await w.way.address().catch(() => null);
    if (!this.wanted || !address) return null;
    if (!this.o.anyAddress && !isPublic(address)) return void this.set({ is: 'shared' }), null;
    this.set({ is: 'ready', by: w.way.name });
    return { w, address };
  }

  /** Switches it on, and asks without opening anything, to say in Settings whether this router plays along. */
  async on(): Promise<void> {
    this.wanted = true;
    this.set({ is: 'looking' });
    await this.usable();
    await this.clean();
  }
  /** Closes what an earlier start could not, on this router. Only UPnP knows ports without an end. */
  async clean(): Promise<void> {
    const left = this.o.memory.read();
    if (!left.length) return;
    const w = await this.find();
    if ('is' in w || w.way.name !== 'UPnP') return;
    for (const k of left) if (k.router === w.router && ![...this.ports.values()].some((p) => p.outer === k.outer) && (await w.way.close(0, k.outer).catch(() => false))) this.forget(k);
  }
  private keep(k: Kept): void {
    this.o.memory.write([...this.o.memory.read(), k].slice(-20));
  }
  private forget(k: Kept): void {
    this.o.memory.write(this.o.memory.read().filter((x) => x.router !== k.router || x.outer !== k.outer));
  }

  /** `mine`: sockets of one session, any of which will do. */
  async open(mine: { address: string; port: number }[]): Promise<Opened | null> {
    if (!this.wanted || this.ports.size >= MOST) return null;
    const found = await this.usable();
    const inner = found && mine.find((m) => m.address === found.w.own)?.port;
    if (!found || !inner || this.ports.has(inner)) return null;
    const { w, address } = found;
    // The same number outside is the most likely to be free, because the router gave it out for the calls this socket has made.
    for (const wish of [inner, randomInt(20_000, 60_000), randomInt(20_000, 60_000)]) {
      if (!this.wanted) return null;
      // Written down first, so that not even an accident in between leaves it open unseen.
      const kept = { router: w.router, outer: wish };
      if (w.way.name === 'UPnP') this.keep(kept);
      let got: Awaited<ReturnType<RouterWay['open']>>;
      try {
        got = await w.way.open(inner, wish, LEASE_S);
      } catch {
        // No answer is no refusal: it may be open. Close it to be sure, and remember it where that fails too.
        if (await w.way.close(inner, wish).catch(() => false)) this.forget(kept);
        return null;
      }
      if (!got) {
        this.forget(kept);
        continue;
      }
      this.ports.set(inner, { outer: got.port, way: w });
      if (!this.wanted) return void (await this.close(inner)), null;
      this.renew(inner, got.seconds);
      return { address, port: got.port, inner };
    }
    return null;
  }
  private renew(inner: number, seconds: number): void {
    const p = this.ports.get(inner);
    if (!p || !Number.isFinite(seconds)) return;
    // Whatever the router says, neither all the time nor never.
    p.timer = setTimeout(() => {
      void p.way.way.open(inner, p.outer, LEASE_S).catch(() => null).then((got) => this.renew(inner, got ? got.seconds : 120));
    }, (Math.min(LEASE_S, Math.max(60, seconds)) / 2) * 1000);
    p.timer.unref();
  }
  async close(inner: number): Promise<void> {
    const p = this.ports.get(inner);
    if (!p) return;
    clearTimeout(p.timer);
    this.ports.delete(inner);
    // One that did not close stays in the list, for the next start.
    const going = p.way.way.close(inner, p.outer).catch(() => false).then((done) => {
      if (done) this.forget({ router: p.way.router, outer: p.outer });
      this.closing.delete(going);
    });
    this.closing.add(going);
    await going;
  }
  private readonly closing = new Set<Promise<void>>();
  /** Open ports, and those the router has not yet said yes to closing. */
  get holdsPorts(): boolean {
    return this.ports.size + this.closing.size > 0;
  }
  /** Closes everything. The router is given a moment to answer, no more. */
  async off(): Promise<void> {
    this.wanted = false;
    this.set({ is: 'off' });
    for (const p of this.ports.keys()) void this.close(p);
    await Promise.race([Promise.all(this.closing), new Promise((ok) => setTimeout(ok, 1500))]);
  }
}
