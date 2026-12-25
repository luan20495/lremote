import {
  APP_NAME, approvalMessage, enroller, findRoot, generateDeviceKey, isTrusted, loginMessage, newSalt, passkeyMessage, passwordProblem, PROTOCOL_VERSION, prover, seal, sign, stretch, toBase64Url, tokenMessage, unseal,
  type Alert, type AuthResult, type ClientMessage, type DeviceView, type HistoryItem, type IceAnswer, type Me, type Passkey, type RelayUsage, type Platform, type Proof, type ProofAnswer, type ServerMessage,
} from '@lremote/protocol';
import { Emitter } from './emitter.js';
import { HttpChannel } from './http-channel.js';
import type { Identity, IdentityStore } from './store.js';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type LinkState = 'offline' | 'connecting' | 'online';

interface Events {
  /** The device list or a device's state just changed; call devices() again. */
  devices: void;
  link: LinkState;
  message: ServerMessage;
  /** This device was revoked; its key has been erased from this machine. */
  signedOut: void;
  /** The sign-in ran out, see signInAgain(). A running session goes on. */
  signInAgain: void;
  /** From the internet, the server wants the code that Cloudflare mails first. Loading the page again asks for it. A running session goes on. */
  accessNeeded: void;
  /** Something the owner should hear about at once; see alertText(). */
  alert: Alert;
  /** The machine just changed networks or came back online. */
  network: void;
}

export interface ClientOptions {
  store: IdentityStore;
  /** 'host' is only for the part of the desktop app that receives control. */
  role?: 'ui' | 'host';
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

/** Sign-in, device list, device approval and the message link to the server. */
export class LRemoteClient extends Emitter<Events> {
  identity: Identity | null = null;
  me: Me | null = null;
  link: LinkState = 'offline';
  private token: { value: string; expiresAt: number } | null = null;
  private refreshing: Promise<void> | null = null;
  /** What `/access` on the server gave a window of this app after Cloudflare's code; for a sign-in from the internet. Browsers have a cookie instead. */
  pass = '';
  private ws: WebSocket | HttpChannel | null = null;
  /** WebSocket failures in a row before it ever opened; from 2 on, the HTTPS channel is used. */
  private refused = 0;
  private wanted = false;
  private retry = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private queue: ClientMessage[] = [];
  private resumed = false;
  private heard = 0;
  private probing = false;

  /** Running sessions, to be taken back after the message link reconnects. */
  private readonly live = new Set<string>();

  constructor(private readonly opts: ClientOptions) {
    super();
    const woke = () => {
      this.retry = 0;
      this.probe();
      this.emit('network', undefined);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', woke);
      (navigator as unknown as { connection?: EventTarget }).connection?.addEventListener?.('change', woke);
    }
  }

  /** @internal Called by a session when it starts and ends. */
  keep(sessionId: string, on: boolean): void {
    if (on) this.live.add(sessionId);
    else this.live.delete(sessionId);
  }

  static normalizeUrl(input: string): string {
    const text = input.trim();
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new ApiError(0, 'insecure', 'Chỉ dùng https, trừ khi máy chủ chạy ngay trên máy này.');
    }
    return url.origin;
  }

  // --- Account ---

  /**
   * After an ApiError 'sign_in_again': the server wants the password once more, and the code where the second step is on.
   * The key and the approval of this device stay as they are.
   */
  async signInAgain(password: string, code?: string): Promise<Me> {
    await this.refreshing?.catch(() => undefined);
    const id = this.need();
    const { proof, sealed, key } = await this.prove(id.serverUrl, id.email, password, 'POST /auth/token', { code }, async (start) => ['/auth/proof', { email: id.email, start, ...(await this.signFor(id)) }]);
    await this.refresh({ proof, sealed }, key);
    this.probe();
    return this.me!;
  }

  /** Restores the saved sign-in. Returns null if this machine is not signed in. */
  async restore(): Promise<Me | null> {
    this.identity = await this.opts.store.load();
    if (!this.identity) return null;
    await this.refresh();
    return this.me;
  }

