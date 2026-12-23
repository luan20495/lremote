import {
  approvalMessage, findRoot, generateDeviceKey, isTrusted, loginMessage, PROTOCOL_VERSION, sign, tokenMessage,
  type AuthResult, type ClientMessage, type DeviceView, type HistoryItem, type Me, type Platform, type ServerMessage,
} from '@noidesk/protocol';
import { Emitter } from './emitter.js';
import type { Identity, IdentityStore } from './store.js';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type LinkState = 'offline' | 'connecting' | 'online';

interface Events {
  /** Danh sách hoặc trạng thái thiết bị vừa đổi, hãy gọi lại devices(). */
  devices: void;
  link: LinkState;
  message: ServerMessage;
  /** Thiết bị này bị thu hồi; khoá trên máy đã xoá. */
  signedOut: void;
}

export interface ClientOptions {
  store: IdentityStore;
  /** 'host' chỉ dành cho phần nhận điều khiển của app máy tính. */
  role?: 'ui' | 'host';
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

/** Đăng nhập, danh sách thiết bị, duyệt thiết bị và kênh tin tới máy chủ. */
export class NoiDeskClient extends Emitter<Events> {
  identity: Identity | null = null;
  me: Me | null = null;
  link: LinkState = 'offline';
  private token: { value: string; expiresAt: number } | null = null;
  private refreshing: Promise<void> | null = null;
  private ws: WebSocket | null = null;
  private wanted = false;
  private retry = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private queue: ClientMessage[] = [];

  constructor(private readonly opts: ClientOptions) {
    super();
  }

  static normalizeUrl(input: string): string {
    const text = input.trim();
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new ApiError(0, 'insecure', 'Chỉ dùng https, trừ khi máy chủ chạy ngay trên máy này.');
    }
    return url.origin;
  }

  // --- Tài khoản ---

  /** Khôi phục phiên đã lưu. Trả về null nếu chưa đăng nhập trên máy này. */
  async restore(): Promise<Me | null> {
    this.identity = await this.opts.store.load();
    if (!this.identity) return null;
    await this.refresh();
    return this.me;
  }

