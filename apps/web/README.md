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

## Look and layout

The owner asked for a minimal, professional interface to Apple's standard (25 December 2026). The rules below come from Apple's Human Interface Guidelines; keep to them when you add a screen.

- **One tap to work:** the whole row of a ready computer starts the session. Ready computers come first, and among them the one used last. Never put a step in front of this.
- **Progressive disclosure:** the list shows computers. Browsers and phones sit behind **Thiết bị khác**, renaming and revoking behind the info button, password and sign-out behind the account button.
- **Destructive actions** are red text, never the prominent button, and ask first with the way out at the bottom.
- **Prominent buttons:** one per view. The only exception is a wide window, where each ready computer shows its own button.
- **Building blocks** in `src/ui.tsx`: `Group` for rows on a card, `Sheet` for a view on top (from the bottom on a phone, in the middle elsewhere), `Ask` for a question. Do not add a fourth kind.
- **Sizes and colours:** targets of at least 44 px, text contrast of at least 4.5 to 1 in light and dark, no sideways scrolling from 320 px. The e2e checks all three.
- **Colours** are the variables at the top of `src/styles.css`. Do not write a colour anywhere else, except on the on-screen keyboard.
- **Icons** in `src/icons.tsx` are drawn for this app, and text uses the system font. SF Symbols and the San Francisco font files are licensed for Apple platforms only, so never copy them here.

## Touch control

- **Mouse mode:** the finger moves the remote pointer like a trackpad. A tap clicks where the pointer is. Default on phones.
- **Touch mode:** a tap clicks the spot touched, and a long press is a right click. Default on tablets.
- **Both modes:** two fingers scroll, a pinch zooms, three fingers pan.
- **Pointer:** drawn locally, 14 to 20 px tall depending on the zoom, with its tip on the click point. It flashes yellow whenever a click is sent, so a flash with no effect points to the remote machine.
- **Keyboard:** the page draws its own keyboard; see "On-screen keyboard" below.
- **Toolbar:** icon and word for each button, at the bottom when upright and on the right when sideways. Settings that are rarely changed are under **Thêm**, or **Tuỳ chọn** with a mouse.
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

## Smooth on a phone

- **One drawing per frame:** fingers report up to 120 times a second and in bursts. `TouchPointer` notes where things are and draws once per frame; do not write a style in a touch handler.
- **Real time:** a scroll that glides on after the fingers leave goes by the clock, so it is as long on a 60 Hz phone as on a 120 Hz one.
- **Small parts redraw alone:** the figures, the pressed keys and the pointer keep their own state. Nothing that changes every second belongs in `session.tsx`.
- **Picture rate:** the page measures how often this display draws and asks for more than 60 pictures a second only where the display can show them.

Gestures, zoom, typing with the phone's keyboard and the key names live in `@lremote/core/touch`, which the phone app uses too. `src/touch/layer.tsx` connects them to the page, and `src/touch/shortcuts.ts` lists this app's shortcuts.

## New devices from the internet

The browser signs in again once a day (`signInAgain`): password, and the code where the second step is on. It stays approved, and a running session goes on; the question comes when it is over. Approving, revoking and letting a device in ask for the password.

A new device signs in from anywhere and waits for approval. Only after strangers have used up the day's password tries does a server at home refuse unknown devices from the internet with `pairing_closed`. The way out is under the question in **Thêm thiết bị**: it lets one new device sign in within ten minutes, and that device still needs approval. The server's message names the button there, so its words must stay the same in both places.

## Tests

```bash
npm test -w @lremote/web                                   # keyboard logic, no browser
npm run e2e -w @lremote/web                                # installed Chrome
E2E_BROWSER=/path/to/chromium npm run e2e -w @lremote/web
E2E_BROWSER=electron npm run e2e -w @lremote/web           # Electron's Chromium
E2E_ENGINE=firefox npm run e2e -w @lremote/web             # needs Playwright's Firefox; same for webkit
npm run bench -w @lremote/web                              # what fingers cost the page, on an emulated iPhone in Electron
```

The test starts its own server and simulated host. `E2E_SHOTS=<folder>` saves screenshots. The touch steps measure timing, so run nothing heavy beside them.

On 25 December 2026 (0.1.20) all of these passed on Linux in headless Chromium 158 and Electron (Chromium 156). On 26 December (0.1.21) they passed in Electron, touch steps included, on an emulated iPhone and iPad with WebSocket blocked so that the HTTPS channel was used. Not tested: the on-screen keyboard on a real iPhone or iPad, or against a real Windows or macOS input method; Home Screen, safe areas, Safari, Firefox, Edge, and system keys in full screen.

## Browser limits

- **System keys:** Alt+Tab, the Windows key and Ctrl+W only reach the remote machine in full screen on desktop Chrome or Edge. Elsewhere use the **Phím tắt** button.
- **Clipboard:** Ctrl+V or Cmd+V sends the text first and then pastes, with no permission prompt. If the browser refuses to write the clipboard, a **Chép về máy này** button appears. Text only; up to 2,000,000 characters.
- **Files:** the page holds a file in memory while it receives it, so the limit is 200 MB on phones and tablets and 1 GB elsewhere. The desktop app has no such limit.
- **Ctrl+Alt+Del:** no button, because Windows ignores it from SendInput.
- **macOS media keys:** brightness and volume are not sent. F1 to F12 arrive as plain function keys.