  /** Without recoveryCodes the account is there, but the codes could not be fetched: say so, and have the person make new ones. */
  async register(p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean; signupCode?: string }): Promise<{ me: Me; recoveryCodes: string[] }> {
    const r = await this.enroll('register', p);
    // Asked for apart from the rest, because only then is there a key to encrypt them with. The account exists by now, and
    // this device is its only one: without codes it can still go on and make new ones, so that must not look like a failed sign-up.
    const recoveryCodes = await this.renewRecoveryCodes(p.password).catch((e) => {
      // Unless the server has thrown this device out again.
      if (!this.identity) throw e;
      console.warn('no recovery codes yet:', e);
      return [];
    });
    return { me: r.me, recoveryCodes };
  }

  /**
   * A new device stays 'pending' until it is approved. An ApiError 'code_needed' means that the password was right and the
   * account has a second step: call again with the code of the authenticator app, or with a recovery code.
   */
  async login(p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean; code?: string }): Promise<Me> {
    return (await this.enroll('login', p)).me;
  }

  private async enroll(kind: 'register' | 'login', p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean; signupCode?: string; code?: string }): Promise<AuthResult> {
    const serverUrl = LRemoteClient.normalizeUrl(p.serverUrl);
    const email = p.email.trim().toLowerCase();
    const key = await generateDeviceKey();
    const device = { name: p.name, platform: p.platform, canHost: p.canHost, publicKey: key.publicKey };
    const signed = async () => {
      const { nonce } = await this.raw<{ nonce: string }>(serverUrl, 'POST', '/auth/nonce', {});
      return { email, device, nonce, signature: await sign(key.privateKey, loginMessage(nonce, email)) };
    };
    let r: AuthResult;
    if (kind === 'register') {
      const signupCode = p.signupCode ? { signupCode: p.signupCode } : {};
      const kept = await this.newRecord(p.password, (start) => this.raw<{ answer: string }>(serverUrl, 'POST', '/auth/enroll', { email, start, ...signupCode }));
      r = await this.raw<AuthResult>(serverUrl, 'POST', '/auth/register', { ...(await signed()), ...kept, ...signupCode });
    } else {
      const { proof, sealed, key: secret } = await this.prove(serverUrl, email, p.password, 'POST /auth/login', { publicKey: key.publicKey, code: p.code }, async (start) => ['/auth/proof', { ...(await signed()), start }]);
      r = await this.opened<AuthResult>(secret, 'POST /auth/login', await this.raw(serverUrl, 'POST', '/auth/login', { proof, sealed }));
    }
    this.identity = {
      serverUrl, accountId: r.me.accountId, email: r.me.email, deviceId: r.me.device.id,
      privateKey: key.privateKey, publicKey: key.publicKey, anchors: {}, revoked: [], fresh: true,
    };
    this.accept(r);
    await this.opts.store.save(this.identity);
    // Done later with the first list of devices if it fails now. The device is in by this time, and until then nobody is trusted.
    if (r.me.device.status === 'approved') await this.pinRoot().catch((e: unknown) => console.warn('nothing pinned yet:', e));
    return r;
  }

  // --- The password never leaves this device. See proof.ts in the protocol package. ---

  /**
   * Proves the password to the server, and encrypts `body` with the key that comes out of it. `first`: where the first half goes.
   * `about` names the request that this is for.
   */
  private async prove(serverUrl: string, email: string, password: string, about: string, body: object, first: (start: string) => Promise<[path: string, body: object, token?: string]>): Promise<{ proof: Proof; sealed: string; key: string | null }> {
    let salt: string;
    try {
      ({ salt } = await this.raw<{ salt: string }>(serverUrl, 'POST', '/auth/proof', { email }));
    } catch (e) {
      // Sending the password itself instead would let whoever answers like an old server have it.
      if (e instanceof ApiError && e.status === 404) throw new ApiError(404, 'old_server', `Máy chủ đang chạy bản ${APP_NAME} cũ. Cập nhật app trên máy làm máy chủ trước, rồi thử lại.`);
      throw e;
    }
    const p = await prover(await stretch(password, salt));
    const { id, answer } = await this.raw<ProofAnswer>(serverUrl, 'POST', ...(await first(p.start)));
    const done = p.finish(answer);
    // Sent even when the password is wrong, so that the server can count it and say so.
    return { proof: { id, finish: done?.finish ?? '' }, sealed: done ? await seal(done.key, 'server', about, body) : '', key: done?.key ?? null };
  }
  /** A request by this device that needs the password with it. The answer comes back encrypted where it holds a secret. */
  private async confirmed<T = void>(path: string, password: string, body: object = {}): Promise<T> {
    const about = `POST ${path}`;
    if (!this.token || this.token.expiresAt - Date.now() < 30_000) await this.refresh();
    const id = this.need();
    const { proof, sealed, key } = await this.prove(id.serverUrl, id.email, password, about, body, (start) => Promise.resolve(['/auth/proof/device', { start }, this.token!.value]));
    return this.opened<T>(key, about, await this.call('POST', path, { proof, sealed }));
  }
  /** Only someone who has the key as well can have sent this. Anything else would let whoever carries the messages make up a yes. */
  private async opened<T>(key: string | null, about: string, answer: unknown): Promise<T> {
    try {
      return await unseal<T>(key!, 'client', about, (answer as { sealed: string }).sealed);
    } catch {
      throw new ApiError(0, 'bad_response', 'Câu trả lời không đúng là của máy chủ của bạn, nên chưa chắc việc này đã xong. Có thể có ai đó ở giữa. Thử lại ở mạng khác, hoặc ngay trên máy làm máy chủ.');
    }
  }
  /** What the server keeps for a new password. */
  private async newRecord(password: string, ask: (start: string) => Promise<{ answer: string }>): Promise<{ record: string; salt: string }> {
    // The server never sees the password, so it cannot refuse a weak one.
    const weak = passwordProblem(password);
    if (weak) throw new ApiError(400, 'weak_password', weak);
    const salt = newSalt();
    const e = await enroller(await stretch(password, salt));
    return { salt, record: e.finish((await ask(e.start)).answer) };
  }
  private async signFor(id: Identity): Promise<{ deviceId: string; nonce: string; signature: string }> {
    const { nonce } = await this.raw<{ nonce: string }>(id.serverUrl, 'POST', '/auth/nonce', {});
    return { deviceId: id.deviceId, nonce, signature: await sign(id.privateKey, tokenMessage(nonce, id.deviceId)) };
  }

  private accept(r: AuthResult): void {
    this.token = { value: r.token, expiresAt: r.expiresAt };
    this.me = r.me;
  }

  /** Gets a new token by signing with the device key; no password or refresh token is ever stored. */
  private refresh(again?: { proof: Proof; sealed: string }, key: string | null = null): Promise<void> {
    return (this.refreshing ??= (async () => {
      const id = this.need();
      try {
        const r = await this.raw<AuthResult>(id.serverUrl, 'POST', '/auth/token', { ...(await this.signFor(id)), ...again });
        this.accept(again ? await this.opened<AuthResult>(key, 'POST /auth/token', r) : r);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'sign_in_again') this.emit('signInAgain', undefined);
        if (e instanceof ApiError && e.code === 'revoked') await this.forget();
        // This address is unreachable: use the other one on the next try.
        else if (e instanceof ApiError && e.code === 'network' && id.altServerUrl) {
          [id.serverUrl, id.altServerUrl] = [id.altServerUrl, id.serverUrl];
          await this.opts.store.save(id);
        }
        throw e;
      }
    })().finally(() => (this.refreshing = null)));
  }

  /** Signs out: removes this device on the server, then erases the key on this machine. Throws if neither can be done. */
  async signOut(): Promise<void> {
    if (this.identity) {
      const removed = await this.call('DELETE', `/devices/${this.identity.deviceId}`).then(() => true, () => false);
      // For the server this device is still signed in, so its key must really go. Otherwise it would be back at the next start.
      if (!removed && this.identity) await this.opts.store.clear();
    }
    await this.forget();
  }

  private async forget(): Promise<void> {
    this.disconnect();
    if (!this.identity) return;
    this.identity = null;
    this.me = null;
    this.token = null;
    // By now the key is erased, or the server refuses it. If it cannot be erased now, the next start asks the server and comes here again.
    await this.opts.store.clear().catch((e) => console.warn('the key of this device could not be erased:', e));
    this.emit('signedOut', undefined);
  }

  async recover(code: string): Promise<Me> {
    this.me = await this.call<Me>('POST', '/auth/recover', { code });
    await this.pinRoot();
    return this.me;
  }
  /**
   * Changes the server address, or adds a fallback one. The new address must be the same server:
   * it has to recognise the device's key and return the same account.
   */
  async setServer(url: string, as: 'main' | 'alt'): Promise<void> {
    const id = await this.sync();
    if (as === 'alt' && !url.trim()) {
      delete id.altServerUrl;
      return this.opts.store.save(id);
    }
    const next = LRemoteClient.normalizeUrl(url);
    const { nonce } = await this.raw<{ nonce: string }>(next, 'POST', '/auth/nonce', {});
    const r = await this.raw<AuthResult>(next, 'POST', '/auth/token', { deviceId: id.deviceId, nonce, signature: await sign(id.privateKey, tokenMessage(nonce, id.deviceId)) });
    if (r.me.accountId !== id.accountId) throw new ApiError(0, 'other_server', 'Địa chỉ này là một máy chủ khác.');
    if (as === 'alt') id.altServerUrl = next;
    else {
      id.serverUrl = next;
      this.accept(r);
      this.ws?.close();
    }
    await this.opts.store.save(id);
  }
  /** Lets one new device sign in from the internet within ten minutes, after too many wrong passwords from there have closed that way. */
  allowNewDevice = async (password: string) => new Date((await this.confirmed<{ until: string }>('/pairing', password)).until);

  // `code`: from the authenticator app, needed only where the second step is on (`me.secondStep`).
  /** Cancels all old recovery codes and creates 8 new ones. */
  renewRecoveryCodes = async (password: string, code?: string) => (await this.confirmed<{ recoveryCodes: string[] }>('/auth/recovery-codes', password, { code })).recoveryCodes;
  changePassword = async (current: string, next: string, code?: string): Promise<void> => {
    const key = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const kept = await this.newRecord(next, (start) => this.confirmed<{ answer: string }>('/auth/password/start', current, { start, key, code }));
    const about = 'POST /auth/password';
    await this.opened(key, about, await this.call('POST', '/auth/password', { sealed: await seal(key, 'server', about, kept) }));
  };

  /** The second step for new devices: first the secret for an authenticator app, then a code that proves the app has it. */
  offerSecondStep = (password: string) => this.confirmed<{ secret: string; uri: string }>('/auth/second', password);
  turnOnSecondStep = async (code: string): Promise<Me> => {
    await this.call('POST', '/auth/second/on', { code });
    return this.reloadMe();
  };
  turnOffSecondStep = async (password: string, code: string): Promise<Me> => {
    await this.confirmed('/auth/second/off', password, { code });
    return this.reloadMe();
  };

  // --- Who is there, see who.ts in the protocol package ---

  /** Proves the password for one session, whose host has asked. */
  confirmSession = (sessionId: string, password: string) => this.confirmed(`/sessions/${sessionId}/confirm`, password);
  /** Face ID or a fingerprint from now on. `k`: what WebAuthn gave. */
  setPasskey = async (password: string, k: Omit<Passkey, 'sig'>): Promise<void> => {
    const id = this.need();
    await this.confirmed('/passkey', password, { ...k, sig: await sign(id.privateKey, passkeyMessage(id.deviceId, k)) });
  };

  // --- Devices ---

  /** The desktop app has several windows sharing one key store, so reload before checking or changing pins. */
  private async sync(): Promise<Identity> {
    const id = this.need();
    const fresh = await this.opts.store.load();
    if (fresh?.deviceId === id.deviceId && this.identity === id) this.identity = fresh;
    return this.need();
  }

  async devices(): Promise<DeviceView[]> {
    const list = await this.call<DeviceView[]>('GET', '/devices');
    const id = await this.sync();
    const mine = list.find((d) => d.id === id.deviceId);
    if (mine && this.me) this.me = { ...this.me, device: mine };
    if (mine?.status === 'approved' && !Object.keys(id.anchors).length) await this.pinRoot(list);
    await this.learn(list);
    return list;
  }

  /**
   * Remembers revocations on this machine, so the server cannot silently bring a removed device back. From then on an
   * approval by a removed device counts for nothing. The devices it had let in before, and that the owner keeps, are pinned here
   * at that moment, or taking out an old machine would take out everything that was added with it. Only what an earlier list had
   * already shown: the list comes from the server, and a stolen key could sign something new in the same moment.
   */
  private async learn(list: DeviceView[]): Promise<void> {
    const id = await this.sync();
    const gone = list.filter((d) => d.status === 'revoked' && !id.revoked.includes(d.id)).map((d) => d.id);
    const approved = list.filter((d) => d.status === 'approved').map((d) => d.id).sort();
    const news = approved.join() !== id.seen?.join();
    // A device that has just joined has kept nobody, so it has nothing to ask about.
    const caughtUp = id.strict || id.fresh;
    if (!Object.keys(id.anchors).length || (!gone.length && id.strict && !news)) return;
    const [before, after] = [new Set(id.revoked), new Set([...id.revoked, ...gone])];
    for (const d of list) {
      if (d.status !== 'approved' || Object.hasOwn(id.anchors, d.id) || (id.seen && !id.seen.includes(d.id))) continue;
      // Machines from before 0.1.18 did not look at who had been removed along the way; this is where they catch up.
      const known = await isTrusted(id.accountId, d.id, list, id.anchors, before, !id.strict);
      if (known && !(await isTrusted(id.accountId, d.id, list, id.anchors, after))) {
        id.anchors[d.id] = d.publicKey;
        if (!caughtUp) id.review = [...(id.review ?? []), d.id];
      }
    }
    id.seen = approved;
    id.revoked = [...after];
    id.strict = true;
    delete id.fresh;
    await this.opts.store.save(id);
  }

  /** Devices that a removed one had let in before 0.1.18 and that stayed: ask the owner once whether they are theirs. */
  toReview(list: DeviceView[]): DeviceView[] {
    return list.filter((d) => d.status === 'approved' && this.identity?.review?.includes(d.id));
  }
  async reviewed(): Promise<void> {
    const id = await this.sync();
    delete id.review;
    await this.opts.store.save(id);
  }

  async reloadMe(): Promise<Me> {
    this.me = await this.call<Me>('GET', '/me');
    if (this.me.device.status === 'approved' && !Object.keys(this.need().anchors).length) await this.pinRoot();
    return this.me;
  }

  /** Pins this machine and the account's root device, once, right after approval. */
  private async pinRoot(list?: DeviceView[]): Promise<void> {
    const certs = list ?? (await this.call<DeviceView[]>('GET', '/devices'));
    const id = await this.sync();
    id.anchors[id.deviceId] = id.publicKey;
    const root = await findRoot(id.accountId, id.deviceId, certs);
    if (root) id.anchors[root.id] = root.publicKey;
    await this.opts.store.save(id);
  }

  /** Whether this device's approval signatures lead back to a key pinned on this machine. */
  async trusts(deviceId: string, list: DeviceView[]): Promise<boolean> {
    const id = await this.sync();
    if (list.find((d) => d.id === deviceId)?.status !== 'approved') return false;
    return isTrusted(id.accountId, deviceId, list, id.anchors, new Set(id.revoked));
  }

  /** The person confirms on this machine after comparing codes. Needed when a device joined by recovery code. */
  async trustLocally(d: DeviceView): Promise<void> {
    const id = await this.sync();
    id.anchors[d.id] = d.publicKey;
    await this.opts.store.save(id);
  }

  /** Signs the approval. Call after the person has compared the code of `d` on both screens. The server wants the account's password with it. */
  async approve(d: DeviceView, password: string): Promise<void> {
    const id = this.need();
    const signature = await sign(id.privateKey, approvalMessage(id.accountId, d.id, d.publicKey));
    await this.confirmed(`/devices/${d.id}/approve`, password, { signature });
  }
  /**
   * Takes an approved device out of the account. `others`: what becomes of the devices that it has let in, directly or
   * through others. 'too': they go as well. A list: exactly these stay; if there are more by now, the server refuses.
   */
  revoke = (deviceId: string, password: string, others: 'too' | readonly string[] = 'too') => this.confirmed(`/devices/${deviceId}/revoke`, password, { ...(others === 'too' ? { cascade: true } : { keep: others }) });
  /** Turns away a device that waits for approval. */
  reject = (deviceId: string) => this.call('DELETE', `/devices/${deviceId}`);
  rename = (deviceId: string, name: string) => this.call('PATCH', `/devices/${deviceId}`, { name });
  history = () => this.call<HistoryItem[]>('GET', '/history');
  ice = () => this.call<IceAnswer>('GET', '/ice');
  /** null: this server meters no TURN. Older servers do not know the question. */
  relayUsage = () => this.call<RelayUsage | null>('GET', '/relay').catch(() => null);

  // --- HTTP ---

  private need(): Identity {
    if (!this.identity) throw new ApiError(401, 'signed_out', 'Chưa đăng nhập.');
    return this.identity;
  }

  private async call<T = void>(method: string, path: string, body?: unknown): Promise<T> {
    const id = this.need();
    if (!this.token || this.token.expiresAt - Date.now() < 30_000) await this.refresh();
    try {
      return await this.raw<T>(id.serverUrl, method, path, body, this.token!.value);
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'unauthorized') {
        if (e instanceof ApiError && e.code === 'revoked') await this.forget();
        throw e;
      }
      await this.refresh();
      return this.raw<T>(id.serverUrl, method, path, body, this.token!.value);
    }
  }

  private async raw<T>(serverUrl: string, method: string, path: string, body?: unknown, token?: string): Promise<T> {
    let r: Response;
    let text: string;
    try {
      r = await (this.opts.fetch ?? fetch)(`${serverUrl}/api/v1${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(this.pass ? { 'x-lremote-access': this.pass } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
      text = await r.text();
    } catch {
      throw new ApiError(0, 'network', 'Không nối được tới máy chủ.');
    }
    let data: { code?: string; message?: string } | null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError(r.status, 'bad_response', `Địa chỉ này không phải máy chủ ${APP_NAME}.`);
    }
    if (r.status === 404 && !data?.code) throw new ApiError(404, 'no_such_call', data?.message ?? 'Lỗi 404');
    if (data?.code === 'access_needed') this.emit('accessNeeded', undefined);
    if (!r.ok) throw new ApiError(r.status, data?.code ?? 'error', data?.message ?? `Lỗi ${r.status}`);
    return data as T;
  }

  // --- Message link ---

  connect(): void {
    this.wanted = true;
    if (!this.ws) void this.open();
  }

  disconnect(): void {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    this.queue = [];
    this.ws?.close();
    this.ws = null;
    this.setLink('offline');
  }

  private setLink(s: LinkState): void {
    if (this.link === s) return;
    this.link = s;
    this.emit('link', s);
  }

  private async open(): Promise<void> {
    clearTimeout(this.retryTimer);
    // A retry timer can fire after connect() already opened a link; it must not touch the link state then.
    if (!this.identity || this.ws) return;
    this.setLink('connecting');
    try {
      if (!this.token || this.token.expiresAt - Date.now() < 60_000) await this.refresh();
    } catch {
      return this.scheduleRetry();
    }
    if (!this.wanted || this.ws || !this.identity) return;
    const { serverUrl } = this.identity;
    // Only browsers need this path; the receiving side always uses WebSocket.
    const viaHttp = this.refused >= 2 && this.opts.role !== 'host';
    const ws: WebSocket | HttpChannel = viaHttp
      ? new HttpChannel(`${serverUrl}/api/v1/channel`, this.token!.value, this.opts.fetch ?? ((...a) => fetch(...a)))
      : new (this.opts.WebSocket ?? WebSocket)(`${serverUrl.replace(/^http/, 'ws')}/ws`);
    this.ws = ws;
    let opened = false;
    let beat: ReturnType<typeof setInterval> | undefined;
    this.heard = Date.now();
    ws.onopen = () => {
      opened = true;
      if (!viaHttp) this.refused = 0;
      // The HTTPS channel already authenticated with the token when it opened.
      if (!viaHttp) ws.send(JSON.stringify({ t: 'auth', token: this.token!.value, role: this.opts.role ?? 'ui', v: PROTOCOL_VERSION, ...(this.opts.role === 'host' ? { meters: true as const } : {}) } satisfies ClientMessage));
      beat = setInterval(() => {
        if (Date.now() - this.heard > 45_000) ws.close();
        else ws.send('{"t":"ping"}');
      }, 15_000);
    };
    ws.onmessage = (e: { data: unknown }) => {
      this.heard = Date.now();
      const m = JSON.parse(String(e.data)) as ServerMessage;
      if (m.t === 'ready') {
        this.retry = 0;
        this.turnedAway = false;
        this.setLink('online');
        // A session still waiting in the queue has never reached the server. Resuming it first would end it.
        const unopened = new Set(this.queue.flatMap((q) => (q.t === 'session.open' ? [q.sessionId] : [])));
        if (this.resumed) for (const sessionId of this.live) if (!unopened.has(sessionId)) ws.send(JSON.stringify({ t: 'session.resume', sessionId } satisfies ClientMessage));
        this.resumed = true;
        for (const q of this.queue.splice(0)) ws.send(JSON.stringify(q));
        this.emit('devices', undefined);
      } else if (m.t === 'devices') this.emit('devices', undefined);
      else if (m.t === 'alert') this.emit('alert', { kind: String(m.kind), detail: m.detail ?? null, place: m.place ?? null });
      else if (m.t === 'session.back') {
        if (this.live.has(m.sessionId)) ws.send(JSON.stringify({ t: 'session.resume', sessionId: m.sessionId } satisfies ClientMessage));
      }
      else if (m.t === 'signed-out') void this.forget();
      else if (m.t !== 'pong') {
        if (m.t === 'error' && m.code === 'access_needed') this.emit('accessNeeded', undefined);
        this.emit('message', m);
      }
    };
    ws.onclose = (e: { code: number }) => {
      clearInterval(beat);
      if (this.ws !== ws) return;
      this.ws = null;
      if (opened || viaHttp) this.refused = 0;
      else void this.blockedOnly(serverUrl);
      if (e.code === 4001) {
        // The server has started anew and forgot its tokens, so it is there again. Do not wait as if it were not.
        this.token = null;
        if (!this.turnedAway) this.retry = 0;
        this.turnedAway = true;
      }
      if (this.wanted) this.scheduleRetry();
    };
  }

  /** A WebSocket that never opened counts as blocked only if plain HTTPS to the same server works. */
  private async blockedOnly(serverUrl: string): Promise<void> {
    const reachable = await this.raw(serverUrl, 'GET', '/health').then(() => true, () => false);
    this.refused = reachable ? this.refused + 1 : 0;
  }

  /** Quickly checks whether the message link is alive and reopens it if not. Call when the network may have changed. */
  probe(): void {
    const ws = this.ws;
    if (!this.wanted) return;
    if (!ws) {
      this.retry = 0;
      clearTimeout(this.retryTimer);
      void this.open();
      return;
    }
    if (ws.readyState !== 1 || this.probing) return;
    this.probing = true;
    const asked = Date.now();
    ws.send('{"t":"ping"}');
    setTimeout(() => {
      this.probing = false;
      if (this.ws !== ws || this.heard >= asked) return;
      // The old connection is stuck on the old address: drop it rather than wait for it to time out.
      this.ws = null;
      ws.close();
      this.retry = 0;
      this.setLink('connecting');
      void this.open();
    }, 1500);
  }

  /** Its token was refused, and no connection has worked since. */
  private turnedAway = false;
  private scheduleRetry(): void {
    if (!this.wanted) return;
    this.setLink('connecting');
    clearTimeout(this.retryTimer);
    // A restart or an update of the server takes a while, and people wait for it. After some minutes it is something else.
    const wait = Math.min(this.retry > 40 ? 30_000 : 8000, 500 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    this.retryTimer = setTimeout(() => void this.open(), wait);
  }

  send(m: ClientMessage): void {
    if (this.link === 'online' && this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
    else if (m.t !== 'ping' && this.queue.length < 200) this.queue.push(m);
  }
}
