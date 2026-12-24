import { Body, CanActivate, Controller, createParamDecorator, ExecutionContext, Get, Inject, Injectable, Post, Req, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { loginMessage, PROTOCOL_VERSION, tokenMessage, verifyNamed, type AuthResult, type Me } from '@lremote/protocol';
import type { Request } from 'express';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import { Db, type Query } from './db.js';
import { DeviceService, type DeviceRow } from './devices.js';
import { fail, Pairing, RateLimiter, TokenStore } from './limits.js';
import { isOutside, limitKey } from './origin.js';
import { hash, verifyHash } from './password.js';
import { email, newPassword, registration, str, uuid } from './validate.js';

export const CONFIG = Symbol('CONFIG');
export const SECRET = Symbol('SECRET');

/** Where a request came from. */
interface From {
  /** Address for limits; an IPv6 /64 counts as one. */
  ip: string;
  outside: boolean;
}
export interface Principal {
  accountId: string;
  device: DeviceRow;
}
/** New devices from the internet may try passwords, but one account takes this many tries a day from all of them together. */
const STRANGER_TRIES = 100;
const MAX_PENDING = 10;
const ALLOW_PENDING = 'allowPending';
/** Lets a device that is not approved yet call this. By default every API requires an approved device. */
export const AllowPending = () => SetMetadata(ALLOW_PENDING, true);
export const Who = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().principal as Principal);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { principal: Principal }>();
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization ?? '');
    const info = m && this.tokens.check(m[1]!);
    if (!info) throw fail(401, 'unauthorized', 'Cần đăng nhập lại.');
    // Reload the state every time, so a revocation takes effect at once.
    const device = await this.devices.row(info.accountId, info.deviceId);
    if (!device || device.status === 'revoked') throw fail(401, 'revoked', 'Thiết bị này đã bị thu hồi.');
    if (device.status !== 'approved' && !this.reflector.get<boolean>(ALLOW_PENDING, ctx.getHandler())) {
      throw fail(403, 'device_pending', 'Thiết bị này đang chờ duyệt.');
    }
    req.principal = { accountId: info.accountId, device };
    return true;
  }
}

