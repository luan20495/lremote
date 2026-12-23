import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  // Đổi trước khi đưa lên store: mã này không đổi được sau khi phát hành.
  appId: 'local.noidesk.mobile',
  appName: 'NoiDesk',
  webDir: 'dist',
  backgroundColor: '#101614',
  // Nguồn của app là capacitor://localhost (iOS) và https://localhost (Android).
  // Máy chủ phải có hai nguồn này trong ALLOWED_ORIGINS. Xem README.md.
  plugins: {
    Keyboard: { resize: KeyboardResize.Native },
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover' },
  },
};
export default config;
