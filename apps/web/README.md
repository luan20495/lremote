# LRemote web controller

Controls a Mac or Windows machine from a browser, on a computer, phone or tablet. It uses `@lremote/core` and follows `docs/PROTOCOL.md`. Built with React 19 and Vite 8, both MIT licensed.

## Build and run

Requires Node 22.12 or later. Run from the repository root:

```bash
npm install
npm run build
WEB_DIR=../web/dist npm run server
```

Open http://localhost:8787. To try it without a real machine, run `npm run sim` in another terminal and sign in as `sim@lremote.local` / `lremote-sim-2026`.

`WEB_DIR` is relative to `apps/server`, because npm starts the server there. An absolute path works too. In PowerShell: `$env:WEB_DIR='../web/dist'; npm run server`. The desktop app bundles this build when it acts as the server.

For UI work, keep the server running, then run `npm run dev -w @lremote/web` and open http://localhost:5173. Set `LREMOTE_SERVER` if the server is elsewhere.

Other devices need https, because browsers only create device keys on secure pages.

## Name and icons

Users see the name LRemote, which comes from `APP_NAME` in `@lremote/protocol`. The page title, the manifest and the recovery-code file name repeat it. Some texts between devices still say `noidesk`; see "The old name" in `docs/DEVELOPMENT.md`. The browser's key store and settings move to their new names on the first visit.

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
- **Pointer:** drawn locally, 14 to 20 px tall depending on the zoom, with its tip on the click point. It flashes yellow whenever a click is sent, so a flash with no effect points to the remote machine.
- **Keyboard:** the page draws its own keyboard; see "On-screen keyboard" below.
- **Full screen:** the picture fills the page and only a small floating group remains, with the keyboard and toolbar buttons. Rotating a phone to landscape turns it on.
- **Home Screen:** iPhone browsers keep their own bars. Adding the page to the Home Screen opens it without them.

## On-screen keyboard

There is one keyboard for Windows and one for macOS. The page picks it from the host system. It lives in `src/keyboard`:

| File | Purpose |
| --- | --- |
| `layouts.ts` | The keys and their order for each system |
| `presses.ts` | What a finger does: press, repeat, modifiers, release |
| `keyboard.tsx` | Drawing, pointer events and screen-reader labels |

- **No text field:** the keyboard never focuses an input. iOS and Chrome therefore show neither their own keyboard nor the strip with passwords, cards and addresses. They add that strip to every focused text field, and a web page cannot turn it off. Do not add a text field to this keyboard.
- **Real key presses:** keys go out as key codes, not as text, so the input method on the remote machine composes Vietnamese accents. Symbols assume a US layout on the remote machine.
- **Sizes:** under 600 px wide, large letters with a modifier row and pages for symbols and other keys. Wider, the full keyboard with F1 to F12, arrows and page keys.
- **Modifiers:** one tap applies to the next key or click. A double tap keeps the key down until the next tap. Holding it while another finger types works like a real keyboard.
- **Nothing stays held:** every key is released when the page is hidden, loses focus, rotates or disconnects, or when the keyboard closes.
- **Shortcuts:** the lightning key lists the shortcuts of the host system.
- **iPhone keyboard:** the phone key switches to it for dictation, emoji and accents. It uses a text field, so the browser's strip comes back while it is open.
- **Handled in the page:** macOS ignores Caps Lock and fn from programs. Caps Lock adds Shift to letters. fn turns the arrows into Home, End, Page Up and Page Down, and delete into forward delete.

Gestures, zoom, typing with the phone's keyboard and the key names live in `@lremote/core/touch`, which the phone app uses too. `src/touch/layer.tsx` connects them to the page, and `src/touch/shortcuts.ts` lists this app's shortcuts.

## New devices from the internet

A server at home refuses unknown devices from the internet with `pairing_closed`. **Thêm thiết bị** on an approved device lets one new device sign in within ten minutes; it still needs approval. Nothing changes on the local network.

## Tests

```bash
npm test -w @lremote/web                                   # keyboard logic, no browser
npm run e2e -w @lremote/web                                # installed Chrome
E2E_BROWSER=/path/to/chromium npm run e2e -w @lremote/web
E2E_BROWSER=electron npm run e2e -w @lremote/web           # Electron's Chromium, no touch steps
E2E_ENGINE=firefox npm run e2e -w @lremote/web             # needs Playwright's Firefox; same for webkit
```

The test starts its own server and simulated host. `E2E_SHOTS=<folder>` saves screenshots. The touch steps measure timing, so run nothing heavy beside them.

All of these passed on Linux on 24 December 2026 in headless Chromium 158 and Electron (Chromium 156). Touch ran on an emulated iPhone and iPad in Chromium, with WebSocket blocked so that the HTTPS channel was used. Not tested: the on-screen keyboard on a real iPhone or iPad, or against a real Windows or macOS input method; Home Screen, safe areas, Safari, Firefox, Edge, and system keys in full screen.

## Browser limits

- **System keys:** Alt+Tab, the Windows key and Ctrl+W only reach the remote machine in full screen on desktop Chrome or Edge. Elsewhere use the **Phím** button.
- **Clipboard:** Ctrl+V or Cmd+V sends the text first and then pastes, with no permission prompt. If the browser refuses to write the clipboard, a **Chép về máy này** button appears. Text only.
- **Ctrl+Alt+Del:** no button, because Windows ignores it from SendInput.
- **macOS media keys:** brightness and volume are not sent. F1 to F12 arrive as plain function keys.
