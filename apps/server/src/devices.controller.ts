import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AllowPending, AuthGuard, CONFIG, Who, type Principal } from './auth.js';
import type { Config } from './config.js';
import { DeviceService } from './devices.js';
import { fail } from './limits.js';
import { deviceName, str, uuid } from './validate.js';

@Controller('api/v1')
@UseGuards(AuthGuard)
export class DeviceController {
  constructor(
    @Inject(DeviceService) private readonly devices: DeviceService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Get('devices')
  list(@Who() who: Principal) {
    return this.devices.list(who.accountId);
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
  /** Từ chối, thu hồi, hoặc đăng xuất chính mình. Thiết bị chờ duyệt chỉ tự huỷ được yêu cầu của nó. */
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

  /** Mật khẩu TURN tạm thời theo chuẩn use-auth-secret của coturn, hết hạn sau 12 giờ. */
  @Get('ice')
  ice(@Who() who: Principal) {
    const { stunUrls, turnUrls, turnSecret } = this.config;
    const iceServers: { urls: string[]; username?: string; credential?: string }[] = [];
    if (stunUrls.length) iceServers.push({ urls: stunUrls });
    if (turnUrls.length && turnSecret) {
      const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${who.device.id}`;
      iceServers.push({ urls: turnUrls, username, credential: createHmac('sha1', turnSecret).update(username).digest('base64') });
    }
    return { iceServers };
  }
}

const notApproved = () => fail(403, 'device_pending', 'Thiết bị này đang chờ duyệt.');
