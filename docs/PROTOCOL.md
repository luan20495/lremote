# LRemote protocol (v1)

This is the contract between the server, the desktop app, the web app and the phone app. The code in `packages/protocol` is the source of truth. If this document and the code disagree, follow the code and report the difference.

## 1. Folder ownership

See the table in the [README](../README.md#repository-layout). If you need a change in someone else's folder, ask for it instead of editing it. The root `package.json` and `package-lock.json` belong to the core owner. Every folder in `apps/` joins the workspace by itself, so a new app only needs its own `package.json`.

## 2. Running it locally

Node 22.12 or later. Docker and PostgreSQL are not needed, because the server embeds PGlite.

```bash
npm install
npm run build
npm run server          # http://localhost:8787
npm run sim             # simulator: creates the first account and approves every device by itself
```

Test account: `sim@lremote.local` / `lremote-sim-2026`. It exists only on your own machine. Sign in from your app and the simulator approves it in under a second. The simulated machine then appears in the list with `hosting: true`.

- Start the server before the simulator. Delete `apps/server/data` to start over.
- A dev server on another port must be declared: `ALLOWED_ORIGINS=http://localhost:5173 npm run server`. Or proxy `/api` and `/ws` (with `ws: true`) to port 8787.
- To serve a built web app from the server: `WEB_DIR=/path/to/apps/web/dist npm run server`. The SPA fallback and a CSP (`script-src 'self'`, no inline scripts) are built in.
- Simulator options: `--consent=yes|denied|timeout|no-permission`, `--approve=auto|off`, `--platform=mac|windows`, `--data=<folder>`, `--name=<name>`. Example: `npm run sim -- --consent=denied`.
- Every input it receives is printed as `SIM input {...}`, so a test can read the log.
- `npm run e2e:sim` is the reference end-to-end test, and `tools/simulator/src/viewer.html` is the smallest example of a viewer.

## 3. Two ways to integrate

**JavaScript or TypeScript (web, Capacitor, React Native with WebCrypto and WebRTC):** use `@lremote/core`. Do not reimplement the protocol.

```ts
import { LRemoteClient, IndexedDbStore, ViewerSession, attachKeyboardMouse, reasonText } from '@lremote/core';

const client = new LRemoteClient({ store: new IndexedDbStore() });
const me = (await client.restore()) ?? (await client.login({ serverUrl: location.origin, email, password, name: 'Chrome on MacBook', platform: 'web', canHost: false }));
client.on('devices', refresh);      // the list changed
client.on('signedOut', showLogin);  // this device was revoked
client.connect();

const s = new ViewerSession(client, device, { viewerIsMac });
s.on('state', ({ state, reason }) => ...);   // waiting | connecting | connected | unstable | ended
s.on('stream', (st) => (video.srcObject = st));
s.on('info', (i) => ...);                     // displays, canInput, locked, refused
s.on('stats', (x) => ...);                    // rttMs, latencyMs, fps, kbps, codec, network
const detach = attachKeyboardMouse(surface, video, s);  // physical mouse and keyboard; touch is ignored
await s.start();
s.click(0.5, 0.5); s.move(x, y); s.wheel(0, 120); s.key('KeyA', true); s.text('hello');
s.setDisplay(id); s.setQuality('smooth'); s.sendClipboard(text); s.end();
```

Each app handles touch itself: gestures become `move`, `button`, `click` and `wheel`, and the on-screen keyboard becomes `text()` and `combo()`. `toVideoPoint()` converts screen coordinates to 0..1.

**Other languages (Flutter, Swift, Kotlin):** follow sections 4 to 7. The signature format in section 5 is the easiest part to get wrong.

## 4. HTTP API

Base path `/api/v1`, JSON bodies. Errors always look like `{ "code": "...", "message": "a Vietnamese sentence that can be shown to the user" }`. Branch on `code`.

| Call | Needs | Body | Returns |
|---|---|---|---|
| `GET /health` | nothing | | `{name, protocol}` |
| `POST /auth/nonce` | nothing | `{}` | `{nonce}`, single use, valid for 2 minutes |
| `POST /auth/proof` | nothing | `{email}` | `{salt}`; unknown emails get one too, always the same |
| `POST /auth/proof` | nothing | `{email, start}` with `{nonce, signature, device}` to sign in, or `{deviceId, nonce, signature}` for a browser whose day is over | `{id, answer}`, the first half of a [proof](#the-password-is-proved-not-sent) |
| `POST /auth/proof/device` | token | `{start}` | `{id, answer}` for calls that take a proof and have a token |
| `POST /auth/enroll` | nothing | `{email, start, signupCode?}` | `{answer}` for the record of a new account |
| `POST /auth/register` | nothing | `{email, record, salt, nonce, signature, device, signupCode?}` | `AuthResult`. Ask for recovery codes right after it |
| `POST /auth/login` | nothing | proof with `{publicKey, code?}` | sealed `AuthResult`; a new device is `pending`. `code_needed`: the password is right and the account has a second step; start again with a new proof, and `code` (authenticator app or recovery code) |
| `POST /auth/token` | nothing | `{deviceId, nonce, signature}` | `AuthResult` with a new token. `sign_in_again`: a browser has been signed in for a day; send it again with a proof, and `code` in it where asked; that answer is sealed |
| `POST /pairing` | token | proof | sealed `{until}`. After `pairing_closed`: lets one unknown device sign in from the internet within ten minutes |
| `GET /me` | token, pending allowed | | `Me`. `oldPassword`: set before 0.1.19, so advise a new one |
| `POST /auth/recover` | token of a pending device | `{code}` | `Me`, approved |
| `POST /auth/password/start` | token | proof with `{start, key, code?}` | sealed `{answer}`. `key`: 32 new random bytes for the next call |
| `POST /auth/password` | token | `{sealed}`: `{record, salt}` under that `key` | sealed `{ok}` |
| `POST /auth/second` | token | proof | sealed `{secret, uri}` for an authenticator app. Nothing is on yet |
| `POST /auth/second/on` | token | `{code}` | `{ok}`; the code proves that the app has the secret |
| `POST /auth/second/off` | token | proof with `{code}` | sealed `{ok}`; a recovery code will do |
| `POST /auth/recovery-codes` | token | proof with `{code?}` | sealed `{recoveryCodes}`; all old codes stop working |
| `GET /devices` | token | | `DeviceView[]`, including revoked ones |
| `POST /devices/:id/approve` | token | proof with `{signature}` | sealed `{ok}` |
| `POST /devices/:id/revoke` | token | proof with `{cascade: true}` or `{keep: [ids]}` | sealed `{ok}`. `also_let_in` (409): the device has let in others that `keep` does not name |
| `POST /passkey` | token | proof with `{id, rp, alg, key, sig}` | sealed `{ok}`. Face ID or a fingerprint for this device; `sig` is made with the device key |
| `POST /sessions/:id/confirm` | token of the viewer | proof | sealed `{ok}`; tells the host. `session_gone` (409) |
| `PATCH /devices/:id` | token | `{name}` | 204 |
| `DELETE /devices/:id` | token | | 204. Turns away a pending device, or signs oneself out |
| `GET /history` | token | | `HistoryItem[]`: the latest 200, and the latest 50 lines about sign-ins apart. `count`: failures of one day and address, joined. `place`: address, and country where known |
| `GET /ice` | token | | `{iceServers, relayLeft?}` for `RTCPeerConnection`. Metered TURN is in the list only while the device is in a session whose host counts its traffic, and `relayLeft` is above 0. Ask after `session.open` |
| `GET /relay` | token | | `{used, limit, days}` in bytes, or `null` when nothing is metered |
| `GET /channel`, `POST /channel` | see section 6 | | message link over HTTPS |

`device` is `{name, platform, canHost, publicKey}` and `platform` is `mac|windows|linux|ios|android|web`. Web and phone apps always send `canHost: false`. The token goes in `Authorization: Bearer` and lives for 15 minutes.

Codes to handle: `bad_credentials`, `signup_closed`, `signup_code`, `email_taken`, `weak_password`, `rate_limited`, `device_pending`, `unauthorized` (get a new token), `revoked` (erase the key and go back to sign-in), `code_needed`, `bad_code`, `sign_in_again`, `password_needed` (an app from before 0.1.18), `proof_gone` (too slow; ask for the password again), `old_server`, `access_needed` (see below), `bad_response` (somebody between the app and the server answered; the change may not have happened), `server_key` (`server.key` is lost; set a new password on the server machine), `also_let_in`, `busy`, `pairing_closed` (strangers have used up the day's password tries for this account from the internet; show the message, it says what to do).

### Behind Cloudflare Access

Since 0.1.20, where the server's settings name a team and an application (`ACCESS_TEAM`, `ACCESS_AUD`). Cloudflare asks for a code by email before it shows a page. `/api` and `/ws` are left open there, so the server decides about those. What comes from the internet without a **pass** is refused with `access_needed` (403, or as an `error` on the message link) for:

- browsers: `/auth/proof`, `/auth/login`, `/auth/token` and `session.open`
- any device that the account does not know: signing in and signing up, before a password is tried

Apps that the account knows need no pass, and neither does anyone in the local network. A hosted server (`TRUST_PROXY=1`) takes everybody for an outsider. A browser gets its pass as a cookie with the page, for as long as Cloudflare's own lasts, a day at most, so load the page again. An app opens `/access` on the server in a window, takes the cookie `__Host-lremote-access` from it and sends the value as `X-LRemote-Access`; `client.pass` does that. The event `accessNeeded` tells when. A session that runs goes on.

### The password is proved, not sent

Since 0.1.19. The server never gets the password, and neither does whoever carries the messages. It is OPAQUE (RFC 9807), from the library `@serenity-kit/opaque`; `proof.ts` in `@lremote/protocol` is the only place that uses it, and `LRemoteClient` does everything below by itself.

1. Get the account's `salt`. `stretch(password, salt)` is Argon2id (19 MiB, 2 passes) of the password in Unicode NFC. That, not the password, goes into OPAQUE.
2. `prover().start` goes to `/auth/proof` or `/auth/proof/device`, which counts it as one try and answers `{id, answer}`.
3. `prover().finish(answer)` gives `finish` and a `key`, or null when the password is wrong. Send it within 60 seconds, also when it is wrong, with an empty `finish`: a proof without its second half counts as a wrong password.

A call that takes a **proof** has the body `{proof: {id, finish}, sealed}`. `sealed` holds what the table lists, encrypted with AES-256-GCM under a key made from `key` by HKDF, one for each direction, and tied to the method and path, so nobody on the way can move it to another request. **Sealed** answers come as `{sealed}` in the same way. Every success after a proof is sealed, also a mere yes, and an app refuses any other as `bad_response`: whoever carries the messages could have made it up. Errors are not encrypted.

Requests with `password` in place of a proof, as apps before 0.1.19 send them, are still answered, with the same fields unencrypted. An app of 0.1.19 or later never falls back to them: it refuses an older server with `old_server`.

Use `PASSWORD_MIN` and `passwordProblem()` for new passwords. The server cannot check a password it never sees, so the app has to. Never hard-code the length in an interface.

## 5. Keys and signatures

- Each device generates its own **ECDSA P-256** key pair. The private key never leaves the device (non-extractable in IndexedDB, iOS Keychain or Secure Enclave, Android Keystore).
- `publicKey`: the uncompressed 65-byte point (`0x04 || X || Y`), base64url without padding, 87 characters.
- Signature: ECDSA with SHA-256 as **raw 64-byte `r || s`** (IEEE P1363), base64url without padding. Keychain and Keystore return DER, which must be converted.
- The signed string is UTF-8 with parts joined by `\n`:

| Purpose | String |
|---|---|
| Sign-up, sign-in | `{name}-login-v1\n{nonce}\n{email in lower case}` |
| Token | `{name}-token-v1\n{nonce}\n{deviceId}` |
| Approving a device | `{name}-approve-v1\n{accountId}\n{deviceId}\n{publicKey}` |
| Handshake message | `{name}-signal-v1\n{body}`, where `body` is the exact string sent |

`{name}` is `lremote` or `noidesk`, the app's first name. Accept both. Sign with `noidesk` for now, because versions up to 0.1.4 accept nothing else. `SIGNS_AS` in `packages/protocol/src/crypto.ts` holds the choice.

The device code people compare is always computed with `noidesk-code-v1`, so that old and new versions show the same code.

For the 12-character comparison code, see `deviceCode()` in `packages/protocol/src/crypto.ts`.

**Approving a device.** The new device shows its own code and waits. On an existing device the person compares the code and approves, and the app signs `approve`. The approval screen **must** show the code, because this is what stops a swapped key. It must also say that **approving lets the device control machines without asking again**.

**Chain of trust.** Once approved, an app pins its own key and the root device's key. Before controlling a machine it checks the signature chain from that machine to a pinned key (`client.trusts()`). A device that joined by recovery code has no approval signature. Other machines show it as unverified and refuse it until someone compares its code and confirms it on that machine (`trustLocally()`).

## 6. Message link `/ws`

First message, within 10 seconds: `{"t":"auth","token":"...","role":"ui","v":1}`. `{"t":"ready"}` means success. A host that counts its TURN traffic adds `"meters":true`. Before that message the server accepts at most 4096 bytes a message and 10 messages.

| Send | Receive |
|---|---|
| `{t:'ping'}` | `{t:'pong'}` |
| `{t:'session.open', sessionId, hostId}` (`sessionId` is a UUID made by the viewer) | `{t:'devices'}`: call `GET /devices` again |
| `{t:'signal', sessionId, body, sig}` | `{t:'signal', sessionId, from, body, sig}` |
| `{t:'session.end', sessionId, reason}` | `{t:'session.ended', sessionId, reason}` |
| `{t:'session.resume', sessionId}` for each running session, right after reconnecting | the missed messages, or `session.ended` if the session is gone |
| the same again, if you still have that session | `{t:'session.back', sessionId}`: the other side returned to a session the server had given up on |
| `{t:'relay', sessionId, bytes}` from the host, about every 10 seconds while TURN is in use | `{t:'relay.left', bytes}` |
| | `{t:'error', code, sessionId?}`: `host_offline`, `same_device`, `device_pending`, `sign_in_again`, `unsupported_version` |
| | `{t:'signed-out'}`: the device was revoked |
| | `{t:'alert', kind, detail, place}`: something the owner should hear about at once; `alertText()` has the words |

Close codes: 4001 expired or not signed in, 4003 revoked, 4008 too fast (400 messages per 10 seconds), 4010 wrong version. Reconnect with growing delays. After a 4001 get a new token, and start the delays anew once, because the server is there again; not a second time before a connection has worked.

**Handshake.** `body` is JSON `{sessionId, from, to, seq, payload}`, with `seq` counting up from 1.

1. The viewer sends `session.open`, then `payload {kind:'request', name, who: true}`. `who`: it can answer the question below.
2. The host checks the signature and the trust chain. Then it may ask [who is there](#who-is-there). In direct mode, the default, it sends `{kind:'offer', sdp}` at once. In ask mode it first waits up to 30 seconds for the person there to allow it.
3. The viewer checks the signature and replies with `{kind:'answer', sdp}`.
4. Both sides exchange `{kind:'ice', candidate}`.

### Who is there

Since 0.1.20, at the start of a session, where the host's person left that on. Give `ViewerSession` the option `whoIsThere`; core does the rest.

1. The host sends `{kind:'who', nonce}` and waits 90 seconds. It does not ask again for 10 minutes after a session that broke off. An end that somebody chose takes that back, also while the link is down. A viewer whose person ended the last session says `fresh: true` in its next `request`, because without a network the host may not have heard of it; `ViewerSession.end()` sees to that.
2. The viewer asks its person and sends `{kind:'me', nonce, answer}`, or ends the session.

| `answer` | Meaning | Checked by |
|---|---|---|
| `{by:'passkey', data, client, sig}` | WebAuthn with user verification; the challenge is `whoChallenge(nonce, sessionId, host's public key)`, so an answer is good for one session with one host | The host, against the device's `passkey` in `DeviceView`, which that device signed with its device key |
| `{by:'system'}` | An installed app asked Touch ID, the Mac's password or Windows Hello. Not taken from browsers and phones | Nobody else: it is the word of the app, signed with the device key |
| password | `client.confirmSession(id, password)` calls `POST /sessions/:id/confirm` with a proof. The server then sends the host `{t:'session.confirmed', sessionId}` | The server |

An app from before does not send `who`. The host lets such a device in without a question until it has once come with an app that does; from then on it is turned away with `who-unknown`. Browsers get no such time: their page only has to be loaded again. Other ends: `who-timeout`, `who-refused`. `canUsePasskey()`, `makePasskey()` and `answerWithPasskey()` in core cover the browser's side; `client.setPasskey()` stores a new one.

**When WebSocket is not available.** Safari often refuses `wss` with a self-signed certificate even after the person accepted the page, and some proxies block WebSocket. After two failures in a row `@lremote/core` switches to HTTPS. `client.link` and all events stay the same.

- `GET /api/v1/channel` with `Authorization: Bearer` returns a `text/event-stream`. The first message is `{t:'channel', key}`, followed by the same messages as `/ws`. Viewers only.
- `POST /api/v1/channel` with `{key, messages: [...]}` sends messages in order. The server closes the channel after 45 silent seconds, and a closed channel answers 404.

**Changing routes.** The host may send a new `offer` mid-session (ICE restart) with a higher `n`; the `answer` must carry the same `n`. The viewer sends `{kind:'restart'}` to ask for this, for example after changing networks. The host sends `{t:'hb'}` every 250 ms on `moves`; after more than a second of silence, send `restart`. If `/ws` drops, the server keeps the session for 45 seconds and waits for `session.resume`. After that it reports `disconnected`, which an app ignores while its WebRTC connection is up. A later `session.resume` brings the session back, also after a restart of the server, unless someone ended it or either device was revoked. `@lremote/core` does all of this.

A bad signature, a wrong session or a repeated `seq` ends the session. Losing `/ws` while WebRTC is running does **not**.

End reasons: `viewer-ended`, `host-stopped`, `denied`, `timeout`, `busy`, `untrusted`, `no-permission`, `revoked`, `disconnected`, `link-failed`, `relay-limit`, `bad-signature`. `reasonText()` has a Vietnamese sentence for each. The `state` event of `ViewerSession` may add a `cause` that says more: `lost`, `offline`, `no-relay` or `relay-limit`. `mayReconnect(reason)` is true for ends that nobody chose.

## 7. WebRTC data channels

The host creates all four channels and one video track.

| Channel | Kind | Carries |
|---|---|---|
| `input` | ordered, reliable | clicks, scrolling, keys, text |
| `moves` | unordered, no retransmission | pointer moves only |
| `control` | ordered, reliable | displays, quality, clipboard |
| `files` | ordered, reliable | files both ways, and text too long for one message (0.1.17) |

Each input event is one JSON message. `n` is an increasing integer shared by both input channels. `x` and `y` are within 0..1 of the display being viewed.

| Message | Meaning |
|---|---|
| `{t:'m', n, x, y}` | move, at most about 250 per second on one network and 125 over the internet. The last one is repeated once the pointer rests |
| `{t:'b', n, b, d, x, y}` | button `b`: 0 left, 1 middle, 2 right, 3 back, 4 forward; `d` true means pressed |
| `{t:'w', n, dx, dy, s?}` | scroll in pixels; positive is down or right. `s: true`: a wheel that turns in steps, 100 each |
| `{t:'z', n, d}` | pinch on a trackpad; negative zooms in |
| `{t:'k', n, c, d}` | key by `KeyboardEvent.code`; the list is `KEYS` |
| `{t:'x', n, s}` | type a Unicode string, at most 1000 characters; for on-screen keyboards and input methods |
| `{t:'r', n}` | release every key and button; send when the app loses focus or goes to the background |

`control` from the host: `{t:'info', name, platform, displays, active, clipboard, canInput, locked?, refused?}`, `{t:'clip', text}`, `{t:'stats', encodeMs, hardware, encoder, limitedBy, shrunk?, quantiser?, roomKbps?}` every 2 seconds (`shrunk`: the picture is sent smaller than the display for now), and `{t:'cursor', id?, png?, x?, y?, scale?}` when the pointer changes shape, for viewers that asked. The picture comes once per id; no id means hidden. From the viewer: `{t:'display', id}`, `{t:'quality', mode: auto|sharp|smooth}`, `{t:'clip', text}` (what fits one message, see below) and `{t:'view', hz?, cursor?}` (what this viewer can show, and whether it draws the pointer itself).

`control` from the viewer: `{t:'display', id}`, `{t:'quality', mode}`, `{t:'clip', text}`, and `{t:'view', hz?, cursor?, relay?, pace?}`, of which it sends the parts that changed. `relay` says whether the session goes through TURN, because a host may see the other relay as an unknown address. `pace` is `full`, `slow` (nobody has used the session for a while: 3 pictures a second) or `none` (nobody can see it). Any input except `r` brings a host back to `full` by itself.

**Administrator windows on Windows.** If the PC has the helper for them, the host sends `{t:'guard', key}` on `control`, where `key` is the helper's public key for this connection. The viewer answers `{t:'guard', key, sig}` with a P-256 key of its own and a signature by its device key over `lremote-guard-v1\n<host's device key>\n<helper's key>\n<own key>`. After `{t:'guard', on: true}` the viewer sends its events as binary messages on the same two channels: `n` as 4 bytes, little-endian, then AES-256-GCM of the event, with a nonce of `n` and eight zero bytes. The key is `SHA-256(SHA-256(ECDH secret) + signed text)`. `packInput()` in `guard.ts` defines the layout of an event. `{t:'guard', on: false}` means JSON again. A viewer that does not answer keeps sending JSON. The picture of the lock screen or of a prompt comes on the same video track, and `locked` stays false while it does. [WINDOWS-SERVICE.md](WINDOWS-SERVICE.md) says why this exists.

**Long text.** One WebRTC message holds at most 262,144 bytes here, about 87,000 Vietnamese letters with accents. `clip` carries what fits. Longer text, up to `MAX_LONG_TEXT` (2,000,000 characters), goes over `files`. Beyond that the host sends `{t:'clip-long', length}` instead, and `sendClipboard()` returns false, so that nothing disappears without a word.

**Files.** Messages on `files` are JSON; the content follows as binary messages. `files.ts` in the protocol package has every message and its checks, `FileLink` in the core does the rest.

| Message | Meaning |
|---|---|
| `hello` | What this side takes: files, and whether a person can be asked to choose some |
| `offer`, `go`, `no` | A file (name, size) or a text; the other side takes it or says why not (`FILE_PROBLEMS`) |
| binary, `got`, `end`, `done` | The content, how much of it has been written, the last part, and that it is stored |
| `stop` | Either side gives up |
| `ask`, `show`, `answer` | The viewer asks for files of the host. Where the host can, it opens the system's own file window, and the viewer chooses in it like someone at the machine. A viewer takes only files it asked for: one `answer` to each `ask`, 200 files at most |
| `pace` | Bytes a second while the session goes through a relay |

The receiver never uses a name as a path: `safeFileName()` first, then a new file in the downloads folder, never over an existing one. Kinds that act by themselves in a folder (`isTrickyFile()`) are refused with `kind`, and what arrives gets the system's mark for downloads.

`SHORTCUTS` lists the Windows and Mac shortcuts for one-tap buttons. With key swapping on, `ViewerSession.key()` turns Ctrl into Cmd and Alt+Tab into Cmd+Tab, and the other way round.

## 8. Versioning

`PROTOCOL_VERSION` is currently 1. Adding an optional field or a new message type does not bump it, and unknown fields must be ignored. Bump it only when an old app can no longer talk to a new one, and log the change below. The server refuses a wrong version with `unsupported_version`, and the app must then ask the person to update.

## 9. Change log

- v1: first version.
- v1, desktop 0.1.21, backward compatible: either side may send one more `ice` message in the middle of a session, with a port that its router has opened for it (`packages/core/src/door.ts`). It is an ordinary candidate, so older versions use it as well. No new messages. ▸ Nothing to do; without `door` in the options an app never asks a router.
- v1, desktop 0.1.20: `access_needed` where the server stands behind Cloudflare Access. ▸ Listen to `accessNeeded` and load the page again; in an app set `client.pass`.
- v1, desktop 0.1.20: the host asks who is there at the start of a session, see section 6. It is on by default. Apps from before go on working until their device has once come with a newer one; web pages from before do not. Update the server first, because the page comes from there: **a browser with the page of an older server is turned away** by a machine that has 0.1.20 already. ▸ Give `ViewerSession` the option `whoIsThere`.
- v1, desktop 0.1.19: the password is proved, not sent, see section 4. Update the server first: **an app of 0.1.19 cannot sign in or change the account on an older server** (`old_server`), but goes on working with it otherwise. Older apps work with a new server as before.
  - A viewer that hears `host_offline` within 15 seconds of starting asks again every second, with the same session id: the other machine may only be coming back. `open` and `request` may therefore arrive more than once.
- v1, desktop 0.1.18: account changes need the password. **Apps before 0.1.18 can no longer approve, revoke or let devices in** (`password_needed`); everything else goes on working for them, sessions included.
  - `password` for approving, revoking and `/pairing`; `POST /devices/:id/revoke` in place of `DELETE` for other people's devices; the second step; `sign_in_again`; `alert`; `place` and `count` in the history. ▸ Ask for the password, show `code_needed`, `signInAgain` and `alert`.
  - `isTrusted()` refuses a chain through a revoked device; `vouchFor()` takes one approval only.
  - `kind` in `FILE_PROBLEMS`.
- v1, desktop 0.1.17, backward compatible: channel `files`, `clip-long`, and `shrunk`, `quantiser`, `roomKbps` in `stats`. A host or viewer without the channel simply has no files; `session.files` stays empty. ▸ Say so while `stats.shrunk` is true. ▸ Offer `session.files` and `takeFile`; without `takeFile` a viewer only sends. ▸ Show a note on `clipboardLong` and when `sendClipboard()` returns false.
- v1, desktop 0.1.16, backward compatible: up to eight devices control one machine at the same time, each in a session of its own. No new messages. `busy` now means that eight are there already, and a device that opens a second session still replaces its first. The `clip` of one device also goes to the others. For whoever embeds `HostAgent`: `sessions` in place of one session, and `HostBridge.seat()` gives each device its own capture, input and guard.
- v1, desktop 0.1.15, backward compatible: `relay` and `pace` in `view`. `ViewerSession` sends both by itself once `restAfter` is set; without it a session never rests. ▸ Offer `REST_CHOICES`, and say so while `stats.pace` is not `full`.
- v1, desktop 0.1.12, backward compatible: `guard` also reaches administrator prompts and the lock screen, whose picture comes on the same video track. No new messages.
- v1, desktop 0.1.11, backward compatible: `guard` on `control` and encrypted input. `ViewerSession` does it all by itself; `reachesAdministrator` says whether it is in use. ▸ In the text for `refused`, name the switch in the PC's Settings.
- v1, desktop 0.1.10, backward compatible. Web and phone apps get what lives in `@lremote/core` when they are rebuilt; what is left for them to do is marked with ▸.
  - Sessions outlive a long loss of the message link and a restart of the server: `session.back`, and `session.resume` for a session the server no longer holds. ▸ Say so while `client.link` is not `online` during a session, and reconnect by itself where `mayReconnect(reason)` is true.
  - `cause` on the `state` event. ▸ Show `reasonText(cause ?? reason)`.
  - Metered TURN: `meters`, `relay`, `relay.left`, `relayLeft`, `GET /relay`, end reason `relay-limit`. A host older than 0.1.10 gets no Cloudflare TURN from a new server.
  - New devices may sign in from the internet at any time. `pairing_closed` now means that strangers have used up the tries. ▸ Reword the texts about the ten minutes.
  - `cursor` and `view` on `control`, `opts.drawCursor` and the `cursor` event. ▸ Draw the pointer from it. `setRefreshRate(hz)` for displays above 60 Hz.
  - Buttons 3 and 4, `s` on `w`, event `z`, keys F13 to F24, Pause and the Japanese and Korean keys. `attachKeyboardMouse()` sends them all by itself.
  - `refused` now also covers a window with higher rights that is in front: Windows then drops every move and click, over any window. ▸ Say that, instead of "the other windows still work".
  - `LinkStats` gains `kbPerPicture`, `keyFrames`, `resent` and `encoder`.
- v1, 2026-12-24, backward compatible; rebuild against `@lremote/core` to get it:
  - Packages are `@lremote/*` and the client class is `LRemoteClient`. Signed texts are accepted under two names, see section 5. The server also allows the origin `app://lremote`, and `GET /health` returns the name `lremote`.
  - `IndexedDbStore(name, previous)` moves the identity from the store's former name.
  - `refused` on `info`: the window in use belongs to a program with higher rights, so Windows drops clicks and keys for it. Viewers should say so.
  - End reason `replaced`: the same device, or another one after the connection was lost, took over the session.
  - `pairing_closed`, `POST /pairing`, `client.allowNewDevice()` and the history kind `pairing.opened`. A server at home that is reached through a tunnel refuses devices it does not know until an approved device opens the door.
  - Reconnecting: a session opened while the link is coming back is no longer resumed before it is opened, a pending retry no longer disturbs a link reopened by hand, and only a refused WebSocket (not an unreachable server) switches to the HTTPS channel.
  - `APP_NAME` holds the name people see.
  - `session.resume`, `payload.kind = 'restart'`, `n` in `offer` and `answer`, and the `hb` beat on `moves`.
  - `stats` and `locked` on `control`. `LinkStats` gains `network` (`lan`, `internet`, `relay`), `latencyMs`, `receiveMs`, `encodeMs`, `hardware`, `limitedBy` and `loss`.
  - `client.setServer(url, 'main' | 'alt')` and `identity.altServerUrl` for a fallback address. `client.probe()` quickly checks the link when an app wakes up or returns from the background.
  - `POST /auth/recovery-codes` and `client.renewRecoveryCodes(password)`.
  - The server allows the origins `capacitor://localhost` and `https://localhost` by default.
  - A device that was just approved can receive control at once, without reconnecting.
  - `GET /ice` may return several TURN servers (coturn or Cloudflare).
  - Fallback message link over HTTPS (`/api/v1/channel`).
  - Passwords are normalised to Unicode NFC before hashing. History has a new kind, `password.reset`.
  - **Approving a device now lets it control machines without asking again.** Every approval screen must say so. Each machine can still be set to ask every time or to refuse control.
  - `PASSWORD_MIN` (6) and `passwordProblem(password)`, shared by the server and every app.
  - `SHORTCUTS`, and Alt+Tab to Cmd+Tab mapping in `ViewerSession.key()`.
