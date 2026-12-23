import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  // Change before publishing to a store: this ID cannot be changed after release.
  appId: 'local.noidesk.mobile',
  appName: 'NoiDesk',
  webDir: 'dist',
  backgroundColor: '#101614',
  // The app's origin is capacitor://localhost (iOS) and https://localhost (Android).
  // The server allows both by default.
  plugins: {
    Keyboard: { resize: KeyboardResize.Native },
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
};
export default config;
