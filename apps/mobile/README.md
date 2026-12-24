# LRemote for iPhone, iPad and Android

Controls Mac and Windows computers by touch. The phone or tablet is only a controller here; controlling a phone is not supported yet.

![Preview](docs/preview.png)

**Stack:** Capacitor 9, Preact and `@lremote/core`. The app reuses the shared core's cryptography, device approval and WebRTC code unchanged, so iOS, Android, web and desktop cannot drift apart. Flutter would have meant reimplementing the whole protocol in Dart and maintaining both. Every library shipped in the app is licensed under MIT or 0BSD, which allows a closed-source sale.

The display name is LRemote and the app id is `uk.toolsmcp.lremote`. Some texts between devices still say `noidesk`; see "The old name" in `docs/DEVELOPMENT.md`.

The app's interface is in Vietnamese. Code, comments, tests and commits are in English.

## 1. Server requirements

The app accepts only `https` servers whose certificate the phone trusts, for example behind Caddy or a Cloudflare Tunnel with a real domain. The server's `TLS=self` mode does **not** work on phones yet, because the app has no dialog for comparing the certificate fingerprint like the desktop app does.

The server allows both of the app's origins by default: `capacitor://localhost` (iOS) and `https://localhost` (Android).

## 2. Build

Capacitor's tooling needs Node 24 or later. Run these at the repository root:

```bash
npm install
npm run build -w @lremote/protocol && npm run build -w @lremote/core
npm run sync -w @lremote/mobile
```

`sync` builds the interface and copies it into the iOS and Android projects. Run it again after every change in `src`.

### iPhone and iPad

Requires a Mac with Xcode 27 or later. The app runs on iOS 16.4 and later.

1. Run `npm run ios -w @lremote/mobile` to open Xcode.
2. Select the **App** target, open **Signing & Capabilities** and choose your Team.
3. Change **Bundle Identifier** to one of your own, such as `com.example.lremote`.
4. Connect the iPhone or iPad, select it in the toolbar and press **Run**.
5. The first time, open **Settings > General > VPN & Device Management** on the device and trust the developer.

To try it without a device, run the server and the simulated host on the Mac, choose an iPad or iPhone Simulator in Xcode, and enter `http://localhost:8787` as the server.

### Android

Requires Android Studio 2026.1.4 or later on Mac, Windows or Linux. The app runs on Android 8 and later with Android System WebView 111 or later.

1. Run `npm run android -w @lremote/mobile` to open Android Studio and wait for Gradle to finish.
2. On the phone, enable **Developer options > USB debugging** and connect the cable.
3. Press **Run**. For an APK file, use **Build > Generate App Bundles or APKs > Generate APKs**.

To try it before you have https, run the server on the computer, run `adb reverse tcp:8787 tcp:8787`, and enter `http://localhost:8787` as the server. The phone and the computer still need to share a network, because the picture travels directly between them.

Android 17 and later asks for local network access on first launch. Allow it so that the two devices can connect directly.

### GitHub Actions

The **Mobile app** workflow runs only when you press **Run workflow**, to save minutes.

- **Android:** download `lremote-android-apk` from the bottom of the run page, unzip it and open `app-debug.apk` on the phone. Every run signs with a different debug key, so uninstall the previous build first.
- **iOS:** `lremote-ios-simulator` runs only in Simulator on a Mac. To install on an iPhone or iPad, build with Xcode and your own Apple account as described above.

iOS builds on `macos-26` by default. `xcode-27` is also offered, but its machines did not pick up our jobs in December 2026.

Private repositories spend the account's Actions minutes, and macOS costs about ten times as much as Linux. Run it only when a change needs a new build, and stop before the free allowance runs out.

Each job also opens the app on an emulator or Simulator and checks that the sign-in screen appears.

## 3. When a developer account is needed

| Goal | Apple | Google |
|---|---|---|
| Try it on your own device | Free Apple Account. Expires after 7 days, up to 3 devices | None; install over a cable (adb) |
| Give it to colleagues | Apple Developer Program, 99 USD a year, through TestFlight or Ad Hoc | Share the APK. Google starts enforcing developer verification worldwide in 2027; a free account type covers up to 50 devices |
| Sell it in a store | Apple Developer Program. Publishing under a company name needs a D-U-N-S number | Google Play, 25 USD once |

Checked on 23 December 2026 at developer.apple.com/support/compare-memberships, developer.apple.com/support/enrollment and developer.android.com/developer-verification/guides/faq.

Before releasing, change `appId` in `capacitor.config.ts`, `PRODUCT_BUNDLE_IDENTIFIER` in Xcode and `applicationId` in `android/app/build.gradle`. The ID cannot be changed once the app is in a store.

## 4. Tests

```bash
npm test -w @lremote/mobile                                    # gestures, typing, zoom, key tables
npm run build && npm run e2e -w @lremote/mobile                # real server and simulated host, iOS origin
ORIGIN=https://localhost npm run e2e -w @lremote/mobile        # same, Android origin
```

The end-to-end tests run in Chromium with synthesised multi-touch and input method events. They do not replace real devices.

### To check on real devices

- [ ] Typing Telex and VNI with the iOS keyboard, Gboard and Laban Key
- [ ] The key row sits right above the on-screen keyboard, and the picture returns to its place when the keyboard closes
- [ ] Latency is acceptable on Wi-Fi and on mobile data
- [ ] The session reconnects after locking and unlocking the screen
- [ ] Swipes near the edges are not taken over by the OS
- [ ] An iPad with a physical keyboard and mouse
- [ ] Sending and fetching the clipboard (iOS asks for permission to paste)

## 5. Branding

- The logo is the symbol alone. Never put a word next to it, on any screen.
- Colours: teal `#0F766E`, amber `#FBBF24`, white.
- iOS icon: `AppIcon.appiconset` (opaque, square). Launch screen: `LaunchLogo.imageset` on teal.
- Android icon and splash: vector drawables `ic_launcher_foreground` and `ic_launcher_monochrome` (themed icons) on teal. Android 8 is the minimum, so no legacy PNG icons are needed.
- Sign-in screen: `public/logo.svg`, with the app name as its text alternative.

## 6. Source layout

| File | Purpose |
|---|---|
| `src/lib/gestures.ts` | Multi-finger gestures to mouse actions |
| `src/lib/typing.ts` | On-screen keyboard and Vietnamese input methods to keys |
| `src/lib/view.ts` | Zoom, pan, coordinate mapping and the size of the drawn pointer |
| `src/lib/keys.ts` | Key rows and shortcuts for Mac and Windows |
| `src/lib/native.ts` | Every call into native iOS and Android code |
| `src/screens/*` | Sign-in, approval, device list with the 10-minute door for new devices, control session |
| `ios/`, `android/` | Native projects. Files generated by Capacitor are not stored; `sync` recreates them |

The device key is kept in IndexedDB in a non-exportable form. If the app is uninstalled, or the OS clears its data because storage is full, the device has to sign in and be approved again.
