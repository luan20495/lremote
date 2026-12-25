import { Body, CanActivate, Controller, createParamDecorator, ExecutionContext, Get, HttpCode, Inject, Injectable, Post, Req, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { APP_NAME, loginMessage, PROTOCOL_VERSION, seal, tokenMessage, unseal, verifyNamed, type AuthResult, type DeviceRegistration, type Me, type ProofAnswer } from '@lremote/protocol';
import type { Request } from 'express';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { Access, accessNeeded } from './access.js';
import { CONFIG, SECRET, type Config } from './config.js';
import { Db, type Query, type Row } from './db.js';
import { DeviceService, type DeviceRow } from './devices.js';
import { fail, Pairing, RateLimiter, TokenStore } from './limits.js';
import { isOutside, limitKey, networkKey, placeOf } from './origin.js';
import { Passwords, type Turn } from './password.js';
import { checkCode, lock, newSecret, unlock } from './second.js';
import { email, newPassword, registration, str, uuid } from './validate.js';


/** Where a request came from. */
interface From {
  /** Address for limits; an IPv6 /64 counts as one. */
  ip: string;
  outside: boolean;
  /** For the history. */
  place: string;
  /** It may do what Cloudflare Access is there to guard, see access.ts. */
  passed: boolean;
}
export interface Principal {
  accountId: string;
  device: DeviceRow;
}
type Fields = Record<string, unknown>;
/** What the tries of one sign-in are counted by. */
interface Gate { stranger: boolean; turn: Turn; tries: string }
/** What a started proof is for: a device that signs in, or one that is signed in and needs the password once more. */
type Purpose = { for: 'sign-in'; mail: string; device: DeviceRegistration; gate: Gate } | { for: 'device'; deviceId: string };
/** A request whose password was right. */
interface Confirmed {
  body: Fields;
  /** Encrypts an answer that only the person who typed the password may read. Apps from before 0.1.19 get it as it is. */
  reply<T extends object>(value: T): Promise<T | { sealed: string }>;
}
const MAX_PENDING = 10;
const [QUARTER, HOUR, DAY] = [900_000, 3_600_000, 86_400_000];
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
  /** Secrets of the second step that nobody has confirmed with a code yet. */
  private readonly offered = new Map<string, { secret: string; until: number }>();
  /** Someone had the right password, and the code did not follow. By account. */
  private readonly missingCode = new Map<string, NodeJS.Timeout>();
  /** Password changes between their two requests, with the key that the first one was encrypted with. By device. */
  private readonly changing = new Map<string, { key: string; until: number }>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SECRET) private readonly secret: string,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(Pairing) private readonly pairing: Pairing,
    @Inject(Passwords) private readonly passwords: Passwords,
  ) {}

  private codeHash(code: string): string {
    return createHmac('sha256', this.secret).update(code.toUpperCase().replace(/[^0-9A-Z]/g, '')).digest('hex');
  }

  private async result(accountId: string, mail: string, deviceId: string, recoveryCodes?: string[]): Promise<AuthResult> {
    const me: Me = { accountId, email: mail, device: await this.devices.view(accountId, deviceId), ...(await this.aboutPassword(accountId)) };
    return { ...this.tokens.issueToken(accountId, deviceId), me, ...(recoveryCodes ? { recoveryCodes } : {}) };
  }

  // --- Proving the password without sending it ---

  /** Without `start`: the salt, which the apps need first. */
  async proof(body: Fields, from: From): Promise<ProofAnswer | { salt: string }> {
    this.limiter.hit(`proof:${from.ip}`, 200 * this.config.ipLimitScale, QUARTER);
    const mail = email(body['email']);
    if (body['start'] === undefined) return { salt: await this.passwords.salt(mail) };
    if (body['deviceId'] !== undefined) {
      // A browser whose day is over has no token, so it signs for itself.
      const row = await this.signedDevice(body, from.passed);
      if (row['email'] !== mail) throw fail(401, 'revoked', 'Thiết bị này không còn trong tài khoản.');
      return this.proofFor({ accountId: row['account_id'], device: (await this.devices.row(row['account_id'], row['id']))! }, body);
    }
    this.perAddress(from.ip);
    const device = await this.proveKey(body, mail);
    const gate = await this.gate(mail, device.publicKey, from);
    return this.passwords.begin<Purpose>(mail, body['start'], { for: 'sign-in', mail, device, gate }, () => void this.wrongAtSignIn(mail, from.place), gate.turn);
  }
  async proofFor(who: Principal, body: Fields): Promise<ProofAnswer> {
    this.countTry(who);
    const mail = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!['email'] as string;
    return this.passwords.begin<Purpose>(mail, body['start'], { for: 'device', deviceId: who.device.id }, () => void this.wrongHere(who));
  }
  /** Opens what came with a proof. `about` has to be what the app encrypted it for, so nobody on the way can use it elsewhere. */
  private async open(key: string, about: string, sealed: unknown): Promise<Fields> {
    try {
      return obj(await unseal(key, 'server', about, str(sealed, 'sealed', 20_000)));
    } catch {
      throw fail(400, 'invalid', 'sealed không hợp lệ');
    }
  }

  /** The device must sign the nonce, proving it holds the private key of the public key it sends. */
  private async proveKey(body: Fields, mail: string) {
    const device = registration(body['device']);
    const nonce = str(body['nonce'], 'nonce', 100);
    this.tokens.useNonce(nonce);
    if (!(await verifyNamed(device.publicKey, (n) => loginMessage(nonce, mail, n), str(body['signature'], 'signature', 200)))) {
      throw fail(401, 'bad_signature', 'Thiết bị không chứng minh được khoá của nó.');
    }
    return device;
  }

  async register(body: Fields, { ip, outside, place, passed }: From): Promise<AuthResult> {
    if (!passed) throw accessNeeded();
    this.limiter.hitForGood(`register:${ip}`, 10 * this.config.ipLimitScale, HOUR);
    // The very first account owns the server, so without an invite code it is created from the local network only.
    if (outside && !this.config.signupCode) throw signupClosed();
    const mail = email(body['email']);
    const proven = body['record'] !== undefined;
    const password = proven ? null : newPassword(body['password']);
    const device = await this.proveKey(body, mail);
    this.checkInvite(body);
    const { record, salt } = password === null ? kept(body) : await this.passwords.make(mail, password);
    const accountId = randomUUID();
    const deviceId = randomUUID();
    // Apps from 0.1.19 on ask for them right after, encrypted.
    const recoveryCodes = proven ? undefined : Array.from({ length: 8 }, recoveryCode);
    await this.db.transaction(async (q) => {
      await q('lock table accounts in exclusive mode');
      if (!this.config.signupCode && (await q('select 1 from accounts limit 1')).length) {
        throw signupClosed();
      }
      if ((await q('select 1 from accounts where email = $1', [mail])).length) {
        throw emailTaken();
      }
      await q('insert into accounts(id, email, password_hash, record, salt) values ($1,$2,$3,$4,$5)', [accountId, mail, '', record, salt]);
      // The first device is the root of the chain of trust.
      await this.devices.insert(q, accountId, deviceId, device, 'approved');
      for (const c of recoveryCodes ?? []) await q('insert into recovery_codes(account_id, code_hash) values ($1,$2)', [accountId, this.codeHash(c)]);
      await event(q, accountId, deviceId, 'account.created', null, place);
    });
    return this.result(accountId, mail, deviceId, recoveryCodes);
  }

  private checkInvite(body: Fields): void {
    if (this.config.signupCode && body['signupCode'] !== this.config.signupCode) throw fail(403, 'signup_code', 'Cần đúng mã mời để tạo tài khoản.');
  }
  /**
   * The first half of a sign-up. Only for an email without an account: answered for an existing one, it would let strangers
   * try passwords without being counted.
   */
  async enroll(body: Fields, { ip, outside, passed }: From): Promise<{ answer: string }> {
    if (!passed) throw accessNeeded();
    this.limiter.hitForGood(`register:${ip}`, 10 * this.config.ipLimitScale, HOUR);
    if (outside && !this.config.signupCode) throw signupClosed();
    this.checkInvite(body);
    const mail = email(body['email']);
    if (!this.config.signupCode && (await this.db.query('select 1 from accounts limit 1')).length) throw signupClosed();
    if ((await this.db.query('select 1 from accounts where email = $1', [mail])).length) throw emailTaken();
    return { answer: await this.passwords.enroll(mail, body['start']) };
  }

  private perAddress(ip: string): void {
    this.limiter.hit(`login-ip:${ip}`, 30 * this.config.ipLimitScale, QUARTER);
    // One customer can hold a /48, which is 65,536 of the addresses counted above.
    if (ip.includes(':')) this.limiter.hit(`login-net:${networkKey(ip)}`, 60 * this.config.ipLimitScale, QUARTER);
  }

  /**
   * Counts one try, or refuses it. Strangers, the local network and each known device are counted apart, so guessing from the
   * internet locks out nobody else. Unknown emails are counted and answered the same way, so an outsider learns nothing.
   */
  private async gate(mail: string, publicKey: string, { ip, outside, place, passed }: From): Promise<Gate> {
    const accountId = (await this.db.query('select id from accounts where email = $1', [mail]))[0]?.['id'] as string | undefined;
    const open = !!accountId && !!this.pairing.until(accountId);
    // The same questions to the database for an unknown email, so that it takes as long.
    const known = (await this.known(accountId ?? NOBODY, publicKey)) && !!accountId;
    // By what the server wrote down when the device joined, not by what it calls itself now.
    if (!passed && (!known || (await this.db.query("select 1 from devices where public_key = $1 and platform = 'web'", [publicKey])).length)) throw accessNeeded();
    const stranger = outside && !known;
    const tries = known ? `login-key:${publicKey}` : stranger ? `login-out:${ip}:${mail}` : `login:${mail}`;
    try {
      this.limiter.hitForGood(tries, 10, QUARTER);
      if (!known && !open) this.limiter.hitForGood(stranger ? `login-out:${mail}` : `login-in:${mail}`, stranger ? this.config.strangerTries : this.config.localTries, DAY);
    } catch (e) {
      if (accountId) await this.refused(accountId, place);
      if (known || this.limiter.has(tries, 10)) throw e;
      throw fail(403, 'pairing_closed', `Có quá nhiều lần thử mật khẩu từ ${stranger ? 'internet, nên máy chủ tạm không nhận thiết bị mới từ ngoài' : 'mạng này, nên máy chủ tạm không nhận thiết bị mới từ đây'}. Trên một máy đã duyệt, mở Thiết bị > Thêm thiết bị, bấm "Cho thiết bị mới vào từ internet, 10 phút", rồi thử lại.`);
    }
    const turn = !stranger ? 'first' : open ? 'door' : 'stranger';
    // All strangers together, whatever addresses and emails they use.
    if (turn !== 'first') this.limiter.hit(turn === 'door' ? 'at-the-door' : 'strangers', 60 * this.config.ipLimitScale, 60_000);
    return { stranger, turn, tries };
  }
  private async wrongAtSignIn(mail: string, place: string): Promise<void> {
    try {
      const acc = (await this.db.query('select id from accounts where email = $1', [mail]))[0];
      if (acc) await this.failed(acc['id'], 'login.failed', place);
    } catch (e) {
      console.error('history:', e instanceof Error ? e.message : e);
    }
  }

  async login(body: Fields, from: From): Promise<AuthResult | { sealed: string }> {
    const { place, outside } = from;
    let mail: string;
    let device: DeviceRegistration;
    let gate: Gate;
    let ok: boolean;
    let code = body['code'];
    let answer = plainly;
    if (body['proof'] === undefined) {
      // Apps from before 0.1.19 send the password itself.
      mail = email(body['email']);
      this.perAddress(from.ip);
      const password = str(body['password'], 'Mật khẩu', 200);
      device = await this.proveKey(body, mail);
      gate = await this.gate(mail, device.publicKey, from);
      ok = await this.passwords.check(mail, password, gate.turn);
    } else {
      const { key, data } = await this.passwords.finish<Purpose>(body['proof']);
      if (data.for !== 'sign-in') throw fail(400, 'invalid', 'proof không hợp lệ');
      ({ mail, device, gate } = data);
      ok = key !== null;
      if (key !== null) {
        answer = sealedWith(key, 'POST /auth/login');
        const sent = await this.open(key, 'POST /auth/login', body['sealed']);
        // The person's own device, not one that somebody on the way put in its place.
        if (sent['publicKey'] !== device.publicKey) throw fail(401, 'bad_signature', 'Thiết bị không chứng minh được khoá của nó.');
        code = sent['code'];
      }
    }
    const { stranger, tries, turn } = gate;
    const acc = (await this.db.query('select id, second_secret from accounts where email = $1', [mail]))[0];
    if (!acc || !ok) {
      // Without waiting, because only an existing account has a history to write.
      void this.wrongAtSignIn(mail, place);
      throw fail(401, 'bad_credentials', 'Email hoặc mật khẩu không đúng.');
    }
    const accountId = acc['id'] as string;
    if (acc['second_secret']) await this.secondStep(accountId, code, stranger ? 'out' : 'in', place);
    this.limiter.clearForGood(tries);
    if (!outside) this.limiter.clearForGood(`login-in:${mail}`);
    const deviceId = await this.db.transaction(async (q) => {
      await q('select id from accounts where id = $1 for update', [accountId]);
      const old = (await q('select id, account_id, status from devices where public_key = $1', [device.publicKey]))[0];
      if (old) {
        if (old['account_id'] !== accountId || old['status'] === 'revoked') throw fail(403, 'revoked', 'Khoá thiết bị này không dùng được nữa.');
        await q('update devices set signed_in_at = now() where id = $1', [old['id']]);
        return old['id'] as string;
      }
      // A correct password only creates a PENDING device; it cannot see or control anything yet.
      await q("delete from devices where account_id = $1 and status = 'pending' and created_at < now() - interval '1 day'", [accountId]);
      const pending = await q("select count(*)::int as n from devices where account_id = $1 and status = 'pending'", [accountId]);
      if (pending[0]!['n'] >= MAX_PENDING) throw fail(429, 'too_many_pending', 'Có quá nhiều thiết bị đang chờ duyệt.');
      // Someone who knows the password still cannot fill the list from the internet and keep the local network out.
      if (turn === 'stranger') this.limiter.hitForGood(`pending-out:${accountId}`, MAX_PENDING / 2, DAY);
      const id = randomUUID();
      await this.devices.insert(q, accountId, id, device, 'pending');
      await event(q, accountId, id, 'device.requested', device.name, place);
      this.pairing.close(accountId);
      return id;
    });
    this.devices.tell(accountId, deviceId, 'device.requested', device.name, place);
    this.devices.changed(accountId);
    return answer(await this.result(accountId, mail, deviceId));
  }

  /** Writes a wrong try down. The devices hear of it at the third of its kind within six hours; one or two are typing mistakes. */
  private async failed(accountId: string, kind: string, place: string): Promise<void> {
    await event(this.db.query, accountId, null, kind, null, place);
    if (this.limiter.count(`failed:${kind}:${accountId}`, 6 * HOUR) === 3) this.devices.tell(accountId, null, kind, null, place);
  }
  /** Tries that were not even looked at leave one line a day. */
  private async refused(accountId: string, place: string): Promise<void> {
    if (this.limiter.count(`refused:${accountId}`, DAY) === 1) await this.devices.notable(accountId, null, 'login.refused', null, place);
  }

  // --- The second step ---

  private async aboutPassword(accountId: string): Promise<Pick<Me, 'secondStep' | 'oldPassword'>> {
    const a = (await this.db.query('select second_secret is not null as second, moved from accounts where id = $1', [accountId]))[0]!;
    return { secondStep: a['second'] as boolean, oldPassword: a['moved'] as boolean };
  }
  private async hasSecond(accountId: string): Promise<boolean> {
    return !!(await this.db.query('select 1 from accounts where id = $1 and second_secret is not null', [accountId])).length;
  }

  /** After the right password: the code of the authenticator app, or one of the recovery codes. */
  private async secondStep(accountId: string, code: unknown, from: string, place: string): Promise<void> {
    // The password was right. The owner has a right code within a moment; if none comes, someone else knows the password.
    if (!this.missingCode.has(accountId)) this.missingCode.set(accountId, setTimeout(() => {
      this.missingCode.delete(accountId);
      void this.devices.notable(accountId, null, 'login.no-code', null, place).catch((e: Error) => console.error('second step:', e.message));
    }, this.config.codeWaitMs).unref());
    if (code === undefined || code === '') throw fail(401, 'code_needed', 'Nhập mã 6 số trong ứng dụng xác thực của bạn.');
    const given = str(code, 'Mã xác thực', 60).trim();
    this.limiter.hitForGood(`code:${from}:${accountId}`, 10, QUARTER);
    this.limiter.hitForGood(`code-day:${from}:${accountId}`, 50, DAY);
    if (!(await this.takeEither(accountId, given))) {
      await this.failed(accountId, 'login.bad-code', place);
      throw fail(401, 'bad_code', 'Mã xác thực không đúng, đã dùng hoặc đã hết hạn. Đợi mã mới rồi thử lại.');
    }
    clearTimeout(this.missingCode.get(accountId));
    this.missingCode.delete(accountId);
    this.limiter.clearForGood(`code:${from}:${accountId}`);
  }

  /** A code of the authenticator app, or a recovery code for whoever has lost it. */
  private async takeEither(accountId: string, given: string): Promise<boolean> {
    if (/^[\d\s]+$/.test(given)) return this.takeCode(accountId, given);
    return (await this.db.query('update recovery_codes set used_at = now() where account_id = $1 and code_hash = $2 and used_at is null returning code_hash', [accountId, this.codeHash(given)])).length > 0;
  }
  /** Each code counts once, also when two requests bring it at the same moment. */
  private async takeCode(accountId: string, code: string): Promise<boolean> {
    const r = (await this.db.query('select second_secret, second_step from accounts where id = $1', [accountId]))[0];
    if (!r?.['second_secret']) return false;
    const step = checkCode(unlock(this.secret, accountId, r['second_secret']), code, Number(r['second_step']));
    return step !== null && (await this.db.query('update accounts set second_step = $2 where id = $1 and second_step < $2 returning id', [accountId, step])).length > 0;
  }

  /** For what an unlocked device in the wrong hands must not be able to do by itself. `about`: the request, as in "POST /pairing". */
  async confirm(who: Principal, body: Fields, about: string, ask: 'none' | 'app' | 'either' = 'none'): Promise<Confirmed> {
    const c = await this.checkPassword(who, body, about);
    if (ask === 'none' || !(await this.hasSecond(who.accountId))) return c;
    const code = c.body['code'];
    if (code === undefined || code === '') throw fail(403, 'code_needed', 'Nhập mã 6 số trong ứng dụng xác thực của bạn.');
    this.limiter.hitForGood(`code:${who.device.id}`, 10, QUARTER);
    const given = str(code, 'Mã xác thực', 60).trim();
    if (!(await (ask === 'either' ? this.takeEither(who.accountId, given) : this.takeCode(who.accountId, given)))) throw fail(403, 'bad_code', 'Mã xác thực không đúng, đã dùng hoặc đã hết hạn. Đợi mã mới rồi thử lại.');
    return c;
  }

  /** Gives the secret for the authenticator app. Nothing changes until a code proves that the app has it. */
  async offerSecond(who: Principal, body: Fields): Promise<{ secret: string; uri: string } | { sealed: string }> {
    const c = await this.confirm(who, body, 'POST /auth/second');
    if (await this.hasSecond(who.accountId)) throw fail(409, 'second_on', 'Xác thực hai bước đang bật rồi.');
    const secret = newSecret();
    this.offered.set(who.accountId, { secret, until: Date.now() + 15 * 60_000 });
    const mail = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!['email'] as string;
    return c.reply({ secret, uri: `otpauth://totp/${encodeURIComponent(`${APP_NAME}:${mail}`)}?secret=${secret}&issuer=${APP_NAME}` });
  }
  async turnOnSecond(who: Principal, body: Fields, place: string): Promise<void> {
    const o = this.offered.get(who.accountId);
    if (!o || o.until < Date.now()) throw fail(409, 'second_gone', 'Mã QR này đã hết hạn. Bắt đầu lại.');
    this.limiter.hitForGood(`code:${who.device.id}`, 10, QUARTER);
    const step = checkCode(o.secret, str(body['code'], 'Mã xác thực', 60), 0);
    if (step === null) throw fail(403, 'bad_code', 'Mã chưa đúng. Kiểm tra giờ của điện thoại có đang tự chỉnh không, rồi nhập mã mới.');
    this.offered.delete(who.accountId);
    await this.db.query('update accounts set second_secret = $2, second_step = $3 where id = $1', [who.accountId, lock(this.secret, who.accountId, o.secret), step]);
    await this.devices.notable(who.accountId, who.device.id, 'second.on', null, place);
  }
  async turnOffSecond(who: Principal, body: Fields, place: string): Promise<Done> {
    const c = await this.confirm(who, body, 'POST /auth/second/off', 'either');
    await this.db.query('update accounts set second_secret = null where id = $1', [who.accountId]);
    await this.devices.notable(who.accountId, who.device.id, 'second.off', null, place);
    return c.reply({ ok: true });
  }

  private async known(accountId: string, publicKey: string): Promise<boolean> {
    return !!(await this.db.query("select 1 from devices where account_id = $1 and public_key = $2 and status <> 'revoked'", [accountId, publicKey])).length;
  }

  /** The device that signed this request, by its id. */
  private async signedDevice(body: Fields, passed: boolean): Promise<Row> {
    const deviceId = uuid(body['deviceId'], 'deviceId');
    const nonce = str(body['nonce'], 'nonce', 100);
    this.tokens.useNonce(nonce);
    const row = (await this.db.query(
      'select d.id, d.account_id, d.public_key, d.status, d.platform, d.signed_in_at, a.email from devices d join accounts a on a.id = d.account_id where d.id = $1', [deviceId],
    ))[0];
    const ok = row && (await verifyNamed(row['public_key'], (n) => tokenMessage(nonce, deviceId, n), str(body['signature'], 'signature', 200)));
    if (!ok || row['status'] === 'revoked') throw fail(401, 'revoked', 'Thiết bị này không còn trong tài khoản.');
    if (row['platform'] === 'web' && !passed) throw accessNeeded();
    return row;
  }

  async token(body: Fields, { ip, place, passed }: From): Promise<AuthResult | { sealed: string }> {
    this.limiter.hit(`token:${ip}`, 300 * this.config.ipLimitScale, QUARTER);
    const row = await this.signedDevice(body, passed);
    const [accountId, deviceId] = [row['account_id'] as string, row['id'] as string];
    // A browser is easier to leave open somewhere than an app, so the password is asked again every day. Key and approval stay.
    let answer = plainly;
    if (body['proof'] !== undefined || webSignInOver(row as Pick<DeviceRow, 'platform' | 'signed_in_at'>, this.config)) {
      if (body['password'] === undefined && body['proof'] === undefined) throw fail(401, 'sign_in_again', 'Trang web hỏi lại mật khẩu mỗi ngày một lần.');
      const c = await this.checkPassword({ accountId, device: (await this.devices.row(accountId, deviceId))! }, body, 'POST /auth/token');
      answer = c.reply;
      if (await this.hasSecond(accountId)) await this.secondStep(accountId, c.body['code'], deviceId, place);
      await this.db.query('update devices set signed_in_at = now() where id = $1', [deviceId]);
      await event(this.db.query, accountId, deviceId, 'web.signed-in', null, place);
    }
    return answer(await this.result(accountId, row['email'], deviceId));
  }

  async recover(who: Principal, body: Fields, place: string): Promise<Me> {
    this.limiter.hitForGood(`recover:${who.accountId}`, 10, HOUR);
    if (who.device.status !== 'pending') throw fail(409, 'not_pending', 'Thiết bị này đã được duyệt.');
    const code = this.codeHash(str(body['code'], 'Mã khôi phục', 60));
    await this.db.transaction(async (q) => {
      const used = await q('update recovery_codes set used_at = now() where account_id = $1 and code_hash = $2 and used_at is null returning code_hash', [who.accountId, code]);
      if (!used.length) throw fail(403, 'bad_code', 'Mã khôi phục không đúng hoặc đã dùng.');
      await q("update devices set status = 'approved', approved_by = null, approval_sig = null where id = $1", [who.device.id]);
      await event(q, who.accountId, who.device.id, 'device.recovered', who.device.name, place);
    });
    this.devices.tell(who.accountId, who.device.id, 'device.recovered', who.device.name, place);
    this.limiter.clearForGood(`recover:${who.accountId}`);
    this.devices.promoted(who.device.id);
    this.devices.changed(who.accountId);
    return this.me({ ...who, device: (await this.devices.row(who.accountId, who.device.id))! });
  }

  /** Replaces all recovery codes, for example after a leak. Requires the password, since a code opens the account. */
  async renewCodes(who: Principal, body: Fields, place: string): Promise<{ recoveryCodes: string[] } | { sealed: string }> {
    const c = await this.confirm(who, body, 'POST /auth/recovery-codes', 'app');
    // Right after signing up there are none yet, and nothing has changed that anyone should hear of.
    const first = !(await this.db.query('select 1 from recovery_codes where account_id = $1 limit 1', [who.accountId])).length;
    const recoveryCodes = Array.from({ length: 8 }, recoveryCode);
    await this.db.transaction(async (q) => {
      await q('delete from recovery_codes where account_id = $1', [who.accountId]);
      for (const c of recoveryCodes) await q('insert into recovery_codes(account_id, code_hash) values ($1,$2)', [who.accountId, this.codeHash(c)]);
    });
    if (!first) await this.devices.notable(who.accountId, who.device.id, 'codes.renewed', null, place);
    return c.reply({ recoveryCodes });
  }

  /** By device: whoever holds one of them cannot use up the tries of the others. */
  private countTry(who: Principal): void {
    this.limiter.hitForGood(`password:${who.device.id}`, 10, QUARTER);
    this.limiter.hitForGood(`password-day:${who.device.id}`, 50, DAY);
  }
  private async wrongHere(who: Principal): Promise<void> {
    if (this.limiter.count(`wrong:${who.device.id}`, HOUR) === 3) await this.devices.notable(who.accountId, who.device.id, 'password.wrong', null, null);
  }
  private async checkPassword(who: Principal, body: Fields, about: string): Promise<Confirmed> {
    let key: string | null = null;
    let ok: boolean;
    if (body['proof'] !== undefined) {
      const r = await this.passwords.finish<Purpose>(body['proof']);
      if (r.data.for !== 'device' || r.data.deviceId !== who.device.id) throw fail(400, 'invalid', 'proof không hợp lệ');
      key = r.key;
      ok = key !== null;
    } else {
      if (body['password'] === undefined) throw fail(403, 'password_needed', 'Việc này cần nhập lại mật khẩu. Cập nhật app hoặc tải lại trang trên thiết bị này rồi thử lại.');
      this.countTry(who);
      const mail = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!['email'] as string;
      ok = await this.passwords.check(mail, str(body['password'], 'Mật khẩu', 200));
    }
    if (!ok) {
      await this.wrongHere(who);
      throw fail(403, 'bad_credentials', 'Mật khẩu không đúng.');
    }
    // As at the sign-in, so that putting the devices in order does not end after ten of them.
    for (const kind of ['password', 'password-day']) this.limiter.clearForGood(`${kind}:${who.device.id}`);
    if (key === null) return { body, reply: plainly };
    return { body: await this.open(key, about, body['sealed']), reply: sealedWith(key, about) };
  }

  /** The first half of a new password: the old one, and the code where there is a second step. */
  async startChange(who: Principal, body: Fields): Promise<{ sealed: string }> {
    if (body['proof'] === undefined) throw fail(400, 'invalid', 'Thiếu proof');
    const c = await this.confirm(who, body, 'POST /auth/password/start', 'app');
    const mail = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!['email'] as string;
    const answer = await this.passwords.enroll(mail, c.body['start']);
    // The app made this key for its second request.
    this.changing.set(who.device.id, { key: str(c.body['key'], 'key', 43, 43), until: Date.now() + 60_000 });
    return (await c.reply({ answer })) as { sealed: string };
  }

  async changePassword(who: Principal, body: Fields, place: string): Promise<Done> {
    let answer = plainly;
    let next: { record: string; salt: string };
    if (body['sealed'] !== undefined) {
      const c = this.changing.get(who.device.id);
      this.changing.delete(who.device.id);
      if (!c || c.until < Date.now()) throw fail(409, 'proof_gone', 'Đã quá lâu, hãy nhập lại mật khẩu.');
      next = kept(await this.open(c.key, 'POST /auth/password', body['sealed']));
      answer = sealedWith(c.key, 'POST /auth/password');
    } else {
      await this.confirm(who, { ...body, password: body['current'] ?? '' }, 'POST /auth/password', 'app');
      next = await this.passwords.make((await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!['email'], newPassword(body['next']));
    }
    await this.db.query('update accounts set record = $2, salt = $3, moved = false where id = $1', [who.accountId, next.record, next.salt]);
    // Whoever is waiting came in with the old password.
    for (const d of await this.db.query("select id from devices where account_id = $1 and status = 'pending'", [who.accountId])) await this.devices.revoke(who.accountId, who.device, d['id'], false);
    await this.newPasswordFor(who.accountId, who.device.id);
    await this.devices.notable(who.accountId, who.device.id, 'password.changed', null, place);
    return answer({ ok: true });
  }

  /** Only for the machine running the server; no API calls it. The new password still only creates pending devices. Also the way out for whoever lost the authenticator app. */
  async resetPassword(mail: string, next: string): Promise<void> {
    const to = email(mail);
    // Before anything is written, because makeHere can end every other password.
    if (!(await this.emails()).includes(to)) throw fail(404, 'not_found', 'Máy chủ này không có tài khoản đó.');
    const { record, salt } = await this.passwords.makeHere(to, newPassword(next));
    const acc = (await this.db.query('update accounts set record = $2, salt = $3, moved = false, second_secret = null where email = $1 returning id', [to, record, salt]))[0]!;
    await this.newPasswordFor(acc['id'], null);
    await this.devices.notable(acc['id'], null, 'password.reset', null, null);
  }
  /** What the old password had led to: browsers are asked again, and wrong codes of someone who knew it hold up nobody. */
  private async newPasswordFor(accountId: string, but: string | null): Promise<void> {
    const mail = (await this.db.query('select email from accounts where id = $1', [accountId]))[0]!['email'] as string;
    for (const key of ['login', 'login-in']) this.limiter.clearForGood(`${key}:${mail}`);
    await this.db.query("update devices set signed_in_at = to_timestamp(0) where account_id = $1 and platform = 'web' and id is distinct from $2", [accountId, but]);
    for (const from of ['in', 'out']) for (const key of ['code', 'code-day']) this.limiter.clearForGood(`${key}:${from}:${accountId}`);
  }
  emails = async (): Promise<string[]> => (await this.db.query('select email from accounts order by created_at')).map((r) => r['email'] as string);

  async me(who: Principal): Promise<Me> {
    const acc = (await this.db.query('select email from accounts where id = $1', [who.accountId]))[0]!;
    return { accountId: who.accountId, email: acc['email'], device: await this.devices.view(who.accountId, who.device.id), ...(await this.aboutPassword(who.accountId)) };
  }
}