@Injectable()
export class AuthService {
  /** A dummy hash, so response time does not reveal which emails have accounts. */
  private readonly dummy = hash('dummy-password-to-even-out-timing');

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SECRET) private readonly secret: string,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(Pairing) private readonly pairing: Pairing,
  ) {}

  private codeHash(code: string): string {
    return createHmac('sha256', this.secret).update(code.toUpperCase().replace(/[^0-9A-Z]/g, '')).digest('hex');
  }

  private async result(accountId: string, mail: string, deviceId: string, recoveryCodes?: string[]): Promise<AuthResult> {
    const me: Me = { accountId, email: mail, device: await this.devices.view(accountId, deviceId) };
    return { ...this.tokens.issueToken(accountId, deviceId), me, ...(recoveryCodes ? { recoveryCodes } : {}) };
  }

  /** The device must sign the nonce, proving it holds the private key of the public key it sends. */
  private async proveKey(body: Record<string, unknown>, mail: string) {
    const device = registration(body['device']);
    const nonce = str(body['nonce'], 'nonce', 100);
    this.tokens.useNonce(nonce);
    if (!(await verifyNamed(device.publicKey, (n) => loginMessage(nonce, mail, n), str(body['signature'], 'signature', 200)))) {
      throw fail(401, 'bad_signature', 'Thiết bị không chứng minh được khoá của nó.');
    }
    return device;
  }

  async register(body: Record<string, unknown>, { ip, outside }: From): Promise<AuthResult> {
    this.limiter.hit(`register:${ip}`, 10 * this.config.ipLimitScale, 3_600_000);
    // The very first account owns the server, so without an invite code it is created from the local network only.
    if (outside && !this.config.signupCode) throw signupClosed();
    const mail = email(body['email']);
    const password = newPassword(body['password']);
    const device = await this.proveKey(body, mail);
    if (this.config.signupCode && body['signupCode'] !== this.config.signupCode) {
      throw fail(403, 'signup_code', 'Cần đúng mã mời để tạo tài khoản.');
    }
    const passwordHash = await hash(password);
    const accountId = randomUUID();
    const deviceId = randomUUID();
    const recoveryCodes = Array.from({ length: 8 }, recoveryCode);
    await this.db.transaction(async (q) => {
      await q('lock table accounts in exclusive mode');
      if (!this.config.signupCode && (await q('select 1 from accounts limit 1')).length) {
        throw signupClosed();
      }
      if ((await q('select 1 from accounts where email = $1', [mail])).length) {
        throw fail(409, 'email_taken', 'Email này đã có tài khoản. Hãy đăng nhập.');
      }
      await q('insert into accounts(id, email, password_hash) values ($1,$2,$3)', [accountId, mail, passwordHash]);
      // The first device is the root of the chain of trust.
      await this.devices.insert(q, accountId, deviceId, device, 'approved');
      for (const c of recoveryCodes) await q('insert into recovery_codes(account_id, code_hash) values ($1,$2)', [accountId, this.codeHash(c)]);
      await event(q, accountId, deviceId, 'account.created', null);
    });
    return this.result(accountId, mail, deviceId, recoveryCodes);
  }

  async login(body: Record<string, unknown>, { ip, outside }: From): Promise<AuthResult> {
    const mail = email(body['email']);
    this.limiter.hit(`login-ip:${ip}`, 30 * this.config.ipLimitScale, 900_000);
    const password = str(body['password'], 'Mật khẩu', 200);
    const device = await this.proveKey(body, mail);
    const acc = (await this.db.query('select id, password_hash from accounts where email = $1', [mail]))[0];
    const open = !!acc && !!this.pairing.until(acc['id']);
    // Strangers, the local network and each known device are counted apart, so guessing from the internet locks out nobody else.
    // Unknown emails are counted and answered the same way, so an outsider learns nothing.
    const tries = !outside ? `login:${mail}` : acc && (await this.known(acc['id'], device.publicKey)) ? `login-key:${device.publicKey}` : `login-out:${ip}:${mail}`;
    this.limiter.hit(tries, 10, 900_000);
    const stranger = tries.startsWith('login-out:');
    if (stranger && !open) {
      try {
        this.limiter.hit(`login-out:${mail}`, STRANGER_TRIES, 86_400_000);
      } catch {
        throw fail(403, 'pairing_closed', 'Có quá nhiều lần thử mật khẩu từ internet, nên máy chủ tạm không nhận thiết bị mới từ ngoài. Trên một máy đã duyệt, mở Thiết bị > Thêm thiết bị, bấm "Cho thiết bị mới vào trong 10 phút", rồi thử lại.');
      }
    }
    const ok = await verifyHash(acc?.['password_hash'] ?? (await this.dummy), password);
    if (!acc || !ok) {
      if (acc) await event(this.db.query, acc['id'], null, 'login.failed', ip);
      throw fail(401, 'bad_credentials', 'Email hoặc mật khẩu không đúng.');
    }
    this.limiter.clear(tries);
    const accountId = acc['id'] as string;
    const deviceId = await this.db.transaction(async (q) => {
      await q('select id from accounts where id = $1 for update', [accountId]);
      const old = (await q('select id, account_id, status from devices where public_key = $1', [device.publicKey]))[0];
      if (old) {
        if (old['account_id'] !== accountId || old['status'] === 'revoked') throw fail(403, 'revoked', 'Khoá thiết bị này không dùng được nữa.');
        return old['id'] as string;
      }
      // A correct password only creates a PENDING device; it cannot see or control anything yet.
      await q("delete from devices where account_id = $1 and status = 'pending' and created_at < now() - interval '1 day'", [accountId]);
      const pending = await q("select count(*)::int as n from devices where account_id = $1 and status = 'pending'", [accountId]);
      if (pending[0]!['n'] >= MAX_PENDING) throw fail(429, 'too_many_pending', 'Có quá nhiều thiết bị đang chờ duyệt.');
      // Someone who knows the password still cannot fill the list from the internet and keep the local network out.
      if (stranger && !open) this.limiter.hit(`pending-out:${accountId}`, MAX_PENDING / 2, 86_400_000);
      const id = randomUUID();
      await this.devices.insert(q, accountId, id, device, 'pending');
      await event(q, accountId, id, 'device.requested', device.name);
      this.pairing.close(accountId);
      return id;
    });
    this.devices.changed(accountId);
    return this.result(accountId, mail, deviceId);
  }

  private async known(accountId: string, publicKey: string): Promise<boolean> {
    return !!(await this.db.query("select 1 from devices where account_id = $1 and public_key = $2 and status <> 'revoked'", [accountId, publicKey])).length;
  }

  async token(body: Record<string, unknown>, { ip }: From): Promise<AuthResult> {
    this.limiter.hit(`token:${ip}`, 300 * this.config.ipLimitScale, 900_000);
    const deviceId = uuid(body['deviceId'], 'deviceId');
    const nonce = str(body['nonce'], 'nonce', 100);
    this.tokens.useNonce(nonce);
    const row = (await this.db.query(
      'select d.account_id, d.public_key, d.status, a.email from devices d join accounts a on a.id = d.account_id where d.id = $1', [deviceId],
    ))[0];
    const ok = row && (await verifyNamed(row['public_key'], (n) => tokenMessage(nonce, deviceId, n), str(body['signature'], 'signature', 200)));
    if (!ok || row['status'] === 'revoked') throw fail(401, 'revoked', 'Thiết bị này không còn trong tài khoản.');
    return this.result(row['account_id'], row['email'], deviceId);
  }

  async recover(who: Principal, body: Record<string, unknown>): Promise<Me> {
    this.limiter.hit(`recover:${who.accountId}`, 10, 3_600_000);
    if (who.device.status !== 'pending') throw fail(409, 'not_pending', 'Thiết bị này đã được duyệt.');
    const code = this.codeHash(str(body['code'], 'Mã khôi phục', 60));
    await this.db.transaction(async (q) => {
      const used = await q('update recovery_codes set used_at = now() where account_id = $1 and code_hash = $2 and used_at is null returning code_hash', [who.accountId, code]);
      if (!used.length) throw fail(403, 'bad_code', 'Mã khôi phục không đúng hoặc đã dùng.');
      await q("update devices set status = 'approved', approved_by = null, approval_sig = null where id = $1", [who.device.id]);
      await event(q, who.accountId, who.device.id, 'device.recovered', who.device.name);
    });
    this.limiter.clear(`recover:${who.accountId}`);
    this.devices.promoted(who.device.id);
    this.devices.changed(who.accountId);
    return this.me({ ...who, device: (await this.devices.row(who.accountId, who.device.id))! });
  }

  /** Replaces all recovery codes, for example after a leak. Requires the password, since a code opens the account. */
  async renewCodes(who: Principal, body: Record<string, unknown>): Promise<{ recoveryCodes: string[] }> {
    await this.checkPassword(who, body['password']);
    const recoveryCodes = Array.from({ length: 8 }, recoveryCode);
    await this.db.transaction(async (q) => {
      await q('delete from recovery_codes where account_id = $1', [who.accountId]);
      for (const c of recoveryCodes) await q('insert into recovery_codes(account_id, code_hash) values ($1,$2)', [who.accountId, this.codeHash(c)]);
      await event(q, who.accountId, who.device.id, 'codes.renewed', null);
    });
    return { recoveryCodes };
  }

  private async checkPassword(who: Principal, password: unknown): Promise<void> {
    this.limiter.hit(`password:${who.accountId}`, 10, 900_000);
    const acc = (await this.db.query('select password_hash from accounts where id = $1', [who.accountId]))[0]!;
    if (!(await verifyHash(acc['password_hash'], str(password, 'Mật khẩu hiện tại', 200)))) {
      throw fail(403, 'bad_credentials', 'Mật khẩu hiện tại không đúng.');
    }
  }

  async changePassword(who: Principal, body: Record<string, unknown>): Promise<void> {
    await this.checkPassword(who, body['current']);
    await this.db.query('update accounts set password_hash = $2 where id = $1', [who.accountId, await hash(newPassword(body['next']))]);
    // Whoever is waiting came in with the old password.
    for (const d of await this.db.query("select id from devices where account_id = $1 and status = 'pending'", [who.accountId])) await this.devices.revoke(who.accountId, who.device, d['id'], false);
    await event(this.db.query, who.accountId, who.device.id, 'password.changed', null);
  }

  /** Only for the machine running the server; no API calls it. The new password still only creates pending devices. */
  async resetPassword(mail: string, next: string): Promise<void> {
    const to = email(mail);
    const passwordHash = await hash(newPassword(next));
    const acc = (await this.db.query('update accounts set password_hash = $2 where email = $1 returning id', [to, passwordHash]))[0];
    if (!acc) throw fail(404, 'not_found', 'Máy chủ này không có tài khoản đó.');
    this.limiter.clear(`login:${to}`);
    this.limiter.clear(`password:${acc['id']}`);
    await event(this.db.query, acc['id'], null, 'password.reset', null);
  }
  emails = async (): Promise<string[]> => (await this.db.query('select email from accounts order by created_at')).map((r) => r['email'] as string);

  async me(who: Principal): Promise<Me> {
    const acc = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!;
    return { accountId: who.accountId, email: acc['email'], device: await this.devices.view(who.accountId, who.device.id) };
  }
}

