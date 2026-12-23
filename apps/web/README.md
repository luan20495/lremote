# LRemote web controller

Controls a Mac or Windows machine from a browser, on a computer, phone or tablet. It uses `@noidesk/core` and follows `docs/PROTOCOL.md`. Built with React 19 and Vite 8, both MIT licensed.

## Build and run

Requires Node 22.12 or later. Run from the repository root:

```bash
npm install
npm run build
WEB_DIR=../web/dist npm run server
```

Open http://localhost:8787. To try it without a real machine, run `npm run sim` in another terminal and sign in as `sim@noidesk.local` / `noidesk-sim-2026`.

`WEB_DIR` is relative to `apps/server`, because npm starts the server there. An absolute path works too. In PowerShell: `$env:WEB_DIR='../web/dist'; npm run server`. The desktop app bundles this build when it acts as the server.

For UI work, keep the server running, then run `npm run dev -w @noidesk/web` and open http://localhost:5173. Set `NOIDESK_SERVER` if the server is elsewhere.

Other devices need https, because browsers only create device keys on secure pages.

## Name and icons

Users see the name LRemote, which comes from `APP_NAME` in `@noidesk/protocol`. The page title, the manifest and the recovery-code file name repeat it. Package names, storage keys and protocol strings still say `noidesk`; changing them would sign existing devices out, so they change together in the switch planned in the root README.

The logo is the symbol alone, never a wordmark. The files come from `brand` at the repository root. Where the logo stands in for text, its text alternative is the app name.

| File in `public` | Used for |
| --- | --- |
| `icon.svg` | Favicon and the logo on pages, light and dark |
| `icon-180.png` | iPhone and iPad Home Screen: square, no transparency |
| `icon-192.png`, `icon-512.png` | Web app manifest |
| `icon-maskable-512.png` | Web app manifest, maskable |

## Touch control

- **Mouse mode:** the finger moves the remote pointer like a trackpad. A tap clicks where the pointer is. Default on phones.
- **Touch mode:** a tap clicks the spot touched, and a long press is a right click. Default on tablets.
- **Both modes:** two fingers scroll, a pinch zooms, three fingers pan.
- **Keyboard:** the on-screen keyboard types straight into the remote machine, including Vietnamese input methods. The key row follows the host system.
- **Full screen:** the picture fills the page and only a small floating group remains, with the keyboard and toolbar buttons. Rotating a phone to landscape turns it on.
- **Home Screen:** iPhone browsers keep their own bars. Adding the page to the Home Screen opens it without them.

`src/touch/{gestures,typing,view}.ts` are copies of `apps/mobile/src/lib`, and `keys.ts` is a variant with more shortcuts. They should move into `@noidesk/core` so both apps share one version.

## New devices from the internet

A server at home refuses unknown devices from the internet with `pairing_closed`. **Thêm thiết bị** on an approved device lets one new device sign in within ten minutes; it still needs approval. Nothing changes on the local network.

## Tests

```bash
npm run e2e -w @noidesk/web                                # installed Chrome
E2E_BROWSER=/path/to/chromium npm run e2e -w @noidesk/web
E2E_BROWSER=electron npm run e2e -w @noidesk/web           # Electron's Chromium, no touch steps
E2E_ENGINE=firefox npm run e2e -w @noidesk/web             # needs Playwright's Firefox; same for webkit
```

The test starts its own server and simulated host. `E2E_SHOTS=<folder>` saves screenshots.

All steps passed on Linux on 24 December 2026 in headless Chromium 158 and Electron (Chromium 156). Touch ran on an emulated iPhone and iPad in Chromium, with WebSocket blocked so that the HTTPS channel was used. Not tested: a real iPhone or iPad (on-screen keyboard, Home Screen, safe areas), Safari, Firefox, Edge, and system keys in full screen.

## Browser limits

- **System keys:** Alt+Tab, the Windows key and Ctrl+W only reach the remote machine in full screen on desktop Chrome or Edge. Elsewhere use the **Phím** button.
- **Clipboard:** Ctrl+V or Cmd+V sends the text first and then pastes, with no permission prompt. If the browser refuses to write the clipboard, a **Chép về máy này** button appears. Text only.
- **Ctrl+Alt+Del:** no button, because Windows ignores it from SendInput.
