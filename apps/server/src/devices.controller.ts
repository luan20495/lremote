import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { letInBy, parsePasskey, type IceAnswer } from '@lremote/protocol';
import type { Request, Response } from 'express';
import { AllowPending, AuthGuard, AuthService, whereFrom, Who, type Principal } from './auth.js';
import { CONFIG, type Config } from './config.js';
import { DeviceService } from './devices.js';
import { Gateway } from './gateway.js';
import { fail, Pairing } from './limits.js';
import { RelayMeter } from './relay-meter.js';
import { TurnService } from './turn.js';
import { deviceName, str, uuid } from './validate.js';

@Controller('api/v1')
@UseGuards(AuthGuard)
export class DeviceController {
  constructor(
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(TurnService) private readonly turn: TurnService,
    @Inject(Gateway) private readonly gateway: Gateway,
    @Inject(RelayMeter) private readonly meter: RelayMeter,
    @Inject(Pairing) private readonly pairing: Pairing,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private place = (q: Request) => whereFrom(q, this.config).place;

  @Get('devices')
  list(@Who() who: Principal) {
    return this.devices.list(who.accountId);
  }
  /** Lets a device the server does not know sign in from the internet: once, within ten minutes. */
  @Post('pairing')
  async pair(@Who() who: Principal, @Body() b: Record<string, unknown> | undefined, @Req() q: Request) {
    const c = await this.auth.confirm(who, b ?? {}, 'POST /pairing');
    await this.devices.notable(who.accountId, who.device.id, 'pairing.opened', null, this.place(q));
    return c.reply({ until: new Date(this.pairing.open(who.accountId)).toISOString() });
  }
  @Post('devices/:id/approve')
  @HttpCode(200)
  async approve(@Who() who: Principal, @Param('id') id: string, @Body() b: Record<string, unknown> | undefined, @Req() q: Request) {
    const { body, reply } = await this.auth.confirm(who, b ?? {}, `POST /devices/${uuid(id)}/approve`);
    await this.devices.approve(who.accountId, who.device, uuid(id), str(body['signature'], 'signature', 200), this.place(q));
    return reply({ ok: true });
  }
  @Patch('devices/:id')
  @HttpCode(204)
  rename(@Who() who: Principal, @Param('id') id: string, @Body() b: { name?: unknown }) {
    return this.devices.rename(who.accountId, uuid(id), deviceName(b?.name));
  }
  /** Takes a device out of the account. With the password, or one unlocked device in the wrong hands could throw out all the others. */
  @Post('devices/:id/revoke')
  @HttpCode(200)
  async takeOut(@Who() who: Principal, @Param('id') id: string, @Body() b: Record<string, unknown> | undefined, @Req() q: Request) {
    const target = uuid(id);
    const { body, reply } = await this.auth.confirm(who, b ?? {}, `POST /devices/${target}/revoke`);
    const cascade = body['cascade'] === true;
    const keep = Array.isArray(body['keep']) ? (body['keep'] as unknown[]) : [];
    // Whoever takes out a stolen device has to see what else came in through it.
    const others = cascade ? [] : letInBy(target, await this.devices.list(who.accountId)).filter((d) => !keep.includes(d.id));
    if (others.length) throw fail(409, 'also_let_in', `Thiết bị này đã duyệt thêm: ${others.map((d) => d.name).join(', ')}. Tải lại danh sách rồi chọn có thu hồi chúng không.`);
    await this.devices.revoke(who.accountId, who.device, target, cascade, this.place(q));
    return reply({ ok: true });
  }
  /** Turns a waiting device away, or signs oneself out. A pending device can only cancel its own request. */
  @Delete('devices/:id')
  @AllowPending()
  @HttpCode(204)
  async revoke(@Who() who: Principal, @Param('id') id: string, @Req() q: Request) {
    const target = uuid(id);
    const self = target === who.device.id;
    if (who.device.status !== 'approved' && !self) throw notApproved();
    // Older apps end up here for every device; the answer tells them to update.
    if (!self && (await this.devices.row(who.accountId, target))?.status === 'approved') await this.auth.confirm(who, {}, '');
    await this.devices.revoke(who.accountId, who.device, target, false, this.place(q));
  }
  /** Face ID or a fingerprint for this device, in place of the password at the start of a session. */
  @Post('passkey')
  @HttpCode(200)
  async passkey(@Who() who: Principal, @Body() b: Record<string, unknown> | undefined, @Req() q: Request) {
    const { body, reply } = await this.auth.confirm(who, b ?? {}, 'POST /passkey');
    const k = parsePasskey(body);
    if (!k) throw fail(400, 'invalid', 'passkey không hợp lệ');
    await this.devices.setPasskey(who, k, this.place(q));
    return reply({ ok: true });
  }
  /** The password in answer to a host that asks who is there. */
  @Post('sessions/:id/confirm')
  @HttpCode(200)
  async confirmSession(@Who() who: Principal, @Param('id') id: string, @Body() b: Record<string, unknown> | undefined) {
    const c = await this.auth.confirm(who, b ?? {}, `POST /sessions/${uuid(id)}/confirm`);
    if (!this.gateway.confirmed(uuid(id), who.device.id)) throw fail(409, 'session_gone', 'Phiên này đã kết thúc.');
    return c.reply({ ok: true });
  }
  @Get('history')
  history(@Who() who: Principal) {
    return this.devices.history(who.accountId);
  }

  @Get('ice')
  async ice(@Who() who: Principal): Promise<IceAnswer> {
    const left = await this.meter.left();
    const iceServers = await this.turn.servers(who.device.id, left !== 0 && this.gateway.metered(who.device.id));
    return { iceServers, ...(left === null ? {} : { relayLeft: left }) };
  }
  @Get('relay')
  async relay(@Res() res: Response) {
    // Nest would send null as an empty body.
    res.json(await this.meter.usage());
  }
}

const notApproved = () => fail(403, 'device_pending', 'Thiết bị này đang chờ duyệt.');
