/**
 * Closes the switches with which another program on the Mac could make LRemote run foreign code, and so borrow the
 * screen recording and accessibility rights that the person gave to LRemote. Before signing: node tools/mac-fuses.mjs LRemote.app
 * Windows keeps them, because the service runs the server through the app's own Electron.
 */
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const close = (app) => flipFuses(app, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});
/** electron-builder's afterPack hook. */
export default ({ electronPlatformName, appOutDir, packager }) => electronPlatformName === 'darwin' && close(join(appOutDir, `${packager.appInfo.productFilename}.app`));
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await close(process.argv[2]);