const signupClosed = () => fail(403, 'signup_closed', 'Máy chủ này không mở đăng ký. Hỏi người quản trị mã mời.');

const recoveryCode = () => {
  const abc = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const part = () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('');
  return `${part()}-${part()}-${part()}-${part()}`;
};

export async function event(q: Query, accountId: string, deviceId: string | null, kind: string, detail: string | null): Promise<void> {
  await q('insert into events(account_id, device_id, kind, detail) values ($1,$2,$3,$4)', [accountId, deviceId, kind, detail]);
}

type Body_ = Record<string, unknown>;
const obj = (b: unknown): Body_ => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Body_) : {});

@Controller('api/v1')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private from(q: Request): From {
    return { ip: limitKey(q.ip), outside: isOutside(q, this.config.trustProxy) };
  }

  @Get('health')
  health() {
    return { name: 'lremote', protocol: PROTOCOL_VERSION };
  }
  @Post('auth/nonce')
  nonce(@Req() q: Request) {
    this.limiter.hit(`nonce:${this.from(q).ip}`, 600 * this.config.ipLimitScale, 900_000);
    return { nonce: this.tokens.issueNonce() };
  }
  @Post('auth/register')
  register(@Body() b: unknown, @Req() q: Request) {
    return this.auth.register(obj(b), this.from(q));
  }
  @Post('auth/login')
  login(@Body() b: unknown, @Req() q: Request) {
    return this.auth.login(obj(b), this.from(q));
  }
  @Post('auth/token')
  token(@Body() b: unknown, @Req() q: Request) {
    return this.auth.token(obj(b), this.from(q));
  }
  @Get('me')
  @AllowPending()
  @UseGuards(AuthGuard)
  me(@Who() who: Principal) {
    return this.auth.me(who);
  }
  @Post('auth/recover')
  @AllowPending()
  @UseGuards(AuthGuard)
  recover(@Who() who: Principal, @Body() b: unknown) {
    return this.auth.recover(who, obj(b));
  }
  @Post('auth/recovery-codes')
  @UseGuards(AuthGuard)
  codes(@Who() who: Principal, @Body() b: unknown) {
    return this.auth.renewCodes(who, obj(b));
  }
  @Post('auth/password')
  @UseGuards(AuthGuard)
  async password(@Who() who: Principal, @Body() b: unknown) {
    await this.auth.changePassword(who, obj(b));
    return { ok: true };
  }
}
