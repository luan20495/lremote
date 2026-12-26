/** An emulated iPhone in Electron, for machines without Chrome. Playwright gives Electron no touch screen, so this turns it on itself. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

/** An Electron app that shows one empty page. */
export function shell(dir) {
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{"main":"main.cjs"}');
  writeFileSync(join(dir, 'main.cjs'), "const {app,BrowserWindow}=require('electron');app.setPath('userData',__dirname+'/data');app.whenReady().then(()=>new BrowserWindow({width:1280,height:860,useContentSize:true}).loadURL('about:blank'))");
  return dir;
}

export async function electronPhone(dir, sandbox, userAgent) {
  const app = await _electron.launch({ executablePath: electronPath, args: [...sandbox, shell(dir)] });
  const page = await app.firstWindow();
  const cdp = await page.context().newCDPSession(page);
  let size;
  page.setViewportSize = async ({ width, height }) => {
    size = { width, height };
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true, screenWidth: width, screenHeight: height });
  };
  page.viewportSize = () => size;
  await page.setViewportSize({ width: 402, height: 760 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cdp.send('Emulation.setUserAgentOverride', { userAgent, platform: 'iPhone', acceptLanguage: 'vi-VN' });
  const tapAt = async (x, y) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  Object.defineProperty(page, 'touchscreen', { value: { tap: tapAt } });
  Object.getPrototypeOf(page.locator('body')).tap = async function () {
    await this.click({ trial: true });
    const b = await this.boundingBox();
    await tapAt(b.x + b.width / 2, b.y + b.height / 2);
  };
  return { page, newCDPSession: async () => cdp, close: () => app.close(), kill: () => app.process().kill('SIGKILL') };
}