export const webSignInOver = (d: Pick<DeviceRow, 'platform' | 'signed_in_at'>, config: Config): boolean => d.platform === 'web' && Date.now() - new Date(d.signed_in_at).getTime() > config.webSignInMs;

type Done = { ok: true } | { sealed: string };
/** For apps from before 0.1.19, which cannot open anything. */
const plainly = <T extends object>(v: T): Promise<T | { sealed: string }> => Promise.resolve(v);
/** After a proof every answer but an error is encrypted, also a mere yes, so that nobody on the way can make one up. */
const sealedWith = (key: string, about: string): typeof plainly => async (v) => ({ sealed: await seal(key, 'client', about, v) });

const emailTaken = () => fail(409, 'email_taken', 'Email này đã có tài khoản. Hãy đăng nhập.');
/** The record of a new password and its salt, as an app made them. */
const kept = (body: Fields) => ({ record: str(body['record'], 'record', 1000, 100), salt: str(body['salt'], 'salt', 22, 22) });
const NOBODY = '00000000-0000-0000-0000-000000000000';
const signupClosed = () => fail(403, 'signup_closed', 'Máy chủ này không mở đăng ký. Hỏi người quản trị mã mời.');

const recoveryCode = () => {
  const abc = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const part = () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('');
  return `${part()}-${part()}-${part()}-${part()}`;
};

