import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AllowPending, AuthGuard, Who, type Principal } from './auth.js';
import { DeviceService } from './devices.js';
import { fail, Pairing } from './limits.js';
import { TurnService } from './turn.js';
import { deviceName, str, uuid } from './validate.js';

@Controller('api/v1')
@UseGuards(AuthGuard)
export class DeviceController {
  constructor(
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(TurnService) private readonly turn: TurnService,
    @Inject(Pairing) private readonly pairing: Pairing,
  ) {}

  @Get('devices')
  list(@Who() who: Principal) {
    return this.devices.list(who.accountId);
  }
  /** Lets a device the server does not know sign in from the internet: once, within ten minutes. */
  @Post('pairing')
  async pair(@Who() who: Principal) {
    await this.devices.log(who.accountId, who.device.id, 'pairing.opened', null);
    return { until: new Date(this.pairing.open(who.accountId)).toISOString() };
  }
  @Post('devices/:id/approve')
  @HttpCode(204)
  approve(@Who() who: Principal, @Param('id') id: string, @Body() b: { signature?: unknown }) {
    return this.devices.approve(who.accountId, who.device, uuid(id), str(b?.signature, 'signature', 200));
  }
  @Patch('devices/:id')
  @HttpCode(204)
  rename(@Who() who: Principal, @Param('id') id: string, @Body() b: { name?: unknown }) {
    return this.devices.rename(who.accountId, uuid(id), deviceName(b?.name));
  }
  /** Reject, revoke, or sign oneself out. A pending device can only cancel its own request. */
  @Delete('devices/:id')
  @AllowPending()
  @HttpCode(204)
  revoke(@Who() who: Principal, @Param('id') id: string, @Query('cascade') cascade?: string) {
    const target = uuid(id);
    const self = target === who.device.id;
    if (who.device.status !== 'approved' && !self) return Promise.reject(notApproved());
    return this.devices.revoke(who.accountId, who.device, target, cascade === '1' && !self);
  }
  @Get('history')
  history(@Who() who: Principal) {
    return this.devices.history(who.accountId);
  }

  @Get('ice')
  async ice(@Who() who: Principal) {
    return { iceServers: await this.turn.servers(who.device.id) };
  }
}

const notApproved = () => fail(403, 'device_pending', 'Thiết bị này đang chờ duyệt.');
