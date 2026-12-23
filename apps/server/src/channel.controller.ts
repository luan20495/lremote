import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Gateway } from './gateway.js';
import { fail } from './limits.js';

/** Message link over HTTPS for browsers that cannot open a WebSocket. */
@Controller('api/v1/channel')
export class ChannelController {
  constructor(@Inject(Gateway) private readonly gateway: Gateway) {}

  @Get()
  open(@Req() req: Request, @Res() res: Response) {
    return this.gateway.openChannel(req, res);
  }
  @Post()
  @HttpCode(204)
  send(@Body() body: unknown) {
    if (!this.gateway.receive(body)) throw fail(404, 'channel_closed', 'Kênh tin đã đóng.');
  }
}