export async function event(q: Query, accountId: string, deviceId: string | null, kind: string, detail: string | null, place: string | null): Promise<void> {
  await q('insert into events(account_id, device_id, kind, detail, place) values ($1,$2,$3,$4,$5)', [accountId, deviceId, kind, detail, place]);
}

export function whereFrom(q: Request, config: Config): Omit<From, 'passed'> {
  const outside = isOutside(q, config.trustProxy);
  return { ip: limitKey(q.ip), outside, place: placeOf(q.ip, q, outside) };
}

const obj = (b: unknown): Fields => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Fields) : {});

@Controller('api/v1')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(TokenStore) private readonly tokens: TokenStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(Access) private readonly access: Access,
  ) {}

  private from(q: Request): From {
    return { ...whereFrom(q, this.config), passed: this.access.allows(q) };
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
  @Post('auth/proof')
  @HttpCode(200)
  proof(@Body() b: unknown, @Req() q: Request) {
    return this.auth.proof(obj(b), this.from(q));
  }
  /** The same for a device that is signed in. */
  @Post('auth/proof/device')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  proofFor(@Who() who: Principal, @Body() b: unknown) {
    return this.auth.proofFor(who, obj(b));
  }
  @Post('auth/enroll')
  @HttpCode(200)
  enroll(@Body() b: unknown, @Req() q: Request) {
    return this.auth.enroll(obj(b), this.from(q));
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
  recover(@Who() who: Principal, @Body() b: unknown, @Req() q: Request) {
    return this.auth.recover(who, obj(b), this.from(q).place);
  }
  @Post('auth/recovery-codes')
  @UseGuards(AuthGuard)
  codes(@Who() who: Principal, @Body() b: unknown, @Req() q: Request) {
    return this.auth.renewCodes(who, obj(b), this.from(q).place);
  }
  @Post('auth/password/start')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  passwordStart(@Who() who: Principal, @Body() b: unknown) {
    return this.auth.startChange(who, obj(b));
  }
  @Post('auth/password')
  @UseGuards(AuthGuard)
  password(@Who() who: Principal, @Body() b: unknown, @Req() q: Request) {
    return this.auth.changePassword(who, obj(b), this.from(q).place);
  }
  @Post('auth/second')
  @UseGuards(AuthGuard)
  second(@Who() who: Principal, @Body() b: unknown) {
    return this.auth.offerSecond(who, obj(b));
  }
  @Post('auth/second/on')
  @UseGuards(AuthGuard)
  async secondOn(@Who() who: Principal, @Body() b: unknown, @Req() q: Request) {
    await this.auth.turnOnSecond(who, obj(b), this.from(q).place);
    return { ok: true };
  }
  @Post('auth/second/off')
  @UseGuards(AuthGuard)
  secondOff(@Who() who: Principal, @Body() b: unknown, @Req() q: Request) {
    return this.auth.turnOffSecond(who, obj(b), this.from(q).place);
  }
}