  async register(p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean; signupCode?: string }): Promise<{ me: Me; recoveryCodes: string[] }> {
    const r = await this.enroll('register', p);
    return { me: r.me, recoveryCodes: r.recoveryCodes ?? [] };
  }

  /** Thiết bị mới sẽ ở trạng thái 'pending' cho đến khi được duyệt. */
  async login(p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean }): Promise<Me> {
    return (await this.enroll('login', p)).me;
  }

  private async enroll(kind: 'register' | 'login', p: { serverUrl: string; email: string; password: string; name: string; platform: Platform; canHost: boolean; signupCode?: string }): Promise<AuthResult> {
    const serverUrl = NoiDeskClient.normalizeUrl(p.serverUrl);
    const email = p.email.trim().toLowerCase();
    const key = await generateDeviceKey();
    const { nonce } = await this.raw<{ nonce: string }>(serverUrl, 'POST', '/auth/nonce', {});
    const r = await this.raw<AuthResult>(serverUrl, 'POST', `/auth/${kind}`, {
      email, password: p.password, nonce, signature: await sign(key.privateKey, loginMessage(nonce, email)),
      device: { name: p.name, platform: p.platform, canHost: p.canHost, publicKey: key.publicKey },
      ...(p.signupCode ? { signupCode: p.signupCode } : {}),
    });
    this.identity = {
      serverUrl, accountId: r.me.accountId, email: r.me.email, deviceId: r.me.device.id,
      privateKey: key.privateKey, publicKey: key.publicKey, anchors: {}, revoked: [],
    };
    this.accept(r);
    await this.opts.store.save(this.identity);
    if (r.me.device.status === 'approved') await this.pinRoot();
    return r;
  }

  private accept(r: AuthResult): void {
    this.token = { value: r.token, expiresAt: r.expiresAt };
    this.me = r.me;
  }

  /** Xin token mới bằng chữ ký của khoá thiết bị; không có mật khẩu hay refresh token nào được lưu. */
  private refresh(): Promise<void> {
    return (this.refreshing ??= (async () => {
      const id = this.need();
      try {
        const { nonce } = await this.raw<{ nonce: string }>(id.serverUrl, 'POST', '/auth/nonce', {});
        this.accept(await this.raw<AuthResult>(id.serverUrl, 'POST', '/auth/token', {
          deviceId: id.deviceId, nonce, signature: await sign(id.privateKey, tokenMessage(nonce, id.deviceId)),
        }));
      } catch (e) {
        if (e instanceof ApiError && e.code === 'revoked') await this.forget();
        throw e;
      }
    })().finally(() => (this.refreshing = null)));
  }

  /** Đăng xuất: huỷ thiết bị này ở máy chủ rồi xoá khoá trên máy. */
  async signOut(): Promise<void> {
    if (this.identity) await this.call('DELETE', `/devices/${this.identity.deviceId}`).catch(() => undefined);
    await this.forget();
  }

  private async forget(): Promise<void> {
    this.disconnect();
    if (!this.identity) return;
    this.identity = null;
    this.me = null;
    this.token = null;
    await this.opts.store.clear();
    this.emit('signedOut', undefined);
  }

  async recover(code: string): Promise<Me> {
    this.me = await this.call<Me>('POST', '/auth/recover', { code });
    await this.pinRoot();
    return this.me;
  }
  changePassword = (current: string, next: string) => this.call('POST', '/auth/password', { current, next });

  // --- Thiết bị ---

  /** App máy tính có nhiều cửa sổ dùng chung một kho khoá, nên đọc lại trước khi xét hay sửa phần đã ghim. */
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
    // Nhớ việc thu hồi ngay trên máy, để máy chủ không âm thầm khôi phục một thiết bị đã bỏ.
    const gone = list.filter((d) => d.status === 'revoked' && !id.revoked.includes(d.id)).map((d) => d.id);
    if (gone.length) {
      id.revoked.push(...gone);
      await this.opts.store.save(id);
    }
    if (mine?.status === 'approved' && !Object.keys(id.anchors).length) await this.pinRoot(list);
    return list;
  }

  async reloadMe(): Promise<Me> {
    this.me = await this.call<Me>('GET', '/me');
    if (this.me.device.status === 'approved' && !Object.keys(this.need().anchors).length) await this.pinRoot();
    return this.me;
  }

  /** Ghim chính máy này và thiết bị gốc của tài khoản, một lần, ngay sau khi được duyệt. */
  private async pinRoot(list?: DeviceView[]): Promise<void> {
    const certs = list ?? (await this.call<DeviceView[]>('GET', '/devices'));
    const id = await this.sync();
    id.anchors[id.deviceId] = id.publicKey;
    const root = await findRoot(id.accountId, id.deviceId, certs);
    if (root) id.anchors[root.id] = root.publicKey;
    await this.opts.store.save(id);
  }

  /** Thiết bị này có chữ ký duyệt dẫn về một khoá đã ghim trên máy không. */
  async trusts(deviceId: string, list: DeviceView[]): Promise<boolean> {
    const id = await this.sync();
    if (list.find((d) => d.id === deviceId)?.status !== 'approved') return false;
    return isTrusted(id.accountId, deviceId, list, id.anchors, new Set(id.revoked));
  }

  /** Người dùng tự xác nhận trên máy này, sau khi so mã. Cần khi một thiết bị vào bằng mã khôi phục. */
  async trustLocally(d: DeviceView): Promise<void> {
    const id = await this.sync();
    id.anchors[d.id] = d.publicKey;
    await this.opts.store.save(id);
  }

  /** Ký duyệt. Gọi sau khi người dùng đã so mã của `d` trên hai màn hình. */
  async approve(d: DeviceView): Promise<void> {
    const id = this.need();
    const signature = await sign(id.privateKey, approvalMessage(id.accountId, d.id, d.publicKey));
    await this.call('POST', `/devices/${d.id}/approve`, { signature });
  }
  revoke = (deviceId: string, cascade = false) => this.call('DELETE', `/devices/${deviceId}${cascade ? '?cascade=1' : ''}`);
  rename = (deviceId: string, name: string) => this.call('PATCH', `/devices/${deviceId}`, { name });
  history = () => this.call<HistoryItem[]>('GET', '/history');
  ice = () => this.call<{ iceServers: RTCIceServer[] }>('GET', '/ice');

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
    try {
      r = await (this.opts.fetch ?? fetch)(`${serverUrl}/api/v1${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ApiError(0, 'network', 'Không nối được tới máy chủ.');
    }
    const text = await r.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError(r.status, 'bad_response', 'Địa chỉ này không phải máy chủ NoiDesk.');
    }
    if (!r.ok) throw new ApiError(r.status, data?.code ?? 'error', data?.message ?? `Lỗi ${r.status}`);
    return data as T;
  }

  // --- Kênh tin ---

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
    if (!this.identity) return;
    this.setLink('connecting');
    try {
      if (!this.token || this.token.expiresAt - Date.now() < 60_000) await this.refresh();
    } catch {
      return this.scheduleRetry();
    }
    if (!this.wanted || this.ws || !this.identity) return;
    const ws = new (this.opts.WebSocket ?? WebSocket)(`${this.identity.serverUrl.replace(/^http/, 'ws')}/ws`);
    this.ws = ws;
    let beat: ReturnType<typeof setInterval> | undefined;
    let heard = Date.now();
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'auth', token: this.token!.value, role: this.opts.role ?? 'ui', v: PROTOCOL_VERSION } satisfies ClientMessage));
      beat = setInterval(() => {
        if (Date.now() - heard > 45_000) ws.close();
        else ws.send('{"t":"ping"}');
      }, 15_000);
    };
    ws.onmessage = (e) => {
      heard = Date.now();
      const m = JSON.parse(String(e.data)) as ServerMessage;
      if (m.t === 'ready') {
        this.retry = 0;
        this.setLink('online');
        for (const q of this.queue.splice(0)) ws.send(JSON.stringify(q));
        this.emit('devices', undefined);
      } else if (m.t === 'devices') this.emit('devices', undefined);
      else if (m.t === 'signed-out') void this.forget();
      else if (m.t !== 'pong') this.emit('message', m);
    };
    ws.onclose = (e) => {
      clearInterval(beat);
      if (this.ws !== ws) return;
      this.ws = null;
      if (e.code === 4001) this.token = null;
      if (this.wanted) this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    if (!this.wanted) return;
    this.setLink('connecting');
    clearTimeout(this.retryTimer);
    const wait = Math.min(30_000, 500 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    this.retryTimer = setTimeout(() => void this.open(), wait);
  }

  send(m: ClientMessage): void {
    if (this.link === 'online' && this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
    else if (m.t !== 'ping' && this.queue.length < 200) this.queue.push(m);
  }
}
